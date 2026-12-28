"""pandas and Polars DataFrames.

Both conversions give one set of types per field type, whether the table is CSV or Parquet:

    field     pandas                       Polars
    string    string                       String
    integer   Int64                        Int64
    number    float64                      Float64
    boolean   boolean                      Boolean
    date      datetime64[s]                Date
    datetime  datetime64, UTC if zoned     Datetime, UTC if zoned
"""

from __future__ import annotations

import warnings
from typing import Any

from ._arrow import timestamps
from ._values import Column

_NAT = -(2**63)


def warn_mixed_zones(columns: list[Column], label: str) -> None:
    """A column can hold one kind of time only, so say so when a CSV column has both."""
    for column in columns:
        if column.type == "datetime" and len({v[1] for v in column.values if v is not None}) > 1:
            warnings.warn(
                f'{label}, column "{column.name}": some datetimes have a time zone and some do not; '
                "those without one are read as UTC",
                stacklevel=4,
            )


def pandas_from_columns(columns: list[Column], pd: Any) -> Any:
    import numpy as np

    data = {}
    for column in columns:
        values = column.values
        if column.type == "string":
            data[column.name] = pd.Series(pd.array(values, dtype=pd.StringDtype()))
        elif column.type == "integer":
            data[column.name] = pd.Series(pd.array(values, dtype="Int64"))
        elif column.type == "number":
            data[column.name] = pd.Series(np.array([np.nan if v is None else v for v in values], dtype="float64"))
        elif column.type == "boolean":
            data[column.name] = pd.Series(pd.array(values, dtype="boolean"))
        elif column.type == "date":
            seconds = np.array([_NAT if v is None else v * 86_400 for v in values], dtype="int64")
            data[column.name] = pd.Series(seconds.view("datetime64[s]"))
        else:
            unit, utc, scaled = timestamps(column)
            array = np.array([_NAT if v is None else v for v in scaled], dtype="int64")
            data[column.name] = _zoned(pd.Series(array.view(f"datetime64[{unit}]")), utc)
    return pd.DataFrame(data, columns=[column.name for column in columns])


def pandas_from_arrow(table: Any, pd: Any) -> Any:
    """For a table already in Quod types; avoids a Python object per value."""
    import pyarrow as pa

    mapping = {pa.string(): pd.StringDtype(), pa.int64(): pd.Int64Dtype(), pa.bool_(): pd.BooleanDtype()}
    data = {}
    for name, column in zip(table.column_names, table.columns):
        kind = column.type
        if pa.types.is_date(kind) or pa.types.is_timestamp(kind):
            date = pa.types.is_date(kind)
            integers = column.cast(pa.int32()).cast(pa.int64()) if date else column.cast(pa.int64())
            array = integers.fill_null(_NAT).to_pandas().to_numpy(dtype="int64", copy=True)
            if date:
                array[array != _NAT] *= 86_400
            series = pd.Series(array.view(f"datetime64[{'s' if date else kind.unit}]"))
            data[name] = _zoned(series, not date and kind.tz is not None)
        else:
            data[name] = column.to_pandas(types_mapper=mapping.get)
    return pd.DataFrame(data, columns=table.column_names)


def _zoned(series: Any, utc: bool) -> Any:
    return series.dt.tz_localize("UTC") if utc else series


def polars_from_columns(columns: list[Column], pl: Any) -> Any:
    types = {"string": pl.String, "integer": pl.Int64, "number": pl.Float64, "boolean": pl.Boolean}
    series = []
    for column in columns:
        if column.type == "date":
            series.append(pl.Series(column.name, column.values, dtype=pl.Int32).cast(pl.Date))
        elif column.type == "datetime":
            unit, utc, scaled = timestamps(column)
            values = pl.Series(column.name, scaled, dtype=pl.Int64)
            series.append(values.cast(pl.Datetime(unit, "UTC" if utc else None)))
        else:
            series.append(pl.Series(column.name, column.values, dtype=types[column.type]))
    return pl.DataFrame(series)
