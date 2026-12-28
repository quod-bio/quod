"""Read and author Quods from Python.

>>> import quod_bio
>>> q = quod_bio.open("handle/slug", version=1)
>>> df = q.tables["measurements"].to_pandas()

Specification: https://quod.bio/spec/v0.1
"""

from ._authoring import init
from ._errors import QuodError, VerificationError
from ._quod import Quod, open_quod
from ._table import Table

__version__ = "0.1.0"

open = open_quod  # noqa: A001 - the public name is quod_bio.open

# "open" is left out so that `from quod_bio import *` never hides the built-in.
__all__ = ["Quod", "QuodError", "Table", "VerificationError", "__version__", "init"]
