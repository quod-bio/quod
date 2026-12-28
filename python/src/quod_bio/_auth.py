"""Bearer tokens: an explicit one, QUOD_TOKEN, or the login saved by `quod-bio login`.

The saved login is found exactly as the CLI finds it (cli/src/core/credentials.ts):
`$QUOD_CONFIG_DIR/credentials.json`, else `~/.quod/credentials.json`. It is only ever read.
"""

from __future__ import annotations

import json
import os
import time
import unicodedata
import warnings
from pathlib import Path


def is_token(value: object) -> bool:
    """Non-empty text with nothing that could break a header."""
    return (
        isinstance(value, str)
        and value != ""
        and not any(c.isspace() or unicodedata.category(c) == "Cc" or ord(c) > 255 for c in value)
    )


def credentials_path() -> Path:
    directory = os.environ.get("QUOD_CONFIG_DIR")
    return (Path(directory) if directory else Path.home() / ".quod").absolute() / "credentials.json"


def saved_token() -> tuple[str | None, str | None]:
    """The saved access token, or a note on why the saved login cannot be used."""
    try:
        path = credentials_path()
        for candidate in (path.parent, path):
            if candidate.is_symlink():
                warnings.warn(f"ignoring the saved Quod login: {candidate} is a symbolic link", stacklevel=2)
                return None, None
        if not path.is_file():
            return None, None
        data = json.loads(path.read_text(encoding="utf-8"))
        token = data.get("access_token") if isinstance(data, dict) else None
        if not is_token(token):
            raise ValueError("no access token")
    except (OSError, ValueError, RuntimeError):
        warnings.warn("ignoring the saved Quod login: it is damaged; run `npx quod-bio login` again", stacklevel=2)
        return None, None
    expires = data.get("expires_at")
    if isinstance(expires, (int, float)) and expires <= time.time():
        return None, "the saved login has expired; run `npx quod-bio login` again"
    return token, None


def resolve_token(explicit: str | None) -> tuple[str | None, str | None]:
    """`(token, note)`, in order: the explicit token, QUOD_TOKEN, the saved login."""
    if explicit is not None:
        return explicit, None
    env = os.environ.get("QUOD_TOKEN")
    if env:
        if not is_token(env.strip()):
            raise ValueError("QUOD_TOKEN is not a valid token")
        return env.strip(), None
    return saved_token()
