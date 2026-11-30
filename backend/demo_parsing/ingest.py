"""The `-demoparse` sweep: pick matches, then find -> download -> extract -> parse -> store.

Each match is recorded in match_demo_parse whatever happens, so the next sweep skips
finished work:

  ok       parsed; skipped unless re-parsing, or a different boon version made it (an
           upgrade re-runs it once: if the new version fails, the row keeps its data
           and is not retried until the version changes again)
  no_demo  neither source had a demo; re-checked every sweep, because a replay can be
           uploaded to the share later (the check is a local index lookup)
  failed   found but could not be downloaded or parsed; retried only with reparse

Valve is only asked about recent matches (`valve_max_age_days`): it deletes demos within
weeks, and asking about every old match would be hundreds of pointless API calls.
"""

from __future__ import annotations

import os
import shutil
import sqlite3
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional

from . import parse as demo_parse
from . import source as demo_source
from . import store as demo_store

DEFAULT_VALVE_MAX_AGE_DAYS = 30


def default_replay_index_path() -> Path:
    """The index the web app maintains: REPLAY_INDEX_FILE_CACHE_PATH, else `_cache/`."""
    configured = os.environ.get("REPLAY_INDEX_FILE_CACHE_PATH")
    return Path(configured) if configured else Path.cwd() / "_cache" / "replay_index.json"


def select_matches(
    conn: sqlite3.Connection,
    *,
    only_match_id: Optional[int] = None,
    since_week: Optional[int] = None,
    reparse: bool = False,
    parser_version: Optional[str] = None,
) -> List[int]:
    """Matches to attempt this sweep, newest first. Placeholders (no player rows) never.

    With `parser_version`, an 'ok' parse made by any other version is picked up again, so
    upgrading boon re-runs exactly what the old version produced -- once: a row whose
    latest attempt was already made by this version (`attempted_parser_version`) is
    left alone, so a demo the new version cannot read is not downloaded every sweep.
    """
    if only_match_id is not None:
        return [int(only_match_id)]

    clauses = ["m.match_id > 0", "EXISTS (SELECT 1 FROM players p WHERE p.match_id = m.match_id)"]
    params: List[object] = []
    if since_week is not None:
        clauses.append("m.event_week >= ?")
        params.append(int(since_week))
    if not reparse:
        version_clause = ""
        if parser_version:
            version_clause = (
                " AND (COALESCE(d.parser_version, '') = ? OR COALESCE(d.attempted_parser_version, '') = ?)"
            )
            params.extend([parser_version, parser_version])
        clauses.append(
            "NOT EXISTS (SELECT 1 FROM match_demo_parse d WHERE d.match_id = m.match_id AND "
            f"(d.status = 'failed' OR (d.status = 'ok'{version_clause})))"
        )
    sql = (
        "SELECT m.match_id FROM matches m WHERE " + " AND ".join(clauses)
        + " ORDER BY COALESCE(m.start_time, '') DESC, m.match_id DESC"
    )
    return [row[0] for row in conn.execute(sql, params)]


def _is_recent(start_time: Optional[str], max_age_days: int) -> bool:
    if not start_time:
        return False
    try:
        started = datetime.fromisoformat(str(start_time).replace("Z", "+00:00"))
    except ValueError:
        return False
    if started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - started <= timedelta(days=max_age_days)


def _match_exists(conn: sqlite3.Connection, match_id: int) -> bool:
    return conn.execute("SELECT 1 FROM matches WHERE match_id = ?", (match_id,)).fetchone() is not None


def _record(conn: sqlite3.Connection, match_id: int, status: str, log: Callable[[str], None], **fields) -> str:
    """`mark_status`, made safe to call from an error handler. Returns the outcome.

    Recording an outcome must never be what stops a sweep: the status row references
    matches(match_id), so if the match was deleted while its demo was downloading (an
    admin replaced the game's ID) the insert fails on the foreign key. That match is
    reported as 'gone' with nothing recorded -- there is no row left to record against.
    Any other database error (a lock that outlasted the busy timeout) is logged and the
    outcome still returned; the next sweep simply tries the match again.
    """
    try:
        demo_store.mark_status(conn, match_id, status, **fields)
        return status
    except sqlite3.Error as exc:
        try:
            conn.rollback()  # the failed INSERT may have left a transaction open
        except sqlite3.Error:
            pass
        if not _match_exists(conn, match_id):
            log(f"[demoparse] {match_id}: match was removed while parsing; nothing recorded")
            return "gone"
        log(f"[demoparse] {match_id}: could not record '{status}' ({type(exc).__name__}: {exc})")
        return status


def parse_match(
    conn: sqlite3.Connection,
    match_id: int,
    *,
    replay_index,
    download_base_url: Optional[str],
    work_root: Path,
    try_valve: bool,
    timeout_s: float,
    python: Optional[str],
    keep_files: bool = False,
    log: Callable[[str], None] = print,
    parser_version: Optional[str] = None,
) -> str:
    """Parse one match end to end; returns the status recorded ('ok'/'no_demo'/'failed').

    `parser_version` (see `demo_parse.parser_version`) is stored on a no-data outcome as
    the version that tried; a successful parse records the version from its result.

    'gone' means the match is not (or no longer) in `matches`, so nothing was recorded:
    a `-demoparse <id>` for an unknown id, or a game deleted mid-parse.
    """
    if not _match_exists(conn, match_id):
        log(f"[demoparse] {match_id}: not in the matches table; skipped")
        return "gone"
    try:
        location = demo_source.find_demo(
            match_id, replay_index=replay_index, download_base_url=download_base_url, try_valve=try_valve,
        )
    except demo_source.DemoNotFound:
        # Only worth a line for a single named match; a sweep reports the count instead.
        if try_valve:
            log(f"[demoparse] {match_id}: no demo on the replay share or at Valve")
        # `source` says how far the search went, so the admin page never claims Valve
        # was asked when it was not: 'valve' means the share and Valve were both
        # checked; 'cdn' means only the share was (Valve is asked about recent matches).
        searched, reason = (
            ("valve", "not on the replay share, and Valve has no replay")
            if try_valve
            else ("cdn", "not on the replay share; Valve not asked (only recent matches are)")
        )
        return _record(conn, match_id, "no_demo", log, source=searched, error=reason, parser_version=parser_version)

    work_dir = Path(tempfile.mkdtemp(prefix=f"demo-{match_id}-", dir=work_root))
    started = time.time()
    try:
        archive = demo_source.download(location.url, work_dir / "download.bin")
        demo = demo_source.extract_demo(archive, work_dir, match_id)
        archive.unlink(missing_ok=True)  # halve the disk footprint before parsing
        result = demo_parse.run_worker(demo, work_dir / "result.json", timeout_s=timeout_s, python=python)
        result_match = result.get("match_id")
        if result_match not in (None, 0) and int(result_match) != int(match_id):
            raise demo_parse.DemoParseError(f"demo is for match {result_match}, not {match_id}")
        # A parse that read nothing is a failure, not an empty success: recording it as
        # ok would blank souls on the page and stop later sweeps from retrying it.
        if not result.get("series"):
            raise demo_parse.DemoParseError("parser produced no player data")
        counts = demo_store.write_result(conn, match_id, result, source=location.source)
        log(
            f"[demoparse] {match_id}: ok from {location.source} in {time.time() - started:.0f}s "
            f"({counts['series']} players, {counts['kills']} kills, {counts['events']} events)"
        )
        return "ok"
    except demo_source.DemoNotFound as exc:
        log(f"[demoparse] {match_id}: no demo ({location.source}: {exc})")
        return _record(
            conn, match_id, "no_demo", log, source=location.source, error=str(exc), parser_version=parser_version,
        )
    except Exception as exc:  # noqa: BLE001 - format/parse/network/DB errors alike: record and move on
        # Includes write_result failing on the foreign key because the match was
        # deleted mid-parse; _record then reports it as 'gone'.
        log(f"[demoparse] {match_id}: failed ({type(exc).__name__}: {exc})")
        return _record(
            conn, match_id, "failed", log,
            source=location.source, error=f"{type(exc).__name__}: {exc}", parser_version=parser_version,
        )
    finally:
        if keep_files:
            log(f"[demoparse] {match_id}: kept files in {work_dir}")
        else:
            shutil.rmtree(work_dir, ignore_errors=True)


def run_demo_parse(
    conn: sqlite3.Connection,
    *,
    only_match_id: Optional[int] = None,
    since_week: Optional[int] = None,
    reparse: bool = False,
    timeout_s: float = demo_parse.DEFAULT_TIMEOUT_S,
    keep_files: bool = False,
    replay_index_path: Optional[Path] = None,
    download_base_url: Optional[str] = None,
    work_root: Optional[Path] = None,
    python: Optional[str] = None,
    valve_max_age_days: int = DEFAULT_VALVE_MAX_AGE_DAYS,
    log: Callable[[str], None] = print,
    parser_version: Optional[str] = None,
    detect_version: bool = True,
) -> Dict[str, int]:
    """The whole sweep. Returns how many matches ended in each status.

    `parser_version` is the boon version this sweep parses with; by default it is read
    from the worker's interpreter, so matches an older boon parsed are re-run.
    """
    index_path = Path(replay_index_path) if replay_index_path else default_replay_index_path()
    replay_index = demo_source.load_replay_index(index_path)
    base_url = download_base_url if download_base_url is not None else os.environ.get("REPLAY_DOWNLOAD_BASE_URL")
    root = Path(work_root or os.environ.get("DEMO_WORK_DIR") or tempfile.gettempdir())
    root.mkdir(parents=True, exist_ok=True)

    log(f"[demoparse] replay index: {len(replay_index)} replays ({index_path})")
    if not base_url:
        log("[demoparse] REPLAY_DOWNLOAD_BASE_URL is not set, so the replay share cannot be used.")

    if parser_version is None and detect_version:
        parser_version = demo_parse.parser_version(python)
    if parser_version:
        log(f"[demoparse] parser: boon {parser_version} (matches parsed by another version are re-run)")
    else:
        log("[demoparse] could not read boon's version, so matches parsed by older versions are not re-run.")

    match_ids = select_matches(
        conn, only_match_id=only_match_id, since_week=since_week, reparse=reparse, parser_version=parser_version,
    )
    start_times = dict(conn.execute("SELECT match_id, start_time FROM matches"))
    log(f"[demoparse] {len(match_ids)} matches to check.")

    stats = {"ok": 0, "no_demo": 0, "failed": 0, "gone": 0}
    for position, match_id in enumerate(match_ids, start=1):
        status = parse_match(
            conn,
            match_id,
            replay_index=replay_index,
            download_base_url=base_url,
            work_root=root,
            try_valve=only_match_id is not None or _is_recent(start_times.get(match_id), valve_max_age_days),
            timeout_s=timeout_s,
            python=python,
            keep_files=keep_files,
            log=log,
            parser_version=parser_version,
        )
        stats[status] += 1
        if position % 25 == 0:
            log(f"[demoparse] {position}/{len(match_ids)} checked ({stats})")

    gone = f", {stats['gone']} not in the database" if stats["gone"] else ""
    log(f"[demoparse] Done: {stats['ok']} parsed, {stats['no_demo']} without a demo, {stats['failed']} failed{gone}.")
    return stats
