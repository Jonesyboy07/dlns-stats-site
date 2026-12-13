"""Admin bracket builder: create an event from a format, then enter match IDs per series.

Bracket structure lives in ``data/brackets.json`` (next to the database). Saving
a series ingests its games through the same job MatchAdmin uses, so stats pages
and the DB hold the game data; scores and
advancement are computed from those results on every read.
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from flask import Blueprint, current_app, jsonify, render_template, request

from ..utils import brackets as bk
from ..utils import demo_on_submit
from ..utils.auth import require_admin
from . import admin as admin_mod
from .db.matches import _load_replay_index, _schedule_index_refresh, replay_index_refreshing
from ...main import (
    SkipMatchSilent,
    db_connect,
    db_init,
    fetch_match_metadata,
    match_child_tables,
    parse_time_to_iso,
    recompute_user_stats_bulk,
    team_from_slot,
)

brackets_bp = Blueprint('brackets', __name__, url_prefix='/admin/brackets')

_brackets_lock = threading.Lock()

# Parse now takes ~25 s a game, one at a time; a bigger batch belongs to -demoparse.
MAX_PARSE_NOW = 50


def _db_path() -> Path:
    return Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))


def _brackets_path() -> Path:
    return _db_path().parent / 'brackets.json'


def _load() -> Dict[str, Any]:
    path = _brackets_path()
    try:
        with path.open('r', encoding='utf-8') as f:
            data = json.load(f)
    except FileNotFoundError:
        return {'events': []}
    if not isinstance(data, dict) or not isinstance(data.get('events'), list):
        return {'events': []}
    return data


# Every write keeps a copy of what it replaced, so a bad save in the editor is a file
# restore rather than a reconstruction. Only the most recent few are kept.
BRACKETS_BACKUP_KEEP = 10


def _prune_backups(path: Path, keep: int = BRACKETS_BACKUP_KEEP) -> None:
    for old in sorted(path.parent.glob(f'{path.name}.bak-*'))[:-keep]:
        try:
            old.unlink()
        except OSError:
            pass


def _backup(path: Path) -> Optional[Path]:
    """Copy the file about to be replaced to `<name>.bak-<utc stamp>`.

    Returns the backup path, or None when there was nothing to copy. Two saves inside
    one second share one backup: the earlier copy already holds the state that matters.
    """
    if not path.exists():
        return None
    stamp = datetime.fromtimestamp(time.time(), timezone.utc).strftime('%Y%m%d-%H%M%S')
    backup = path.with_name(f'{path.name}.bak-{stamp}')
    if not backup.exists():
        backup.write_bytes(path.read_bytes())
        _prune_backups(path)
    return backup


def _save(data: Dict[str, Any]) -> None:
    path = _brackets_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    _backup(path)
    tmp = path.with_suffix('.json.tmp')
    with tmp.open('w', encoding='utf-8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    tmp.replace(path)


def _find_event(data: Dict[str, Any], event_id: str) -> Optional[Dict[str, Any]]:
    return next((e for e in data['events'] if e.get('id') == event_id), None)


def _slug(text: str) -> str:
    return re.sub(r'[^a-z0-9]+', '-', text.lower()).strip('-') or 'event'


def _ingested(match_ids: List[int]) -> Dict[int, Dict[str, Any]]:
    """Ingested matches from the DB: {match_id: {result, duration_s, start_time, demo}}.

    ``result`` is the winning slot (team_a / team_b), or None if sides are unknown.
    ``demo`` is the latest demo parse attempt ({status, source, error}; see
    backend/demo_parsing), or None when none has been made yet.
    """
    if not match_ids:
        return {}
    conn = db_connect(_db_path())
    try:
        db_init(conn)
        placeholders = ','.join('?' * len(match_ids))
        rows = conn.execute(
            f'SELECT m.match_id, m.winning_team, m.event_team_a_ingame_side, m.duration_s, m.start_time, '
            f'd.status, d.source, d.error, d.attempted_at '
            f'FROM matches m LEFT JOIN match_demo_parse d ON d.match_id = m.match_id '
            f'WHERE m.match_id IN ({placeholders})',
            tuple(match_ids),
        ).fetchall()
    finally:
        conn.close()
    found: Dict[int, Dict[str, Any]] = {}
    for mid, winning_team, side, duration_s, start_time, demo_status, demo_source, demo_error, attempted_at in rows:
        result = None
        if winning_team is not None and side is not None:
            result = 'team_a' if int(winning_team) == int(side) else 'team_b'
        demo = None
        if demo_status:
            demo = {'status': demo_status, 'source': demo_source, 'error': demo_error, 'attempted_at': attempted_at}
        found[int(mid)] = {'result': result, 'duration_s': duration_s, 'start_time': start_time, 'demo': demo}
    return found


# How far a game's play date can sit from the games already saved under the same week
# before the week number is treated as suspect. A week's EU and NA nights can straddle a
# day or two, so this is deliberately loose.
WEEK_DRIFT_DAYS = 3


def _parse_stamp(value: Any) -> Optional[datetime]:
    if value in (None, ''):
        return None
    try:
        return datetime.fromisoformat(str(value).replace('Z', '+00:00'))
    except ValueError:
        return None


def _day_span(start: Optional[datetime], end: Optional[datetime]) -> str:
    """'12 Oct', '12–14 Oct' or '28 Sep – 2 Oct'."""
    if start is None:
        return 'an unknown date'
    if end is None or end.date() == start.date():
        return f'{start.day} {start:%b}'
    if (start.year, start.month) == (end.year, end.month):
        return f'{start.day}–{end.day} {start:%b}'
    return f'{start.day} {start:%b} – {end.day} {end:%b}'


def _play_date(match_id: int) -> Optional[datetime]:
    """The night a match was played, straight from the API.

    Used for games that aren't in the DB yet — a series being entered for the first
    time — which have no stored ``start_time`` to judge. Unknown or unfetchable matches
    (private lobbies, API trouble) return None and are simply not judged.
    """
    try:
        info = fetch_match_metadata(int(match_id))
    except Exception:
        return None
    return _parse_stamp(parse_time_to_iso(info.get('start_time') or info.get('started_at') or info.get('start')))


def _week_warning(match_ids: Iterable[int], week: Any, db_path: Path,
                  exclude: Iterable[int] = ()) -> Optional[str]:
    """Why these games may not belong to ``week``, or None when the dates agree.

    Only games that would actually change week are judged — new ids, or ids filed under
    a different week. A series re-saved onto the week it already sits on relabels
    nothing, so a stale ``start_time`` can't nag about a no-op save.

    The other side is the games already on that week, ignoring this event's own (an
    event's earlier or later series are not a mismatch). Two events can share a week —
    an EU and an NA run, or a qualifier — so only a *different date window* counts: the
    mistake this catches is next week's games landing in this week's event, which
    relabels them in the stats tables.
    """
    ids = sorted({int(m) for m in match_ids if m is not None and int(m) > 0})
    try:
        week = int(week)
    except (TypeError, ValueError):
        return None
    if not ids:
        return None
    # ``exclude`` adds the rest of this event's games to the ids kept out of the peers.
    others = sorted({int(m) for m in exclude if m is not None and int(m) > 0} | set(ids))

    conn = db_connect(db_path)
    try:
        placeholders = ','.join('?' * len(ids))
        current = {int(mid): (filed, stamp) for mid, filed, stamp in conn.execute(
            f'SELECT match_id, event_week, start_time FROM matches WHERE match_id IN ({placeholders})',
            tuple(ids),
        )}
        moving = [i for i in ids if i not in current or current[i][0] != week]
        if not moving:
            return None
        peer_sql = (
            'SELECT match_id, start_time FROM matches '
            'WHERE event_week = ? AND start_time IS NOT NULL AND match_id > 0'
        )
        params: List[Any] = [week]
        if others:
            peer_sql += f' AND match_id NOT IN ({",".join("?" * len(others))})'
            params.extend(others)
        peers = conn.execute(peer_sql, tuple(params)).fetchall()
    finally:
        conn.close()

    # Parsed in Python rather than with SQL MIN/MAX: start_time holds mixed ISO shapes
    # ('Z' and '+00:00'), whose string order is not their time order.
    peer_stamps = sorted(d for d in (_parse_stamp(stamp) for _, stamp in peers) if d)
    if not peer_stamps:
        return None  # nothing to compare against, so nothing to warn about
    own = [d for d in (_parse_stamp(current.get(i, (None, None))[1]) for i in moving) if d]
    # Ids with no row yet were never ingested: their night has to come from the API.
    own += [d for d in (_play_date(i) for i in moving if i not in current) if d]
    if not own:
        return None
    own.sort()
    own_min, own_max = own[0], own[-1]
    peer_min, peer_max = peer_stamps[0], peer_stamps[-1]
    peer_count = len(peer_stamps)

    games = 'this game was played' if len(moving) == 1 else f'these {len(moving)} games were played'
    held = '1 game' if peer_count == 1 else f'{peer_count} games'
    span = _day_span(own_min, own_max)
    peer_span = _day_span(peer_min, peer_max)
    if (own_min - peer_max).days >= WEEK_DRIFT_DAYS:
        return (f'Week {week} already holds {held} played {peer_span}, but {games} {span}. '
                f'That looks like a later week — save week {week} anyway?')
    if (peer_min - own_max).days >= WEEK_DRIFT_DAYS:
        return (f'Week {week} already holds {held} played {peer_span}, but {games} {span}, earlier. '
                f'That looks like an earlier week — save week {week} anyway?')
    return None


def _week_block(match_ids: Iterable[int], week: Any, exclude: Iterable[int] = ()) -> Optional[Any]:
    """A 409 asking for confirmation when the week looks wrong, else None.

    Returning before the caller writes anything means a mistaken week costs nothing:
    no relabelling, no re-ingest, no deleted rows.
    """
    warning = _week_warning(match_ids, week, _db_path(), exclude)
    if not warning:
        return None
    return jsonify({'ok': False, 'error': warning, 'warning': warning, 'needs_confirm': True}), 409


def _week_reuse_note(data: Dict[str, Any], week: Any, title: str) -> Optional[str]:
    """Mention events already on this week when a new one is created for it."""
    try:
        week = int(week)
    except (TypeError, ValueError):
        return None
    same = [e for e in data.get('events') or [] if e.get('week') == week]
    if not same:
        return None
    names = ', '.join(f"{e.get('title')} ({e.get('region') or 'no region'})" for e in same[:3])
    return (f'Week {week} already has an event: {names}. Games saved there are relabelled '
            f'as week {week} — check the week number if {title} is a different night.')


def _computed(event: Dict[str, Any]) -> Dict[str, Any]:
    found = _ingested(bk.match_ids(event))
    out = bk.compute(event, {mid: m['result'] for mid, m in found.items() if m['result']})
    out['ban_pattern'] = bk.ban_pattern(event)
    out['bans_per_team'] = bk.bans_per_team(event)
    replays = None
    for s in out.get('series') or []:
        for g in s.get('games') or []:
            row = found.get(bk.stats_id(g))
            g['ingested'] = row is not None
            if row:
                g.update({k: v for k, v in row.items() if v is not None})
                if _demo_wanted(g, row):
                    if replays is None:
                        replays = _load_replay_index().get('replays') or {}
                    g['on_share'] = str(bk.stats_id(g)) in replays
    return out


def _demo_wanted(game: Dict[str, Any], row: Dict[str, Any]) -> bool:
    """A real, ingested game whose demo is not parsed yet (never tried, missing or failed)."""
    if game.get('forfeit') or game.get('unavailable'):
        return False
    mid = bk.stats_id(game)
    return isinstance(mid, int) and mid > 0 and (row.get('demo') or {}).get('status') != 'ok'


def _known_roster(conn: sqlite3.Connection, team: str) -> Set[int]:
    """Account IDs that have played for ``team`` in earlier event matches."""
    if not team:
        return set()
    rows = conn.execute(
        '''
        SELECT DISTINCT p.account_id
        FROM players p
        JOIN matches m ON m.match_id = p.match_id
        WHERE m.event_team_a_ingame_side IS NOT NULL AND p.account_id IS NOT NULL AND (
          (LOWER(m.event_team_a) = LOWER(?) AND p.team = m.event_team_a_ingame_side)
          OR (LOWER(m.event_team_b) = LOWER(?) AND p.team = 1 - m.event_team_a_ingame_side)
        )
        ''',
        (team, team),
    ).fetchall()
    return {int(r[0]) for r in rows}


def _check_match(conn: sqlite3.Connection, match_id: int, team_a: str, team_b: str) -> Dict[str, Any]:
    """Fetch one match and guess which side each team was on from known rosters.

    Only used to pre-fill the winner pick in the editor; saving never depends on it.
    """
    mi = fetch_match_metadata(match_id)
    players = mi.get('players') or []
    roster_a = _known_roster(conn, team_a)
    roster_b = _known_roster(conn, team_b)

    # counts[side][team]: how many known players of each team were on that side
    counts = {0: {'team_a': 0, 'team_b': 0}, 1: {'team_a': 0, 'team_b': 0}}
    for p in players:
        side = team_from_slot(p.get('player_slot'))
        try:
            aid = int(p.get('account_id'))
        except (TypeError, ValueError):
            continue
        if side not in (0, 1):
            continue
        if aid in roster_a:
            counts[side]['team_a'] += 1
        if aid in roster_b:
            counts[side]['team_b'] += 1

    # Team A on Amber if that arrangement matches more known players than the swap.
    straight = counts[0]['team_a'] + counts[1]['team_b']
    swapped = counts[1]['team_a'] + counts[0]['team_b']
    team_a_side: Optional[int] = None
    if straight != swapped and max(straight, swapped) >= 2:
        team_a_side = 0 if straight > swapped else 1

    winning_team = mi.get('winning_team')
    winner: Optional[str] = None
    if team_a_side is not None and winning_team in (0, 1):
        winner = 'team_a' if int(winning_team) == team_a_side else 'team_b'

    start_iso = parse_time_to_iso(mi.get('start_time') or mi.get('started_at') or mi.get('start'))
    return {
        'match_id': match_id,
        'start_time': start_iso,
        'duration_s': mi.get('duration_s'),
        'winning_team': winning_team,
        'player_count': len(players),
        'known': {
            'team_a': counts[0]['team_a'] + counts[1]['team_a'],
            'team_b': counts[0]['team_b'] + counts[1]['team_b'],
            'roster_a': len(roster_a),
            'roster_b': len(roster_b),
        },
        'team_a_side': team_a_side,
        'winner': winner,
    }


def _remove_match(conn: sqlite3.Connection, match_id: int) -> List[int]:
    """Delete one match and return the affected account IDs.

    Most child rows cascade; the per-match tables that declare no cascading foreign key
    (match_hero_damage) are cleared here, or they would outlive the match.
    """
    rows = conn.execute('SELECT DISTINCT account_id FROM players WHERE match_id = ?', (match_id,)).fetchall()
    for table in match_child_tables(conn, without_cascade=True):
        conn.execute(f'DELETE FROM "{table}" WHERE match_id = ?', (match_id,))
    conn.execute('DELETE FROM matches WHERE match_id = ?', (match_id,))
    return [int(r[0]) for r in rows if r[0] is not None]


def _write_bans(db_path: Path, series: Dict[str, Any], games: List[Tuple[int, List[Dict[str, Any]]]],
                *, only_fill_missing: bool = False) -> int:
    """Replace the match_bans rows of each (stats ID, bans) pair; return games skipped.

    A game is skipped when it has no row in matches (an N/A game saved under a real,
    unfetchable ID has none), since bans hang off that row.
    """
    skipped = 0
    conn = db_connect(db_path)
    try:
        db_init(conn)
        if only_fill_missing:
            conn.execute('BEGIN IMMEDIATE')
        for mid, bans in games:
            if only_fill_missing and conn.execute('SELECT 1 FROM match_bans WHERE match_id = ? LIMIT 1', (mid,)).fetchone():
                continue
            conn.execute('DELETE FROM match_bans WHERE match_id = ?', (mid,))
            if not bans:
                continue
            if not conn.execute('SELECT 1 FROM matches WHERE match_id = ?', (mid,)).fetchone():
                skipped += 1
                continue
            conn.executemany(
                'INSERT INTO match_bans(match_id, ban_order, team, team_name, hero_id) VALUES (?, ?, ?, ?, ?)',
                [(mid, b['order'], b['team'], series.get(b['team']), b['hero_id']) for b in bans],
            )
        conn.commit()
    finally:
        conn.close()
    return skipped


def fill_missing_bans(match_id: int) -> None:
    with _brackets_lock:
        data = _load()
        for event in data['events']:
            if match_id not in bk.match_ids(event):
                continue
            for series in bk.compute(event, {}).get('series') or []:
                for game in series.get('games') or []:
                    if bk.stats_id(game) == match_id and game.get('bans'):
                        _write_bans(_db_path(), series, [(match_id, game['bans'])], only_fill_missing=True)
                        return


def _series_set(event: Dict[str, Any], series: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], List[Tuple[int, List[Dict[str, Any]]]]]:
    """The MatchAdmin bulk-submit set for one series, plus its (stats ID, bans) pairs.

    Games voided or played after a DQ are left out. Fetched games: the job reads the
    API's winning_team and uses the pick to place team A's side. Forfeits and N/A
    games: the job records a placeholder under the stats ID with the pick as result.
    """
    outcome = series.get('outcome') or {}
    matches_payload = []
    ban_rows: List[Tuple[int, List[Dict[str, Any]]]] = []
    for idx, game in enumerate(series.get('games') or [], start=1):
        mid = bk.stats_id(game)
        if mid is None:
            continue
        if outcome.get('type') == 'dq' and (
            outcome.get('played_games') == 'void' or idx > int(outcome.get('after_game') or 0)
        ):
            continue
        ban_rows.append((mid, game.get('bans') or []))
        matches_payload.append({
            'match_id': mid,
            'winner': game.get('winner'),
            'game': f'Game {idx}',
            'skip': bool(game.get('unavailable')),
            'forfeit': bool(game.get('forfeit')),
        })
    if not matches_payload:
        return None, []
    round_name = next(
        (r.get('name') for r in event.get('rounds') or [] if r.get('round') == series.get('round')),
        '',
    )
    return {
        'set_title': round_name,
        'team_a': series['team_a'],
        'team_b': series['team_b'],
        'vod_link': series.get('vod') or '',
        'region': event.get('region') or '',
        'matches': matches_payload,
    }, ban_rows


def _run_ingest_job(job_id: str, event: Dict[str, Any], series_list: List[Dict[str, Any]], removed: Set[int],
                    app_obj: Any, relocate: bool = False) -> None:
    """Drop replaced IDs, ingest the series' games via the bulk-submit job, then write bans.

    ``series_list`` holds series with their teams already resolved. With ``relocate``
    (the event's title or week changed), the games' stats rows are re-labelled with it.
    """
    try:
        with app_obj.app_context():
            admin_mod._set_job(job_id, status='running', message='Saving games')
            db_path = Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))

            if removed:
                conn = db_connect(db_path)
                try:
                    db_init(conn)
                    affected: List[int] = []
                    for mid in removed:
                        affected.extend(_remove_match(conn, mid))
                    if affected:
                        recompute_user_stats_bulk(conn, sorted(set(affected)))
                    conn.commit()
                finally:
                    conn.close()

            sets, bans_by_series = [], []
            for series in series_list:
                set_obj, ban_rows = _series_set(event, series)
                if set_obj:
                    sets.append(set_obj)
                    bans_by_series.append((series, ban_rows))

            if not sets:
                admin_mod._set_job(job_id, status='done', message='Saved. No games to ingest.')
                return
            payload = {
                'title': event.get('title') or 'Night Shift',
                'week': event.get('week'),
                'vod_links': [],
                'bracket_saved': True,
                'sets': sets,
            }
        admin_mod._run_bulk_submit_job(job_id, payload, app_obj)

        with admin_mod._jobs_lock:
            job = dict(admin_mod._jobs.get(job_id) or {})
        if job.get('status') != 'done':
            return  # games failed: leave bans and old copies untouched
        note = ''
        if relocate:
            note += ' Moved to the new title/week.'
        # Bans hang off the match rows, so they go in only after the games did.
        banned = skipped = 0
        for series, ban_rows in bans_by_series:
            missed = _write_bans(db_path, series, ban_rows)
            skipped += missed
            banned += sum(1 for _, bans in ban_rows if bans) - missed
        if banned:
            note += f' Bans saved for {banned} game(s).'
        if skipped:
            note += f' {skipped} game(s) had no match row, so their bans are only in the bracket.'
        if note:
            admin_mod._set_job(job_id, message=(job.get('message') or 'Done') + note)
    except Exception as e:
        app_obj.logger.exception('Bracket save failed')
        admin_mod._set_job(job_id, status='error', message=str(e))


def _start_job(event: Dict[str, Any], series_list: List[Dict[str, Any]], removed: Set[int], relocate: bool = False) -> str:
    job_id = str(uuid.uuid4())
    admin_mod._set_job(job_id, status='queued', message='Queued')
    threading.Thread(
        target=_run_ingest_job,
        args=(job_id, event, series_list, removed, current_app._get_current_object(), relocate),
        daemon=True,
    ).start()
    return job_id


def _mark_edited(event: Dict[str, Any]) -> None:
    """An event changed in the editor is no longer replaced by re-running the migration."""
    event.pop('source', None)
    event['edited_at'] = int(time.time())


@brackets_bp.route('/')
@require_admin
def brackets_page():
    return render_template('react.html', page='bracket_admin')


@brackets_bp.route('/view')
@require_admin
def brackets_view_page():
    return render_template('react.html', page='bracket_view')


@brackets_bp.route('/api/events')
@require_admin
def list_events():
    with _brackets_lock:
        data = _load()
    events = [
        {k: e.get(k) for k in ('id', 'title', 'week', 'region', 'format', 'created_at')}
        | {'ban_pattern': bk.ban_pattern(e)}
        | {'bans_per_team': bk.bans_per_team(e)}
        | {'series_count': len(e.get('series') or [])}
        for e in data['events']
    ]
    events.sort(key=lambda e: e.get('created_at') or 0, reverse=True)
    return jsonify({'ok': True, 'events': events})


@brackets_bp.route('/api/events', methods=['POST'])
@require_admin
def create_event():
    payload = request.get_json(silent=True) or {}
    title = (payload.get('title') or '').strip()
    if not title:
        return jsonify({'ok': False, 'error': 'Event title is required.'}), 400
    week = payload.get('week')
    try:
        week = int(week) if week not in (None, '') else None
    except (TypeError, ValueError):
        return jsonify({'ok': False, 'error': 'Week must be a number.'}), 400

    try:
        structure = bk.generate(
            payload.get('format') or '',
            payload.get('teams') or [],
            payload.get('round_names') or [],
            payload.get('best_of') or [1],
        )
    except ValueError as e:
        return jsonify({'ok': False, 'error': str(e)}), 400

    region = (payload.get('region') or '').strip()
    pattern = str(payload.get('ban_pattern') or '').upper()
    if pattern and pattern not in bk.BAN_PATTERNS:
        return jsonify({'ok': False, 'error': f"Ban order must be one of {', '.join(bk.BAN_PATTERNS)}."}), 400
    per_team_raw = payload.get('bans_per_team')
    per_team: Optional[int] = None
    if per_team_raw not in (None, ''):
        try:
            per_team = int(per_team_raw)
        except (TypeError, ValueError):
            per_team = None
        if per_team not in bk.BANS_PER_TEAM_CHOICES:
            return jsonify(
                {'ok': False, 'error': 'Bans per team must be one of '
                                       + ', '.join(str(n) for n in bk.BANS_PER_TEAM_CHOICES) + '.'}
            ), 400
    base_id = _slug('-'.join(str(p) for p in (title, f'w{week}' if week is not None else '', region) if p))
    with _brackets_lock:
        data = _load()
        event_id, n = base_id, 2
        while _find_event(data, event_id):
            event_id, n = f'{base_id}-{n}', n + 1
        latest = max(enumerate(data['events']), key=lambda ie: (ie[1].get('created_at') or 0, ie[0]), default=(0, None))[1]
        if not pattern:
            # Carry the latest event's ban order forward, so a mid-season change sticks.
            # Ties (same second, or a migration batch) go to the one added last.
            pattern = bk.ban_pattern(latest) if latest else bk.DEFAULT_BAN_PATTERN
        if per_team is None:
            per_team = bk.bans_per_team(latest) if latest else bk.DEFAULT_BANS_PER_TEAM
        event = {
            'id': event_id,
            'title': title,
            'week': week,
            'region': region,
            'ban_pattern': pattern,
            'bans_per_team': per_team,
            'created_at': int(time.time()),
            **structure,
        }
        note = _week_reuse_note(data, week, title)
        data['events'].append(event)
        _save(data)
    out = {'ok': True, 'event': _computed(event)}
    if note:
        out['warning'] = note
    return jsonify(out)


@brackets_bp.route('/api/events/<event_id>')
@require_admin
def get_event(event_id: str):
    with _brackets_lock:
        event = _find_event(_load(), event_id)
    if not event:
        return jsonify({'ok': False, 'error': 'Event not found.'}), 404
    return jsonify({'ok': True, 'event': _computed(event)})


# --- Demo tracking (the submitted-data page's "Waiting for demos") ---

def _demo_overview(events: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Every saved game's demo state, and the ones still without a demo.

    A game is "waiting" while its demo is not parsed: never tried (saved before parsing
    existed, or older than any sweep), not found, or failed. ``on_share`` marks the ones
    whose replay the share index now lists, which Parse now can fetch. A match saved in
    two events (a mistaken duplicate) is listed once, under the newest event.
    """
    games: Dict[int, Dict[str, Any]] = {}
    for event in sorted(events, key=lambda e: e.get('created_at') or 0, reverse=True):
        rounds = {r.get('round'): r.get('name') for r in event.get('rounds') or []}
        for series in bk.compute(event, {}).get('series') or []:
            for number, game in enumerate(series.get('games') or [], start=1):
                mid = bk.stats_id(game)
                if game.get('forfeit') or game.get('unavailable') or not isinstance(mid, int) or mid <= 0:
                    continue
                games.setdefault(mid, {
                    'match_id': mid,
                    'event_id': event.get('id'),
                    'event_title': event.get('title'),
                    'week': event.get('week'),
                    'region': event.get('region') or '',
                    'round_name': rounds.get(series.get('round')) or '',
                    'team_a': series.get('team_a'),
                    'team_b': series.get('team_b'),
                    'game': number,
                })
    found = _ingested(list(games))
    index = _load_replay_index()
    replays = index.get('replays') or {}
    parsed, waiting = 0, []
    for mid, info in games.items():
        row = found.get(mid)
        if row is None:
            continue  # not in stats yet: there is no match to parse a demo for
        demo = row.get('demo')
        if (demo or {}).get('status') == 'ok':
            parsed += 1
            continue
        waiting.append(dict(info, start_time=row.get('start_time'), demo=demo, on_share=str(mid) in replays))
    # Arrived replays first (they are what the list is for), then newest first.
    waiting.sort(key=lambda g: g.get('start_time') or '', reverse=True)
    waiting.sort(key=lambda g: not g['on_share'])
    return {
        'parsed': parsed,
        'waiting': waiting,
        'arrived': sum(1 for g in waiting if g['on_share']),
        'index': {
            'built_at': index.get('built_at') or None,
            'count': len(replays),
            'refreshing': replay_index_refreshing(),
        },
    }


@brackets_bp.route('/api/demos')
@require_admin
def demo_overview():
    """The "Waiting for demos" list. Also refreshes a stale share index in the background."""
    try:
        _schedule_index_refresh()
    except Exception:  # noqa: BLE001 - share not configured: the list still works from the index
        current_app.logger.debug('Replay index refresh not scheduled', exc_info=True)
    with _brackets_lock:
        data = _load()
    return jsonify({'ok': True, **_demo_overview(data['events'])})


@brackets_bp.route('/api/demos/check-share', methods=['POST'])
@require_admin
def demo_check_share():
    """Rebuild the share index now, so a replay uploaded since the last build shows up."""
    try:
        started = _schedule_index_refresh(force=True)
    except ValueError as exc:
        return jsonify({'ok': False, 'error': str(exc)}), 503
    if started or replay_index_refreshing():
        return jsonify({'ok': True, 'refreshing': True,
                        'message': 'Checking the replay share. This takes a minute or two.'})
    return jsonify({'ok': True, 'refreshing': False,
                    'message': 'The share was checked less than a minute ago. Try again shortly.'})


@brackets_bp.route('/api/demos/parse', methods=['POST'])
@require_admin
def demo_parse_now():
    """Parse the given games' demos in the background (Parse now); poll /admin/match/job/<id>.

    Failed games are retried too: unlike a save, this is an admin asking for these games.
    """
    payload = request.get_json(silent=True) or {}
    try:
        ids = sorted({int(m) for m in payload.get('match_ids') or []} - {0})
    except (TypeError, ValueError):
        return jsonify({'ok': False, 'error': 'match_ids must be match ID numbers.'}), 400
    ids = [m for m in ids if m > 0]
    if not ids:
        return jsonify({'ok': False, 'error': 'No games to parse.'}), 400
    if len(ids) > MAX_PARSE_NOW:
        return jsonify({'ok': False, 'error': f'At most {MAX_PARSE_NOW} games at a time.'}), 400

    job_id = str(uuid.uuid4())
    count = len(ids)
    admin_mod._set_job(job_id, status='done', message=f"Parse now: {count} game{'s' if count != 1 else ''}")
    note = demo_on_submit.start(
        current_app._get_current_object(), _db_path(), ids,
        on_update=lambda result: admin_mod._set_job(job_id, demo=result),
        retry_failed=True, requested=True,
    )
    with admin_mod._jobs_lock:
        started = bool((admin_mod._jobs.get(job_id) or {}).get('demo'))
    if not started:
        # Nothing started (the parser is not available): that is the outcome.
        admin_mod._set_job(job_id, demo={'status': 'error', 'message': note or 'Nothing to parse.'})
    return jsonify({'ok': True, 'job_id': job_id})


@brackets_bp.route('/api/events/<event_id>', methods=['DELETE'])
@require_admin
def delete_event(event_id: str):
    """Removes the bracket only. Ingested games stay in stats."""
    with _brackets_lock:
        data = _load()
        before = len(data['events'])
        data['events'] = [e for e in data['events'] if e.get('id') != event_id]
        if len(data['events']) == before:
            return jsonify({'ok': False, 'error': 'Event not found.'}), 404
        _save(data)
    return jsonify({'ok': True})


@brackets_bp.route('/api/check', methods=['POST'])
@require_admin
def check_match():
    payload = request.get_json(silent=True) or {}
    try:
        match_id = int(payload.get('match_id'))
    except (TypeError, ValueError):
        return jsonify({'ok': False, 'error': 'Match ID must be a number.'}), 400
    conn = db_connect(_db_path())
    try:
        db_init(conn)
        result = _check_match(conn, match_id, (payload.get('team_a') or '').strip(), (payload.get('team_b') or '').strip())
    except SkipMatchSilent:
        return jsonify({
            'ok': False,
            'error': f"Match {match_id} can't be fetched from the API. If the lobby was private, mark the game N/A and pick the winner.",
        }), 404
    except Exception as e:
        return jsonify({'ok': False, 'error': str(e)}), 502
    finally:
        conn.close()
    return jsonify({'ok': True, 'check': result})


def _new_placeholder_id(used: Set[int]) -> int:
    """A negative ID for a forfeit or N/A game, in the same style MatchAdmin uses."""
    pid = -(int(time.time() * 1000) % (10 ** 12))
    while pid in used or pid == 0:
        pid -= 1
    return pid


MAX_BANS_PER_TEAM = 2  # default for events saved before it was a setting


def _clean_bans(raw: Any, game_no: int, per_team: int = MAX_BANS_PER_TEAM) -> List[Dict[str, Any]]:
    """Ban draft for one game, in ban order: [{order, team, hero_id}].

    Bans happen outside the game (a third-party tool), so they're entered by hand.
    ``order`` is the ban slot (1 to ``2 * per_team``), so a skipped slot keeps the
    later bans in place. Each team bans up to ``per_team`` heroes and a hero can
    only be banned once.
    """
    slots = 2 * per_team
    bans: List[Dict[str, Any]] = []
    for pos, b in enumerate(raw or [], start=1):
        if not isinstance(b, dict) or b.get('hero_id') in (None, ''):
            continue  # empty slot
        try:
            order = int(b.get('order') or pos)
        except (TypeError, ValueError):
            order = pos
        if not 1 <= order <= slots:
            raise ValueError(f'Game {game_no}: ban order must be 1 to {slots}.')
        if b.get('team') not in bk.SLOTS:
            raise ValueError(f'Game {game_no}, ban {order}: pick which team banned.')
        try:
            hero_id = int(b['hero_id'])
        except (TypeError, ValueError):
            raise ValueError(f'Game {game_no}, ban {order}: unknown hero.')
        bans.append({'order': order, 'team': b['team'], 'hero_id': hero_id})
    bans.sort(key=lambda b: b['order'])
    if len({b['order'] for b in bans}) != len(bans):
        raise ValueError(f'Game {game_no}: two bans share the same slot.')
    for slot in bk.SLOTS:
        if sum(1 for b in bans if b['team'] == slot) > per_team:
            raise ValueError(f'Game {game_no}: each team can ban at most {per_team} heroes.')
    heroes = [b['hero_id'] for b in bans]
    if len(set(heroes)) != len(heroes):
        raise ValueError(f'Game {game_no}: the same hero is banned twice.')
    return bans


def _clean_games(raw: Any, per_team: int = MAX_BANS_PER_TEAM) -> List[Dict[str, Any]]:
    games: List[Dict[str, Any]] = []
    for g in raw or []:
        if not isinstance(g, dict):
            continue
        entry: Dict[str, Any] = {'game': len(games) + 1}
        mid = g.get('match_id')
        if mid not in (None, ''):
            try:
                entry['match_id'] = int(mid)
            except (TypeError, ValueError):
                raise ValueError(f'Game {len(games) + 1}: match ID must be a number.')
        else:
            entry['match_id'] = None
        if g.get('forfeit'):
            entry['forfeit'] = True
            entry['match_id'] = None  # a forfeit was never played
        elif g.get('unavailable'):
            entry['unavailable'] = True  # the real ID, if known, stays for reference
        elif entry['match_id'] is None:
            continue  # empty row
        if bk.is_placeholder(entry):
            try:
                entry['placeholder_id'] = int(g['placeholder_id'])
            except (KeyError, TypeError, ValueError):
                pass  # assigned on save
        if g.get('winner') not in bk.SLOTS:
            raise ValueError(f'Game {len(games) + 1}: pick who won.')
        entry['winner'] = g['winner']
        bans = _clean_bans(g.get('bans'), len(games) + 1, per_team)
        if bans:
            entry['bans'] = bans
        vod = (g.get('vod') or '').strip()
        if vod:
            entry['vod'] = vod
        games.append(entry)
    return games


def _clean_outcome(raw: Any, game_count: int) -> Optional[Dict[str, Any]]:
    if not isinstance(raw, dict) or raw.get('type') != 'dq':
        return None
    team = raw.get('team')
    if team not in bk.SLOTS:
        raise ValueError('Pick which team is disqualified.')
    try:
        after = int(raw.get('after_game') or 0)
    except (TypeError, ValueError):
        after = 0
    after = max(0, min(after, game_count))
    return {
        'type': 'dq',
        'team': team,
        'after_game': after,
        'reason': (raw.get('reason') or '').strip(),
        'played_games': 'void' if raw.get('played_games') == 'void' else 'keep',
    }


@brackets_bp.route('/api/events/<event_id>/series/<series_id>', methods=['PUT'])
@require_admin
def save_series(event_id: str, series_id: str):
    payload = request.get_json(silent=True) or {}

    with _brackets_lock:
        data = _load()
        event = _find_event(data, event_id)
        if not event:
            return jsonify({'ok': False, 'error': 'Event not found.'}), 404
        series = next((s for s in event.get('series') or [] if s.get('id') == series_id), None)
        if not series:
            return jsonify({'ok': False, 'error': 'Series not found.'}), 404

        try:
            games = _clean_games(payload.get('games'), bk.bans_per_team(event))
            outcome = _clean_outcome(payload.get('outcome'), len(games))
        except ValueError as e:
            return jsonify({'ok': False, 'error': str(e)}), 400

        pattern = None
        if 'ban_pattern' in payload:
            pattern = str(payload.get('ban_pattern') or '').upper()
            if pattern and pattern not in bk.BAN_PATTERNS:
                return jsonify({'ok': False, 'error': f"Ban order must be one of {', '.join(bk.BAN_PATTERNS)}."}), 400

        old_ids = {bk.stats_id(g) for g in series.get('games') or []} - {None}
        for slot in bk.SLOTS:
            if slot in payload:
                series[slot] = (payload.get(slot) or '').strip() or None
        series['vod'] = (payload.get('vod') or '').strip()
        if pattern is not None:
            if pattern:
                series['ban_pattern'] = pattern
            else:
                series.pop('ban_pattern', None)
        # Forfeits and N/A games without a placeholder yet get a fresh negative ID, kept
        # in the bracket so later saves update the same placeholder instead of adding one.
        used = set(bk.match_ids(event))
        for g in games:
            if bk.is_placeholder(g) and 'placeholder_id' not in g:
                g['placeholder_id'] = _new_placeholder_id(used)
                used.add(g['placeholder_id'])
        series['games'] = games
        series['outcome'] = outcome
        _mark_edited(event)
        new_ids = {bk.stats_id(g) for g in games} - {None}
        # Games voided or played after a DQ are kept in the bracket but not in stats.
        kept_ids = {
            bk.stats_id(g) for i, g in enumerate(games, start=1)
            if bk.stats_id(g) is not None and not (
                outcome and (outcome['played_games'] == 'void' or i > outcome['after_game'])
            )
        }

        # Teams fed from earlier series are only known after computing the bracket.
        resolved = next(s for s in _computed(event)['series'] if s['id'] == series_id)
        if new_ids and not (resolved.get('team_a') and resolved.get('team_b')):
            return jsonify({'ok': False, 'error': 'Both teams must be decided before adding games.'}), 400
        if kept_ids and not payload.get('confirm_week'):
            blocked = _week_block(kept_ids, event.get('week'), bk.match_ids(event))
            if blocked:
                return blocked
        _save(data)

    job_series = dict(series, team_a=resolved.get('team_a'), team_b=resolved.get('team_b'))
    return jsonify({'ok': True, 'job_id': _start_job(event, [job_series], old_ids - kept_ids)})


@brackets_bp.route('/api/events/<event_id>', methods=['PUT'])
@require_admin
def edit_event(event_id: str):
    """Edit an event's details, round names/best-ofs and seeded teams, then re-ingest it.

    Every series with games is re-ingested so the DB picks up new team
    names, round titles, region, title and week. Teams fed from an earlier round
    aren't stored, so they can't be set here.
    """
    payload = request.get_json(silent=True) or {}
    title = (payload.get('title') or '').strip()
    if not title:
        return jsonify({'ok': False, 'error': 'Event title is required.'}), 400
    week = payload.get('week')
    try:
        week = int(week) if week not in (None, '') else None
    except (TypeError, ValueError):
        return jsonify({'ok': False, 'error': 'Week must be a number.'}), 400

    with _brackets_lock:
        data = _load()
        event = _find_event(data, event_id)
        if not event:
            return jsonify({'ok': False, 'error': 'Event not found.'}), 404
        relocate = (event.get('title'), event.get('week')) != (title, week)
        if week != event.get('week') and not payload.get('confirm_week'):
            blocked = _week_block(bk.match_ids(event), week, bk.match_ids(event))
            if blocked:
                return blocked
        event['title'], event['week'] = title, week
        event['region'] = (payload.get('region') or '').strip()
        if 'ban_pattern' in payload:
            pattern = str(payload.get('ban_pattern') or '').upper()
            if pattern not in bk.BAN_PATTERNS:
                return jsonify({'ok': False, 'error': f"Ban order must be one of {', '.join(bk.BAN_PATTERNS)}."}), 400
            event['ban_pattern'] = pattern
        if 'bans_per_team' in payload:
            try:
                per_team = int(payload.get('bans_per_team'))
            except (TypeError, ValueError):
                per_team = None
            if per_team not in bk.BANS_PER_TEAM_CHOICES:
                return jsonify(
                    {'ok': False, 'error': 'Bans per team must be one of '
                                           + ', '.join(str(n) for n in bk.BANS_PER_TEAM_CHOICES) + '.'}
                ), 400
            event['bans_per_team'] = per_team

        for r in payload.get('rounds') or []:
            stored = next((x for x in event.get('rounds') or [] if x.get('round') == r.get('round')), None)
            if stored is None:
                continue
            name = (r.get('name') or '').strip()
            if not name:
                return jsonify({'ok': False, 'error': f"Round {r.get('round')} needs a name."}), 400
            try:
                best_of = int(r.get('best_of') or 1)
            except (TypeError, ValueError):
                return jsonify({'ok': False, 'error': f'Round {name}: best-of must be a number.'}), 400
            if best_of < 1 or best_of % 2 == 0:
                return jsonify({'ok': False, 'error': f'Round {name}: best-of must be odd (1, 3, 5...).'}), 400
            stored['name'], stored['best_of'] = name, best_of

        teams = payload.get('teams') or {}
        for series in event.get('series') or []:
            for slot in bk.SLOTS:
                if slot in (teams.get(series['id']) or {}):
                    series[slot] = (teams[series['id']][slot] or '').strip() or None

        _mark_edited(event)
        computed = _computed(event)
        _save(data)

    series_list = [
        s for s in computed['series']
        if s.get('team_a') and s.get('team_b') and any(bk.stats_id(g) is not None for g in s.get('games') or [])
    ]
    job_id = _start_job(event, series_list, set(), relocate=relocate) if series_list else None
    return jsonify({'ok': True, 'event': computed, 'job_id': job_id})


@brackets_bp.route('/api/events/<event_id>/rounds', methods=['POST'])
@require_admin
def add_round(event_id: str):
    """Add an opening round to a gauntlet. Nothing is played in it yet, so no ingest."""
    payload = request.get_json(silent=True) or {}
    with _brackets_lock:
        data = _load()
        event = _find_event(data, event_id)
        if not event:
            return jsonify({'ok': False, 'error': 'Event not found.'}), 404
        try:
            updated = bk.add_first_round(event, payload.get('name'), payload.get('best_of') or 1,
                                         payload.get('team_a'), payload.get('team_b'))
        except ValueError as e:
            return jsonify({'ok': False, 'error': str(e)}), 400
        _mark_edited(updated)
        data['events'] = [updated if e.get('id') == event_id else e for e in data['events']]
        _save(data)
    return jsonify({'ok': True, 'event': _computed(updated)})


@brackets_bp.route('/api/events/<event_id>/rounds/first', methods=['DELETE'])
@require_admin
def remove_round(event_id: str):
    with _brackets_lock:
        data = _load()
        event = _find_event(data, event_id)
        if not event:
            return jsonify({'ok': False, 'error': 'Event not found.'}), 404
        try:
            updated = bk.remove_first_round(event)
        except ValueError as e:
            return jsonify({'ok': False, 'error': str(e)}), 400
        _mark_edited(updated)
        data['events'] = [updated if e.get('id') == event_id else e for e in data['events']]
        _save(data)
    return jsonify({'ok': True, 'event': _computed(updated)})


# --- Match submission support (MatchAdmin writes to brackets.json through these) ---

def _norm(value: Any) -> str:
    return str(value or '').strip().lower()


def _flip(slot: Optional[str]) -> Optional[str]:
    return {'team_a': 'team_b', 'team_b': 'team_a'}.get(slot or '', slot)


def _remove_game(data: Dict[str, Any], ids: Set[int]) -> Optional[Dict[str, Any]]:
    """Take games whose stats ID or match ID is in ``ids`` out of every series; return the first removed."""
    removed = None
    for event in data['events']:
        for series in event.get('series') or []:
            games = series.get('games') or []
            kept = []
            for g in games:
                keys = {bk.stats_id(g)}
                try:
                    keys.add(int(g.get('match_id')))
                except (TypeError, ValueError):
                    pass
                if keys & ids:
                    removed = removed or g
                else:
                    kept.append(g)
            if len(kept) != len(games):
                for i, g in enumerate(kept, start=1):
                    g['game'] = i
                series['games'] = kept
    return removed


def _find_series(event: Dict[str, Any], team_a: str, team_b: str) -> Tuple[Optional[Dict[str, Any]], bool]:
    """The series for these teams (using teams fed from earlier rounds); True if stored the other way round."""
    resolved = {s['id']: s for s in bk.compute(event, {}).get('series') or []}
    for series in event.get('series') or []:
        r = resolved.get(series['id']) or series
        if _norm(r.get('team_a')) == _norm(team_a) and _norm(r.get('team_b')) == _norm(team_b):
            return series, False
    for series in event.get('series') or []:
        r = resolved.get(series['id']) or series
        if _norm(r.get('team_a')) == _norm(team_b) and _norm(r.get('team_b')) == _norm(team_a):
            return series, True
    return None, False


def place_game(data: Dict[str, Any], *, title: str, week: Optional[int], region: str, set_title: str,
               team_a: str, team_b: str, vod: str, game: Dict[str, Any],
               old_id: Optional[int] = None, series_game_number: Optional[int] = None,
               preserve_series: bool = False) -> Dict[str, Any]:
    """Put one game into the matching event/series of ``data``, creating either if needed.

    ``game`` is a bracket game dict whose ``winner`` is relative to ``team_a``/``team_b``.
    An existing game with ``old_id`` (or the same IDs) is moved, keeping its bans.
    """
    ids = {i for i in (old_id, bk.stats_id(game), game.get('match_id')) if isinstance(i, int)}
    previous = _remove_game(data, ids)
    if previous:
        for key in ('bans', 'vod'):
            if previous.get(key) and key not in game:
                game[key] = previous[key]

    event = next((e for e in data['events']
                  if _norm(e.get('title')) == _norm(title) and e.get('week') == week
                  and (not region or _norm(e.get('region')) == _norm(region))), None)
    if event is None:
        base_id = _slug('-'.join(str(p) for p in (title, f'w{week}' if week is not None else '', region) if p))
        event_id, n = base_id, 2
        while _find_event(data, event_id):
            event_id, n = f'{base_id}-{n}', n + 1
        latest = max(enumerate(data['events']), key=lambda ie: (ie[1].get('created_at') or 0, ie[0]), default=(0, None))[1]
        event = {
            'id': event_id, 'title': title, 'week': week, 'region': region,
            'ban_pattern': bk.ban_pattern(latest) if latest else bk.DEFAULT_BAN_PATTERN,
            'bans_per_team': bk.bans_per_team(latest) if latest else bk.DEFAULT_BANS_PER_TEAM,
            'created_at': int(time.time()),
            'format': 'single_elim',
            'rounds': [{'round': 1, 'name': set_title or 'Matches', 'best_of': 3}],
            'series': [],
        }
        data['events'].append(event)

    series, reversed_ = _find_series(event, team_a, team_b)
    if series is None:
        rounds = event.get('rounds') or [{'round': 1, 'name': 'Matches', 'best_of': 3}]
        rnd = next((r for r in rounds if set_title and _norm(r.get('name')) == _norm(set_title)), rounds[-1])
        used = {s.get('id') for s in event.get('series') or []}
        k = 1
        while f"R{rnd['round']}M{k}" in used:
            k += 1
        series = {'id': f"R{rnd['round']}M{k}", 'round': rnd['round'], 'team_a': team_a, 'team_b': team_b,
                  'winner_to': None, 'loser_to': None, 'vod': '', 'games': [], 'outcome': None}
        event.setdefault('series', []).append(series)
        reversed_ = False
    if reversed_:
        game['winner'] = _flip(game.get('winner'))
    if vod and (not preserve_series or not series.get('vod')):
        series['vod'] = vod
    if series_game_number is not None:
        games = series.get('games') or []
        if any(g.get('series_game_number', g.get('game')) == series_game_number for g in games):
            raise ValueError(f"Game {series_game_number} is already occupied in this series.")
        game['series_game_number'] = series_game_number
    game['game'] = len(series.get('games') or []) + 1
    series.setdefault('games', []).append(game)
    if series_game_number is not None:
        series['games'].sort(key=lambda g: g.get('series_game_number', g.get('game', 0)))
        for i, existing in enumerate(series['games'], start=1):
            existing['game'] = i
    _mark_edited(event)
    return {'event_id': event['id'], 'series_id': series['id']}


def make_game(match_id: Optional[int], winner: Optional[str], *, forfeit: bool = False,
              unavailable: bool = False, placeholder_id: Optional[int] = None, vod: str = '') -> Dict[str, Any]:
    game: Dict[str, Any] = {'game': 0, 'match_id': None if forfeit else match_id}
    if forfeit:
        game['forfeit'] = True
    elif unavailable:
        game['unavailable'] = True
    if forfeit or unavailable:
        game['placeholder_id'] = placeholder_id if placeholder_id is not None else match_id
    if winner in bk.SLOTS:
        game['winner'] = winner
    if vod:
        game['vod'] = vod
    return game


def record_items(title: str, week: Optional[int], vod_links: List[Dict[str, str]], items: List[Dict[str, Any]],
                 *, preserve_existing: bool = False) -> None:
    """Record bulk-submitted games in brackets.json (called by the bulk-submit job)."""
    with _brackets_lock:
        data = _load()
        touched = set()
        for item in items:
            if preserve_existing and any(item['match_id'] in bk.match_ids(e) for e in data['events']):
                continue
            game = make_game(
                item.get('raw_match_id'), item.get('winner_slot'),
                forfeit=bool(item.get('forfeit')), unavailable=bool(item.get('unavailable')),
                placeholder_id=item['match_id'] if item.get('forfeit') or item.get('unavailable') else None,
            )
            if not (item.get('forfeit') or item.get('unavailable')):
                game['match_id'] = item['match_id']
            where = place_game(
                data, title=title, week=week, region=item.get('region') or '',
                set_title=item.get('set_title') or '', team_a=item['team_a'], team_b=item['team_b'],
                vod=item.get('set_vod_link') or '', game=game,
                series_game_number=item.get('series_game_number'),
                preserve_series=preserve_existing,
            )
            touched.add(where['event_id'])
        if vod_links:
            for e in data['events']:
                if e['id'] in touched:
                    e['vod_links'] = vod_links
        if touched:
            _save(data)


def build_tree() -> Dict[str, Any]:
    """brackets.json as MatchAdmin's title -> week -> set -> game tree, with each game's winner."""
    with _brackets_lock:
        data = _load()
    ids = [i for e in data['events'] for i in bk.match_ids(e)]
    sides: Dict[int, Any] = {}
    if ids:
        conn = db_connect(_db_path())
        try:
            db_init(conn)
            marks = ','.join('?' * len(ids))
            for mid, side in conn.execute(
                f'SELECT match_id, event_team_a_ingame_side FROM matches WHERE match_id IN ({marks})', tuple(ids)
            ):
                sides[int(mid)] = side
        finally:
            conn.close()

    titles: Dict[str, Dict[str, Any]] = {}
    for event in data['events']:
        title = (event.get('title') or '').strip()
        week_no = event.get('week')
        round_names = {r.get('round'): r.get('name') or '' for r in event.get('rounds') or []}
        computed = bk.compute(event, {})
        title_node = titles.setdefault(title, {'title': title, 'weeks': []})
        week_node = next((w for w in title_node['weeks'] if w['week'] == week_no), None)
        if week_node is None:
            week_node = {'week': week_no, 'vod_link': '', 'games': []}
            title_node['weeks'].append(week_node)
        for s in computed.get('series') or []:
            if not s.get('games') or not s.get('team_a') or not s.get('team_b'):
                continue
            nodes = []
            for idx, g in enumerate(s['games'], start=1):
                mid = bk.stats_id(g)
                if mid is None:
                    continue
                side = sides.get(mid)
                nodes.append({
                    'match_id': mid,
                    'game': f'Game {idx}',
                    'team_a_side': int(side) if side is not None else 0,
                    'winner_team': g.get('winner') if g.get('winner') in bk.SLOTS else None,
                    'forfeit': bool(g.get('forfeit')),
                    'unavailable': bool(g.get('unavailable')),
                    'context': {
                        'series_title': title,
                        'week': week_no,
                        'vod_link': s.get('vod') or '',
                        'match_vod': g.get('vod') or '',
                        'region': event.get('region') or '',
                        'team_a': s['team_a'],
                        'team_b': s['team_b'],
                        'game_label': f'Game {idx}',
                        'set_title': round_names.get(s.get('round')) or '',
                    },
                })
            if nodes:
                week_node['games'].append({
                    'team_a': s['team_a'], 'team_b': s['team_b'],
                    'match_count': len(nodes), 'matches': nodes,
                })
    out = []
    for node in titles.values():
        node['weeks'] = [w for w in node['weeks'] if w['games']]
        for w in node['weeks']:
            w['game_count'] = len(w['games'])
            w['vod_link'] = next((g['matches'][0]['context']['vod_link'] for g in w['games']
                                  if g['matches'][0]['context']['vod_link']), '')
        node['week_count'] = len(node['weeks'])
        if node['weeks']:
            out.append(node)
    return {'series': out}


def place_edit(original_id: int, *, title: str, week: Optional[int], region: str, set_title: str,
               team_a: str, team_b: str, vod: str, match_vod: str, match_id: int, winner: Optional[str],
               forfeit: bool) -> None:
    """Apply a MatchAdmin edit of one game to brackets.json (moving it if its event/teams changed)."""
    with _brackets_lock:
        data = _load()
        existing = None
        for e in data['events']:
            for s in e.get('series') or []:
                for g in s.get('games') or []:
                    if original_id in (bk.stats_id(g), g.get('match_id')):
                        existing = g
        if existing is None:
            raise ValueError(f'Match {original_id} was not found in brackets.json')
        game = dict(existing)
        game.pop('forfeit', None)
        if forfeit:
            game['forfeit'] = True
            game['match_id'] = None
            game['placeholder_id'] = match_id
            game.pop('unavailable', None)
        elif bk.is_placeholder(existing):
            if game.get('match_id') == game.get('placeholder_id'):
                game['match_id'] = match_id
            game['placeholder_id'] = match_id
        else:
            game['match_id'] = match_id
        if winner in bk.SLOTS:
            game['winner'] = winner
        if match_vod:
            game['vod'] = match_vod
        else:
            game.pop('vod', None)
        # A winner stored for the old team order must be re-read against the new names.
        place_game(data, title=title, week=week, region=region, set_title=set_title,
                   team_a=team_a, team_b=team_b, vod=vod, game=game, old_id=original_id)
        _save(data)
