from __future__ import annotations

import json
from pathlib import Path
from typing import Any


CONTENT_PATH = Path(__file__).resolve().parents[2] / "docs" / "api_docs_content.json"


def get_api_docs_content() -> dict[str, Any]:
    with CONTENT_PATH.open("r", encoding="utf-8") as content_file:
        return json.load(content_file)
