"""Parse the replay demos of games saved through the admin panel, in the background.

A bracket save (or MatchAdmin's bulk submit) usually happens on match night, which is
when Valve still hosts the replay: it deletes demos within weeks, and the replay share
may only get its copy later, if at all. So every newly saved game is parsed straight
away, from the share when it is already there and from Valve otherwise. The same code
as `backend/main.py -demoparse` does the work (`demo_parsing.ingest.parse_match`).

What this never does is turn a missing parser into `failed` rows: `failed` is only
retried with `-demoreparse`, so a web server without boon would quietly bury every
game. When boon cannot be imported by the parsing interpreter (DEMO_PYTHON, else this
one), nothing is attempted and the scheduled `-demoparse` sweep picks the games up.

Settings (environment or app config):
  DEMO_PARSE_ON_SUBMIT  "false" turns this off (default on)
  DEMO_PYTHON, DEMO_WORK_DIR, REPLAY_DOWNLOAD_BASE_URL, REPLAY_INDEX_FILE_CACHE_PATH
                        as for -demoparse
"""

from __future__ import annotations

import os
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional

from ...demo_parsing import ingest as demo_ingest
from ...demo_parsing import parse as demo_parse
from ...demo_parsing import source as demo_source
from ...main import db_connect

# One demo at a time per process: each needs ~500 MB of disk and a CPU core, and two
# quick saves in a row should queue rather than download in parallel.
_parse_lock = threading.Lock()

_parser_checks: Dict[str, bool] = {}
_parser_checks_lock = threading.Lock()


def _setting(app_obj: Any, name: str) -> Optional[str]:
    value = app_obj.config.get(name)
    if value in (None, ""):
        value = os.environ.get(name)
    return None if value in (None, "") else str(value).strip()


def enabled(app_obj: Any) -> bool:
    value = (_setting(app_obj, "DEMO_PARSE_ON_SUBMIT") or "true").lower()
    return value not in {"0", "false", "no", "off"}


def parser_available(python: Optional[str] = None, *, run: Callable[..., Any] = subprocess.run) -> bool:
    """Whether the parsing interpreter can import boon. Cached per interpreter."""
    interpreter = demo_parse.demo_python(python)
    with _parser_checks_lock:
        if interpreter in _parser_checks:
            return _parser_checks[interpreter]
    try:
        ok = run([interpreter, "-c", "import boon"], capture_output=True, timeout=60).returncode == 0
    except (OSError, subprocess.SubprocessError):
        ok = False
    with _parser_checks_lock:
        _parser_checks[interpreter] = ok
    return ok


def _replay_index_path(app_obj: Any) -> Path:
    configured = _setting(app_obj, "REPLAY_INDEX_FILE_CACHE_PATH")
    if configured:
        return Path(configured).resolve()
    # Same default as the web app's index: <project root>/_cache/replay_index.json.
    return Path(app_obj.root_path).parent.parent / "_cache" / "replay_index.json"


def _pending(conn, match_ids: Iterable[int]) -> List[int]:
    """Real match ids (placeholders are negative) not already parsed, in submit order."""
    wanted = list(dict.fromkeys(int(m) for m in match_ids if m is not None and int(m) > 0))
    if not wanted:
        return []
    marks = ",".join("?" * len(wanted))
    done = {
        row[0]
        for row in conn.execute(
            f"SELECT match_id FROM match_demo_parse WHERE status = 'ok' AND match_id IN ({marks})", wanted
        )
    }
    return [m for m in wanted if m not in done]


def parse_matches(app_obj: Any, db_path: Path, match_ids: Iterable[int]) -> Dict[str, int]:
    """Parse `match_ids` one after another (blocking). Returns counts per status."""
    stats = {"ok": 0, "no_demo": 0, "failed": 0, "already": 0}
    log = app_obj.logger.info
    wanted = list(dict.fromkeys(int(m) for m in match_ids if m is not None and int(m) > 0))
    with _parse_lock:
        conn = db_connect(db_path)
        try:
            pending = _pending(conn, wanted)
            stats["already"] = len(wanted) - len(pending)
            if not pending:
                return stats
            replay_index = demo_source.load_replay_index(_replay_index_path(app_obj))
            work_root = Path(_setting(app_obj, "DEMO_WORK_DIR") or tempfile.gettempdir())
            work_root.mkdir(parents=True, exist_ok=True)
            for match_id in pending:
                status = demo_ingest.parse_match(
                    conn,
                    match_id,
                    replay_index=replay_index,
                    download_base_url=_setting(app_obj, "REPLAY_DOWNLOAD_BASE_URL"),
                    work_root=work_root,
                    try_valve=True,  # just played: Valve is the likeliest source
                    timeout_s=demo_parse.DEFAULT_TIMEOUT_S,
                    python=_setting(app_obj, "DEMO_PYTHON"),
                    log=log,
                )
                stats[status] += 1
        finally:
            conn.close()
    return stats


def _summary(stats: Dict[str, int]) -> str:
    """E.g. "Demos: 2 parsed, 1 not available yet, 4 already parsed."."""
    if stats.get("already") and not (stats["ok"] or stats["no_demo"] or stats["failed"]):
        return f"Demos: all {stats['already']} already parsed."
    parts = [f"{stats['ok']} parsed"]
    if stats.get("already"):
        parts.append(f"{stats['already']} already parsed")
    if stats["no_demo"]:
        parts.append(f"{stats['no_demo']} not available yet")
    if stats["failed"]:
        parts.append(f"{stats['failed']} failed")
    return "Demos: " + ", ".join(parts) + "."


def start(
    app_obj: Any,
    db_path: Path,
    match_ids: Iterable[int],
    *,
    on_update: Optional[Callable[[Dict[str, Any]], None]] = None,
) -> Optional[str]:
    """Parse `match_ids` in a background thread. Returns a note for the job message.

    `on_update` receives `{"status": "running", ...}` before the thread starts and the
    final `{"status", "message", ...counts}` when it ends, so the caller can put both on
    the submit job in that order. None is returned (and nothing started) when the hook is
    off or there is nothing to do.
    """
    ids = [int(m) for m in match_ids if m is not None and int(m) > 0]
    if not ids or not enabled(app_obj):
        return None
    if not parser_available(_setting(app_obj, "DEMO_PYTHON")):
        app_obj.logger.info("Demo parser (boon) not available; leaving %d game(s) to -demoparse", len(ids))
        return "Demos not parsed here (no parser installed); the -demoparse sweep will do them."

    def run() -> None:
        try:
            stats = parse_matches(app_obj, db_path, ids)
            result: Dict[str, Any] = {"status": "done", "message": _summary(stats), **stats}
        except Exception as exc:  # noqa: BLE001 - never let a demo take the server thread down
            app_obj.logger.exception("Demo parsing after submit failed")
            result = {"status": "error", "message": f"Demo parsing failed: {exc}"}
        if on_update:
            on_update(result)

    count = len(ids)
    note = f"Checking {count} game{'s' if count != 1 else ''} for demos in the background."
    if on_update:
        on_update({"status": "running", "message": note})
    threading.Thread(target=run, name="demo-parse-on-submit", daemon=True).start()
    return note
