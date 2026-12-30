"""Writing a Quod: `init`, `add_table` and `add_external_table`.

Each change is checked against the Quod schemas before anything in the folder is replaced.
"""

from __future__ import annotations

import json
import os
import re
import unicodedata
import urllib.parse
import uuid
from datetime import date
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

from . import _arrow, _inputs
from ._cache import hash_file, is_sha256, url_name
from ._errors import QuodError, require
from ._schema import (
    CC0,
    CC_BY,
    CSV_TYPE,
    FORMATS,
    PARQUET_TYPE,
    SLUG,
    TABLE_NAME,
    check_metadata,
    check_table_schema,
    key_list,
)
from ._values import TYPES, Column

if TYPE_CHECKING:
    from ._quod import Quod

METADATA = "ro-crate-metadata.json"
MANUSCRIPT = "manuscript.md"
SOURCE_PLACEHOLDER = "https://example.org/replace-with-source-url"
FINDING_PLACEHOLDER = "Replace this with one verified sentence stating the main finding."
_LICENSE_NAMES = {CC_BY: "CC BY 4.0", CC0: "CC0 1.0"}
_COMPRESSION = {"snappy": "snappy", "zstd": "zstd", "gzip": "gzip", "none": "NONE"}
_ENCODINGS = {extension: encoding for encoding, extension in FORMATS.items()}


# ---------- Files ----------


def _json_text(value: Any) -> str:
    return json.dumps(value, indent=2, ensure_ascii=False) + "\n"


class _Staging:
    """New files are written beside their targets and moved into place together."""

    def __init__(self) -> None:
        self._moves: list[tuple[Path, Path]] = []

    def path(self, target: Path) -> Path:
        temporary = target.with_name(f".part-{uuid.uuid4().hex}")
        self._moves.append((temporary, target))
        return temporary

    def text(self, target: Path, chunks: Any) -> Path:
        temporary = self.path(target)
        try:
            with open(temporary, "xb") as handle:
                for chunk in chunks:
                    handle.write(chunk.encode("utf-8"))
        except UnicodeEncodeError as error:
            raise QuodError(f"{target.name}: a value is not valid Unicode text: {error.reason}") from None
        return temporary

    def commit(self) -> None:
        for temporary, target in self._moves:
            os.replace(temporary, target)
        self._moves = []

    def discard(self) -> None:
        for temporary, _ in self._moves:
            temporary.unlink(missing_ok=True)


def _data_dir(directory: Path) -> Path:
    data = directory / "data"
    if data.is_symlink() or (data.exists() and not data.is_dir()):
        raise QuodError(f"{data} must be a folder, not a link or file")
    data.mkdir(exist_ok=True)
    return data


def _ref_ids(value: Any) -> list[str]:
    refs = value if isinstance(value, list) else [value]
    return [ref["@id"] for ref in refs if isinstance(ref, dict) and "@id" in ref]


class _Document:
    """ro-crate-metadata.json as it is on disk now, for one change."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        try:
            self.metadata = json.loads((directory / METADATA).read_text(encoding="utf-8-sig"))
            self.graph: list[dict] = self.metadata["@graph"]
            self.root = next(e for e in self.graph if e.get("@id") == "./")
        except (OSError, ValueError, KeyError, TypeError, AttributeError, StopIteration) as error:
            raise QuodError(f"cannot read {directory / METADATA}: {error}") from None

    def entity(self, identifier: str) -> dict | None:
        return next((e for e in self.graph if e.get("@id") == identifier), None)

    def put(self, entity: dict) -> None:
        for i, existing in enumerate(self.graph):
            if existing.get("@id") == entity["@id"]:
                self.graph[i] = entity
                break
        else:
            self.graph.append(entity)
        parts = self.root.setdefault("hasPart", [])
        if entity["@id"] not in _ref_ids(parts):
            parts.append({"@id": entity["@id"]})

    def remove(self, identifier: str) -> None:
        self.graph[:] = [e for e in self.graph if e.get("@id") != identifier]
        self.root["hasPart"] = [p for p in self.root.get("hasPart", []) if p.get("@id") != identifier]

    def full_data(self) -> list[dict]:
        value = self.root.get("quod:fullData") or []
        return value if isinstance(value, list) else [value]

    def set_full_data(self, entries: list[dict]) -> None:
        if entries:
            self.root["quod:fullData"] = entries
        else:
            self.root.pop("quod:fullData", None)


# ---------- What a table replaces ----------


def _check_name(name: str) -> None:
    if not isinstance(name, str) or not TABLE_NAME.fullmatch(name):
        raise ValueError(f"table name {name!r} must be snake_case: lower-case letters, digits and single underscores")


def _existing(document: _Document, name: str, overwrite: bool) -> list[str]:
    """The package files of a table of this name, after checking that it may be replaced."""
    directory = document.directory
    local = [
        path
        for path in (f"data/{name}.csv", f"data/{name}.parquet")
        if (directory / path).exists() or document.entity(path)
    ]
    external = any(entry.get("tableName") == name for entry in document.full_data())
    schema = f"data/{name}.schema.json"
    twin = f"data/{name}.json"
    if "quod:fileKey" in (document.entity(twin) or {}):
        raise QuodError(f"{twin} is a non-tabular file of this Quod; choose another table name")
    has_twin = (directory / twin).exists() or document.entity(twin) is not None
    if has_twin and f"data/{name}.csv" not in local:
        raise QuodError(f"{twin} already exists; move it or choose another table name")
    stray = (directory / schema).exists()
    if not overwrite and (local or external or stray):
        what = local[0] if local else "an external table" if external else schema
        raise QuodError(f"table {name!r} already exists ({what}); pass overwrite=True to replace it")
    return local + ([twin] if has_twin else [])


def _check_graphs(document: _Document, name: str, columns: list[str] | None) -> None:
    """Refuses a change that would break a graph. `columns` is None for an external table."""
    for entity in document.graph:
        inputs = entity.get("quod:inputs")
        if not isinstance(inputs, dict) or name not in inputs.get("tables", []):
            continue
        if columns is None:
            raise QuodError(f"{entity['@id']} reads table {name!r}; graphs cannot read an external table")
        lost = [c for c in inputs.get("tableColumns", {}).get(name, []) if c not in columns]
        if lost:
            raise QuodError(f"{entity['@id']} reads column {', '.join(lost)} of {name!r}, which the new table lacks")


def _schema_entity(document: _Document, path: str) -> dict:
    return document.entity(path) or {
        "@id": path,
        "@type": "File",
        "name": path.rsplit("/", 1)[-1],
        "encodingFormat": "application/json",
    }


def _commit(document: _Document, staging: _Staging, obsolete: list[str]) -> None:
    check_metadata(document.metadata)
    staging.text(document.directory / METADATA, [_json_text(document.metadata)])
    staging.commit()
    for path in obsolete:
        (document.directory / path).unlink(missing_ok=True)


# ---------- Schemas ----------


def _fields(names: list[str], types: list[str], descriptions: dict | None, units: dict | None) -> list[dict]:
    for label, mapping in (("descriptions", descriptions), ("units", units)):
        unknown = [c for c in mapping or {} if c not in names]
        if unknown:
            raise ValueError(f"{label} names unknown column {', '.join(map(repr, unknown))}; columns are {', '.join(names)}")
    fields = []
    for name, kind in zip(names, types):
        field = {"name": name, "type": kind, "description": (descriptions or {}).get(name)}
        field["description"] = field["description"] or f"Column {name} (replace with description)."
        if (units or {}).get(name):
            field["unit"] = units[name]
        fields.append(field)
    return fields


def _primary_key(primary_key: Any, names: list[str]) -> list[str]:
    keys = key_list(primary_key) or []
    unknown = [k for k in keys if k not in names]
    if unknown:
        raise ValueError(f"primary_key names unknown column {', '.join(map(repr, unknown))}")
    return keys


def _check_keys(columns: list[Column], keys: list[str]) -> None:
    picked = [next(c for c in columns if c.name == key) for key in keys]
    seen = set()
    for row, values in enumerate(zip(*(c.values for c in picked)), start=1):
        if None in values:
            raise QuodError(f"primary key column has a missing value in row {row}")
        if values in seen:
            raise QuodError(f"duplicate primary key {values} in row {row}")
        seen.add(values)


def _schema(fields: list[dict], keys: list[str], missing: list[str] | None = None) -> dict:
    schema: dict = {"fields": fields}
    if keys:
        schema["primaryKey"] = keys
    if missing is not None and missing != [""]:
        schema["missingValues"] = missing
    return check_table_schema(schema, "the table schema")


def _sources(sources: Any, file_name: str) -> list[dict]:
    if sources is None:
        return [{"url": SOURCE_PLACEHOLDER, "path": file_name}]
    result = []
    for source in sources if isinstance(sources, (list, tuple)) else [sources]:
        source = {"url": source} if isinstance(source, str) else dict(source)
        if not isinstance(source.get("url"), str) or not urllib.parse.urlsplit(source["url"]).scheme:
            raise ValueError(f"each source needs a url such as https://… or doi:…, not {source.get('url')!r}")
        if not any(key in source for key in ("path", "member", "sheet")):
            source["path"] = file_name
        result.append(source)
    if not result:
        raise ValueError("sources must not be empty")
    return result


# ---------- add_table ----------


def add_table(
    directory: Path,
    name: str,
    data: Any,
    *,
    format: str | None,
    descriptions: dict | None,
    units: dict | None,
    primary_key: Any,
    sources: Any,
    compression: str,
    overwrite: bool,
) -> None:
    _check_name(name)
    source_file = None
    if isinstance(data, (str, os.PathLike)):
        source_file = Path(data).expanduser()
        extension = source_file.suffix.lower().lstrip(".")
        if extension not in ("csv", "parquet"):
            raise ValueError(f"{source_file.name}: only .csv and .parquet files can be added as tables")
        if not source_file.is_file():
            raise FileNotFoundError(f"no such file: {source_file}")
        format = format or extension
    format = format or "csv"
    if format not in _ENCODINGS:
        raise ValueError(f'format must be "csv" or "parquet", not {format!r}')
    codec = _COMPRESSION.get(str(compression).lower())
    if codec is None:
        raise ValueError(f'compression must be "snappy", "zstd", "gzip" or "none", not {compression!r}')

    document = _Document(directory)
    old = _existing(document, name, overwrite)
    _data_dir(directory)
    path = f"data/{name}.{format}"
    schema_path = f"data/{name}.schema.json"
    staging = _Staging()
    try:
        # The source is read in full before anything is replaced, so it may be the table's own file.
        names, types, columns, missing, write = _prepare(source_file, data, format, codec)
        keys = _primary_key(primary_key, names)
        if keys:
            _check_keys(columns(keys), keys)
        schema = _schema(_fields(names, types, descriptions, units), keys, missing)
        _check_graphs(document, name, names)
        written = write(staging, directory / path)
        staging.text(directory / schema_path, [_json_text(schema)])

        previous = next((e for p in old if (e := document.entity(p)) and "quod:tableName" in e), {})
        replaced = {"@id", "@type", "name", "encodingFormat", "conformsTo", "sha256", "contentSize",
                    "quod:tableName", "quod:jsonPath", "quod:sources"}
        entity = {
            "@id": path,
            "@type": "File",
            "name": f"{name}.{format}",
            "encodingFormat": _ENCODINGS[format],
            "conformsTo": {"@id": schema_path},
            "sha256": hash_file(written)[0],
            **{key: value for key, value in previous.items() if key not in replaced},
            "quod:tableName": name,
            "quod:sources": previous["quod:sources"]
            if sources is None and "quod:sources" in previous
            else _sources(sources, source_file.name if source_file else f"{name}.{format}"),
        }
        obsolete = [p for p in old if p != path]
        for identifier in obsolete:
            document.remove(identifier)
        document.set_full_data([e for e in document.full_data() if e.get("tableName") != name])
        document.put(entity)
        document.put(_schema_entity(document, schema_path))
        _commit(document, staging, obsolete)
    finally:
        staging.discard()


def _prepare(source_file: Path | None, data: Any, format: str, codec: str) -> tuple:
    """`(names, types, columns(keys), missingValues, write(staging, target))` for one add_table call."""
    if format == "parquet":
        _arrow.parquet_module()

    if source_file is not None and source_file.suffix.lower() == ".csv":
        names, types, missing, _ = _inputs.infer_csv(source_file, source_file.name)
        fields = [{"name": n, "type": t} for n, t in zip(names, types)]
        if format == "csv":
            # The text is kept as it is; only the encoding and line endings are made canonical.
            def write(staging: _Staging, target: Path) -> Path:
                rows = _inputs.records(source_file, source_file.name)
                return staging.text(target, (_inputs.csv_line(row) for row in rows))

            return names, types, lambda keys: _inputs.cast_csv(source_file, source_file.name, fields, missing), missing, write
        typed = _inputs.cast_csv(source_file, source_file.name, fields, missing)
        _inputs.check_mixed_zones(typed)
        table = _arrow.from_columns(typed)
        return names, types, lambda keys: typed, None, _parquet_writer(table, codec)

    if source_file is not None:
        with _arrow.open_parquet(source_file, source_file.name) as file:
            data = _arrow.decode_enums(file, file.read())
    if format == "parquet":
        table, types = _inputs.arrow_of(data, source_file.name if source_file else "data")
        names = table.column_names
        if not names:
            raise QuodError("the data has no columns")

        def keyed(keys: list[str]) -> list[Column]:
            return _arrow.to_columns(table.select(keys), [types[names.index(k)] for k in keys])

        return names, types, keyed, None, _parquet_writer(table, codec)

    typed = _inputs.to_columns(data)
    if not typed:
        raise QuodError("the data has no columns")
    lines, missing = _inputs.csv_text(typed)

    def write(staging: _Staging, target: Path) -> Path:
        return staging.text(target, lines)

    return [c.name for c in typed], [c.type for c in typed], lambda keys: typed, missing, write


def _parquet_writer(table: Any, codec: str) -> Callable:
    pq = _arrow.parquet_module()

    def write(staging: _Staging, target: Path) -> Path:
        temporary = staging.path(target)
        pq.write_table(table.replace_schema_metadata(None), temporary, compression=codec, version="2.6", store_schema=False)
        return temporary

    return write


# ---------- add_external_table ----------


def _profile_csv(path: Path, fields: list[dict] | None, keys: list[str]) -> tuple:
    names, types, missing, rows = _inputs.infer_csv(path, path.name)
    if fields is not None:
        types = [field.get("type") for field in fields]
        if [field.get("name") for field in fields] != names:
            raise QuodError(f"fields do not match the columns of {path.name}: {', '.join(names)}")
        # A file is checked against the types you give, with its missing values as they are.
        _inputs.cast_csv(path, path.name, fields, missing)
    if keys:
        typed = _inputs.cast_csv(path, path.name, [{"name": n, "type": t} for n, t in zip(names, types)], missing)
        _check_keys(typed, [k for k in keys if k in names])
    return names, types, missing, rows


def _profile_parquet(path: Path, fields: list[dict] | None, keys: list[str]) -> tuple:
    """Columns and types from the footer. Only key columns are read, so a large file is cheap."""
    pa = require("pyarrow", "Parquet support")
    with _arrow.open_parquet(path, path.name) as file:
        names = file.schema_arrow.names
        _inputs.check_names(names, path.name)
        schema = file.schema
        for i in range(len(schema)):
            if schema.column(i).physical_type == "INT96":
                raise QuodError(f"{path.name}: INT96 timestamps are deprecated; rewrite them as TIMESTAMP")
        metadata = file.metadata
        codecs = {
            metadata.row_group(g).column(c).compression
            for g in range(metadata.num_row_groups)
            for c in range(metadata.num_columns)
        }
        if codecs - set(_arrow.CODECS):
            used = " and ".join(sorted(codecs - set(_arrow.CODECS)))
            raise QuodError(f"{path.name}: uses {used} compression; use snappy, zstd, gzip or none")
        empty = _arrow.decode_enums(file, file.schema_arrow.empty_table())
        types = [_arrow.field_type(pa, n, f.type, path.name)[0] for n, f in zip(names, empty.schema)]
        if fields is not None:
            if [field.get("name") for field in fields] != names:
                raise QuodError(f"fields do not match the columns of {path.name}: {', '.join(names)}")
            for field, kind in zip(fields, types):
                if field.get("type") != kind and not (field.get("type") == "number" and kind == "integer"):
                    raise QuodError(f'column "{field["name"]}" is {kind} in {path.name}, not {field.get("type")}')
            types = [field["type"] for field in fields]
        wanted = [k for k in keys if k in names]
        if wanted:
            table, kinds = _arrow.normalize(_arrow.decode_enums(file, file.read(columns=wanted).select(wanted)), path.name)
            _check_keys(_arrow.to_columns(table, kinds), wanted)
        return names, types, None, metadata.num_rows


def add_external_table(
    directory: Path,
    name: str,
    *,
    url: str,
    license: str,
    from_path: str | os.PathLike | None,
    sha256: str | None,
    content_size: int | None,
    encoding_format: str | None,
    file_name: str | None,
    descriptions: dict | None,
    units: dict | None,
    primary_key: Any,
    row_count: int | None,
    fields: list[dict] | None,
    overwrite: bool,
) -> None:
    _check_name(name)
    parts = urllib.parse.urlsplit(url)
    if not url.startswith("https://") or not parts.hostname or any(c.isspace() for c in url):
        raise ValueError(f"url must be an https:// URL, not {url!r}")
    if not isinstance(license, str) or not license.strip():
        raise ValueError("license is required, such as 'CC BY 4.0'")
    if encoding_format is not None and encoding_format not in FORMATS:
        raise ValueError(f'encoding_format must be "{PARQUET_TYPE}" or "{CSV_TYPE}", not {encoding_format!r}')
    if sha256 is not None and not is_sha256(sha256):
        raise ValueError("sha256 must be 64 lower-case hexadecimal digits")
    for label, value in (("content_size", content_size), ("row_count", row_count)):
        if value is not None and (type(value) is not int or value < 0):
            raise ValueError(f"{label} must be a non-negative integer")

    document = _Document(directory)
    old = _existing(document, name, overwrite)
    schema_path = f"data/{name}.schema.json"
    given = None
    if fields is not None:
        given = [dict(field) for field in fields]
        for field in given:
            if not field.get("name") or field.get("type") not in TYPES:
                raise ValueError(f"each field needs a name and a type ({', '.join(TYPES)}): {field}")

    missing = None
    if from_path is not None:
        path = Path(from_path).expanduser()
        if not path.is_file():
            raise FileNotFoundError(f"no such file: {path}")
        if path.resolve().is_relative_to((directory / "data").resolve()):
            raise QuodError("keep the file to upload outside data/: an external table's file is not part of the Quod")
        by_extension = _ENCODINGS.get(path.suffix.lower().lstrip("."))
        if by_extension and encoding_format and by_extension != encoding_format:
            raise ValueError(f"{path.name} does not match encoding_format {encoding_format}")
        encoding_format = encoding_format or by_extension
        if encoding_format is None:
            raise ValueError(f"{path.name}: give encoding_format, since the file is neither .csv nor .parquet")
        profile = _profile_parquet if encoding_format == PARQUET_TYPE else _profile_csv
        names, types, missing, rows = profile(path, given, key_list(primary_key) or [])
        digest, size = hash_file(path)
        for label, stated, actual in (("sha256", sha256, digest), ("content_size", content_size, size), ("row_count", row_count, rows)):
            if stated is not None and stated != actual:
                raise ValueError(f"{label} is {stated!r}, but {path.name} has {actual!r}")
        sha256, content_size, row_count = digest, size, rows
        file_name = file_name or path.name
    else:
        if sha256 is None or content_size is None:
            raise ValueError("give from_path, or both sha256 and content_size")
        if encoding_format is None:
            suffix = parts.path.rstrip("/").rsplit(".", 1)[-1].lower()
            encoding_format = _ENCODINGS.get(suffix)
            if encoding_format is None:
                raise ValueError("give encoding_format, since the url does not end in .csv or .parquet")
        if given is None:
            existing = directory / schema_path
            if not existing.is_file():
                raise ValueError("give from_path or fields: the table's schema has to come from somewhere")
            previous = json.loads(existing.read_text(encoding="utf-8-sig"))
            given = previous.get("fields")
            primary_key = primary_key if primary_key is not None else previous.get("primaryKey")
            missing = previous.get("missingValues")
        names = [field.get("name") for field in given]
        file_name = file_name or url_name(url)

    if given is None:
        built = _fields(names, types, descriptions, units)
    else:
        built = _fields(names, [field.get("type") for field in given], descriptions, units)
        for field, source in zip(built, given):
            for key, value in source.items():
                if key not in ("name", "type", "unit", "description"):
                    field[key] = value
            if source.get("description") and not (descriptions or {}).get(field["name"]):
                field["description"] = source["description"]
            if "unit" not in field and source.get("unit"):
                field["unit"] = source["unit"]
    schema = _schema(built, _primary_key(primary_key, names), missing)
    _check_graphs(document, name, None)

    entry = {
        "name": file_name,
        "contentSize": content_size,
        "sha256": sha256,
        "url": url,
        "license": license,
        "encodingFormat": encoding_format,
        "tableName": name,
        "schema": schema_path,
    }
    if row_count is not None:
        entry["rowCount"] = row_count

    _data_dir(directory)
    staging = _Staging()
    try:
        staging.text(directory / schema_path, [_json_text(schema)])
        for identifier in old:
            document.remove(identifier)
        others = document.full_data()
        position = next((i for i, e in enumerate(others) if e.get("tableName") == name), len(others))
        others = [e for e in others if e.get("tableName") != name]
        others.insert(position, entry)
        document.set_full_data(others)
        document.put(_schema_entity(document, schema_path))
        _commit(document, staging, old)
    finally:
        staging.discard()


# ---------- init ----------


def _slugify(text: str) -> str:
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")


def _people(authors: Any) -> list[dict]:
    if authors is None:
        authors = ["Author Name"]
    elif isinstance(authors, str):
        authors = [authors]
    people = []
    for i, author in enumerate(authors, start=1):
        person = {"name": author} if isinstance(author, str) else dict(author)
        if not isinstance(person.get("name"), str) or not person["name"].strip():
            raise ValueError(f"author {i} needs a name")
        orcid = person.pop("orcid", None)
        if orcid:
            person["@id"] = orcid if orcid.startswith("https://") else f"https://orcid.org/{orcid}"
        people.append({"@id": person.pop("@id", f"#author-{i}"), "@type": "Person", **person})
    if not people:
        raise ValueError("a Quod needs at least one author")
    return people


def init(
    dir: str | os.PathLike,
    *,
    slug: str | None = None,
    title: str = "Untitled Quod",
    description: str | None = None,
    license: str = CC_BY,
    authors: list | None = None,
    doi: str | None = None,
    force: bool = False,
) -> Quod:
    """Creates a new Quod in the folder `dir` and returns it.

    It has a `data/` folder, ro-crate-metadata.json and a `manuscript.md` with no text yet (a Quod
    needs at least one part). `license` is the CC BY 4.0 or CC0 1.0 URI. An author is a name, or a dict
    with `name` and optionally `orcid`. With `force`, an existing ro-crate-metadata.json is replaced by
    a new one that declares none of the tables or files already in the folder; they are not deleted.
    """
    from ._quod import open_quod

    directory = Path(dir).expanduser().absolute()
    if (directory / METADATA).exists() and not force:
        raise FileExistsError(f"{directory / METADATA} already exists; pass force=True to replace it")
    if (directory / "preprint.json").exists():
        raise QuodError(f"{directory} has a preprint.json; use `npx quod-bio init` to start from a preprint")
    if license not in _LICENSE_NAMES:
        raise ValueError(f"license must be {CC_BY} or {CC0}")
    if not title or not title.strip():
        raise ValueError("title must not be empty")
    slug = slug if slug is not None else _slugify(directory.name) or "my-quod"
    if not SLUG.fullmatch(slug):
        raise ValueError(f"slug {slug!r} must be lower-case letters, digits and single hyphens")
    people = _people(authors)
    identifier = None
    if doi is not None:
        bare = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)", "", doi.strip(), flags=re.IGNORECASE)
        if not re.fullmatch(r"10\.\d{4,9}/\S+", bare):
            raise ValueError(f"{doi!r} is not a DOI such as 10.5281/zenodo.123")
        identifier = f"https://doi.org/{bare}"

    names = [p["name"] for p in people]
    credit = f"{', '.join(names[:3])} et al" if len(names) > 10 else ", ".join(names)
    profile = "https://quod.bio/spec/v0.1"
    root = {
        "@id": "./",
        "@type": "Dataset",
        "conformsTo": {"@id": profile},
        "name": title,
        "description": description or "Replace this with a description of the work or dataset.",
        "datePublished": date.today().isoformat(),
        "license": {"@id": license},
        "author": [{"@id": p["@id"]} for p in people],
        "publisher": {"@id": "https://quod.bio"},
        **({"identifier": identifier} if identifier else {}),
        "quod:slug": slug,
        "quod:headlineFinding": FINDING_PLACEHOLDER,
        "quod:attribution": f"{credit.rstrip('.')}. {title.rstrip('.')}. "
        f"{identifier + ' ' if identifier else ''}({_LICENSE_NAMES[license]}).",
        "quod:curationNotes": [
            "Created with the quod-bio Python SDK; replace the headline finding and any placeholder text."
        ],
        "hasPart": [{"@id": MANUSCRIPT}],
    }
    metadata = {
        "@context": ["https://w3id.org/ro/crate/1.3/context", {"quod": "https://quod.bio/ns/v0.1#"}],
        "@graph": [
            {
                "@id": METADATA,
                "@type": "CreativeWork",
                "conformsTo": {"@id": "https://w3id.org/ro/crate/1.3"},
                "about": {"@id": "./"},
            },
            root,
            {"@id": "https://quod.bio", "@type": "Organization", "name": "Quod"},
            *people,
            {"@id": license, "@type": "CreativeWork", "name": _LICENSE_NAMES[license]},
            {"@id": profile, "@type": ["CreativeWork", "Profile"], "name": "Quod Profile v0.1"},
            {
                "@id": MANUSCRIPT,
                "@type": ["File", "MediaObject"],
                "name": "Paper text",
                "encodingFormat": "text/markdown",
            },
        ],
    }
    check_metadata(metadata)

    directory.mkdir(parents=True, exist_ok=True)
    _data_dir(directory)
    staging = _Staging()
    try:
        if not (directory / MANUSCRIPT).exists():
            staging.text(directory / MANUSCRIPT, ["<!-- The paper's text in Markdown goes here. A dataset needs none. -->\n"])
        staging.text(directory / METADATA, [_json_text(metadata)])
        staging.commit()
    finally:
        staging.discard()
    return open_quod(directory)
