"""The download cache. Files with a declared SHA-256 are stored under it.

    <cache>/sha256/<digest>/<file name>    verified
    <cache>/url/<hash of URL>/<file name>  no declared SHA-256, or downloaded with verify=False
"""

from __future__ import annotations

import hashlib
import os
import re
import tempfile
import urllib.parse
from pathlib import Path

from ._errors import VerificationError
from ._http import CHUNK, Client, read_body, redact

_SHA256 = re.compile(r"[a-f0-9]{64}")
_UNSAFE = re.compile(r"[^A-Za-z0-9_.-]+")
_RESERVED = re.compile(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", re.IGNORECASE)


def cache_root(cache_dir: str | os.PathLike | None) -> Path:
    if cache_dir is None:
        cache_dir = os.environ.get("QUOD_CACHE_DIR") or None
    if cache_dir is None:
        base = os.environ.get("XDG_CACHE_HOME")
        return (Path(base) if base else Path.home() / ".cache") / "quod-bio"
    return Path(cache_dir).expanduser().absolute()


def safe_name(name: str) -> str:
    """A file name that is safe on every system, keeping its extension."""
    name = _UNSAFE.sub("_", name).strip("._")[-120:].lstrip("._") or "file"
    return f"_{name}" if _RESERVED.fullmatch(name) else name


def url_name(url: str) -> str:
    """The file name in a URL. Some hosts end it with `/content`, so a part with an extension wins."""
    parts = [urllib.parse.unquote(p) for p in urllib.parse.urlsplit(url).path.split("/") if p]
    for part in reversed(parts[-2:]):
        if "." in part:
            return safe_name(part)
    return safe_name(parts[-1] if parts else "file")


def hash_file(path: Path) -> tuple[str, int]:
    digest, size = hashlib.sha256(), 0
    with open(path, "rb") as handle:
        while chunk := handle.read(CHUNK):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def mismatch(path: Path, sha256: str | None, size: int | None) -> str | None:
    """How a file differs from what is declared, or None."""
    actual_size = path.stat().st_size
    if size is not None and actual_size != size:
        return f"is {actual_size} bytes, but {size} are declared"
    if sha256 is not None:
        actual, _ = hash_file(path)
        if actual != sha256:
            return f"has SHA-256 {actual}, but {sha256} is declared"
    return None


def is_sha256(value: object) -> bool:
    return isinstance(value, str) and _SHA256.fullmatch(value) is not None


def download(
    client: Client,
    url: str,
    root: Path,
    name: str,
    *,
    sha256: str | None,
    size: int | None,
    verify: bool,
    refresh: bool,
) -> Path:
    """The cached copy of a URL, downloaded if it is not there or no longer right."""
    keyed = root / "url" / hashlib.sha256(url.encode()).hexdigest() / name
    target = root / "sha256" / sha256 / name if sha256 else keyed
    if not refresh and target.is_file():
        if not verify or mismatch(target, sha256, size) is None:
            return target
        target.unlink()  # damaged since it was stored
    if not verify:
        target = keyed  # unverified bytes never enter the content-addressed cache
        if not refresh and target.is_file():
            return target

    response, final = client.get(url)
    with response:
        target.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(dir=target.parent, prefix=".part-")
        try:
            digest = hashlib.sha256()
            with os.fdopen(descriptor, "wb") as handle:

                def write(chunk: bytes) -> None:
                    handle.write(chunk)
                    digest.update(chunk)

                # More bytes than declared can never verify, so they are not written to disk.
                received = read_body(response, final, write, limit=size if verify else None)
            if verify:
                problem = None
                if size is not None and received != size:
                    sent = f"more than {size}" if received > size else str(received)
                    problem = f"sent {sent} bytes, but {size} are declared"
                elif sha256 is not None and digest.hexdigest() != sha256:
                    problem = f"has SHA-256 {digest.hexdigest()}, but {sha256} is declared"
                if problem:
                    encoding = response.headers.get("Content-Encoding", "")
                    if encoding and encoding.lower() != "identity":
                        problem += f" (the server sent it with Content-Encoding: {encoding})"
                    raise VerificationError(f"{redact(url)} {problem}; nothing was cached")
            os.replace(temporary, target)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
    return target
