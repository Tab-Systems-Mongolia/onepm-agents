"""Workspace-written text, kept to one line.

Line and paragraph breaks of any kind (U+0085 and U+2028 among them) and other
control characters become spaces; invisible format characters (such as bidi
overrides) go. The same rules as the Claude Code plugin's flatLine/oneLine.
"""

import re
import unicodedata

from .constants import BREAK_CATEGORIES, CONTEXT_NAME_MAX_LENGTH, INVISIBLE_CATEGORY

_WHITESPACE = re.compile(r"\s+")


def _flat_char(char: str) -> str:
    category = unicodedata.category(char)
    if category == INVISIBLE_CATEGORY:
        return ""
    return " " if category in BREAK_CATEGORIES else char


def flat_line(value) -> str:
    """Workspace-written text as one line, at any length."""
    text = "".join(_flat_char(char) for char in ("" if value is None else str(value)))
    return _WHITESPACE.sub(" ", text).strip()


def one_line(value) -> str:
    """Workspace-written text as one short line."""
    text = flat_line(value)
    return f"{text[:CONTEXT_NAME_MAX_LENGTH]}…" if len(text) > CONTEXT_NAME_MAX_LENGTH else text
