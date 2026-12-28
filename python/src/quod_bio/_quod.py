"""Opening a Quod, from a folder or a URL."""

from __future__ import annotations

import copy
import json
import os
import re
import urllib.parse
import warnings
from pathlib import Path
from typing import Any

from . import _authoring
from ._cache import cache_root, download, is_sha256, mismatch, safe_name, url_name
from ._errors import QuodError, VerificationError
from ._http import Client, is_secure, origin, redact
from ._schema import DATA_PATH, FORMATS, TABLE_NAME
from ._table import Table

METADATA = "ro-crate-metadata.json"
DEFAULT_BASE_URL = "https://quod.bio"
_SHORTHAND = re.compile(r"@?([A-Za-z0-9][A-Za-z0-9_-]*)/([a-z0-9]+(?:-[a-z0-9]+)*)")
_TABLE_PATH = re.compile(r"data/([a-z0-9]+(?:_[a-z0-9]+)*)\.(csv|parquet)")
_VERSION_PATH = re.compile(r"/v/(\d+)$")


def parse_metadata(data: bytes, where: str) -> dict:
    try:
        metadata = json.loads(data.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError) as error:
        raise QuodError(f"{where}: {METADATA} is not valid JSON ({error}); is this the address of a Quod?") from None
    graph = metadata.get("@graph") if isinstance(metadata, dict) else None
    if not isinstance(graph, list) or not any(isinstance(e, dict) and e.get("@id") == "./" for e in graph):
        raise QuodError(f"{where}: {METADATA} does not describe a Quod: it has no root dataset")
    return metadata


def _ref_ids(value: Any) -> list[str]:
    refs = value if isinstance(value, list) else [value]
    return [ref["@id"] for ref in refs if isinstance(ref, dict) and isinstance(ref.get("@id"), str)]


class Quod:
    """One paper or dataset. Make one with `quod_bio.open` or `quod_bio.init`."""

    def __init__(
        self,
        *,
        metadata: dict,
        client: Client,
        cache: Path,
        directory: Path | None = None,
        base: str | None = None,
        query: str = "",
        version: int | str | None = None,
    ) -> None:
        self._client = client
        self._cache = cache
        self._directory = directory
        self._base = base
        self._query = query
        self._fixed_version = version
        self._load(metadata)

    def _load(self, metadata: dict) -> None:
        self._metadata = metadata
        self._entities = {e["@id"]: e for e in metadata["@graph"] if isinstance(e, dict) and isinstance(e.get("@id"), str)}
        self._root = self._entities["./"]
        self._tables: dict[str, Table] | None = None
        self._downloaded: dict[str, Path] = {}

    def __repr__(self) -> str:
        return f"Quod({self.title!r}, version={self.version!r}, source={self.source!r})"

    # ---------- Description ----------

    @property
    def metadata(self) -> dict:
        """The parsed ro-crate-metadata.json (a copy)."""
        return copy.deepcopy(self._metadata)

    @property
    def source(self) -> str:
        """The folder or URL this Quod was opened from."""
        return str(self._directory) if self._directory else self._base

    @property
    def version(self) -> int | str | None:
        """The published version, if the address or metadata says which this is."""
        value = self._fixed_version if self._fixed_version is not None else self._root.get("version")
        if isinstance(value, str) and value.isdigit():
            return int(value)
        return value if isinstance(value, (int, str)) else None

    @property
    def title(self) -> str | None:
        return self._root.get("name")

    @property
    def description(self) -> str | None:
        return self._root.get("description")

    @property
    def license(self) -> str | None:
        """The licence URI."""
        value = self._root.get("license")
        return value.get("@id") if isinstance(value, dict) else value

    @property
    def authors(self) -> list[str]:
        """Author names, in order of authorship."""
        return [self._entities.get(i, {}).get("name", i) for i in _ref_ids(self._root.get("author"))]

    @property
    def doi(self) -> str | None:
        """The DOI, without the https://doi.org/ prefix."""
        value = self._root.get("identifier")
        if "preprint.json" in _ref_ids(self._root.get("hasPart")):
            preprint = self._json("preprint.json")
            value = preprint.get("doi") if isinstance(preprint, dict) else None
        if not isinstance(value, str):
            return None
        return re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)", "", value, flags=re.IGNORECASE)

    # ---------- Contents ----------

    @property
    def tables(self) -> dict[str, Table]:
        """Every table by name: those in data/, and external ones described in quod:fullData."""
        if self._tables is None:
            tables: dict[str, Table] = {}
            for path in _ref_ids(self._root.get("hasPart")):
                match = _TABLE_PATH.fullmatch(path)
                if match and match[1] not in tables:
                    tables[match[1]] = Table(self, match[1], "local", match[2], path)
                elif re.fullmatch(r"data/.*\.(csv|parquet)", path):
                    warnings.warn(f"skipping table {path!r}: its name is not valid or is used twice", stacklevel=2)
            for entry in self._full_data():
                name = entry.get("tableName")
                if name is None:
                    continue
                problem = self._external_problem(entry, tables)
                if problem:
                    warnings.warn(f"skipping external table {name!r}: {problem}", stacklevel=2)
                    continue
                rows = entry.get("rowCount")
                tables[name] = Table(
                    self, name, "external", FORMATS[entry["encodingFormat"]], None, rows if type(rows) is int else None
                )
            self._tables = tables
        return dict(self._tables)

    @staticmethod
    def _external_problem(entry: dict, tables: dict) -> str | None:
        name = entry["tableName"]
        if not isinstance(name, str) or not TABLE_NAME.fullmatch(name):
            return "tableName is not snake_case"
        if name in tables:
            return "another table has this name"
        if entry.get("schema") != f"data/{name}.schema.json":
            return f'schema must be "data/{name}.schema.json"'
        if entry.get("encodingFormat") not in FORMATS:
            return "encodingFormat is neither Parquet nor CSV"
        if not isinstance(entry.get("url"), str) or not is_secure(entry["url"]):
            return "url is not https"
        return None

    def _full_data(self) -> list[dict]:
        value = self._root.get("quod:fullData") or []
        return [e for e in (value if isinstance(value, list) else [value]) if isinstance(e, dict)]

    @property
    def full_data(self) -> list[dict]:
        """Every quod:fullData entry: files hosted elsewhere, tables or not."""
        return copy.deepcopy(self._full_data())

    @property
    def files(self) -> dict[str, dict]:
        """Non-tabular files in data/, by quod:fileKey: `{key: entity}`."""
        return {
            entity["quod:fileKey"]: copy.deepcopy(entity)
            for entity in self._entities.values()
            if isinstance(entity.get("quod:fileKey"), str)
        }

    @property
    def graphs(self) -> list[dict]:
        """The declared graph entities, in display order."""
        ids = _ref_ids(self._root.get("hasPart"))
        return [copy.deepcopy(self._entities[i]) for i in ids if i.startswith("graphs/") and i in self._entities]

    # ---------- Files ----------

    def _url(self, path: str) -> str:
        url = f"{self._base}/{urllib.parse.quote(path)}"
        return f"{url}?{self._query}" if self._query else url

    def _local(self, path: str) -> Path:
        """A file of a folder Quod. Links are never followed out of it."""
        if path != "preprint.json" and not DATA_PATH.fullmatch(path):
            raise QuodError(f"{path!r} is not a path in data/")
        file = self._directory / path
        if file.is_symlink() or file.parent.is_symlink():
            raise QuodError(f"refusing to read {path}: it is a symbolic link")
        if not file.is_file():
            raise QuodError(f"{path} is missing from {self._directory}")
        return file

    def _data_file(self, path: str, *, verify: bool = True, refresh: bool = False) -> Path:
        """A file of the package on this machine, downloading and verifying it if the Quod is remote."""
        entity = self._entities.get(path, {})
        digest = entity.get("sha256") if is_sha256(entity.get("sha256")) else None
        if self._directory:
            return self._local(path)
        if path != "preprint.json" and not DATA_PATH.fullmatch(path):
            raise QuodError(f"{path!r} is not a path in data/")
        # Without a checksum a cached copy cannot be trusted to be current, so each Quod downloads it once.
        first = digest is None and path not in self._downloaded
        file = download(
            self._client,
            self._url(path),
            self._cache,
            safe_name(path.rsplit("/", 1)[-1]),
            sha256=digest,
            size=None,
            verify=verify,
            refresh=refresh or first,
        )
        self._downloaded[path] = file
        return file

    def _on_hand(self, path: str) -> Path | None:
        """The file if it is already on this machine."""
        if self._directory:
            return self._local(path)
        file = self._downloaded.get(path)
        return file if file and file.is_file() else None

    def _json(self, path: str) -> Any:
        try:
            return json.loads(self._data_file(path).read_text(encoding="utf-8-sig"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise QuodError(f"{path}: invalid JSON: {error}") from None

    def fetch(self, name: str, *, verify: bool = True, refresh: bool = False) -> Path:
        """The path of a file on this machine, downloading it first if necessary.

        `name` is the `tableName` or `name` of a quod:fullData entry, the name of a table in data/, or
        the `quod:fileKey` of a file in data/.

        With `verify` (the default) the size and SHA-256 are checked, and a `VerificationError` is raised
        if they differ. `refresh=True` downloads again even if a cached copy is good.
        """
        entries = self._full_data()
        found = [e for e in entries if e.get("tableName") == name]
        local = None
        if not found:
            table = self.tables.get(name)
            if table is not None and table.location == "local":
                local = table._path
            else:
                found = [e for e in entries if e.get("name") == name]
        if not found and local is None:
            local = next((i for i, e in self._entities.items() if e.get("quod:fileKey") == name), None)
        if len(found) > 1 and len({(e.get("url"), e.get("sha256")) for e in found}) > 1:
            raise QuodError(f"{len(found)} quod:fullData entries are called {name!r}")
        if found:
            return self._fetch_entry(found[0], verify=verify, refresh=refresh)
        if local is None:
            known = [e.get("tableName") or e.get("name") for e in entries] + list(self.tables) + list(self.files)
            raise KeyError(f"no file called {name!r}; this Quod has: {', '.join(dict.fromkeys(map(str, known))) or 'none'}")
        path = self._data_file(local, verify=verify, refresh=refresh)
        digest = self._entities.get(local, {}).get("sha256")
        if verify and self._directory and is_sha256(digest):
            problem = mismatch(path, digest, None)
            if problem:
                raise VerificationError(f"{local} {problem}")
        return path

    def _fetch_entry(self, entry: dict, *, verify: bool, refresh: bool) -> Path:
        label = entry.get("tableName") or entry.get("name")
        url, size, digest = entry.get("url"), entry.get("contentSize"), entry.get("sha256")
        if not isinstance(url, str) or urllib.parse.urlsplit(url).scheme.lower() not in ("http", "https"):
            raise QuodError(f"quod:fullData {label!r} has no http or https url")
        table = entry.get("tableName")
        if table is not None and not is_secure(url):
            raise QuodError(f"external table {label!r} must be served over https")
        size = size if type(size) is int and size >= 0 else None
        digest = digest if is_sha256(digest) else None
        if verify and (size is None or digest is None):
            raise QuodError(f"quod:fullData {label!r} lacks a valid contentSize or sha256; pass verify=False to fetch it anyway")

        declared = str(entry.get("name", ""))
        if table is not None and TABLE_NAME.fullmatch(str(table)):
            filename = f"{table}.{FORMATS.get(entry.get('encodingFormat'), 'bin')}"
        elif re.fullmatch(r"[^\s/\\]+\.[A-Za-z0-9]{1,8}", declared):
            filename = safe_name(declared)
        else:
            filename = url_name(url)
        return download(self._client, url, self._cache, filename, sha256=digest, size=size, verify=verify, refresh=refresh)

    # ---------- Authoring ----------

    def _writable(self) -> Path:
        if self._directory is None:
            raise QuodError("this Quod was opened from a URL; only a Quod in a local folder can be changed")
        return self._directory

    def add_table(
        self,
        name: str,
        data: Any,
        *,
        format: str | None = None,
        descriptions: dict[str, str] | None = None,
        units: dict[str, str] | None = None,
        primary_key: str | list[str] | None = None,
        sources: Any = None,
        compression: str = "snappy",
        overwrite: bool = False,
    ) -> Table:
        """Writes `data/<name>.csv` or `.parquet` with its schema, and declares it in ro-crate-metadata.json.

        `data` is a pandas, Polars or pyarrow table, a list of dicts, a dict of lists, or the path of a
        `.csv` or `.parquet` file. `format` is `"csv"` or `"parquet"`; by default a file keeps its own
        format and anything else is written as CSV. `compression` applies to Parquet: `"snappy"`,
        `"zstd"`, `"gzip"` or `"none"`. `sources` says where the data came from: a URL, a
        quod:sources dict, or a list of them.
        """
        _authoring.add_table(
            self._writable(),
            name,
            data,
            format=format,
            descriptions=descriptions,
            units=units,
            primary_key=primary_key,
            sources=sources,
            compression=compression,
            overwrite=overwrite,
        )
        self._reload()
        return self.tables[name]

    def add_external_table(
        self,
        name: str,
        *,
        url: str,
        license: str,
        from_path: str | os.PathLike | None = None,
        sha256: str | None = None,
        content_size: int | None = None,
        encoding_format: str | None = None,
        file_name: str | None = None,
        descriptions: dict[str, str] | None = None,
        units: dict[str, str] | None = None,
        primary_key: str | list[str] | None = None,
        row_count: int | None = None,
        fields: list[dict] | None = None,
        overwrite: bool = False,
    ) -> Table:
        """Declares a table hosted at `url` in quod:fullData and writes its schema in data/.

        With `from_path`, a local copy of the file, its size, SHA-256, row count, format and schema are
        worked out here, before you upload it. Without it, give `sha256`, `content_size` and `fields`.
        Nothing is uploaded or downloaded.
        """
        _authoring.add_external_table(
            self._writable(),
            name,
            url=url,
            license=license,
            from_path=from_path,
            sha256=sha256,
            content_size=content_size,
            encoding_format=encoding_format,
            file_name=file_name,
            descriptions=descriptions,
            units=units,
            primary_key=primary_key,
            row_count=row_count,
            fields=fields,
            overwrite=overwrite,
        )
        self._reload()
        return self.tables[name]

    def _reload(self) -> None:
        self._load(parse_metadata((self._directory / METADATA).read_bytes(), str(self._directory)))


# ---------- Opening ----------


def _parse_version(version: int | str | None) -> int | None:
    if version is None:
        return None
    text = str(version).strip()
    if isinstance(version, bool) or not re.fullmatch(r"[vV]?[1-9]\d*", text):
        raise ValueError(f"version must be a positive integer such as 1 or 'v1', not {version!r}")
    return int(text.lstrip("vV"))


def open_quod(
    source: str | os.PathLike,
    *,
    version: int | str | None = None,
    token: str | None = None,
    cache_dir: str | os.PathLike | None = None,
    base_url: str = DEFAULT_BASE_URL,
) -> Quod:
    """Opens a Quod.

    `source` is a folder, an http(s) URL, or `"handle/slug"` on quod.bio (`base_url`). `version` pins a
    published version, so that an analysis does not change when the author publishes again.

    A private Quod needs a token: `token`, else `$QUOD_TOKEN`, else the login saved by
    `npx quod-bio login`. A token is sent only to the Quod's own host, never to the hosts of external files.
    """
    wanted = _parse_version(version)
    if token is not None:
        from ._auth import is_token

        if not is_token(token):
            raise ValueError("token is empty or has spaces or control characters")
    base_url = base_url.rstrip("/")
    if urllib.parse.urlsplit(base_url).scheme.lower() not in ("http", "https"):
        raise ValueError("base_url must be an http or https URL")
    cache = cache_root(cache_dir)

    url = None
    shorthand = None
    if isinstance(source, str):
        if "://" in source:
            url = source
        else:
            match = _SHORTHAND.fullmatch(source)
            if match and (source.startswith("@") or not Path(source).is_dir()):
                shorthand = f"{match[1]}/{match[2]}"
                url = f"{base_url}/{shorthand}"
    if url is None:
        return _open_folder(source, wanted, Client(base_url, token), cache)

    parts = urllib.parse.urlsplit(url)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ValueError(f"cannot open {redact(url)}: use an http or https URL, a folder or 'handle/slug'")
    if parts.username is not None or parts.password is not None:
        raise ValueError("a Quod URL must not contain a user name or password; pass token= instead")
    path = re.sub(r"/(?:ro-crate-metadata\.json|index\.html)$", "", parts.path.rstrip("/")).rstrip("/")
    pinned = _VERSION_PATH.search(path)
    if pinned and wanted is not None and int(pinned[1]) != wanted:
        raise ValueError(f"the URL is version {pinned[1]} but version={wanted} was asked for")
    if pinned:
        wanted = int(pinned[1])
    elif wanted is not None:
        path = f"{path}/v/{wanted}"
    base = urllib.parse.urlunsplit((parts.scheme, parts.netloc, path, "", ""))
    query = parts.query

    # An explicit token is for the Quod being opened; a saved one only ever goes to quod.bio (base_url).
    if token is not None and not is_secure(base):
        raise ValueError("a token is only sent over https (or http to this machine)")
    client = Client(base if token is not None else base_url, token)

    address = f"{base}/{METADATA}" + (f"?{query}" if query else "")
    try:
        data, final, headers = client.read(address)
    except QuodError as error:
        if shorthand:
            raise QuodError(f"{shorthand!r} (there is no local folder of that name): {error}", status=error.status) from None
        raise

    # Follow a redirect to another address on the same host, such as the latest version's.
    moved = urllib.parse.urlsplit(final)
    if final != address and origin(final) == origin(address) and moved.path.endswith(f"/{METADATA}") and not moved.query:
        base, query = final[: -len(METADATA) - 1], ""
        redirected = _VERSION_PATH.search(urllib.parse.urlsplit(base).path)
        if redirected and wanted is None:
            wanted = int(redirected[1])
    resolved = wanted if wanted is not None else headers.get("X-Quod-Version")

    return Quod(
        metadata=parse_metadata(data, redact(base)),
        client=client,
        cache=cache,
        base=base,
        query=query,
        version=resolved,
    )


def _open_folder(source: str | os.PathLike, version: int | None, client: Client, cache: Path) -> Quod:
    if version is not None:
        raise ValueError("version pins a published Quod; a local folder has only its current contents")
    folder = Path(source).expanduser()
    if folder.name == METADATA and folder.is_file():
        folder = folder.parent
    file = folder / METADATA
    if not file.is_file() or file.is_symlink():
        raise FileNotFoundError(f"not a Quod: there is no {METADATA} in {folder}")
    folder = folder.resolve()
    metadata = parse_metadata(file.read_bytes(), str(folder))
    return Quod(metadata=metadata, client=client, cache=cache, directory=folder)
