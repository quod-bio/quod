"""HTTP with the standard library.

Redirects are followed by hand: a bearer token is attached only to the one origin it belongs to, at every
step, and HTTPS is never downgraded to HTTP.
"""

from __future__ import annotations

import gzip
import http.client
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

from ._auth import resolve_token
from ._errors import QuodError

TIMEOUT = 60.0
"""Seconds that a server may stay silent."""
MAX_REDIRECTS = 10
CHUNK = 1 << 16
_LOOPBACK = ("127.0.0.1", "localhost", "::1")
_NETWORK_ERRORS = (OSError, http.client.HTTPException)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def origin(url: str) -> tuple[str, str, int]:
    parts = urllib.parse.urlsplit(url)
    scheme = parts.scheme.lower()
    return scheme, (parts.hostname or "").lower(), parts.port or (443 if scheme == "https" else 80)


def is_secure(url: str) -> bool:
    """HTTPS, or plain HTTP to this machine."""
    scheme, host, _ = origin(url)
    return scheme == "https" or (scheme == "http" and host in _LOOPBACK)


def redact(url: str) -> str:
    """A URL safe to print: a query string may hold a signature or key."""
    parts = urllib.parse.urlsplit(url)
    netloc = parts.netloc.rsplit("@", 1)[-1]
    return urllib.parse.urlunsplit((parts.scheme, netloc, parts.path, "…" if parts.query else "", ""))


def _send(url: str, headers: dict[str, str]) -> Any:
    """One request, no redirects. A status of 300 or more comes back as a response, not an exception."""
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        return opener.open(urllib.request.Request(url, headers=headers), timeout=TIMEOUT)
    except urllib.error.HTTPError as error:
        return error


class Client:
    """Requests for one Quod. `auth_origin` is the only origin that ever sees a token."""

    def __init__(self, auth_url: str, token: str | None) -> None:
        self.auth_origin = origin(auth_url)
        self._explicit = token
        self._resolved: tuple[str | None, str | None] | None = None
        self.note: str | None = None

    def _token(self, url: str) -> str | None:
        if origin(url) != self.auth_origin or not is_secure(url):
            return None
        if self._resolved is None:
            self._resolved = resolve_token(self._explicit)
            self.note = self._resolved[1]
        return self._resolved[0]

    def get(self, url: str) -> tuple[Any, str]:
        """`(response, final URL)` of a successful GET. The caller closes the response."""
        for _ in range(MAX_REDIRECTS + 1):
            if urllib.parse.urlsplit(url).scheme.lower() not in ("http", "https"):
                raise QuodError(f"cannot fetch {redact(url)}: only http and https URLs are read")
            # Compressed in transit, neither the length nor the bytes would be the file's.
            headers = {"Accept-Encoding": "identity", "User-Agent": "quod-bio-python"}
            token = self._token(url)
            if token:
                headers["Authorization"] = f"Bearer {token}"
            try:
                response = _send(url, headers)
            except (*_NETWORK_ERRORS, ValueError) as error:
                reason = getattr(error, "reason", error)
                raise QuodError(f"could not reach {redact(url)}: {reason}") from None
            status = response.status if getattr(response, "status", None) is not None else response.code
            if status == 200:
                return response, url
            location = response.headers.get("Location")
            response.close()
            if status in (301, 302, 303, 307, 308) and location:
                target = urllib.parse.urljoin(url, location)
                if origin(url)[0] == "https" and origin(target)[0] != "https":
                    raise QuodError(f"refusing to follow {redact(url)} to {redact(target)}: it is not https")
                url = target
                continue
            hint = ""
            if status in (401, 403, 404):
                hint = ". If it is private, pass token=, set QUOD_TOKEN or run `npx quod-bio login`"
                if self.note:
                    hint += f" ({self.note})"
            raise QuodError(f"{redact(url)} answered HTTP {status}{hint}", status=status)
        raise QuodError(f"too many redirects from {redact(url)}")

    def read(self, url: str) -> tuple[bytes, str, Any]:
        """A small file, whole: `(bytes, final URL, headers)`."""
        response, final = self.get(url)
        with response:
            body = bytearray()
            read_body(response, final, body.extend)
            data = bytes(body)
            if response.headers.get("Content-Encoding", "").lower() == "gzip":
                data = gzip.decompress(data)
            return data, final, response.headers


def read_body(response: Any, url: str, write: Callable[[bytes], Any], limit: int | None = None) -> int:
    """Passes the body to `write` and returns its length; a cut-off body is an error."""
    received = 0
    try:
        while chunk := response.read(CHUNK):
            received += len(chunk)
            write(chunk)
            if limit is not None and received > limit:
                return received
    except _NETWORK_ERRORS as error:
        raise QuodError(f"the download of {redact(url)} failed: {error}") from None
    stated = response.headers.get("Content-Length")
    if stated and stated.isdigit() and received != int(stated):
        raise QuodError(f"the download of {redact(url)} was cut off: {received} of {stated} bytes")
    return received
