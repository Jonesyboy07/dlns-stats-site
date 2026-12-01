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
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from ...demo_parsing import ingest as demo_ingest
from ...demo_parsing import parse as demo_parse
from ...demo_parsing import source as demo_source
from ...main import db_connect

# One demo at a time per process: each needs ~500 MB of disk and a CPU core, and two
# quick saves in a row should queue rather than download in parallel.
_parse_lock = threading.Lock()

# interpreter -> (boon importable?, when checked on the monotonic clock)
_parser_checks: Dict[str, Tuple[bool, float]] = {}
_parser_checks_lock = threading.Lock()

# How long a failed check is trusted before the next save checks again. A success is
# kept for the life of the process; a failure may be passing (a cold start slower than
# the timeout, DEMO_PYTHON missing mid-deploy), and trusting it forever would switch
# demo parsing off until a restart -- while Valve deletes the replays it was meant to
# catch. Five minutes keeps a server that really has no boon from spawning a check on
# every save.
PARSER_RECHECK_AFTER_S = 300


def _setting(app_obj: Any, name: str) -> Optional[str]:
    value = app_obj.config.get(name)
    if value in (None, ""):
        value = os.environ.get(name)
    return None if value in (None, "") else str(value).strip()


def enabled(app_obj: Any) -> bool:
    value = (_setting(app_obj, "DEMO_PARSE_ON_SUBMIT") or "true").lower()
    return value not in {"0", "false", "no", "off"}


def parser_available(
    python: Optional[str] = None,
    *,
    run: Callable[..., Any] = subprocess.run,
    clock: Callable[[], float] = time.monotonic,
) -> bool:
    """Whether the parsing interpreter can import boon.

    Cached per interpreter: a yes for good, a no for PARSER_RECHECK_AFTER_S.
    """
    interpreter = demo_parse.demo_python(python)
    now = clock()
    with _parser_checks_lock:
        cached = _parser_checks.get(interpreter)
    if cached is not None:
        ok, checked_at = cached
        if ok or now - checked_at < PARSER_RECHECK_AFTER_S:
            return ok
    try:
        ok = run([interpreter, "-c", "import boon"], capture_output=True, timeout=60).returncode == 0
    except (OSError, subprocess.SubprocessError):
        ok = False
    with _parser_checks_lock:
        _parser_checks[interpreter] = (ok, now)
    return ok


def _replay_index_path(app_obj: Any) -> Path:
    configured = _setting(app_obj, "REPLAY_INDEX_FILE_CACHE_PATH")
    if configured:
        return Path(configured).resolve()
    # Same default as the web app's index: <project root>/_cache/replay_index.json.
    return Path(app_obj.root_path).parent.parent / "_cache" / "replay_index.json"


# Outcomes of an earlier attempt that a save does not repeat, and the count they go in.
# 'failed' is a demo that was found but could not be downloaded or parsed: a corrupt
# file or a format boon cannot read fails the same way every time, and each retry is a
# ~300 MB download holding the lock. Like the sweep, retry it with -demoreparse.
_SKIPPED_STATUSES = {"ok": "already", "failed": "failed_before"}


def _pending(conn, wanted: List[int], *, retry_failed: bool = False) -> Tuple[List[int], Dict[str, int]]:
    """Split `wanted` into the games to parse (in submit order) and counts of the rest.

    The counts are "already" (parsed ok), "failed_before" (see _SKIPPED_STATUSES) and
    "gone": no longer in `matches` -- replaced by another save while this one waited
    for the lock -- so there is no row to record a status against. 'no_demo' games are
    parsed again: the replay may have been uploaded, or Valve may have it by now.
    `retry_failed` parses 'failed' games too: an admin asking for one by name.
    """
    skipped_statuses = {"ok": "already"} if retry_failed else _SKIPPED_STATUSES
    skipped = {"already": 0, "failed_before": 0, "gone": 0}
    if not wanted:
        return [], skipped
    marks = ",".join("?" * len(wanted))
    status_of = dict(
        conn.execute(
            f"SELECT m.match_id, d.status FROM matches m "
            f"LEFT JOIN match_demo_parse d ON d.match_id = m.match_id WHERE m.match_id IN ({marks})",
            wanted,
        ).fetchall()
    )
    pending = []
    for match_id in wanted:
        if match_id not in status_of:
            skipped["gone"] += 1
        elif status_of[match_id] in skipped_statuses:
            skipped[skipped_statuses[status_of[match_id]]] += 1
        else:
            pending.append(match_id)
    return pending, skipped


def parse_matches(
    app_obj: Any, db_path: Path, match_ids: Iterable[int], *, retry_failed: bool = False,
) -> Dict[str, int]:
    """Parse `match_ids` one after another (blocking). Returns counts per status."""
    stats = {"ok": 0, "no_demo": 0, "failed": 0, "gone": 0, "already": 0, "failed_before": 0}
    log = app_obj.logger.info
    wanted = list(dict.fromkeys(int(m) for m in match_ids if m is not None and int(m) > 0))
    with _parse_lock:
        conn = db_connect(db_path)
        try:
            pending, skipped = _pending(conn, wanted, retry_failed=retry_failed)
            stats.update(skipped)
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
    """E.g. "Demos: 2 parsed, 4 already parsed, 1 not available yet."."""
    attempted = stats["ok"] + stats["no_demo"] + stats["failed"]
    already = stats.get("already", 0)
    if already and not attempted and not stats.get("gone") and not stats.get("failed_before"):
        return f"Demos: all {already} already parsed."
    # "0 parsed" only when something was tried, or nothing else would be said.
    parts = [f"{stats['ok']} parsed"] if attempted or not (already or stats.get("gone") or stats.get("failed_before")) else []
    if already:
        parts.append(f"{already} already parsed")
    if stats["no_demo"]:
        parts.append(f"{stats['no_demo']} not available yet")
    if stats["failed"]:
        parts.append(f"{stats['failed']} failed")
    if stats.get("failed_before"):
        parts.append(f"{stats['failed_before']} failed before (not retried; use -demoreparse)")
    if stats.get("gone"):
        parts.append(f"{stats['gone']} removed before parsing")
    return "Demos: " + ", ".join(parts) + "."


def start(
    app_obj: Any,
    db_path: Path,
    match_ids: Iterable[int],
    *,
    on_update: Optional[Callable[[Dict[str, Any]], None]] = None,
    retry_failed: bool = False,
    requested: bool = False,
) -> Optional[str]:
    """Parse `match_ids` in a background thread. Returns a note for the job message.

    `on_update` receives `{"status": "running", ...}` before the thread starts and the
    final `{"status", "message", ...counts}` when it ends, so the caller can put both on
    the submit job in that order. None is returned (and nothing started) when the hook is
    off or there is nothing to do.

    `requested` is an admin's Parse now (the submitted-data page) rather than a save: it
    runs even with DEMO_PARSE_ON_SUBMIT off, which only governs saves. `retry_failed`
    see `_pending`.
    """
    ids = [int(m) for m in match_ids if m is not None and int(m) > 0]
    if not ids or not (requested or enabled(app_obj)):
        return None
    if not parser_available(_setting(app_obj, "DEMO_PYTHON")):
        app_obj.logger.info("Demo parser (boon) not available; leaving %d game(s) to -demoparse", len(ids))
        return (
            "Demos not parsed here (parser not available: boon could not be loaded). "
            "A save after a few minutes checks again, and the -demoparse sweep will do them."
        )

    def run() -> None:
        try:
            stats = parse_matches(app_obj, db_path, ids, retry_failed=retry_failed)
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
