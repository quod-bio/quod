"""Shared fixtures: an isolated environment, the Node validator, a mock HTTP server and a fake web."""

from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import subprocess
import threading
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from quod_bio import _http

REPO = Path(__file__).resolve().parents[2]
CONFORMANCE = REPO / "spec" / "conformance"
CLI = REPO / "dist" / "cli" / "index.js"


@pytest.fixture(autouse=True)
def isolated_environment(tmp_path, monkeypatch):
    """No test may read the real saved login, token or cache."""
    for name in ("QUOD_TOKEN", "XDG_CACHE_HOME", "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("QUOD_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setenv("QUOD_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")


@pytest.fixture
def check():
    """Runs `quod-bio check`, the canonical validator, and requires a clean report."""
    node = shutil.which("node")
    if node is None or not CLI.is_file():
        if os.environ.get("QUOD_REQUIRE_CLI"):
            pytest.fail(f"the Node CLI is required but not built: {CLI}")
        pytest.skip("build the Node CLI first: npm ci && npm run build")

    def run(directory) -> dict:
        done = subprocess.run(
            [node, str(CLI), "check", str(directory), "--json"], capture_output=True, text=True, encoding="utf-8"
        )
        report = json.loads(done.stdout)
        assert report["ok"] and done.returncode == 0, report["errors"]
        return report

    return run


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class Server:
    """A static host on this machine that records every request."""

    def __init__(self) -> None:
        self.files: dict[str, object] = {}  # path -> bytes, or (status, headers, body)
        self.requests: list[tuple[str, dict]] = []
        self.token: str | None = None
        server = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                server.requests.append((self.path, {k.lower(): v for k, v in self.headers.items()}))
                if server.token and self.headers.get("Authorization") != f"Bearer {server.token}":
                    return self.reply(401, {}, b"")
                entry = server.files.get(self.path.split("?")[0])
                if entry is None:
                    return self.reply(404, {}, b"")
                if isinstance(entry, bytes):
                    return self.reply(200, {}, entry)
                return self.reply(*entry)

            def reply(self, status, headers, body):
                self.send_response(status)
                headers = {"Content-Length": str(len(body)), **headers}
                for key, value in headers.items():
                    self.send_header(key, value)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.http.server_port}"
        #: The same server under another host name, which is another origin.
        self.other_url = f"http://localhost:{self.http.server_port}"
        threading.Thread(target=self.http.serve_forever, daemon=True).start()

    def publish(self, prefix: str, folder: Path) -> None:
        for file in folder.rglob("*"):
            if file.is_file():
                self.files[f"{prefix}/{file.relative_to(folder).as_posix()}"] = file.read_bytes()

    def paths(self) -> list[str]:
        return [path for path, _ in self.requests]

    def close(self) -> None:
        self.http.shutdown()
        self.http.server_close()


@pytest.fixture
def server():
    running = Server()
    yield running
    running.close()


@pytest.fixture
def third_party():
    running = Server()
    yield running
    running.close()


class _Response(io.BytesIO):
    def __init__(self, status: int, headers: dict, body: bytes) -> None:
        super().__init__(body)
        self.status = status
        self.headers = Message()
        for key, value in {"Content-Length": str(len(body)), **headers}.items():
            self.headers[key] = value


class Web:
    """HTTPS hosts without sockets or certificates: replaces the one function that sends a request."""

    def __init__(self) -> None:
        self.files: dict[str, object] = {}
        self.requests: list[tuple[str, dict]] = []

    def send(self, url: str, headers: dict) -> _Response:
        self.requests.append((url, dict(headers)))
        entry = self.files.get(url)
        if entry is None:
            return _Response(404, {}, b"")
        if isinstance(entry, bytes):
            return _Response(200, {}, entry)
        return _Response(*entry)

    def publish(self, prefix: str, folder: Path) -> None:
        for file in folder.rglob("*"):
            if file.is_file():
                self.files[f"{prefix}/{file.relative_to(folder).as_posix()}"] = file.read_bytes()


@pytest.fixture
def web(monkeypatch):
    fake = Web()
    monkeypatch.setattr(_http, "_send", fake.send)
    return fake


def make_quod(folder: Path, *, full_data: list | None = None, extra_files: dict | None = None) -> Path:
    """A small valid Quod: one CSV table, one non-tabular file and optional quod:fullData."""
    import quod_bio

    q = quod_bio.init(folder, title="Test Quod", authors=["Ada Lovelace"])
    q.add_table("genes", [{"gene": "a", "count": 1}, {"gene": "b", "count": 2}], primary_key="gene")
    metadata = q.metadata
    root = next(e for e in metadata["@graph"] if e["@id"] == "./")
    for name, content in (extra_files or {"tree.nwk": b"(a,b);\n"}).items():
        (folder / "data" / name).write_bytes(content)
        metadata["@graph"].append(
            {
                "@id": f"data/{name}",
                "@type": "File",
                "name": name,
                "encodingFormat": "text/plain",
                "sha256": sha256(content),
                "quod:fileKey": name.split(".")[0],
                "quod:sources": [{"url": "https://example.org/source", "path": name}],
            }
        )
        root["hasPart"].append({"@id": f"data/{name}"})
    if full_data:
        root["quod:fullData"] = full_data
    (folder / "ro-crate-metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8", newline="\n")
    return folder


def entry(name: str, url: str, content: bytes, **extra) -> dict:
    return {"name": name, "contentSize": len(content), "sha256": sha256(content), "url": url, "license": "CC BY 4.0", **extra}
