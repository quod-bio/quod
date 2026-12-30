"""Every valid Quod of spec/conformance opens, and each conversion gives the expected rows."""

from __future__ import annotations

import json
import shutil
import warnings

import pytest

import quod_bio
from conftest import CONFORMANCE
from quod_bio._errors import QuodError
from quod_bio._schema import check_metadata

CASES = [c for c in json.loads((CONFORMANCE / "cases.json").read_text(encoding="utf-8"))["cases"] if c["ok"]]
IDS = [c["path"].split("/")[1] for c in CASES]


def expected_rows(case: dict) -> dict:
    return json.loads((CONFORMANCE / "expected" / case["path"].split("/")[1] / "rows.json").read_text(encoding="utf-8"))


# The rules about which standard a crate follows are all in the JSON Schema, so this package checks them too.
VERSION_RULES = {"context", "descriptor-version", "descriptor-conforms", "root-conforms", "root-conforms-value", "profile-entity", "profile-type"}
ALL_CASES = json.loads((CONFORMANCE / "cases.json").read_text(encoding="utf-8"))["cases"]
VERSION_CASES = [c["path"] for c in ALL_CASES if not c["ok"] and {e["rule"] for e in c["errors"]} & VERSION_RULES]


@pytest.mark.parametrize("path", VERSION_CASES)
def test_the_wrong_standard_is_refused(path):
    metadata = json.loads((CONFORMANCE / path / "ro-crate-metadata.json").read_text(encoding="utf-8"))
    with pytest.raises(QuodError, match="would not be valid"):
        check_metadata(metadata)


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_valid_crates_pass_the_bundled_schema(case):
    check_metadata(json.loads((CONFORMANCE / case["path"] / "ro-crate-metadata.json").read_text(encoding="utf-8")))


def test_every_version_case_is_covered():
    assert len(VERSION_CASES) == 9


def test_every_valid_case_is_covered():
    assert sorted(IDS) == sorted(p.name for p in (CONFORMANCE / "valid").iterdir())
    assert len(IDS) == 9


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_open_describes_without_extras(case):
    q = quod_bio.open(CONFORMANCE / case["path"])
    assert q.title.startswith("Conformance: ")
    assert q.authors == ["Test Author"]
    assert q.license == "https://creativecommons.org/licenses/by/4.0/"
    assert q.version is None and q.doi is None
    local = {name: t for name, t in q.tables.items() if t.location == "local"}
    assert len(local) == case["summary"]["tables"]
    assert len(q.graphs) == case["summary"]["graphs"]
    assert len(q.files) == case["summary"]["files"]
    for name, table in q.tables.items():
        assert table.columns == [f["name"] for f in table.schema["fields"]]
        assert name in str(table.describe())
    csv_rows = [t.row_count for t in local.values() if t.format == "csv"]
    assert all(isinstance(count, int) for count in csv_rows)


def test_external_tables_are_described_from_the_package_alone():
    q = quod_bio.open(CONFORMANCE / "valid" / "external-tables")
    reads, sites = q.tables["all_reads"], q.tables["all_sites"]
    assert (reads.location, reads.format, reads.row_count) == ("external", "parquet", 48_000_000)
    assert (sites.location, sites.format, sites.row_count) == ("external", "csv", None)
    assert reads.units == {"quality": "Phred"} and reads.primary_key == ["read_id"]
    assert [e["name"] for e in q.full_data] == ["All all_reads", "All sites", "Raw reads (FASTQ)"]
    assert "Raw reads (FASTQ)" not in q.tables


def instant(text):
    """ISO 8601 as nanoseconds; a time without a zone counts as UTC."""
    pd = pytest.importorskip("pandas")
    return pd.Timestamp(text).value


def normal(rows: list[dict], kinds: dict) -> list[dict]:
    return [{k: instant(v) if kinds[k] == "datetime" and isinstance(v, str) else v for k, v in row.items()} for row in rows]


def from_arrow(table) -> list[dict]:
    import pyarrow as pa

    columns = {}
    for name, column in zip(table.column_names, table.columns):
        if pa.types.is_timestamp(column.type):
            scale = {"ms": 10**6, "us": 10**3, "ns": 1}[column.type.unit]
            columns[name] = [None if v is None else v * scale for v in column.cast(pa.int64()).to_pylist()]
        elif pa.types.is_date(column.type):
            columns[name] = [None if v is None else v.isoformat() for v in column.to_pylist()]
        else:
            columns[name] = column.to_pylist()
    return [dict(zip(columns, row)) for row in zip(*columns.values())]


def pandas_rows(frame, kinds) -> list[dict]:
    import pandas as pd

    columns = {}
    for name in frame.columns:
        series, kind = frame[name], kinds[name]
        values = []
        for v in series.astype(object).tolist():
            if pd.isna(v):
                values.append(None)
            elif kind == "datetime":
                values.append(v.value)
            elif kind == "date":
                values.append(v.date().isoformat())
            else:
                values.append(v)
        columns[name] = values
    return [dict(zip(columns, row)) for row in zip(*columns.values())]


def polars_rows(frame, kinds) -> list[dict]:
    import polars as pl

    columns = {}
    for series in frame.get_columns():
        kind = kinds[series.name]
        if kind == "datetime":
            scale = {"ms": 10**6, "us": 10**3, "ns": 1}[series.dtype.time_unit]
            columns[series.name] = [None if v is None else v * scale for v in series.cast(pl.Int64).to_list()]
        elif kind == "date":
            columns[series.name] = [None if v is None else v.isoformat() for v in series.to_list()]
        else:
            columns[series.name] = series.to_list()
    return [dict(zip(columns, row)) for row in zip(*columns.values())]


@pytest.mark.parametrize("library", ["pyarrow", "pandas", "polars"])
@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_rows_match_the_expected_rows(case, library):
    pytest.importorskip(library)
    pytest.importorskip("pandas")  # parses the expected datetimes
    q = quod_bio.open(CONFORMANCE / case["path"])
    if any(t.format == "parquet" and t.location == "local" for t in q.tables.values()):
        pytest.importorskip("pyarrow")
    for name, rows in expected_rows(case).items():
        table = q.tables[name]
        kinds = {f["name"]: f["type"] for f in table.schema["fields"]}
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)  # visits.csv mixes zoned and unzoned times
            if library == "pyarrow":
                found = from_arrow(table.to_arrow())
            elif library == "pandas":
                found = pandas_rows(table.to_pandas(), kinds)
            else:
                found = polars_rows(table.to_polars(), kinds)
        assert found == normal(rows, kinds), name


def test_dtypes_are_the_same_for_csv_and_parquet():
    pytest.importorskip("pandas")
    pytest.importorskip("pyarrow")
    q = quod_bio.open(CONFORMANCE / "valid" / "mixed")
    sites, genes = q.tables["sites"].to_pandas(), q.tables["genes"].to_pandas()
    assert str(sites.dtypes.iloc[1]) == str(genes.dtypes.iloc[1]) == "Int64"
    assert sites.dtypes.iloc[0] == genes.dtypes.iloc[0]


def test_mixed_time_zones_warn():
    pytest.importorskip("pandas")
    q = quod_bio.open(CONFORMANCE / "valid" / "dates")
    with pytest.warns(UserWarning, match="read as UTC"):
        frame = q.tables["visits"].to_pandas()
    assert str(frame["seen"].dtype).endswith("UTC]")


def test_a_layout_is_read_and_kept(tmp_path):
    source = CONFORMANCE / "valid" / "layout"
    layout = {"focus": "figures", "sections": ["abstract", "Results"], "figures": ["both"], "heroFigure": "scores"}
    folder = shutil.copytree(source, tmp_path / "layout")
    q = quod_bio.open(folder)
    q.add_table("extra", [{"id": 1}], primary_key="id")
    root = next(e for e in quod_bio.open(folder).metadata["@graph"] if e["@id"] == "./")
    assert root["quod:layout"] == layout


@pytest.mark.parametrize("layout", [{"focus": "preprint"}, {"figures": ["scores", "scores"]}, {"accentColor": "#ff0000"}])
def test_a_malformed_layout_is_refused_by_the_bundled_schema(tmp_path, layout):
    folder = shutil.copytree(CONFORMANCE / "valid" / "layout", tmp_path / "layout")
    file = folder / "ro-crate-metadata.json"
    metadata = json.loads(file.read_text(encoding="utf-8"))
    next(e for e in metadata["@graph"] if e["@id"] == "./")["quod:layout"] = layout
    file.write_text(json.dumps(metadata), encoding="utf-8")
    with pytest.raises(quod_bio.QuodError, match="quod:layout"):
        quod_bio.open(folder).add_table("extra", [{"id": 1}])
