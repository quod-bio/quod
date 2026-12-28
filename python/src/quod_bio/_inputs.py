"""What `add_table` accepts, turned into typed columns; and CSV type inference and writing."""

from __future__ import annotations

import math
import numbers
import re
import sys
import warnings
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Iterable

from . import _arrow
from ._errors import QuodError, require
from ._values import (
    EPOCH_DAY,
    MAX_SAFE_INTEGER,
    Column,
    cast,
    format_date,
    format_datetime,
    parse_date,
    parse_datetime,
    records,
)

# As `quod-bio init --from-dir` infers them (cli/src/core/infer.ts), plus dates and datetimes.
MISSING = ("", "NA", "NaN", "null", "N/A")
_BOOLEANS = {"true", "True", "TRUE", "false", "False", "FALSE"}
_INTEGER = re.compile(r"[+-]?(0|[1-9]\d*)", re.ASCII)
_NUMBER = re.compile(r"[+-]?((0|[1-9]\d*)(\.\d*)?|\.\d+)([eE][+-]?\d+)?", re.ASCII)
_NON_FINITE = re.compile(r"[+-]?(inf(inity)?|nan)", re.IGNORECASE)


# ---------- CSV text ----------


class _Candidate:
    def __init__(self) -> None:
        self.values = 0
        self.kinds = {"boolean", "integer", "number", "date", "datetime"}
        self.non_finite: str | None = None
        self.numbers = 0
        self.non_finites = 0

    def see(self, text: str) -> None:
        self.values += 1
        if _NON_FINITE.fullmatch(text):
            self.non_finite = self.non_finite or text
            self.non_finites += 1
            return
        integer = bool(_INTEGER.fullmatch(text)) and abs(int(text)) <= MAX_SAFE_INTEGER
        # An integer too large to hold exactly stays text rather than losing digits as a number.
        number = bool(_NUMBER.fullmatch(text)) and math.isfinite(float(text)) and (integer or not _INTEGER.fullmatch(text))
        self.numbers += number
        fits = {
            "boolean": text in _BOOLEANS,
            "integer": integer,
            "number": number,
            "date": "date" in self.kinds and parse_date(text) is not None,
            "datetime": "datetime" in self.kinds and parse_datetime(text) is not None,
        }
        self.kinds = {kind for kind in self.kinds if fits[kind]}

    def type(self, name: str) -> str:
        if self.non_finite and self.numbers and self.numbers + self.non_finites == self.values:
            raise QuodError(
                f'column "{name}": "{self.non_finite}" is not a finite number; leave the cell empty if it is missing'
            )
        if self.values == 0 or self.non_finite:
            return "string"
        return next((k for k in ("boolean", "integer", "number", "date", "datetime") if k in self.kinds), "string")


def csv_header(rows: Iterable[list[str]], label: str) -> list[str]:
    header = next(iter(rows))
    check_names(header, label)
    return header


def check_names(names: list, label: str) -> None:
    seen = set()
    for i, name in enumerate(names):
        if not isinstance(name, str) or not name:
            raise QuodError(f"{label}: column {i + 1} needs a name that is non-empty text, not {name!r}")
        if name in seen:
            raise QuodError(f'{label}: two columns are called "{name}"')
        seen.add(name)


def infer_csv(path: Path, label: str) -> tuple[list[str], list[str], list[str], int]:
    """`(names, types, missing-value tokens, row count)` of a CSV file, read once."""
    rows = records(path, label)
    names = csv_header(rows, label)
    candidates = [_Candidate() for _ in names]
    tokens: set[str] = set()
    count = 0
    for number, record in enumerate(rows, start=2):
        if len(record) != len(names):
            raise QuodError(f"{label}, row {number}: expected {len(names)} values, found {len(record)}")
        count += 1
        for candidate, text in zip(candidates, record):
            if text in MISSING:
                tokens.add(text)
            else:
                candidate.see(text)
    types = [candidate.type(name) for name, candidate in zip(names, candidates)]
    missing = ["", *(token for token in MISSING[1:] if token in tokens)]
    return names, types, missing, count


def csv_line(cells: Iterable[str]) -> str:
    quoted = ('"' + c.replace('"', '""') + '"' if any(ch in c for ch in ',"\r\n') else c for c in cells)
    return ",".join(quoted) + "\n"


def csv_text(columns: list[Column]) -> tuple[Iterable[str], list[str]]:
    """The lines of a CSV file for typed columns, and the schema's missingValues."""
    strings: set[str] = set()
    for column in columns:
        if column.type == "string":
            strings.update(v for v in column.values if v is not None)
    missing = ""
    if "" in strings:  # an empty string is a value here, so nulls need another spelling
        missing = next((t for t in ("NA", "N/A", "null", "\\N", "__missing__") if t not in strings), None)
        if missing is None:
            raise QuodError("cannot choose a missing-value marker that no text column already uses")

    def cell(value: Any, kind: str) -> str:
        if value is None:
            return missing
        if kind == "boolean":
            return "true" if value else "false"
        if kind == "number":
            return repr(float(value))
        if kind == "date":
            return format_date(value)
        if kind == "datetime":
            return format_datetime(*value)
        return str(value)

    def lines() -> Iterable[str]:
        yield csv_line(column.name for column in columns)
        for row in zip(*(column.values for column in columns)):
            try:
                yield csv_line([cell(value, column.type) for value, column in zip(row, columns)])
            except (ValueError, OverflowError):
                raise QuodError("a date or datetime is outside the years 0001 to 9999") from None

    return lines(), [missing]


def cast_csv(path: Path, label: str, fields: list[dict], missing: list[str]) -> list[Column]:
    """Every column of a CSV file cast to the given fields."""
    rows = records(path, label)
    header = next(rows)
    names = [field["name"] for field in fields]
    if header != names:
        raise QuodError(f"{label}: header is [{', '.join(header)}] but the fields are [{', '.join(names)}]")
    columns = [Column(field["name"], field["type"], []) for field in fields]
    for number, record in enumerate(rows, start=2):
        if len(record) != len(fields):
            raise QuodError(f"{label}, row {number}: expected {len(fields)} values, found {len(record)}")
        for field, column, text in zip(fields, columns, record):
            value = None
            if text not in missing:
                value = cast(text, field)
                if value is None:
                    raise QuodError(f'{label}, row {number}, column "{column.name}": "{text}" is not a valid {column.type}')
            column.values.append(value)
    return columns


# ---------- Python values ----------


def _datetime_value(value: datetime) -> tuple[int, bool]:
    offset = value.utcoffset()
    seconds = (value.toordinal() - EPOCH_DAY) * 86_400 + value.hour * 3600 + value.minute * 60 + value.second
    micros = value.microsecond
    if offset is not None:
        seconds -= offset.days * 86_400 + offset.seconds
        micros -= offset.microseconds
    return seconds * 1_000_000_000 + micros * 1000 + getattr(value, "nanosecond", 0), offset is not None


def _classify(value: Any, where: str) -> tuple[str | None, Any]:
    """`(Quod type, value)`; a type of None means missing."""
    if value is None or type(value).__name__ in ("NAType", "NaTType"):
        return None, None
    if isinstance(value, bool) or type(value).__name__ in ("bool_", "bool"):
        return "boolean", bool(value)
    if isinstance(value, str):
        return "string", str(value)
    if isinstance(value, datetime):
        return "datetime", _datetime_value(value)
    if isinstance(value, date):
        return "date", value.toordinal() - EPOCH_DAY
    if isinstance(value, numbers.Integral):
        if abs(int(value)) > MAX_SAFE_INTEGER:
            raise QuodError(f"{where}: {value} is beyond ±(2^53 − 1); write the column as a string")
        return "integer", int(value)
    if isinstance(value, (numbers.Real, Decimal)):
        if not math.isfinite(value):
            raise QuodError(f"{where}: {value} is not a finite number; use None for missing values")
        return "number", float(value)
    if isinstance(value, (list, tuple, dict, set)) or type(value).__name__ == "ndarray":
        raise QuodError(
            f"{where}: nested values ({type(value).__name__}) are not allowed; "
            "flatten into one value per cell or a separate table"
        )
    raise QuodError(f"{where}: values of type {type(value).__name__} are not supported; convert them to text or numbers")


def column_of(name: str, values: Iterable, hint: str = "string") -> Column:
    """One typed column from Python values. `hint` is the type of a column with no values."""
    kinds: set[str] = set()
    out = []
    for row, raw in enumerate(values, start=1):
        kind, value = _classify(raw, f'column "{name}", row {row}')
        if kind:
            kinds.add(kind)
        out.append(value)
    if kinds == {"integer", "number"}:
        kinds = {"number"}
        out = [None if v is None else float(v) for v in out]
    if len(kinds) > 1:
        raise QuodError(f'column "{name}" mixes {" and ".join(sorted(kinds))} values; give each column one type')
    return Column(name, kinds.pop() if kinds else hint, out)


def _from_rows(data: Any) -> list[Column]:
    """A dict of lists, or a list of dicts."""
    if isinstance(data, dict):
        check_names(list(data), "data")
        lengths = set()
        for name, values in data.items():
            if isinstance(values, (str, bytes, dict)) or not hasattr(values, "__len__"):
                raise TypeError(f"column {name!r} must be a list of values")
            lengths.add(len(values))
        if len(lengths) > 1:
            raise QuodError(f"columns have different lengths: {sorted(lengths)}")
        return [column_of(name, values) for name, values in data.items()]
    rows = list(data)
    if not all(isinstance(row, dict) for row in rows):
        raise TypeError("a list of rows must hold dicts")
    names = list(dict.fromkeys(name for row in rows for name in row))
    check_names(names, "data")
    return [column_of(name, [row.get(name) for row in rows]) for name in names]


def _from_pandas(frame: Any, pd: Any) -> list[Column]:
    check_names(list(frame.columns), "DataFrame")
    types = pd.api.types
    columns = []
    for name in frame.columns:
        series = frame[name]
        kind = series.dtype
        bad = types.is_timedelta64_dtype(kind) or types.is_complex_dtype(kind)
        if bad or isinstance(kind, (pd.PeriodDtype, pd.IntervalDtype)):
            raise QuodError(f'column "{name}": dtype {kind} is not supported; convert it to text or numbers')
        if types.is_bool_dtype(kind):
            hint = "boolean"
        elif types.is_integer_dtype(kind):
            hint = "integer"
        elif types.is_float_dtype(kind):
            hint = "number"
        elif types.is_datetime64_any_dtype(kind):
            hint = "datetime"
        else:
            hint = "string"
        values = [None if missing else v for v, missing in zip(series.astype(object).tolist(), series.isna().tolist())]
        column = column_of(name, values, hint)
        if hint == "number" and column.type == "integer":
            column.type, column.values = "number", [None if v is None else float(v) for v in column.values]
        columns.append(column)
    return columns


def _from_polars(frame: Any, pl: Any) -> list[Column]:
    check_names(frame.columns, "DataFrame")
    columns = []
    for series in frame.get_columns():
        name, kind = series.name, series.dtype
        base = kind.base_type()
        if base in (pl.List, pl.Array, pl.Struct):
            raise QuodError(
                f'column "{name}": nested columns ({kind}) are not allowed; '
                "flatten it into one value per cell or a separate table"
            )
        if base == pl.Date:
            columns.append(Column(name, "date", series.cast(pl.Int32).to_list()))
        elif base == pl.Datetime:
            scale = {"ms": 1_000_000, "us": 1_000, "ns": 1}[kind.time_unit]
            aware = kind.time_zone is not None
            values = [None if v is None else (v * scale, aware) for v in series.cast(pl.Int64).to_list()]
            columns.append(Column(name, "datetime", values))
        else:
            if kind.is_integer():
                hint = "integer"
            elif kind.is_float() or base == pl.Decimal:
                hint = "number"
            elif base == pl.Boolean:
                hint = "boolean"
            elif base in (pl.String, pl.Categorical, pl.Enum, pl.Null):
                hint = "string"
            else:
                raise QuodError(f'column "{name}": type {kind} is not supported; convert it to text or numbers')
            column = column_of(name, series.to_list(), hint)
            if hint == "number" and column.type == "integer":
                column.type, column.values = "number", [None if v is None else float(v) for v in column.values]
            columns.append(column)
    return columns


# ---------- Dispatch ----------


def _module_of(data: Any, name: str, cls: str) -> Any:
    """The already imported module, if `data` is one of its `cls` objects."""
    module = sys.modules.get(name)
    kind = getattr(module, cls, None)
    return module if kind is not None and isinstance(data, kind) else None


def _arrow_input(data: Any) -> Any:
    """A pyarrow Table or RecordBatch as a Table, else None."""
    pa = _module_of(data, "pyarrow", "Table")
    if pa:
        return data
    pa = _module_of(data, "pyarrow", "RecordBatch")
    return pa.Table.from_batches([data]) if pa else None


def _warn_index(frame: Any, pd: Any) -> None:
    index = frame.index
    if any(n is not None for n in index.names) or not (
        isinstance(index, pd.RangeIndex) or pd.api.types.is_integer_dtype(index.dtype)
    ):
        warnings.warn("the DataFrame index is not written; call reset_index() first to keep it", stacklevel=5)


def to_columns(data: Any) -> list[Column]:
    """Typed columns of in-memory data."""
    pd = _module_of(data, "pandas", "DataFrame")
    if pd:
        _warn_index(data, pd)
        return _from_pandas(data, pd)
    pl = _module_of(data, "polars", "DataFrame")
    if pl:
        return _from_polars(data, pl)
    table = _arrow_input(data)
    if table is not None:
        normalized, kinds = arrow_of(table)
        return _arrow.to_columns(normalized, kinds)
    if isinstance(data, (dict, list, tuple)):
        return _from_rows(data)
    raise TypeError(
        f"cannot make a table from {type(data).__name__}: pass a pandas, Polars or pyarrow table, "
        "a list of dicts, a dict of lists, or the path of a .csv or .parquet file"
    )


def arrow_of(data: Any, label: str = "data") -> tuple[Any, list[str]]:
    """Any in-memory data as an Arrow table in Quod types, checked, and those types."""
    _arrow.parquet_module()
    pa = require("pyarrow", "Parquet support")
    pd = _module_of(data, "pandas", "DataFrame")
    pl = _module_of(data, "polars", "DataFrame")
    table = _arrow_input(data)
    if pd:
        check_names(list(data.columns), "DataFrame")
        _warn_index(data, pd)
        for name in data.columns:  # pyarrow would quietly coerce some mixtures of objects
            series = data[name]
            if series.dtype == object:
                values = [None if missing else v for v, missing in zip(series.tolist(), series.isna().tolist())]
                check_mixed_zones([column_of(name, values)])
        try:
            table = pa.Table.from_pandas(data, preserve_index=False)
        except (pa.ArrowException, TypeError, ValueError, OverflowError) as error:
            raise QuodError(f"a column cannot be converted (does it mix types?): {error}") from error
    elif pl:
        nested = [n for n, t in data.schema.items() if t.base_type() in (pl.List, pl.Array, pl.Struct)]
        if nested:
            raise QuodError(f'column "{nested[0]}": nested columns are not allowed; flatten it first')
        table = data.to_arrow()
    elif table is None:
        columns = to_columns(data)
        check_mixed_zones(columns)
        table = _arrow.from_columns(columns)
    check_names(table.column_names, label)
    normalized, kinds = _arrow.normalize(table, label)
    _arrow.check_values(normalized, kinds, label)
    return normalized, kinds


def check_mixed_zones(columns: list[Column]) -> None:
    for column in columns:
        if column.type == "datetime" and len({v[1] for v in column.values if v is not None}) > 1:
            raise QuodError(
                f'column "{column.name}" mixes datetimes with and without a time zone, which Parquet cannot hold'
            )
