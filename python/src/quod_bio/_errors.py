"""Exceptions and the lazy import of optional packages."""

from __future__ import annotations

import importlib
from types import ModuleType


class QuodError(Exception):
    """A Quod, or a file of one, cannot be read or written."""

    def __init__(self, message: str, *, status: int | None = None) -> None:
        super().__init__(message)
        #: The HTTP status, when a server refused a request.
        self.status = status


class VerificationError(QuodError):
    """A file does not have the size or SHA-256 that its Quod declares."""


_EXTRAS = {"pyarrow": "parquet", "pyarrow.parquet": "parquet", "pandas": "pandas", "polars": "polars"}


def require(module: str, what: str) -> ModuleType:
    """Imports an optional package, or says which extra installs it."""
    try:
        return importlib.import_module(module)
    except ImportError as error:
        name = module.split(".")[0]
        raise ImportError(f'{what} requires {name}: pip install "quod-bio[{_EXTRAS[module]}]"', name=name) from error
