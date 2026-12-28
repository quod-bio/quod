"""`init`, `add_table` and `add_external_table`, each result checked by the Node validator."""

from __future__ import annotations

import json
import warnings
from datetime import date, datetime, timedelta, timezone

import pytest

import quod_bio
from conftest import sha256

ROWS = [
    {"sample": "s1", "n": 1, "x": 1.5, "ok": True, "day": date(2024, 2, 29), "at": datetime(2024, 1, 1, 12, 30)},
    {"sample": "s2", "n": None, "x": None, "ok": False, "day": None, "at": None},
    {"sample": 's3, "quoted"\nline', "n": -3, "x": 2.0, "ok": None, "day": date(1969, 12, 31), "at": datetime(1969, 12, 31, 23, 59, 59, 500000)},
]
TYPES = {"sample": "string", "n": "integer", "x": "number", "ok": "boolean", "day": "date", "at": "datetime"}


@pytest.fixture
def q(tmp_path):
    return quod_bio.init(tmp_path / "my-quod", title="Dose response", authors=["Ada Lovelace"])


def folder(q):
    from pathlib import Path

    return Path(q.source)


def metadata(q) -> dict:
    return {e["@id"]: e for e in q.metadata["@graph"]}


def types_of(table) -> dict:
    return {f["name"]: f["type"] for f in table.schema["fields"]}


def test_init(q, check):
    check(folder(q))
    assert q.title == "Dose response" and q.authors == ["Ada Lovelace"] and q.tables == {}
    assert (folder(q) / "data").is_dir()
    root = metadata(q)["./"]
    assert root["quod:slug"] == "my-quod"
    assert b"\r\n" not in (folder(q) / "ro-crate-metadata.json").read_bytes()


def test_init_options(tmp_path, check):
    q = quod_bio.init(
        tmp_path / "Étude n°1",
        license="https://creativecommons.org/publicdomain/zero/1.0/",
        authors=[{"name": "Ada", "orcid": "0000-0002-1825-0097"}, "Grace"],
        doi="doi:10.5281/zenodo.123",
        description="Costs $5 and $10 <b>",
    )
    check(folder(q))
    assert q.doi == "10.5281/zenodo.123" and q.authors == ["Ada", "Grace"]
    assert q.license.endswith("zero/1.0/")


def test_init_refuses(tmp_path, q):
    with pytest.raises(FileExistsError):
        quod_bio.init(folder(q))
    for kwargs in ({"license": "MIT"}, {"slug": "Bad Slug"}, {"doi": "nope"}, {"title": " "}, {"authors": []}):
        with pytest.raises(ValueError):
            quod_bio.init(tmp_path / "other", **kwargs)
    assert not (tmp_path / "other").exists()
    assert quod_bio.init(folder(q), force=True, title="Again").title == "Again"


def test_add_rows_without_extras(q, check):
    table = q.add_table(
        "measurements", ROWS, descriptions={"sample": "Sample."}, units={"x": "nM"}, primary_key="sample"
    )
    check(folder(q))
    assert types_of(table) == TYPES
    assert table.units == {"x": "nM"} and table.primary_key == ["sample"] and table.row_count == 3
    entity = metadata(q)["data/measurements.csv"]
    content = (folder(q) / "data" / "measurements.csv").read_bytes()
    assert entity["sha256"] == sha256(content) and b"\r" not in content
    assert entity["quod:sources"][0]["path"] == "measurements.csv"


def test_add_columns_dict(q, check):
    table = q.add_table("t", {"a": [1, 2.5], "b": ["", "NA"], "c": [None, None]})
    check(folder(q))
    assert types_of(table) == {"a": "number", "b": "string", "c": "string"}
    assert table.schema["missingValues"] == ["N/A"]  # "" and "NA" are values here
    pytest.importorskip("pandas")
    frame = table.to_pandas()
    assert frame["b"].tolist() == ["", "NA"] and frame["c"].isna().all()


def test_add_empty_and_single_column(q, check):
    q.add_table("one", {"a": [None, 1]})
    q.add_table("empty", {"a": []})
    check(folder(q))
    assert q.tables["one"].row_count == 2 and q.tables["empty"].row_count == 0


def test_round_trip_datetimes_with_offsets(q, check):
    pytest.importorskip("pyarrow")
    zone = timezone(timedelta(hours=2))
    table = q.add_table("t", {"at": [datetime(2024, 1, 1, 2, tzinfo=zone)]})
    check(folder(q))
    assert table.to_arrow()["at"].to_pylist() == [datetime(2024, 1, 1, tzinfo=timezone.utc)]


def frames(library):
    plain = [{k: v for k, v in row.items()} for row in ROWS]
    if library == "pandas":
        pd = pytest.importorskip("pandas")
        frame = pd.DataFrame(plain)
        frame["n"] = frame["n"].astype("Int64")
        frame["sample"] = frame["sample"].astype("category")
        return frame
    if library == "polars":
        pl = pytest.importorskip("polars")
        return pl.DataFrame(plain).with_columns(pl.col("sample").cast(pl.Categorical))
    if library == "pyarrow":
        pa = pytest.importorskip("pyarrow")
        return pa.table({k: [row[k] for row in ROWS] for k in ROWS[0]})
    return plain


@pytest.mark.parametrize("format", ["csv", "parquet"])
@pytest.mark.parametrize("library", ["stdlib", "pandas", "polars", "pyarrow"])
def test_add_from_each_library(q, check, library, format):
    if format == "parquet":
        pytest.importorskip("pyarrow")
    data = frames(library)
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        table = q.add_table("t", data, format=format, primary_key="sample")
    check(folder(q))
    assert table.format == format and types_of(table) == TYPES
    pytest.importorskip("pyarrow")
    rows = table.to_arrow().to_pylist()
    assert [r["sample"] for r in rows] == [r["sample"] for r in ROWS]
    assert [r["n"] for r in rows] == [1, None, -3]
    assert [r["x"] for r in rows] == [1.5, None, 2.0]
    assert [r["ok"] for r in rows] == [True, False, None]
    assert [r["day"] for r in rows] == [r["day"] for r in ROWS]
    assert [r["at"] for r in rows] == [r["at"] for r in ROWS]


@pytest.mark.parametrize("compression", ["snappy", "zstd", "gzip", "none"])
def test_compression(q, check, compression):
    pq = pytest.importorskip("pyarrow.parquet")
    q.add_table("t", ROWS, format="parquet", compression=compression)
    check(folder(q))
    used = pq.ParquetFile(folder(q) / "data" / "t.parquet").metadata.row_group(0).column(0).compression
    assert used == ("UNCOMPRESSED" if compression == "none" else compression.upper())
    with pytest.raises(ValueError, match="compression"):
        q.add_table("u", ROWS, format="parquet", compression="brotli")


def test_add_csv_file(q, tmp_path, check):
    source = tmp_path / "raw data.csv"
    source.write_bytes("\ufeffid,value,day,at,flag,code\r\n1,NA,2024-01-02,2024-01-02T00:00:00Z,true,007\r\n2,3.5,,,false,8\r\n".encode())
    table = q.add_table("raw", source, primary_key="id")
    check(folder(q))
    assert types_of(table) == {
        "id": "integer", "value": "number", "day": "date", "at": "datetime", "flag": "boolean", "code": "string"
    }
    assert table.schema["missingValues"] == ["", "NA"]
    content = (folder(q) / "data" / "raw.csv").read_bytes()
    assert content.startswith(b"id,value") and b"\r" not in content
    assert metadata(q)["data/raw.csv"]["quod:sources"][0]["path"] == "raw data.csv"
    pytest.importorskip("pyarrow")
    q.add_table("raw_parquet", source, format="parquet")
    check(folder(q))
    assert q.tables["raw_parquet"].to_arrow()["code"].to_pylist() == ["007", "8"]


def test_add_parquet_file(q, tmp_path, check):
    pa = pytest.importorskip("pyarrow")
    pq = pytest.importorskip("pyarrow.parquet")
    source = tmp_path / "in.parquet"
    pq.write_table(
        pa.table({"a": pa.array([1, 2], pa.uint8()), "b": pa.array(["x", "y"]).dictionary_encode(),
                  "t": pa.array([0, 1], pa.timestamp("s", "America/New_York"))}),
        source,
        compression="brotli",
    )
    table = q.add_table("t", source)
    check(folder(q))
    assert table.format == "parquet" and types_of(table) == {"a": "integer", "b": "string", "t": "datetime"}
    q.add_table("as_csv", source, format="csv")
    check(folder(q))
    assert q.tables["as_csv"].format == "csv"


def test_overwrite(q, check):
    q.add_table("t", [{"a": 1}], sources="https://doi.org/10.5281/zenodo.1")
    with pytest.raises(quod_bio.QuodError, match="overwrite=True"):
        q.add_table("t", [{"a": 2}])
    q.add_table("t", [{"a": 2}], overwrite=True)
    check(folder(q))
    assert metadata(q)["data/t.csv"]["quod:sources"][0]["url"] == "https://doi.org/10.5281/zenodo.1"
    ids = [e["@id"] for e in q.metadata["@graph"]]
    parts = [p["@id"] for p in metadata(q)["./"]["hasPart"]]
    assert len(ids) == len(set(ids)) and len(parts) == len(set(parts))


def test_overwrite_changes_format(q, check):
    pytest.importorskip("pyarrow")
    q.add_table("t", [{"a": 1}])
    with pytest.raises(quod_bio.QuodError, match="already exists"):
        q.add_table("t", [{"a": 1}], format="parquet")
    q.add_table("t", folder(q) / "data" / "t.csv", format="parquet", overwrite=True)
    check(folder(q))
    assert not (folder(q) / "data" / "t.csv").exists() and "data/t.csv" not in metadata(q)


def test_an_undeclared_file_is_not_overwritten(q):
    (folder(q) / "data" / "t.csv").write_text("precious\n", encoding="utf-8")
    with pytest.raises(quod_bio.QuodError, match="already exists"):
        q.add_table("t", [{"a": 1}])
    assert (folder(q) / "data" / "t.csv").read_text(encoding="utf-8") == "precious\n"


@pytest.mark.parametrize(
    "data, message",
    [
        ({"a": [[1], [2]]}, "nested"),
        ({"a": [{"b": 1}]}, "nested"),
        ({"a": [1.0, float("nan")]}, "finite"),
        ({"a": [float("inf")]}, "finite"),
        ({"a": [1, "x"]}, "mixes"),
        ({"a": [2**53]}, "2\\^53"),
        ({"a": [1], "b": [1, 2]}, "different lengths"),
        ({}, "no columns"),
    ],
)
def test_bad_data_writes_nothing(q, data, message):
    before = sorted(p.name for p in folder(q).rglob("*"))
    with pytest.raises(quod_bio.QuodError, match=message):
        q.add_table("t", data)
    assert sorted(p.name for p in folder(q).rglob("*")) == before


@pytest.mark.parametrize(
    "kind", ["list", "struct", "map", "fixed_size_list"]
)
def test_nested_arrow_types(q, kind):
    pa = pytest.importorskip("pyarrow")
    types = {
        "list": pa.list_(pa.int64()),
        "struct": pa.struct([("x", pa.int64())]),
        "map": pa.map_(pa.string(), pa.int64()),
        "fixed_size_list": pa.list_(pa.int64(), 2),
    }
    table = pa.table({"a": pa.array([None], types[kind])})
    for format in ("csv", "parquet"):
        with pytest.raises(quod_bio.QuodError, match="nested"):
            q.add_table("t", table, format=format)


@pytest.mark.parametrize("library", ["pandas", "polars", "pyarrow"])
@pytest.mark.parametrize("format", ["csv", "parquet"])
def test_infinity_in_a_frame(q, library, format):
    module = pytest.importorskip(library)
    pytest.importorskip("pyarrow")
    data = {"a": [1.0, float("inf")]}
    frame = module.table(data) if library == "pyarrow" else module.DataFrame(data)
    with pytest.raises(quod_bio.QuodError, match="finite|infinity"):
        q.add_table("t", frame, format=format)


def test_pandas_nan_is_missing_and_index_warns(q, check):
    pd = pytest.importorskip("pandas")
    frame = pd.DataFrame({"a": [1.0, float("nan")]}, index=pd.Index(["x", "y"], name="gene"))
    with pytest.warns(UserWarning, match="reset_index"):
        q.add_table("t", frame)
    check(folder(q))
    assert (folder(q) / "data" / "t.csv").read_text(encoding="utf-8") == 'a\n1.0\n\n'


def test_bad_arguments(q, tmp_path):
    for name in ("Bad", "a__b", "_a", "a-b", "a\n", ""):
        with pytest.raises(ValueError, match="snake_case"):
            q.add_table(name, [{"a": 1}])
    with pytest.raises(ValueError, match="unknown column"):
        q.add_table("t", [{"a": 1}], units={"b": "m"})
    with pytest.raises(ValueError, match="primary_key"):
        q.add_table("t", [{"a": 1}], primary_key="b")
    with pytest.raises(quod_bio.QuodError, match="duplicate primary key"):
        q.add_table("t", [{"a": 1}, {"a": 1}], primary_key="a")
    with pytest.raises(quod_bio.QuodError, match="missing value"):
        q.add_table("t", [{"a": None}], primary_key="a")
    with pytest.raises(ValueError, match="url"):
        q.add_table("t", [{"a": 1}], sources="not a url")
    with pytest.raises(ValueError, match="format"):
        q.add_table("t", [{"a": 1}], format="tsv")
    with pytest.raises(ValueError, match="only .csv"):
        q.add_table("t", tmp_path / "x.xlsx")
    assert q.tables == {}


def test_a_graph_keeps_its_columns(q):
    q.add_table("t", [{"a": 1, "b": 2}])
    data = q.metadata
    data["@graph"].append(
        {"@id": "graphs/g.js", "quod:inputs": {"tables": ["t"], "files": [], "tableColumns": {"t": ["b"]}}}
    )
    (folder(q) / "ro-crate-metadata.json").write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(quod_bio.QuodError, match="graphs/g.js reads column b"):
        q.add_table("t", [{"a": 1}], overwrite=True)


def test_an_unrelated_json_file_survives_overwrite(q):
    (folder(q) / "data" / "t.json").write_text("{}", encoding="utf-8")
    with pytest.raises(quod_bio.QuodError, match="data/t.json already exists"):
        q.add_table("t", [{"a": 1}], overwrite=True)
    assert (folder(q) / "data" / "t.json").exists()


@pytest.mark.parametrize("format", ["csv", "parquet"])
def test_mixed_object_columns_in_pandas(q, format):
    pd = pytest.importorskip("pandas")
    pytest.importorskip("pyarrow")
    zoned = [datetime(2024, 1, 1, tzinfo=timezone.utc), True]
    with pytest.raises(quod_bio.QuodError, match="mixes"):
        q.add_table("t", pd.DataFrame({"a": pd.Series(zoned, dtype=object)}), format=format)
    with pytest.raises(quod_bio.QuodError, match="mixes"):
        q.add_table("t", pd.DataFrame({"a": pd.Series([True, 2], dtype=object)}), format=format)


def test_datetimes_parquet_cannot_hold_unambiguously(q):
    pytest.importorskip("pyarrow")
    mixed = {"at": [datetime(2024, 1, 1), datetime(2024, 1, 1, tzinfo=timezone.utc)]}
    with pytest.raises(quod_bio.QuodError, match="with and without a time zone"):
        q.add_table("t", mixed, format="parquet")


def test_years_outside_the_standard(q):
    pa = pytest.importorskip("pyarrow")
    far = pa.table({"at": pa.array([10**15], pa.timestamp("ms"))})
    for format in ("csv", "parquet"):
        with pytest.raises(quod_bio.QuodError, match="9999"):
            q.add_table("t", far, format=format)


def test_external_field_types_are_checked(q, tmp_path):
    source = tmp_path / "t.csv"
    source.write_bytes(b"a\n1\n")
    with pytest.raises(ValueError, match="needs a name and a type"):
        q.add_external_table(
            "t", url="https://h.example/t.csv", license="l", from_path=source, fields=[{"name": "a", "type": "float"}]
        )


# ---------- External tables ----------


def test_external_from_csv(q, tmp_path, check):
    source = tmp_path / "sites.csv"
    source.write_bytes(b"site,depth\r\nchr1,3\r\nchr2,NA\r\n")
    table = q.add_external_table(
        "all_sites",
        url="https://zenodo.org/records/1/files/sites.csv",
        license="CC BY 4.0",
        from_path=source,
        descriptions={"site": "Site."},
        units={"depth": "reads"},
        primary_key="site",
    )
    check(folder(q))
    entry = q.full_data[0]
    assert entry["sha256"] == sha256(source.read_bytes()) and entry["contentSize"] == source.stat().st_size
    assert (entry["rowCount"], entry["encodingFormat"], entry["name"]) == (2, "text/csv", "sites.csv")
    assert (table.location, table.row_count, types_of(table)["depth"]) == ("external", 2, "integer")
    assert table.schema["missingValues"] == ["", "NA"]
    parts = [p["@id"] for p in metadata(q)["./"]["hasPart"]]
    assert "data/all_sites.schema.json" in parts and "data/all_sites.schema.json" in metadata(q)


def test_external_from_parquet(q, tmp_path, check):
    pa = pytest.importorskip("pyarrow")
    pq = pytest.importorskip("pyarrow.parquet")
    source = tmp_path / "reads.parquet"
    pq.write_table(pa.table({"read": ["a", "b"], "q": [1, 2]}), source, compression="zstd")
    table = q.add_external_table(
        "all_reads", url="https://data.example.org/reads.parquet", license="CC0", from_path=source, primary_key="read"
    )
    check(folder(q))
    assert table.row_count == 2 and table.format == "parquet" and types_of(table) == {"read": "string", "q": "integer"}
    pq.write_table(pa.table({"a": pa.array([[1]])}), source)
    with pytest.raises(quod_bio.QuodError, match="nested"):
        q.add_external_table("bad", url="https://h.example/x.parquet", license="CC0", from_path=source)
    pq.write_table(pa.table({"a": [1]}), source, compression="brotli")
    with pytest.raises(quod_bio.QuodError, match="BROTLI"):
        q.add_external_table("bad", url="https://h.example/x.parquet", license="CC0", from_path=source)


def test_external_without_a_copy_then_overwrite(q, check):
    fields = [{"name": "site", "type": "string", "description": "Site."}]
    q.add_external_table(
        "s", url="https://data.example.org/s.parquet", license="CC BY 4.0", sha256="a" * 64, content_size=5, fields=fields
    )
    check(folder(q))
    with pytest.raises(quod_bio.QuodError, match="overwrite=True"):
        q.add_table("s", [{"site": "a"}])
    # The schema already there is reused when only the file changed.
    q.add_external_table(
        "s", url="https://data.example.org/s2.parquet", license="CC BY 4.0", sha256="b" * 64, content_size=6, overwrite=True
    )
    check(folder(q))
    assert [e["sha256"] for e in q.full_data] == ["b" * 64] and q.tables["s"].columns == ["site"]
    q.add_table("s", [{"site": "a"}], overwrite=True)
    check(folder(q))
    assert q.full_data == [] and q.tables["s"].location == "local"


def test_local_table_moves_outside(q, tmp_path, check):
    q.add_table("t", [{"a": 1}])
    inside = folder(q) / "data" / "t.csv"
    args = {"url": "https://data.example.org/t.csv", "license": "CC BY 4.0", "overwrite": True}
    with pytest.raises(quod_bio.QuodError, match="outside data/"):
        q.add_external_table("t", from_path=inside, **args)
    assert inside.exists()
    outside = tmp_path / "t.csv"
    outside.write_bytes(inside.read_bytes())
    q.add_external_table("t", from_path=outside, **args)
    check(folder(q))
    assert not inside.exists()


@pytest.mark.parametrize(
    "change, message",
    [
        ({"url": "http://data.example.org/t.csv"}, "https"),
        ({"license": ""}, "license"),
        ({"sha256": "ABC"}, "sha256"),
        ({"encoding_format": "application/json"}, "encoding_format"),
        ({"content_size": None}, "from_path"),
        ({"fields": None}, "from_path or fields"),
        ({"url": "https://zenodo.org/api/content"}, "encoding_format"),
    ],
)
def test_external_arguments(q, change, message):
    arguments = {
        "url": "https://data.example.org/t.csv",
        "license": "CC BY 4.0",
        "sha256": "a" * 64,
        "content_size": 1,
        "fields": [{"name": "a", "type": "string", "description": "A."}],
        **change,
    }
    with pytest.raises(ValueError, match=message):
        q.add_external_table("t", **arguments)
    assert q.full_data == []


def test_external_stated_values_must_match_the_file(q, tmp_path):
    source = tmp_path / "t.csv"
    source.write_bytes(b"a\n1\n")
    for wrong in ({"sha256": "a" * 64}, {"content_size": 9}, {"row_count": 9}):
        with pytest.raises(ValueError):
            q.add_external_table("t", url="https://h.example/t.csv", license="l", from_path=source, **wrong)
