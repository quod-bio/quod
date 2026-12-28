"""`q.fetch`, verification, the cache, and external tables."""

from __future__ import annotations

import io
import json

import pytest

import quod_bio
from conftest import entry, make_quod, sha256

HOST = "https://data.example.org"


def external(tmp_path, web, name: str, content: bytes, format: str, fields: list, rows: int | None = None):
    """A Quod whose only external table is served by the fake web."""
    folder = make_quod(tmp_path / "q")
    q = quod_bio.open(folder)
    q.add_external_table(
        name,
        url=f"{HOST}/{name}.{format}",
        license="CC BY 4.0",
        sha256=sha256(content),
        content_size=len(content),
        fields=fields,
        row_count=rows,
    )
    web.files[f"{HOST}/{name}.{format}"] = content
    return quod_bio.open(folder)


def field(name: str, type: str = "string") -> dict:
    return {"name": name, "type": type, "description": f"The {name}."}


@pytest.fixture
def archive(tmp_path, web):
    files = {"reads.zip": b"PK zip", "reads.tar.gz": b"\x1f\x8b gz", "cells.h5ad": b"HDF" * 1000}
    web.files.update({f"{HOST}/{name}": content for name, content in files.items()})
    web.files[f"{HOST}/records/1/files/big.h5ad/content"] = files["cells.h5ad"]
    folder = make_quod(
        tmp_path / "q",
        full_data=[entry(name, f"{HOST}/{name}", content) for name, content in files.items()]
        + [entry("All cells", f"{HOST}/records/1/files/big.h5ad/content", files["cells.h5ad"])],
    )
    return quod_bio.open(folder), files


@pytest.mark.parametrize("name", ["reads.zip", "reads.tar.gz", "cells.h5ad"])
def test_fetch_any_file(archive, name, tmp_path):
    q, files = archive
    path = q.fetch(name)
    assert path.read_bytes() == files[name]
    assert path.name == name
    assert path.parent == tmp_path / "cache" / "sha256" / sha256(files[name])


def test_file_name_from_a_url_that_ends_in_content(archive):
    q, _ = archive
    assert q.fetch("All cells").name == "big.h5ad"


def test_cache_reuse_and_refresh(archive, web):
    q, files = archive
    path = q.fetch("reads.zip")
    assert q.fetch("reads.zip") == path and len(web.requests) == 1
    assert q.fetch("reads.zip", refresh=True) == path and len(web.requests) == 2


def test_a_damaged_cache_entry_is_downloaded_again(archive, web):
    q, files = archive
    path = q.fetch("reads.zip")
    path.write_bytes(b"damaged")
    assert q.fetch("reads.zip").read_bytes() == files["reads.zip"]
    assert len(web.requests) == 2


@pytest.mark.parametrize("sent", [b"PK zap", b"PK zi", b"PK zip and more"])
def test_verification_failure_leaves_nothing_behind(archive, web, sent, tmp_path):
    q, _ = archive
    web.files[f"{HOST}/reads.zip"] = sent
    with pytest.raises(quod_bio.VerificationError, match="nothing was cached"):
        q.fetch("reads.zip")
    assert [p for p in (tmp_path / "cache").rglob("*") if p.is_file()] == []


def test_a_failed_refresh_keeps_the_good_copy(archive, web):
    q, files = archive
    path = q.fetch("reads.zip")
    web.files[f"{HOST}/reads.zip"] = b"changed"
    with pytest.raises(quod_bio.VerificationError):
        q.fetch("reads.zip", refresh=True)
    assert path.read_bytes() == files["reads.zip"]


def test_unverified_downloads_never_enter_the_verified_cache(archive, web, tmp_path):
    q, _ = archive
    web.files[f"{HOST}/reads.zip"] = b"other"
    path = q.fetch("reads.zip", verify=False)
    assert path.read_bytes() == b"other"
    assert tmp_path / "cache" / "url" in path.parents
    with pytest.raises(quod_bio.VerificationError):
        q.fetch("reads.zip")


def test_a_cut_off_download_fails_even_unverified(archive, web):
    q, _ = archive
    web.files[f"{HOST}/reads.zip"] = (200, {"Content-Length": "100"}, b"short")
    with pytest.raises(quod_bio.QuodError, match="cut off"):
        q.fetch("reads.zip", verify=False)


def test_downgrade_redirect_of_a_file_is_refused(archive, web):
    q, files = archive
    web.files[f"{HOST}/reads.zip"] = (302, {"Location": "http://data.example.org/plain"}, b"")
    web.files["http://data.example.org/plain"] = files["reads.zip"]
    with pytest.raises(quod_bio.QuodError, match="not https"):
        q.fetch("reads.zip")


def test_unknown_name_and_entries_without_checksums(tmp_path, web):
    folder = make_quod(tmp_path / "q", full_data=[{"name": "x", "url": f"{HOST}/x", "license": "CC BY 4.0"}])
    web.files[f"{HOST}/x"] = b"x"
    q = quod_bio.open(folder)
    with pytest.raises(KeyError, match="genes"):
        q.fetch("nothing")
    with pytest.raises(quod_bio.QuodError, match="verify=False"):
        q.fetch("x")
    assert q.fetch("x", verify=False).read_bytes() == b"x"


def test_a_checksum_cannot_name_a_path(tmp_path, web):
    bad = {"name": "x", "url": f"{HOST}/x", "license": "l", "contentSize": 1, "sha256": "../../escape"}
    q = quod_bio.open(make_quod(tmp_path / "q", full_data=[bad]))
    with pytest.raises(quod_bio.QuodError, match="sha256"):
        q.fetch("x")


def test_file_urls_are_refused(tmp_path):
    bad = entry("x", "file:///etc/hosts", b"")
    q = quod_bio.open(make_quod(tmp_path / "q", full_data=[bad]))
    with pytest.raises(quod_bio.QuodError, match="http"):
        q.fetch("x")


def test_local_files_are_checked(tmp_path):
    folder = make_quod(tmp_path / "q")
    q = quod_bio.open(folder)
    assert q.fetch("tree") == folder.resolve() / "data" / "tree.nwk"
    assert q.fetch("genes") == folder.resolve() / "data" / "genes.csv"
    (folder / "data" / "tree.nwk").write_bytes(b"changed")
    with pytest.raises(quod_bio.VerificationError):
        q.fetch("tree")
    assert q.fetch("tree", verify=False).read_bytes() == b"changed"


def test_cache_dir_argument(archive, tmp_path):
    q, _ = archive
    folder = q.source
    other = quod_bio.open(folder, cache_dir=tmp_path / "elsewhere")
    assert tmp_path / "elsewhere" in other.fetch("reads.zip").parents


def test_external_csv_table(tmp_path, web):
    pytest.importorskip("pandas")
    content = b"site,depth\nchr1,3\nchr2,NA\n"
    fields = [field("site"), field("depth", "integer")]
    q = external(tmp_path, web, "all_sites", content, "csv", fields)
    table = q.tables["all_sites"]
    assert table.row_count is None and table.columns == ["site", "depth"] and web.requests == []
    with pytest.raises(quod_bio.QuodError, match="not a valid integer"):
        table.to_pandas()
    assert table.to_pandas(columns=["site"])["site"].tolist() == ["chr1", "chr2"]
    assert q.fetch("all_sites").name == "all_sites.csv"
    assert len(web.requests) == 1


def test_external_parquet_table(tmp_path, web):
    pa = pytest.importorskip("pyarrow")
    pq = pytest.importorskip("pyarrow.parquet")
    buffer = io.BytesIO()
    pq.write_table(pa.table({"read": ["r1", "r2"], "quality": [30, None]}), buffer)
    fields = [field("read"), field("quality", "integer")]
    q = external(tmp_path, web, "all_reads", buffer.getvalue(), "parquet", fields, rows=2)
    table = q.tables["all_reads"]
    assert table.row_count == 2
    assert table.to_arrow(columns=["quality"]).to_pydict() == {"quality": [30, None]}
    pytest.importorskip("pandas")
    assert table.to_pandas()["read"].tolist() == ["r1", "r2"]


def test_external_table_that_changed_is_refused(tmp_path, web):
    pytest.importorskip("pyarrow")
    q = external(tmp_path, web, "all_sites", b"site\na\n", "csv", [field("site")])
    web.files[f"{HOST}/all_sites.csv"] = b"site\nb\n"
    with pytest.raises(quod_bio.VerificationError):
        q.tables["all_sites"].to_arrow()


def test_invalid_external_entries_are_left_out(tmp_path):
    bad = entry("x", "http://data.example.org/x.csv", b"", tableName="x", schema="data/x.schema.json", encodingFormat="text/csv")
    folder = make_quod(tmp_path / "q", full_data=[bad])
    with pytest.warns(UserWarning, match="not https"):
        assert list(quod_bio.open(folder).tables) == ["genes"]
    with pytest.raises(quod_bio.QuodError, match="https"):
        quod_bio.open(folder).fetch("x")


def test_metadata_is_a_copy(tmp_path):
    q = quod_bio.open(make_quod(tmp_path / "q"))
    q.metadata["@graph"].clear()
    q.tables.clear()
    assert q.metadata["@graph"] and q.tables
    assert json.dumps(q.full_data) == "[]"
