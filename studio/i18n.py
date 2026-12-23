"""Texts in the language of the request. Polish texts are the keys of web/en.json, shared with the page."""
import functools
import json
import re
from contextvars import ContextVar
from pathlib import Path

_FILE = Path(__file__).resolve().parent.parent / "web" / "en.json"
_VALUE = re.compile(r"\{(\d+)\}")

language = ContextVar("language", default="pl")


@functools.lru_cache(maxsize=1)
def _english():
    return json.loads(_FILE.read_text(encoding="utf-8"))


def tr(text, *values):
    """tr("Brak listy: {0}", name); a text without a translation stays Polish."""
    found = _english().get(text, text) if language.get() == "en" else text
    return _VALUE.sub(lambda match: str(values[int(match[1])]), found) if values else found


def tr_all(data):
    """The same data with every text translated, keys left alone. Only for data without names given by the user."""
    if isinstance(data, str):
        return tr(data)
    if isinstance(data, dict):
        return {key: tr_all(value) for key, value in data.items()}
    if isinstance(data, (list, tuple)):
        return [tr_all(value) for value in data]
    return data
