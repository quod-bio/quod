"""One table of a Quod."""

from __future__ import annotations

import copy
from pathlib import Path
from typing import TYPE_CHECKING, Any

from . import _arrow, _frames
from ._errors import require
from ._schema import check_table_schema, key_list
from ._values import count_rows, read_csv

if TYPE_CHECKING:
    from ._quod import Quod


class TableDescription(dict):
    """The summary from `Table.describe()`: a dict that prints as an overview."""

    def __str__(self) -> str:
        rows = "row count unknown" if self["row_count"] is None else f"{self['row_count']:,} rows"
        lines = [f"{self['name']}  ({self['location']} {self['format']}, {rows})"]
        if self["primary_key"]:
            lines.append(f"primary key: {', '.join(self['primary_key'])}")
        table = [("column", "type", "unit", "description")]
        table += [(c["name"], c["type"], c["unit"] or "-", c["description"]) for c in self["columns"]]
        widths = [max(len(row[i]) for row in table) for i in range(3)]
        lines += ["  " + "  ".join(cell.ljust(width) for cell, width in zip(row, widths)) + f"  {row[3]}" for row in table]
        return "\n".join(lines)

    __repr__ = __str__


class Table:
    """A table: where it is, what its columns mean, and conversions to DataFrames.

    The table schema is the source of truth for types and units; DataFrames carry no extra metadata.
    """

    def __init__(self, quod: Quod, name: str, location: str, format: str, path: str | None, row_count: int | None = None):
        self._quod = quod
        self._name = name
        self._location = location
        self._format = format
        self._path = path  # in the package; None for an external table
        self._declared_rows = row_count
        self._schema: dict | None = None

    @property
    def name(self) -> str:
        return self._name

    @property
    def location(self) -> str:
        """`"local"` (in data/) or `"external"` (hosted elsewhere)."""
        return self._location

    @property
    def format(self) -> str:
        """`"csv"` or `"parquet"`."""
        return self._format

    def _fields(self) -> list[dict]:
        if self._schema is None:
            path = f"data/{self._name}.schema.json"
            self._schema = check_table_schema(self._quod._json(path), path)
        return self._schema["fields"]

    @property
    def schema(self) -> dict:
        """The parsed `data/<name>.schema.json`."""
        self._fields()
        return copy.deepcopy(self._schema)

    @property
    def columns(self) -> list[str]:
        return [field["name"] for field in self._fields()]

    @property
    def units(self) -> dict[str, str]:
        """`{column: unit}` for the columns that have one."""
        return {field["name"]: field["unit"] for field in self._fields() if field.get("unit")}

    @property
    def primary_key(self) -> list[str] | None:
        self._fields()
        return key_list(self._schema.get("primaryKey"))

    @property
    def row_count(self) -> int | None:
        """The number of rows, or None if it cannot be told without downloading the file."""
        if self._location == "external":
            return self._declared_rows
        path = self._quod._on_hand(self._path)
        if path is None:
            return None
        if self._format == "csv":
            return count_rows(path, self._path)
        try:
            with _arrow.open_parquet(path, self._path) as file:
                return file.metadata.num_rows
        except ImportError:
            return None

    def describe(self) -> TableDescription:
        """Columns with their types, units and descriptions; print it for an overview."""
        columns = [
            {"name": f["name"], "type": f["type"], "unit": f.get("unit") or None, "description": f["description"]}
            for f in self._fields()
        ]
        return TableDescription(
            name=self._name,
            location=self._location,
            format=self._format,
            row_count=self.row_count,
            primary_key=self.primary_key,
            columns=columns,
        )

    def __repr__(self) -> str:
        return f"Table({self._name!r}, location={self._location!r}, format={self._format!r})"

    def _file(self) -> Path:
        if self._location == "external":
            return self._quod.fetch(self._name)
        return self._quod._data_file(self._path)

    def _wanted(self, columns: list[str] | None) -> list[str]:
        names = self.columns
        if columns is None:
            return names
        if isinstance(columns, str):
            raise TypeError("columns must be a list of column names, not a string")
        wanted = list(columns)
        unknown = [c for c in wanted if c not in names]
        if unknown:
            raise KeyError(f"table {self._name!r} has no column {', '.join(map(repr, unknown))}; it has {', '.join(names)}")
        if len(set(wanted)) != len(wanted):
            raise ValueError("a column is asked for twice")
        return wanted

    @property
    def _label(self) -> str:
        return self._path or f"external table {self._name!r}"

    def _parquet(self, columns: list[str] | None) -> Any:
        wanted = self._wanted(columns)
        return _arrow.read_table(self._file(), self._schema, self._label, wanted)

    def _csv(self, columns: list[str] | None) -> list:
        wanted = self._wanted(columns)
        result = read_csv(self._file(), self._schema, self._label, wanted)
        _frames.warn_mixed_zones(result, self._label)
        return result

    def to_pandas(self, columns: list[str] | None = None) -> Any:
        """A `pandas.DataFrame`, typed by the table schema. Needs `quod-bio[pandas]`."""
        pd = require("pandas", "to_pandas()")
        if self._format == "parquet":
            _arrow.parquet_module()
            return _frames.pandas_from_arrow(self._parquet(columns), pd)
        return _frames.pandas_from_columns(self._csv(columns), pd)

    def to_polars(self, columns: list[str] | None = None) -> Any:
        """A `polars.DataFrame`, typed by the table schema. Needs `quod-bio[polars]`."""
        pl = require("polars", "to_polars()")
        if self._format == "parquet":
            _arrow.parquet_module()
            return pl.from_arrow(self._parquet(columns))
        return _frames.polars_from_columns(self._csv(columns), pl)

    def to_arrow(self, columns: list[str] | None = None) -> Any:
        """A `pyarrow.Table`, typed by the table schema. Needs `quod-bio[parquet]`."""
        require("pyarrow", "to_arrow()" if self._format == "csv" else "Parquet support")
        if self._format == "parquet":
            return self._parquet(columns)
        return _arrow.from_columns(self._csv(columns))
