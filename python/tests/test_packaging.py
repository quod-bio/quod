"""Missing optional packages give a useful error; the bundled schemas match the standard."""

from __future__ import annotations

import subprocess
import sys

import pytest

import quod_bio
from conftest import CONFORMANCE, REPO


@pytest.fixture
def without(monkeypatch):
    """Makes packages behave as if they are not installed."""

    def hide(*names):
        for name in names:
            for loaded in [m for m in sys.modules if m.split(".")[0] == name]:
                monkeypatch.delitem(sys.modules, loaded)
            monkeypatch.setitem(sys.modules, name, None)

    return hide


@pytest.mark.parametrize(
    "package, method, hint",
    [
        ("pandas", "to_pandas", 'pip install "quod-bio[pandas]"'),
        ("polars", "to_polars", 'pip install "quod-bio[polars]"'),
        ("pyarrow", "to_arrow", 'pip install "quod-bio[parquet]"'),
    ],
)
def test_conversion_without_its_package(without, package, method, hint):
    without(package)
    table = quod_bio.open(CONFORMANCE / "valid" / "csv-only").tables["genes"]
    with pytest.raises(ImportError) as info:
        getattr(table, method)()
    assert hint in str(info.value)


@pytest.mark.parametrize("method", ["to_pandas", "to_polars", "to_arrow"])
def test_parquet_without_pyarrow(without, method):
    library = {"to_pandas": "pandas", "to_polars": "polars", "to_arrow": "pyarrow"}[method]
    if library != "pyarrow":
        pytest.importorskip(library)
    without("pyarrow")
    q = quod_bio.open(CONFORMANCE / "valid" / "parquet-only")
    table = q.tables["with_snappy"]
    assert table.columns and table.row_count is None
    with pytest.raises(ImportError, match=r'Parquet support requires pyarrow: pip install "quod-bio\[parquet\]"'):
        getattr(table, method)()


def test_parquet_authoring_without_pyarrow(without, tmp_path):
    without("pyarrow")
    q = quod_bio.init(tmp_path / "q")
    with pytest.raises(ImportError, match="quod-bio\\[parquet\\]"):
        q.add_table("t", [{"a": 1}], format="parquet")
    with pytest.raises(ImportError, match="quod-bio\\[parquet\\]"):
        q.add_table("t", CONFORMANCE / "valid" / "mixed" / "data" / "genes.parquet")
    assert q.add_table("t", [{"a": 1}]).row_count == 1


def test_csv_needs_only_the_core():
    """Importing, opening and authoring CSV must not import any optional package."""
    script = f"""
import sys, tempfile, pathlib, quod_bio
q = quod_bio.open({str(CONFORMANCE / "valid" / "mixed")!r})
q.tables["sites"].describe()
n = quod_bio.init(pathlib.Path(tempfile.mkdtemp()) / "q")
n.add_table("t", [{{"a": 1}}]).row_count
loaded = [m for m in ("pyarrow", "pandas", "polars", "numpy", "httpx", "requests") if m in sys.modules]
assert not loaded, loaded
"""
    subprocess.run([sys.executable, "-c", script], check=True)


def test_bundled_schemas_match_the_standard():
    package = REPO / "python" / "src" / "quod_bio" / "schemas"
    for copy, original in (("quod.schema.json", "quod-crate.schema.json"), ("table.schema.json", "quod-table.schema.json")):
        assert (package / copy).read_bytes() == (REPO / "spec" / "schema" / original).read_bytes(), copy


def test_public_names():
    assert quod_bio.__version__ == "0.1.0"
    assert "open" not in quod_bio.__all__ and callable(quod_bio.open)
