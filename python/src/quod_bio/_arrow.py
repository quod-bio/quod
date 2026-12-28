"""Parquet and Arrow, reduced to the six Quod field types. Needs pyarrow."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ._errors import QuodError, require
from ._values import MAX_SAFE_INTEGER, Column

CODECS = ("UNCOMPRESSED", "SNAPPY", "ZSTD", "GZIP")
"""The Parquet compressions a Quod table may use."""
_MAX_DECIMAL_DIGITS = 15
_PARQUET = "Parquet support"


def parquet_module() -> Any:
    return require("pyarrow.parquet", _PARQUET)


def open_parquet(path: Path, label: str) -> Any:
    pq = parquet_module()
    pa = require("pyarrow", _PARQUET)
    try:
        return pq.ParquetFile(path)
    except (pa.ArrowException, OSError) as error:
        raise QuodError(f"{label}: not a readable Parquet file: {error}") from error


def is_nested(pa: Any, kind: Any) -> bool:
    return pa.types.is_nested(kind) or "list" in str(kind).split("<", 1)[0]


def field_type(pa: Any, name: str, kind: Any, label: str) -> tuple[str, Any]:
    """The Quod type of an Arrow type, and the Arrow type a table column is cast to."""
    types = pa.types
    if types.is_dictionary(kind):
        kind = kind.value_type
    where = f'{label}, column "{name}"'
    if is_nested(pa, kind):
        raise QuodError(
            f"{where}: nested columns ({kind}) are not allowed; flatten it into one value per cell or a separate table"
        )
    if types.is_string(kind) or types.is_large_string(kind) or str(kind) == "string_view" or types.is_null(kind):
        return "string", pa.string()
    if types.is_boolean(kind):
        return "boolean", pa.bool_()
    if types.is_integer(kind):
        return "integer", pa.int64()
    if types.is_floating(kind):
        return "number", pa.float64()
    if types.is_decimal(kind):
        if kind.precision > _MAX_DECIMAL_DIGITS:
            raise QuodError(f"{where}: a decimal of more than {_MAX_DECIMAL_DIGITS} digits loses precision; cast it to string")
        return "number", pa.float64()
    if types.is_date(kind):
        return "date", pa.date32()
    if types.is_timestamp(kind):
        unit = "ms" if kind.unit == "s" else kind.unit
        return "datetime", pa.timestamp(unit, "UTC" if kind.tz else None)
    hint = "raw binary is not text; decode it to string" if "binary" in str(kind) else "cast it to a string or number"
    raise QuodError(f"{where}: type {kind} is not supported; {hint}")


def normalize(table: Any, label: str) -> tuple[Any, list[str]]:
    """The table with every column cast to the Arrow type of its Quod type, and those types."""
    pa = require("pyarrow", _PARQUET)
    arrays, kinds = [], []
    for name, column in zip(table.column_names, table.columns):
        kind, target = field_type(pa, name, column.type, label)
        try:
            if pa.types.is_dictionary(column.type):
                column = column.cast(column.type.value_type)
            if column.type != target:
                if str(column.type) == "halffloat":  # older pyarrow cannot cast it
                    column = pa.chunked_array([pa.array(column.to_pylist(), target)])
                else:
                    column = column.cast(target)
        except pa.ArrowException as error:
            raise QuodError(f'{label}, column "{name}": {error}') from error
        arrays.append(column)
        kinds.append(kind)
    return pa.table(arrays, names=table.column_names), kinds


def read_table(path: Path, schema: dict, label: str, columns: list[str]) -> Any:
    """The wanted columns of a Parquet table, in Quod types, checked against the table schema."""
    pa = require("pyarrow", _PARQUET)
    fields = {field["name"]: field["type"] for field in schema["fields"]}
    with open_parquet(path, label) as file:
        names = file.schema_arrow.names
        if names != list(fields):
            raise QuodError(f"{label}: columns are [{', '.join(names)}] but the schema fields are [{', '.join(fields)}]")
        try:
            data = file.read(columns=columns).select(columns)
        except (pa.ArrowException, OSError) as error:
            raise QuodError(f"{label}: cannot be read: {error}") from error
        data = decode_enums(file, data)
    normalized, kinds = normalize(data, label)
    types = {
        "string": pa.string(),
        "integer": pa.int64(),
        "number": pa.float64(),
        "boolean": pa.bool_(),
        "date": pa.date32(),
        "datetime": pa.timestamp("us"),
    }
    arrays = []
    for name, column, kind in zip(columns, normalized.columns, kinds):
        wanted = fields[name]
        if kind != wanted:
            if column.null_count == len(column):  # an all-null column may back any field
                column = pa.chunked_array([pa.nulls(len(column), types[wanted])], type=types[wanted])
            elif wanted == "number" and kind == "integer":
                column = column.cast(pa.float64())
            else:
                raise QuodError(f'{label}, column "{name}": holds {kind} values but the schema says {wanted}')
        arrays.append(column)
    return pa.table(arrays, names=columns)


def decode_enums(file: Any, table: Any) -> Any:
    """pyarrow reads a Parquet ENUM as binary; a Quod reads it as text."""
    pa = require("pyarrow", _PARQUET)
    schema = file.schema
    enums = set()
    for i in range(len(schema)):
        column = schema.column(i)
        if "ENUM" in (str(column.logical_type).upper(), str(column.converted_type).upper()):
            enums.add(column.path)
    for i, name in enumerate(table.column_names):
        kind = table.schema.field(i).type
        if name in enums and pa.types.is_binary(kind):
            table = table.set_column(i, name, table.column(i).cast(pa.string()))
    return table


def to_columns(table: Any, kinds: list[str]) -> list[Column]:
    """A normalized Arrow table as plain Python values."""
    pa = require("pyarrow", _PARQUET)
    result = []
    for name, column, kind in zip(table.column_names, table.columns, kinds):
        if kind == "date":
            values = column.cast(pa.int32()).to_pylist()
        elif kind == "datetime":
            scale = {"ms": 1_000_000, "us": 1_000, "ns": 1}[column.type.unit]
            aware = column.type.tz is not None
            values = [None if v is None else (v * scale, aware) for v in column.cast(pa.int64()).to_pylist()]
        else:
            values = column.to_pylist()
        result.append(Column(name, kind, values))
    return result


def check_values(table: Any, kinds: list[str], label: str) -> None:
    """Refuses NaN, infinity and integers that a double cannot hold exactly."""
    pa = require("pyarrow", _PARQUET)
    pc = require("pyarrow", _PARQUET).compute
    for name, column, kind in zip(table.column_names, table.columns, kinds):
        where = f'{label}, column "{name}"'
        if kind == "number" and pc.any(pc.invert(pc.is_finite(column))).as_py():
            raise QuodError(f"{where}: NaN and infinity are not values; use null for missing values")
        if kind == "integer" and len(column) > column.null_count:
            bounds = pc.min_max(column)
            if bounds["min"].as_py() < -MAX_SAFE_INTEGER or bounds["max"].as_py() > MAX_SAFE_INTEGER:
                raise QuodError(f"{where}: an integer is beyond ±(2^53 − 1); write the column as a string")
        if kind in ("date", "datetime") and len(column) > column.null_count:
            if kind == "date":
                bounds, per_day = pc.min_max(column.cast(pa.int32())), 1
            else:
                per_day = 86_400 * {"ms": 10**3, "us": 10**6, "ns": 10**9}[column.type.unit]
                bounds = pc.min_max(column.cast(pa.int64()))
            if bounds["min"].as_py() < -719_162 * per_day or bounds["max"].as_py() >= 2_932_897 * per_day:
                raise QuodError(f"{where}: a {kind} is outside the years 0001 to 9999")


def from_columns(columns: list[Column]) -> Any:
    """Plain Python columns as an Arrow table."""
    pa = require("pyarrow", _PARQUET)
    arrays = []
    for column in columns:
        values = column.values
        if column.type == "date":
            array = pa.array(values, pa.int32()).cast(pa.date32())
        elif column.type == "datetime":
            unit, utc, scaled = timestamps(column)
            array = pa.array(scaled, pa.int64()).cast(pa.timestamp(unit, "UTC" if utc else None))
        else:
            kind = {"string": pa.string(), "integer": pa.int64(), "number": pa.float64(), "boolean": pa.bool_()}
            array = pa.array(values, kind[column.type])
        arrays.append(array)
    return pa.table(arrays, names=[column.name for column in columns])


def timestamps(column: Column) -> tuple[str, bool, list]:
    """`(unit, is UTC, values)` for a datetime column: microseconds, or nanoseconds when a value needs them."""
    present = [v for v in column.values if v is not None]
    unit = "ns" if any(nanos % 1000 for nanos, _ in present) else "us"
    if unit == "ns" and any(abs(nanos) >= 2**63 for nanos, _ in present):
        raise QuodError(f'column "{column.name}": a datetime with nanoseconds is outside the range of 64-bit timestamps')
    utc = any(aware for _, aware in present)
    divide = 1 if unit == "ns" else 1000
    return unit, utc, [None if v is None else v[0] // divide for v in column.values]
