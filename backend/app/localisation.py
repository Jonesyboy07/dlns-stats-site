import json
import re
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def english_catalog():
    directory = Path(__file__).resolve().parents[2] / "localisation" / "en"
    if not directory.is_dir():
        raise FileNotFoundError(f"English catalog directory not found: {directory}")
    result = {}
    for path in sorted(directory.glob("*.json")):
        with path.open(encoding="utf-8") as file:
            value = json.load(file)
        if not isinstance(value, dict):
            raise ValueError(f"Catalog file must contain an object: {path}")
        result[path.stem] = value
    return result


def site_text(key, values=None):
    value = english_catalog()
    for part in key.split("."):
        value = value[part]
    if not isinstance(value, str):
        raise TypeError(f"Site text is not a string: {key}")
    if values is not None:
        value = re.sub(
            r"\{\{([A-Za-z][A-Za-z0-9_]*)\}\}",
            lambda match: values[match.group(1)],
            value,
        )
    return value
