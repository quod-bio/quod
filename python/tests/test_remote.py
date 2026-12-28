"""Opening by URL or handle/slug, version pinning, tokens and redirects."""

from __future__ import annotations

import json
import time

import pytest

import quod_bio
from conftest import CONFORMANCE, entry, make_quod


@pytest.fixture
def quod(tmp_path):
    return make_quod(tmp_path / "source")


def auth(server) -> list:
    return [headers.get("authorization") for _, headers in server.requests]


def save_login(tmp_path, **data):
    folder = tmp_path / "config"
    folder.mkdir(exist_ok=True)
    (folder / "credentials.json").write_text(json.dumps({"handle": "ada", **data}), encoding="utf-8")


def test_full_url(server, quod):
    server.publish("/ada/genes", quod)
    q = quod_bio.open(f"{server.url}/ada/genes")
    assert q.title == "Test Quod" and q.version is None
    assert q.source == f"{server.url}/ada/genes"
    assert q.tables["genes"].row_count is None  # not downloaded yet
    assert q.tables["genes"].columns == ["gene", "count"]
    assert q.fetch("genes").read_text(encoding="utf-8") == "gene,count\na,1\nb,2\n"
    assert q.tables["genes"].row_count == 2
    assert q.fetch("tree").read_bytes() == b"(a,b);\n"


@pytest.mark.parametrize("suffix", ["/", "/index.html", "/ro-crate-metadata.json"])
def test_url_spellings(server, quod, suffix):
    server.publish("/q", quod)
    assert quod_bio.open(f"{server.url}/q{suffix}").title == "Test Quod"


@pytest.mark.parametrize("name", ["ada/genes", "@ada/genes"])
def test_shorthand(server, quod, name):
    server.publish("/ada/genes", quod)
    q = quod_bio.open(name, base_url=server.url)
    assert q.title == "Test Quod"
    assert server.paths() == ["/ada/genes/ro-crate-metadata.json"]


@pytest.mark.parametrize("version", [1, "1", "v1"])
def test_version_pins_every_request(server, quod, version):
    server.publish("/ada/genes/v/1", quod)
    q = quod_bio.open("ada/genes", version=version, base_url=server.url)
    assert q.version == 1
    q.fetch("genes")
    assert q.tables["genes"].columns
    assert all(path.startswith("/ada/genes/v/1/") for path in server.paths())


def test_version_from_url_redirect_and_header(server, quod):
    server.publish("/ada/genes/v/3", quod)
    assert quod_bio.open(f"{server.url}/ada/genes/v/3").version == 3
    server.files["/ada/genes/ro-crate-metadata.json"] = (302, {"Location": "v/3/ro-crate-metadata.json"}, b"")
    q = quod_bio.open(f"{server.url}/ada/genes")
    assert q.version == 3 and q.source.endswith("/ada/genes/v/3")
    server.requests.clear()
    q.fetch("genes")
    assert server.paths() == ["/ada/genes/v/3/data/genes.csv"]
    server.publish("/h", quod)
    server.files["/h/ro-crate-metadata.json"] = (200, {"X-Quod-Version": "7"}, server.files["/h/ro-crate-metadata.json"])
    assert quod_bio.open(f"{server.url}/h").version == 7


def test_bad_versions(quod):
    for bad in (0, -1, "latest", True):
        with pytest.raises(ValueError):
            quod_bio.open("ada/genes", version=bad)
    with pytest.raises(ValueError, match="version=2"):
        quod_bio.open("https://quod.bio/ada/genes/v/1", version=2)
    with pytest.raises(ValueError, match="local folder"):
        quod_bio.open(quod, version=1)


def test_missing(server, tmp_path):
    with pytest.raises(quod_bio.QuodError, match="no local folder") as info:
        quod_bio.open("ada/none", base_url=server.url)
    assert info.value.status == 404
    with pytest.raises(FileNotFoundError):
        quod_bio.open(tmp_path / "nowhere")
    server.files["/page/ro-crate-metadata.json"] = b"<html>"
    with pytest.raises(quod_bio.QuodError, match="not valid JSON"):
        quod_bio.open(f"{server.url}/page")


def test_a_query_string_stays_with_every_file_and_out_of_messages(server, quod):
    server.publish("/u", quod)
    q = quod_bio.open(f"{server.url}/u?key=s3cret")
    q.fetch("genes")
    assert server.paths() == ["/u/ro-crate-metadata.json?key=s3cret", "/u/data/genes.csv?key=s3cret"]
    assert "s3cret" not in repr(q)
    with pytest.raises(quod_bio.QuodError) as info:
        quod_bio.open(f"{server.url}/gone?key=s3cret")
    assert "s3cret" not in str(info.value)


def test_token_order(server, quod, tmp_path, monkeypatch):
    server.publish("/ada/genes", quod)

    def opened_with(**kwargs):
        server.requests.clear()
        quod_bio.open("ada/genes", base_url=server.url, **kwargs)
        return auth(server)

    assert opened_with() == [None]
    save_login(tmp_path, access_token="saved")
    assert opened_with() == ["Bearer saved"]
    monkeypatch.setenv("QUOD_TOKEN", "from-env")
    assert opened_with() == ["Bearer from-env"]
    assert opened_with(token="explicit") == ["Bearer explicit"]


def test_the_saved_login_is_found_as_the_cli_finds_it(tmp_path, monkeypatch):
    from quod_bio._auth import credentials_path

    assert credentials_path() == tmp_path / "config" / "credentials.json"
    monkeypatch.delenv("QUOD_CONFIG_DIR")
    for name in ("HOME", "USERPROFILE"):
        monkeypatch.setenv(name, str(tmp_path / "home"))
    assert credentials_path() == tmp_path / "home" / ".quod" / "credentials.json"


def test_private_quod(server, quod, tmp_path):
    server.publish("/ada/private", quod)
    server.token = "s3cret"
    with pytest.raises(quod_bio.QuodError, match="quod-bio login") as info:
        quod_bio.open("ada/private", base_url=server.url)
    assert info.value.status == 401
    q = quod_bio.open("ada/private", base_url=server.url, token="s3cret")
    q.fetch("genes")
    assert set(auth(server)[1:]) == {"Bearer s3cret"}
    assert "s3cret" not in repr(q)


def test_expired_and_damaged_logins_are_not_sent(server, quod, tmp_path):
    server.publish("/ada/genes", quod)
    save_login(tmp_path, access_token="old", expires_at=time.time() - 10)
    quod_bio.open("ada/genes", base_url=server.url)
    assert auth(server) == [None]
    with pytest.raises(quod_bio.QuodError, match="expired"):
        quod_bio.open("ada/none", base_url=server.url)
    (tmp_path / "config" / "credentials.json").write_text("{", encoding="utf-8")
    with pytest.warns(UserWarning, match="damaged"):
        quod_bio.open("ada/genes", base_url=server.url)


def test_saved_tokens_stay_on_the_quod_host(server, quod, tmp_path, monkeypatch):
    server.publish("/q", quod)
    monkeypatch.setenv("QUOD_TOKEN", "from-env")
    save_login(tmp_path, access_token="saved")
    # A static host that is not base_url: nothing saved is sent to it.
    quod_bio.open(f"{server.url}/q")
    assert auth(server) == [None]


def test_no_token_for_third_party_files_or_redirects(server, third_party, tmp_path):
    content = b"reads" * 100
    third_party.files["/reads.bin"] = content
    third_party.files["/moved.bin"] = content
    server.files["/hop.bin"] = (302, {"Location": f"{third_party.other_url}/moved.bin"}, b"")
    folder = make_quod(
        tmp_path / "private",
        full_data=[
            entry("reads.bin", f"{third_party.other_url}/reads.bin", content),
            entry("hop.bin", f"{server.url}/hop.bin", content),
        ],
    )
    server.publish("/q", folder)
    q = quod_bio.open(f"{server.url}/q", token="s3cret")
    assert q.fetch("reads.bin").read_bytes() == content
    assert q.fetch("hop.bin").read_bytes() == content
    assert auth(third_party) == [None, None]
    assert server.requests[-1][1]["authorization"] == "Bearer s3cret"  # the redirecting request, on the Quod host
    assert all(h["accept-encoding"] == "identity" for _, h in third_party.requests)


def test_a_token_is_never_sent_over_plain_http(web, quod):
    web.publish("http://data.example.org/q", quod)
    with pytest.raises(ValueError, match="https"):
        quod_bio.open("http://data.example.org/q", token="s3cret")
    quod_bio.open("http://data.example.org/q")
    assert all("Authorization" not in headers for _, headers in web.requests)


def test_the_default_host_receives_the_saved_login(web, quod, tmp_path):
    web.publish("https://quod.bio/ada/genes", quod)
    save_login(tmp_path, access_token="saved")
    quod_bio.open("ada/genes")
    quod_bio.open("https://quod.bio/ada/genes")
    assert [h.get("Authorization") for _, h in web.requests] == ["Bearer saved", "Bearer saved"]


def test_https_is_never_downgraded(web, quod):
    web.publish("http://quod.bio/ada/genes", quod)
    web.files["https://quod.bio/ada/genes/ro-crate-metadata.json"] = (
        301,
        {"Location": "http://quod.bio/ada/genes/ro-crate-metadata.json"},
        b"",
    )
    with pytest.raises(quod_bio.QuodError, match="not https"):
        quod_bio.open("ada/genes")
    assert len(web.requests) == 1


def test_redirect_loops_stop(web):
    address = "https://quod.bio/ada/loop/ro-crate-metadata.json"
    web.files[address] = (302, {"Location": address}, b"")
    with pytest.raises(quod_bio.QuodError, match="too many redirects"):
        quod_bio.open("ada/loop")


def test_remote_tables_of_the_conformance_suite(server):
    pytest.importorskip("pandas")
    pytest.importorskip("pyarrow")
    server.publish("/mixed", CONFORMANCE / "valid" / "mixed")
    q = quod_bio.open(f"{server.url}/mixed")
    assert q.tables["genes"].to_pandas(columns=["score"]).columns.tolist() == ["score"]
    assert len(q.tables["sites"].to_pandas()) == 3


def test_a_remote_quod_cannot_be_changed(server, quod):
    server.publish("/q", quod)
    with pytest.raises(quod_bio.QuodError, match="local folder"):
        quod_bio.open(f"{server.url}/q").add_table("more", [{"a": 1}])


def test_paths_from_metadata_cannot_escape(server, quod):
    metadata = json.loads((quod / "ro-crate-metadata.json").read_text(encoding="utf-8"))
    metadata["@graph"].append({"@id": "data/../../secret", "@type": "File", "quod:fileKey": "bad"})
    (quod / "ro-crate-metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
    with pytest.raises(quod_bio.QuodError, match="not a path in data"):
        quod_bio.open(quod).fetch("bad")
    server.publish("/q", quod)
    with pytest.raises(quod_bio.QuodError, match="not a path in data"):
        quod_bio.open(f"{server.url}/q").fetch("bad")
