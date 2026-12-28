"""CSV tables and the Frictionless field types, with the same rules as `quod-bio check`.

A decoded column holds plain Python values: text, integers, floats and booleans; a date as days since
1970-01-01; a datetime as `(nanoseconds since 1970-01-01, has a time zone)`; and None where missing.
"""

from __future__ import annotations

import csv
import math
import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Iterator

from ._errors import QuodError

TYPES = ("string", "integer", "number", "boolean", "date", "datetime")
MAX_SAFE_INTEGER = 2**53 - 1
TRUE_VALUES = ("true", "True", "TRUE", "1")
FALSE_VALUES = ("false", "False", "FALSE", "0")
EPOCH_DAY = date(1970, 1, 1).toordinal()

_INTEGER = re.compile(r"[+-]?\d+", re.ASCII)
_NUMBER = re.compile(r"[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?", re.ASCII)
_DATE = re.compile(
    r"(\d{4})-(\d{2})-(\d{2})"
    r"(?:T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?",
    re.ASCII,
)


@dataclass
class Column:
    name: str
    type: str
    values: list


def parse_date(text: str) -> int | None:
    match = _DATE.fullmatch(text)
    if not match or match[4] is not None:
        return None
    try:
        return date(int(match[1]), int(match[2]), int(match[3])).toordinal() - EPOCH_DAY
    except ValueError:
        return None


def parse_datetime(text: str) -> tuple[int, bool] | None:
    match = _DATE.fullmatch(text)
    if not match or match[4] is None:
        return None
    try:
        days = date(int(match[1]), int(match[2]), int(match[3])).toordinal() - EPOCH_DAY
    except ValueError:
        return None
    seconds = days * 86_400 + int(match[4]) * 3600 + int(match[5]) * 60 + int(match[6])
    zone = match[8]
    if zone and zone != "Z":
        offset = int(zone[1:3]) * 3600 + int(zone[4:6]) * 60
        seconds -= offset if zone[0] == "+" else -offset
    return seconds * 1_000_000_000 + int((match[7] or "").ljust(9, "0") or 0), zone is not None


def format_date(days: int) -> str:
    return date.fromordinal(days + EPOCH_DAY).isoformat()


def format_datetime(nanos: int, aware: bool) -> str:
    """ISO 8601 with only the decimals of a second that are needed, and a Z for an instant in UTC."""
    seconds, fraction = divmod(nanos, 1_000_000_000)
    days, rest = divmod(seconds, 86_400)
    hours, rest = divmod(rest, 3600)
    minutes, secs = divmod(rest, 60)
    decimals = f".{fraction:09d}".rstrip("0") if fraction else ""
    return f"{format_date(days)}T{hours:02d}:{minutes:02d}:{secs:02d}{decimals}{'Z' if aware else ''}"


def cast(text: str, field: dict) -> Any:
    """One CSV cell as its field's type; None means that the text does not fit."""
    kind = field["type"]
    if kind == "string":
        return text
    if kind == "integer":
        if not _INTEGER.fullmatch(text):
            return None
        value = int(text)
        return value if abs(value) <= MAX_SAFE_INTEGER else None
    if kind == "number":
        if not _NUMBER.fullmatch(text):
            return None
        number = float(text)
        return number if math.isfinite(number) else None
    if kind == "boolean":
        if text in field.get("trueValues", TRUE_VALUES):
            return True
        return False if text in field.get("falseValues", FALSE_VALUES) else None
    return parse_date(text) if kind == "date" else parse_datetime(text)


def records(path: Path, label: str) -> Iterator[list[str]]:
    """The records of a UTF-8 CSV file, header first. A leading byte order mark is dropped."""
    csv.field_size_limit(max(csv.field_size_limit(), 2**31 - 1))
    number = 0
    try:
        with open(path, encoding="utf-8-sig", newline="") as handle:
            for record in csv.reader(handle, strict=True):
                number += 1
                # An empty line is one empty value, as it is to the Quod validator.
                yield record or [""]
    except UnicodeDecodeError as error:
        raise QuodError(f"{label}: not valid UTF-8") from error
    except csv.Error as error:
        raise QuodError(f"{label}, row {number + 1}: {error}") from error
    if number == 0:
        raise QuodError(f"{label}: file is empty; a header row is required")


def count_rows(path: Path, label: str) -> int:
    return sum(1 for _ in records(path, label)) - 1


def read_csv(path: Path, schema: dict, label: str, columns: list[str]) -> list[Column]:
    """The wanted columns of a CSV table, cast by its schema."""
    fields = schema["fields"]
    names = [field["name"] for field in fields]
    missing = set(schema.get("missingValues", [""]))
    picked = [(names.index(name), fields[names.index(name)], Column(name, fields[names.index(name)]["type"], [])) for name in columns]
    rows = records(path, label)
    header = next(rows)
    if header != names:
        raise QuodError(f"{label}: header is [{', '.join(header)}] but the schema fields are [{', '.join(names)}]")
    for number, record in enumerate(rows, start=2):
        if len(record) != len(fields):
            raise QuodError(f"{label}, row {number}: expected {len(fields)} values, found {len(record)}")
        for index, field, column in picked:
            text = record[index]
            value = None
            if text not in missing:
                value = cast(text, field)
                if value is None:
                    raise QuodError(f'{label}, row {number}, column "{column.name}": "{text}" is not a valid {column.type}')
            column.values.append(value)
    return [column for _, _, column in picked]
