"""The Quod JSON Schemas (copies of spec/schema/, CC-BY-4.0) and the rules JSON Schema cannot state."""

from __future__ import annotations

import copy
import json
import re
from functools import lru_cache
from importlib import resources

from jsonschema import Draft202012Validator

from ._errors import QuodError

TABLE_NAME = re.compile(r"[a-z0-9]+(?:_[a-z0-9]+)*")
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
DATA_PATH = re.compile(r"data/[A-Za-z0-9_-][A-Za-z0-9_.-]*")
CC_BY = "https://creativecommons.org/licenses/by/4.0/"
CC0 = "https://creativecommons.org/publicdomain/zero/1.0/"
CSV_TYPE = "text/csv"
PARQUET_TYPE = "application/vnd.apache.parquet"
FORMATS = {CSV_TYPE: "csv", PARQUET_TYPE: "parquet"}


@lru_cache
def _validator(name: str) -> Draft202012Validator:
    text = resources.files("quod_bio").joinpath("schemas", name).read_text(encoding="utf-8")
    return Draft202012Validator(json.loads(text), format_checker=Draft202012Validator.FORMAT_CHECKER)


def _problems(name: str, document: object) -> list[str]:
    found = []
    for error in sorted(_validator(name).iter_errors(document), key=lambda e: list(map(str, e.absolute_path))):
        where = list(error.absolute_path)
        if len(where) > 1 and where[0] == "@graph" and isinstance(document, dict):
            entity = document["@graph"][where[1]]
            where = [f'entity "{entity.get("@id")}"', *where[2:]]
        message = error.message if len(error.message) <= 300 else f"{error.message[:300]}…"
        found.append(f"{'/'.join(map(str, where)) or '/'}: {message}")
    return found


def check_table_schema(schema: object, label: str) -> dict:
    problems = _problems("table.schema.json", schema)
    if not problems:
        names = [field["name"] for field in schema["fields"]]
        problems = [f'duplicate field "{name}"' for name in sorted({n for n in names if names.count(n) > 1})]
        keys = key_list(schema.get("primaryKey"))
        problems += [f'primaryKey names unknown column "{key}"' for key in keys or [] if key not in names]
    if problems:
        raise QuodError(f"{label} is not a valid table schema:\n  " + "\n  ".join(problems))
    return schema


def key_list(primary_key: object) -> list[str] | None:
    if primary_key is None:
        return None
    return [primary_key] if isinstance(primary_key, str) else list(primary_key)


def check_metadata(metadata: dict) -> None:
    """Validates ro-crate-metadata.json. A private draft may not have chosen a licence yet."""
    draft = copy.deepcopy(metadata)
    for entity in draft.get("@graph", []):
        if entity.get("@id") == "./" and not entity.get("license"):
            entity["license"] = {"@id": CC_BY}
    problems = _problems("quod.schema.json", draft)
    if problems:
        raise QuodError("ro-crate-metadata.json would not be valid:\n  " + "\n  ".join(problems[:10]))
