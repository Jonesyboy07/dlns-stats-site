from __future__ import annotations

import json
import os
import platform
import re
import subprocess
import sys
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests
from flask import Blueprint, render_template, current_app, jsonify, request
from ..cache import cache
from ..utils import demo_on_submit
from ..utils.auth import has_submit_perms, require_admin, get_current_user, get_all_privileged_users, is_admin, require_submit_perms, require_owners, is_owner_or_co_owner
from ...main import (
    SkipMatchSilent,
    STEAM_API_KEY,
    db_connect,
    db_init,
    fetch_match_metadata,
    ingest_match_extras,
    ingest_match_damage_sources,
    ingest_player_deaths,
    ingest_match_objectives,
    ingest_match_mid_boss,
    ingest_player_paths,
    load_json,
    match_child_tables,
    parse_time_to_iso,
    recompute_user_stats_bulk,
    resolve_names_with_cache,
    save_json,
    team_from_slot,
    upsert_match,
    upsert_player,
    upsert_user,
)

admin_bp = Blueprint('admin', __name__, url_prefix='/admin')

_jobs: Dict[str, Dict[str, Any]] = {}
_jobs_lock = threading.Lock()

def _set_job(job_id: str, **updates: Any) -> None:
    with _jobs_lock:
        existing = _jobs.get(job_id, {})
        existing.update(updates)
        _jobs[job_id] = existing


def _normalize_name(value: str) -> str:
    return (value or "").strip().lower()


def _winner_hint_to_team_a_side(
    winner_hint: Optional[str],
    team_a: str,
    team_b: str,
    api_winning_team: Optional[int],
) -> Optional[int]:
    if winner_hint is None:
        return None
    if api_winning_team not in (0, 1):
        return None

    winner = _normalize_name(winner_hint)
    winner = winner.replace("-", " ")
    a = _normalize_name(team_a)
    b = _normalize_name(team_b)

    # Winner input represents the set team identity, not in-game side color.
    if winner in {"team_a", "team a", "a", a}:
        return int(api_winning_team)
    if winner in {"team_b", "team b", "b", b}:
        return 1 - int(api_winning_team)
    return None


def _detect_team_a_side_from_history(
    conn: sqlite3.Connection,
    players: List[Dict[str, Any]],
    team_a: str,
) -> Optional[int]:
    rows = conn.execute(
        """
        SELECT DISTINCT p.account_id
        FROM players p
        JOIN matches m ON m.match_id = p.match_id
        WHERE m.event_team_a = ?
        """,
        (team_a,),
    ).fetchall()
    if not rows:
        return None

    known_ids = {int(r[0]) for r in rows if r[0] is not None}
    if not known_ids:
        return None

    amber_count = 0
    sapphire_count = 0
    for p in players:
        account_id = p.get("account_id")
        if account_id is None:
            continue
        try:
            aid = int(account_id)
        except Exception:
            continue
        if aid not in known_ids:
            continue
        side = team_from_slot(p.get("player_slot"))
        if side == 0:
            amber_count += 1
        elif side == 1:
            sapphire_count += 1

    total = amber_count + sapphire_count
    if total < 2:
        return None
    return 0 if amber_count >= sapphire_count else 1


class _RetryableSubmitError(Exception):
    pass


def _run_bulk_submit_job(job_id: str, payload: Dict[str, Any], app_obj: Any, *, track_job: bool = True) -> Dict[str, Any]:
    def update(**values: Any) -> None:
        if track_job:
            _set_job(job_id, **values)

    try:
        with app_obj.app_context():
            update(status="running", message="Processing matches")

            db_path = Path(current_app.config.get("DB_PATH", "./data/dlns.sqlite3"))
            conn = db_connect(db_path)
            try:
                db_init(conn)
                user_cache_path = db_path.parent / "user_cache.json"
                user_cache = load_json(user_cache_path, {}) or {}
                avatar_cache_path = db_path.parent / "avatar_cache.json"
                avatar_cache = load_json(avatar_cache_path, {}) or {}

                series_title = payload["title"]
                week = payload.get("week")
                if week is not None:
                    try:
                        week = int(week)
                    except Exception:
                        week = None
                raw_vod_links = payload.get("vod_links") or []
                vod_links = [
                    {"title": (v.get("title") or "").strip(), "url": (v.get("url") or "").strip()}
                    for v in raw_vod_links
                    if isinstance(v, dict) and (v.get("url") or "").strip()
                ]
                sets = payload["sets"]

                account_ids: set[int] = set()
                matches_for_json: List[Dict[str, Any]] = []
                timeline_failures: List[int] = []
                ingested_ids: List[int] = []  # real games saved, for demo parsing

                for set_item in sets:
                    team_a = set_item["team_a"]
                    team_b = set_item["team_b"]
                    matches = set_item["matches"]
                    set_vod_link = (set_item.get("vod_link") or "").strip()
                    set_region = (set_item.get("region") or "").strip()
                    set_title = (set_item.get("set_title") or "").strip()
                    for idx, match in enumerate(matches, start=1):
                        raw_mid = match.get("match_id")
                        winner_hint = match.get("winner")
                        game_label = (match.get("game") or f"Game {idx}").strip()
                        is_skip = bool(match.get("skip"))
                        is_forfeit = bool(match.get("forfeit"))
    
                        if is_skip or is_forfeit:
                            skip_match_id = int(raw_mid) if raw_mid not in (None, "") else None
                            # Resolve winner to winning_team (team_a_side fixed at 0)
                            winner_norm = (winner_hint or "").strip().lower().replace("-", " ")
                            a_norm = team_a.strip().lower()
                            if winner_norm in {"team_a", "team a", "a", a_norm}:
                                placeholder_winning_team, placeholder_side = 0, 0
                            else:
                                placeholder_winning_team, placeholder_side = 1, 0
                            # Generate unique negative match_id if none provided
                            if skip_match_id is None:
                                import time as _time
                                skip_match_id = -(int(_time.time() * 1000) % (10 ** 12))
                            # Only insert a placeholder row for negative (synthetic) IDs.
                            # If the user provided a real positive match_id, don't overwrite
                            # whatever real data already exists in the DB.
                            if skip_match_id < 0:
                                placeholder_mi = {
                                    "match_id": skip_match_id,
                                    "duration_s": None,
                                    "winning_team": placeholder_winning_team,
                                    "match_outcome": None,
                                    "game_mode": None,
                                    "match_mode": None,
                                    "start_time": None,
                                    "players": [],
                                }
                                upsert_match(
                                    conn,
                                    placeholder_mi,
                                    event_title=series_title,
                                    event_week=week,
                                    event_team_a=team_a,
                                    event_team_b=team_b,
                                    event_game=game_label,
                                    event_team_a_ingame_side=placeholder_side,
                                    match_vod=set_vod_link or None,
                                    event_region=set_region or None,
                                )
                            matches_for_json.append(
                                {
                                    "team_a": team_a,
                                    "team_b": team_b,
                                    "match_id": skip_match_id,
                                    "game_label": game_label,
                                    "team_a_side": placeholder_side,
                                    "set_vod_link": set_vod_link,
                                    "region": set_region,
                                    "set_title": set_title,
                                    "forfeit": is_forfeit,
                                    "raw_match_id": int(raw_mid) if raw_mid not in (None, "") else None,
                                    "winner_slot": "team_a" if placeholder_winning_team == placeholder_side else "team_b",
                                    # N/A: private or unfetchable match, recorded without API data.
                                    "unavailable": is_skip and not is_forfeit,
                                }
                            )
                            continue
    
                        match_id = int(raw_mid)
                        try:
                            mi = fetch_match_metadata(match_id)
                        except SkipMatchSilent:
                            raise _RetryableSubmitError(f"Match {match_id} is not indexed by the API yet.")
                        except requests.RequestException as exc:
                            response = exc.response
                            if response is None or response.status_code in (404, 429) or response.status_code >= 500:
                                raise _RetryableSubmitError(f"Match {match_id} could not be fetched: {exc}") from exc
                            raise
    
                        players = mi.get("players") or []
                        if not isinstance(players, list) or not players:
                            raise _RetryableSubmitError(f"Match {match_id} returned no players.")
                        if mi.get("match_id") != match_id:
                            raise ValueError(f"Match API returned a different match ID for {match_id}.")
    
                        # Resolve player names so user rows are not overwritten as "Unknown".
                        player_account_ids: List[int] = []
                        for player in players:
                            account_id = player.get("account_id")
                            if account_id is None:
                                continue
                            try:
                                player_account_ids.append(int(account_id))
                            except Exception:
                                pass
    
                        name_by_id: Dict[int, str] = {}
                        if STEAM_API_KEY and player_account_ids:
                            try:
                                name_by_id = resolve_names_with_cache(player_account_ids, user_cache, STEAM_API_KEY, avatar_cache)
                            except Exception:
                                # Non-fatal: ingest should still continue with existing DB/cache names.
                                name_by_id = {}
    
                        if player_account_ids:
                            placeholders = ",".join("?" * len(player_account_ids))
                            rows = conn.execute(
                                f"SELECT account_id, persona_name, avatar_url FROM users WHERE account_id IN ({placeholders})",
                                tuple(player_account_ids),
                            ).fetchall()
                            for row in rows:
                                try:
                                    aid = int(row[0])
                                except Exception:
                                    continue
                                pname = row[1]
                                if pname:
                                    name_by_id.setdefault(aid, str(pname))
                                # Seed avatar_cache from DB so we don't re-fetch unnecessarily
                                av = row[2]
                                if av:
                                    avatar_cache.setdefault(str(aid), str(av))
    
                        fill_missing = bool(payload.get("fill_missing"))
                        if fill_missing and not conn.in_transaction:
                            conn.execute("BEGIN IMMEDIATE")
                        existing = conn.execute(
                            "SELECT event_team_a_ingame_side FROM matches WHERE match_id=?", (match_id,)
                        ).fetchone() if fill_missing else None
                        side = existing[0] if existing and existing[0] in (0, 1) else _winner_hint_to_team_a_side(
                            winner_hint,
                            team_a,
                            team_b,
                            mi.get("winning_team"),
                        )
                        if side is None:
                            side = _detect_team_a_side_from_history(conn, players, team_a)
                        if side is None:
                            raise ValueError(
                                f"Could not determine team_a_side for match {match_id}. "
                                "Set winner explicitly for this match (team name, amber, or sapphire)."
                            )
    
                        upsert_match(
                            conn,
                            mi,
                            event_title=series_title,
                            event_week=week,
                            event_team_a=team_a,
                            event_team_b=team_b,
                            event_game=game_label,
                            event_team_a_ingame_side=side,
                            match_vod=set_vod_link or None,
                            event_region=set_region or None,
                            only_fill_missing=fill_missing,
                        )
    
                        winning_team = mi.get("winning_team")
                        for player in players:
                            account_id = player.get("account_id")
                            if account_id is not None:
                                try:
                                    account_ids.add(int(account_id))
                                except Exception:
                                    pass
                            if fill_missing and conn.execute(
                                "SELECT 1 FROM players WHERE match_id=? AND player_slot=?",
                                (match_id, player.get("player_slot")),
                            ).fetchone():
                                continue
                            upsert_player(conn, match_id, player, winning_team, name_by_id)
                        ingested_ids.append(match_id)

                        # The timeline, map replay and damage pages read rows that only
                        # this ingest writes; without it a game saved here looks empty
                        # there. The metadata was already fetched, so it costs nothing.
                        # A failure is reported in the job message rather than losing
                        # the submission, and -timelinebackfill repairs it later.
                        try:
                            if fill_missing:
                                for table, ingest in (
                                    ("player_damage_sources", ingest_match_damage_sources),
                                    ("player_deaths", ingest_player_deaths),
                                    ("match_objectives", ingest_match_objectives),
                                    ("match_mid_boss", ingest_match_mid_boss),
                                    ("match_player_paths", ingest_player_paths),
                                ):
                                    if not conn.execute(f"SELECT 1 FROM {table} WHERE match_id=? LIMIT 1", (match_id,)).fetchone():
                                        ingest(conn, match_id, mi)
                            else:
                                ingest_match_extras(conn, match_id, mi)
                        except Exception:
                            timeline_failures.append(match_id)
                            app_obj.logger.exception("Timeline ingest failed for match %s", match_id)
    
                        # Persist user rows (including avatar_url) to DB
                        for aid in account_ids:
                            upsert_user(conn, int(aid), name_by_id.get(int(aid)) or user_cache.get(str(aid)), avatar_cache.get(str(aid)))
    
                        matches_for_json.append(
                            {
                                "team_a": team_a,
                                "team_b": team_b,
                                "match_id": match_id,
                                "game_label": game_label,
                                "team_a_side": int(side),
                                "set_vod_link": set_vod_link,
                                "region": set_region,
                                "set_title": set_title,
                                "winner_slot": "team_a" if mi.get("winning_team") == int(side) else "team_b",
                                "series_game_number": match.get("series_game_number"),
                            }
                        )
    
                recompute_user_stats_bulk(conn, list(account_ids))
                conn.commit()
            finally:
                conn.close()

            try:
                save_json(user_cache_path, user_cache)
                save_json(avatar_cache_path, avatar_cache)
            except Exception:
                pass

            if not payload.get("bracket_saved"):
                from . import brackets as brackets_mod
                brackets_mod.record_items(series_title, week, vod_links, matches_for_json,
                                          preserve_existing=bool(payload.get("fill_missing")))
            skipped = sum(1 for s in sets for m in s.get("matches", []) if m.get("skip"))
            ingested = len(matches_for_json) - skipped
            msg = f"Ingested {ingested} match{'es' if ingested != 1 else ''}"
            if skipped:
                msg += f", skipped {skipped} N/A"
            msg += "."
            if timeline_failures:
                listed = ", ".join(str(m) for m in timeline_failures[:10])
                more = f" (+{len(timeline_failures) - 10} more)" if len(timeline_failures) > 10 else ""
                msg += (
                    f" Timeline data failed for {len(timeline_failures)} match(es): {listed}{more}."
                    " Run -timelinebackfill to fill them."
                )
            # After the commit, so the parser's own connection sees the new games. It
            # runs on its own thread: the save is reported done without waiting for it,
            # and the outcome lands on the job as `demo`.
            demo_note = None
            try:
                demo_note = demo_on_submit.start(
                    app_obj,
                    db_path,
                    ingested_ids,
                    on_update=(lambda result: update(demo=result)) if track_job else None,
                )
            except Exception:
                app_obj.logger.exception("Could not start demo parsing after submit")
            if demo_note:
                msg += " " + demo_note
            update(status="done", message=msg)
            return {"status": "done", "message": msg, "retryable": False}
    except Exception as e:
        app_obj.logger.exception("Bulk match submit failed")
        update(status="error", message=str(e))
        return {"status": "error", "message": str(e), "retryable": isinstance(e, _RetryableSubmitError)}

@admin_bp.route('/')
@require_admin
def admin_panel():
    """Main admin panel"""
    user = get_current_user()
    privileged_users = get_all_privileged_users()
    
    # Get some basic stats
    from .db_api import get_ro_conn
    
    stats = {}
    try:
        with get_ro_conn() as conn:
            # Check what tables exist first
            tables = conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            table_names = [t[0] for t in tables]
            
            # Total matches
            if 'matches' in table_names:
                stats['total_matches'] = conn.execute("SELECT COUNT(*) FROM matches").fetchone()[0]
            else:
                stats['total_matches'] = 0
            
            # Total unique players - check if match_players exists, otherwise use users table
            if 'match_players' in table_names:
                stats['total_players'] = conn.execute("SELECT COUNT(DISTINCT account_id) FROM match_players").fetchone()[0]
            elif 'users' in table_names:
                stats['total_players'] = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            else:
                stats['total_players'] = 0
            
            # Recent matches (last 7 days)
            if 'matches' in table_names:
                stats['recent_matches'] = conn.execute(
                    "SELECT COUNT(*) FROM matches WHERE created_at > datetime('now', '-7 days')"
                ).fetchone()[0]
            else:
                stats['recent_matches'] = 0
            
    except Exception as e:
        current_app.logger.error(f"Error getting admin stats: {e}")
        stats = {'total_matches': 0, 'total_players': 0, 'recent_matches': 0}
    
    return render_template(
        'admin/panel.html',
        privileged_users=privileged_users,
        user=user,
        can_manage_cdn=is_owner_or_co_owner(user.get('id')) if user else False,
        stats=stats
    )

@admin_bp.route('/users')
@require_admin
def manage_users():
    """View privileged users (read-only since they're managed via environment)"""
    privileged_users = get_all_privileged_users()
    
    return render_template('admin/users.html', privileged_users=privileged_users)

@admin_bp.route('/logs')
@require_admin
def view_logs():
    """View system logs"""
    # You can implement log viewing here
    # For now, just return a placeholder
    return render_template('admin/logs.html')


@admin_bp.route('/matches')
@require_submit_perms
def admin_matches_page():
    return render_template('react.html', page='match_admin')


@admin_bp.route('/match/bulk-submit', methods=['POST'])
@require_submit_perms
def admin_bulk_submit():
    payload = request.get_json(silent=True) or {}
    title = (payload.get('title') or '').strip()
    week = payload.get('week')
    sets = payload.get('sets')

    if not title:
        return jsonify({'ok': False, 'error': 'Title is required'}), 400
    if week is None:
        week = None
    else:
        try:
            week = int(week)
        except Exception:
            week = None
    if not isinstance(sets, list) or not sets:
        return jsonify({'ok': False, 'error': 'At least one set is required'}), 400

    for set_idx, set_item in enumerate(sets, start=1):
        team_a = (set_item.get('team_a') or '').strip()
        team_b = (set_item.get('team_b') or '').strip()
        matches = set_item.get('matches')
        if not team_a or not team_b:
            return jsonify({'ok': False, 'error': 'Each set needs team_a and team_b'}), 400
        if not isinstance(matches, list) or not matches:
            return jsonify({'ok': False, 'error': 'Each set needs at least one match'}), 400
        for match_idx, m in enumerate(matches, start=1):
            if m.get('skip') or m.get('forfeit'):
                # N/A / forfeited matches: winner still required, match_id optional
                winner = (m.get('winner') or '').strip()
                if not winner:
                    label = 'forfeited' if m.get('forfeit') else 'N/A'
                    return jsonify({'ok': False, 'error': f'Set {set_idx}, match {match_idx}: winner is required even for {label} matches.'}), 400
                if _winner_hint_to_team_a_side(winner, team_a, team_b, 0) is None:
                    return jsonify({'ok': False, 'error': f'Set {set_idx}, match {match_idx}: invalid winner "{winner}". Accepted: {team_a}, {team_b}, Team A, Team B, A, B.'}), 400
                continue
            try:
                int(m.get('match_id'))
            except Exception:
                return jsonify({'ok': False, 'error': 'Every non-skipped match requires a numeric match_id'}), 400

            winner = (m.get('winner') or '').strip()
            if not winner:
                return jsonify(
                    {
                        'ok': False,
                        'error': (
                            f'Set {set_idx}, match {match_idx}: winner is required. '
                            f'Use team names ({team_a}/{team_b}) or Team A / Team B.'
                        ),
                    }
                ), 400

            if _winner_hint_to_team_a_side(winner, team_a, team_b, 0) is None:
                return jsonify(
                    {
                        'ok': False,
                        'error': (
                            f'Set {set_idx}, match {match_idx}: invalid winner "{winner}". '
                            f'Accepted values are {team_a}, {team_b}, Team A, Team B, A, B.'
                        ),
                    }
                ), 400

    job_id = str(uuid.uuid4())
    _set_job(job_id, status='queued', message='Queued', submitted=len(sets))
    app_obj = current_app._get_current_object()
    thread = threading.Thread(
        target=_run_bulk_submit_job,
        args=(job_id, {'title': title, 'week': week, 'vod_links': payload.get('vod_links') or [], 'sets': sets}, app_obj),
        daemon=True,
    )
    thread.start()
    return jsonify({'ok': True, 'job_id': job_id})


@admin_bp.route('/match/preview', methods=['POST'])
@require_submit_perms
def admin_match_preview():
    payload = request.get_json(silent=True) or {}
    raw_match_id = payload.get('match_id')

    try:
        match_id = int(raw_match_id)
    except Exception:
        return jsonify({'ok': False, 'error': 'match_id must be numeric'}), 400

    try:
        mi = fetch_match_metadata(match_id)
    except SkipMatchSilent:
        return jsonify({'ok': False, 'error': f'Match {match_id} is not indexed by the API yet.'}), 404
    except Exception as e:
        return jsonify({'ok': False, 'error': str(e)}), 500

    players = mi.get('players') or []
    if not isinstance(players, list):
        players = []

    start_iso = parse_time_to_iso(
        mi.get('start_time')
        or mi.get('started_at')
        or mi.get('start')
        or mi.get('startTime')
        or mi.get('match_start_time')
    )

    preview_players = []
    for p in players:
        preview_players.append({
            'account_id': p.get('account_id'),
            'player_slot': p.get('player_slot'),
            'team': team_from_slot(p.get('player_slot')),
            'hero_id': p.get('hero_id'),
        })

    return jsonify(
        {
            'ok': True,
            'preview': {
                'match_id': match_id,
                'start_time': start_iso,
                'duration_s': mi.get('duration_s'),
                'winning_team': mi.get('winning_team'),
                'players': preview_players,
            },
        }
    )


@admin_bp.route('/match/job/<job_id>')
@require_submit_perms
def admin_match_job(job_id: str):
    with _jobs_lock:
        job = _jobs.get(job_id)
    if not job:
        return jsonify({'ok': False, 'error': 'Job not found'}), 404
    return jsonify({'ok': True, **job})


@admin_bp.route('/match/backfill-names', methods=['POST'])
@require_admin
def admin_backfill_unknown_names():
    db_path = Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))
    user_cache_path = db_path.parent / 'user_cache.json'
    user_cache = load_json(user_cache_path, {}) or {}
    avatar_cache_path = db_path.parent / 'avatar_cache.json'
    avatar_cache = load_json(avatar_cache_path, {}) or {}

    conn: Optional[sqlite3.Connection] = None
    try:
        conn = db_connect(db_path)
        db_init(conn)

        unknown_rows = conn.execute(
            '''
            SELECT account_id
            FROM users
            WHERE account_id IS NOT NULL
              AND (
                persona_name IS NULL
                OR TRIM(persona_name) = ''
                OR LOWER(TRIM(persona_name)) IN ('unknown', 'unknown player')
              )
            '''
        ).fetchall()

        missing_rows = conn.execute(
            '''
            SELECT DISTINCT p.account_id
            FROM players p
            LEFT JOIN users u ON u.account_id = p.account_id
            WHERE p.account_id IS NOT NULL
              AND u.account_id IS NULL
            '''
        ).fetchall()

        candidate_ids: List[int] = []
        seen_ids: set[int] = set()
        for row in unknown_rows + missing_rows:
            aid = row[0]
            if aid is None:
                continue
            try:
                account_id = int(aid)
            except Exception:
                continue
            if account_id in seen_ids:
                continue
            seen_ids.add(account_id)
            candidate_ids.append(account_id)

        if not candidate_ids:
            if conn is not None:
                conn.close()
            return jsonify({
                'ok': True,
                'message': 'No unknown player names found.',
                'checked': 0,
                'updated': 0,
                'remaining': 0,
            })

        name_by_id: Dict[int, str] = {}
        for account_id in candidate_ids:
            cached_name = user_cache.get(str(account_id))
            if isinstance(cached_name, str):
                cleaned = cached_name.strip()
                if cleaned and cleaned.lower() not in {'unknown', 'unknown player'}:
                    name_by_id[account_id] = cleaned

        unresolved = [aid for aid in candidate_ids if aid not in name_by_id]
        if unresolved and STEAM_API_KEY:
            try:
                resolved = resolve_names_with_cache(unresolved, user_cache, STEAM_API_KEY, avatar_cache)
                for account_id, persona_name in (resolved or {}).items():
                    cleaned = str(persona_name or '').strip()
                    if cleaned and cleaned.lower() not in {'unknown', 'unknown player'}:
                        name_by_id[int(account_id)] = cleaned
            except Exception:
                current_app.logger.exception('Backfill name resolution failed')

        updated = 0
        for account_id, persona_name in name_by_id.items():
            upsert_user(conn, account_id, persona_name, avatar_cache.get(str(account_id)))
            updated += 1

        conn.commit()
        conn.close()

        try:
            save_json(user_cache_path, user_cache)
            save_json(avatar_cache_path, avatar_cache)
        except Exception:
            pass

        return jsonify({
            'ok': True,
            'message': f'Updated {updated} player names.',
            'checked': len(candidate_ids),
            'updated': updated,
            'remaining': max(0, len(candidate_ids) - updated),
        })
    except Exception as e:
        if conn is not None:
            conn.rollback()
            conn.close()
        current_app.logger.exception('Backfill unknown names failed')
        return jsonify({'ok': False, 'error': str(e)}), 500


def _run_backfill_items_job(job_id: str, match_ids: List[int], app_obj: Any) -> None:
    try:
        with app_obj.app_context():
            db_path = Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))
            conn = db_connect(db_path)
            try:
                db_init(conn)
                total = len(match_ids)
                updated_matches = 0
                updated_players = 0
                skipped = 0
                errors = 0

                for idx, match_id in enumerate(match_ids, start=1):
                    _set_job(job_id, status='running', message=f'Processing {idx}/{total} — match {match_id}')
                    try:
                        mi = fetch_match_metadata(match_id)
                    except SkipMatchSilent:
                        skipped += 1
                        continue
                    except Exception as e:
                        app_obj.logger.warning('Backfill items: failed to fetch match %s: %s', match_id, e)
                        errors += 1
                        continue

                    players = mi.get('players') or []
                    if not players:
                        skipped += 1
                        continue

                    winning_team = mi.get('winning_team')
                    match_updated = False
                    for player in players:
                        account_id = player.get('account_id')
                        if account_id is None:
                            continue

                        raw_items = player.get('items') or []
                        # Store raw items for catalog-based classification in /build endpoint
                        raw_items_json = json.dumps(raw_items) if raw_items else None

                        conn.execute(
                            '''
                            UPDATE players
                            SET raw_items_json = ?
                            WHERE match_id = ? AND account_id = ?
                            ''',
                            (raw_items_json, match_id, account_id),
                        )
                        updated_players += 1
                        match_updated = True

                    if match_updated:
                        updated_matches += 1

                conn.commit()
            finally:
                conn.close()

            # Clear Flask's in-memory cache so the /build and /items endpoints
            # serve fresh data on the next request instead of stale cached responses.
            try:
                cache.clear()
            except Exception:
                pass

            msg = f'Done. Updated {updated_players} players across {updated_matches} matches.'
            if skipped:
                msg += f' Skipped {skipped} (not indexed).'
            if errors:
                msg += f' {errors} fetch errors.'
            _set_job(job_id, status='done', message=msg,
                     updated_matches=updated_matches, updated_players=updated_players,
                     skipped=skipped, errors=errors)
    except Exception as e:
        app_obj.logger.exception('Backfill items job failed')
        _set_job(job_id, status='error', message=str(e))


@admin_bp.route('/match/backfill-items', methods=['POST'])
@require_admin
def admin_backfill_items():
    """Re-fetch item/ability data from the API for all matches that are missing it."""
    db_path = Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))
    payload = request.get_json(silent=True) or {}

    conn: Optional[sqlite3.Connection] = None
    try:
        conn = db_connect(db_path)
        db_init(conn)

        # If specific match IDs provided, use those; otherwise find all matches
        # where at least one player is missing item_build data.
        explicit_ids = payload.get('match_ids')
        if isinstance(explicit_ids, list) and explicit_ids:
            try:
                match_ids = [int(m) for m in explicit_ids]
            except Exception:
                conn.close()
                return jsonify({'ok': False, 'error': 'match_ids must be numeric'}), 400
        else:
            rows = conn.execute(
                '''
                SELECT DISTINCT match_id FROM players
                WHERE match_id > 0
                  AND (raw_items_json IS NULL OR raw_items_json = '[]')
                ORDER BY match_id DESC
                '''
            ).fetchall()
            match_ids = [int(r[0]) for r in rows]

        conn.close()
    except Exception as e:
        if conn is not None:
            conn.close()
        return jsonify({'ok': False, 'error': str(e)}), 500

    if not match_ids:
        return jsonify({'ok': True, 'message': 'No matches need backfilling.', 'job_id': None})

    job_id = str(uuid.uuid4())
    _set_job(job_id, status='queued', message=f'Queued — {len(match_ids)} matches to process', total=len(match_ids))
    app_obj = current_app._get_current_object()
    thread = threading.Thread(
        target=_run_backfill_items_job,
        args=(job_id, match_ids, app_obj),
        daemon=True,
    )
    thread.start()
    return jsonify({'ok': True, 'job_id': job_id, 'total': len(match_ids)})


@admin_bp.route('/match/tree')
@require_submit_perms
def admin_match_tree():
    from . import brackets as brackets_mod
    return jsonify({'ok': True, **brackets_mod.build_tree()})


@admin_bp.route('/match/edit', methods=['PATCH'])
@require_submit_perms
def admin_match_edit():
    payload = request.get_json(silent=True) or {}

    forfeit = bool(payload.get('forfeit'))
    raw_match_id = payload.get('match_id')
    if raw_match_id in (None, ''):
        if not forfeit:
            return jsonify({'ok': False, 'error': 'match_id is required unless match is forfeited'}), 400
        match_id: Optional[int] = None
    else:
        try:
            match_id = int(raw_match_id)
        except Exception:
            return jsonify({'ok': False, 'error': 'match_id must be numeric'}), 400

    try:
        fallback_id = match_id if match_id is not None else payload.get('match_id')
        current_match_id = int(payload.get('original_match_id') if payload.get('original_match_id') is not None else fallback_id)
    except Exception:
        return jsonify({'ok': False, 'error': 'original_match_id must be numeric'}), 400

    series_title = (payload.get('series_title') or '').strip()
    team_a = (payload.get('team_a') or '').strip()
    team_b = (payload.get('team_b') or '').strip()
    game_label = (payload.get('game_label') or '').strip()
    vod_link = (payload.get('vod_link') or '').strip()
    match_vod = (payload.get('match_vod') or '').strip()
    region = (payload.get('region') or '').strip()
    set_title = (payload.get('set_title') or '').strip()

    if not series_title:
        return jsonify({'ok': False, 'error': 'series_title is required'}), 400
    if not team_a or not team_b:
        return jsonify({'ok': False, 'error': 'team_a and team_b are required'}), 400
    if not game_label:
        return jsonify({'ok': False, 'error': 'game_label is required'}), 400

    try:
        week = int(payload.get('week'))
    except Exception:
        return jsonify({'ok': False, 'error': 'week must be numeric'}), 400

    try:
        team_a_side = int(payload.get('team_a_side'))
    except Exception:
        return jsonify({'ok': False, 'error': 'team_a_side must be 0 or 1'}), 400
    if team_a_side not in (0, 1):
        return jsonify({'ok': False, 'error': 'team_a_side must be 0 or 1'}), 400

    winner_team = payload.get('winner_team')
    if winner_team is not None:
        winner_team = str(winner_team).strip().lower()
        if winner_team not in ('team_a', 'team_b'):
            return jsonify({'ok': False, 'error': 'winner_team must be team_a or team_b'}), 400

    db_path = Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = db_connect(db_path)
        db_init(conn)

        row = conn.execute('SELECT 1 FROM matches WHERE match_id = ?', (current_match_id,)).fetchone()
        if not row:
            conn.close()
            return jsonify({'ok': False, 'error': f'Match {current_match_id} not found in DB'}), 404

        if match_id is None:
            match_id = -int(time.time() * 1000)
            while conn.execute('SELECT 1 FROM matches WHERE match_id = ?', (match_id,)).fetchone():
                match_id -= 1

        renaming = current_match_id != match_id
        if renaming:
            existing = conn.execute('SELECT 1 FROM matches WHERE match_id = ?', (match_id,)).fetchone()
            if existing:
                conn.close()
                return jsonify({'ok': False, 'error': f'Match ID {match_id} already exists'}), 400

            # Moving a primary key: every per-match table (match_child_tables, read
            # from the schema so a new table cannot be missed) references
            # matches(match_id) with ON DELETE CASCADE but no ON UPDATE CASCADE,
            # and SQLite enforces foreign keys per statement unless they are
            # deferred. Take explicit control of the transaction so
            # PRAGMA defer_foreign_keys applies (it is a no-op outside a
            # transaction), then move the parent and every child row before the
            # check runs at COMMIT.
            if conn.in_transaction:
                conn.commit()
            conn.isolation_level = None
            conn.execute('BEGIN')
            conn.execute('PRAGMA defer_foreign_keys = ON')

        conn.execute(
            '''
            UPDATE matches
            SET match_id = ?,
                event_title = ?,
                event_week = ?,
                event_team_a = ?,
                event_team_b = ?,
                event_game = ?,
                event_team_a_ingame_side = ?,
                match_vod = ?,
                event_region = ?
            WHERE match_id = ?
            ''',
            (match_id, series_title, week, team_a, team_b, game_label, team_a_side, match_vod or None, region or None, current_match_id),
        )

        if renaming:
            for table in match_child_tables(conn):
                conn.execute(
                    f'UPDATE "{table}" SET match_id = ? WHERE match_id = ?',
                    (match_id, current_match_id),
                )

        if winner_team is not None:
            winning_team = team_a_side if winner_team == 'team_a' else (1 - team_a_side)
            conn.execute(
                'UPDATE matches SET winning_team = ? WHERE match_id = ?',
                (int(winning_team), match_id),
            )
            conn.execute(
                '''
                UPDATE players
                SET result = CASE
                    WHEN team IS NULL THEN NULL
                    WHEN team = ? THEN 'Win'
                    ELSE 'Loss'
                END
                WHERE match_id = ?
                ''',
                (int(winning_team), match_id),
            )

        from . import brackets as brackets_mod
        brackets_mod.place_edit(
            current_match_id,
            title=series_title, week=week, region=region, set_title=set_title,
            team_a=team_a, team_b=team_b, vod=vod_link, match_vod=match_vod,
            match_id=match_id, winner=winner_team, forfeit=forfeit,
        )
        updated = {
            "match_id": int(match_id),
            "series_title": series_title,
            "week": int(week),
            "team_a": team_a,
            "team_b": team_b,
            "game_label": game_label,
            "team_a_side": int(team_a_side),
            "vod_link": vod_link or "",
            "match_vod": match_vod or "",
            "region": region or "",
            "set_title": set_title or "",
            "forfeit": bool(forfeit),
        }

        if winner_team is not None:
            updated['winner_team'] = winner_team

        conn.commit()
        conn.close()
        return jsonify({'ok': True, 'updated': updated})
    except ValueError as e:
        if conn is not None:
            conn.rollback()
            conn.close()
        return jsonify({'ok': False, 'error': str(e)}), 404
    except Exception as e:
        if conn is not None:
            conn.rollback()
            conn.close()
        current_app.logger.exception('Match edit failed')
        return jsonify({'ok': False, 'error': str(e)}), 500


@admin_bp.route('/match/add', methods=['POST'])
@require_submit_perms
def admin_match_add():
    payload = request.get_json(silent=True) or {}

    series_title = (payload.get('series_title') or '').strip()
    team_a = (payload.get('team_a') or '').strip()
    team_b = (payload.get('team_b') or '').strip()
    game_label = (payload.get('game_label') or '').strip()
    vod_link = (payload.get('vod_link') or '').strip()
    match_vod = (payload.get('match_vod') or '').strip()
    region = (payload.get('region') or '').strip()
    set_title = (payload.get('set_title') or '').strip()

    if not series_title:
        return jsonify({'ok': False, 'error': 'series_title is required'}), 400
    if not team_a or not team_b:
        return jsonify({'ok': False, 'error': 'team_a and team_b are required'}), 400

    raw_week = payload.get('week')
    week: Optional[int] = None
    if raw_week not in (None, ''):
        try:
            week = int(raw_week)
        except Exception:
            return jsonify({'ok': False, 'error': 'week must be numeric when provided'}), 400

    if not game_label:
        game_label = 'Game 1'

    try:
        team_a_side = int(payload.get('team_a_side', 0))
    except Exception:
        return jsonify({'ok': False, 'error': 'team_a_side must be 0 or 1'}), 400
    if team_a_side not in (0, 1):
        return jsonify({'ok': False, 'error': 'team_a_side must be 0 or 1'}), 400

    winner_team = str(payload.get('winner_team') or 'team_a').strip().lower()
    if winner_team not in ('team_a', 'team_b'):
        return jsonify({'ok': False, 'error': 'winner_team must be team_a or team_b'}), 400

    forfeit = bool(payload.get('forfeit'))

    db_path = Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = db_connect(db_path)
        db_init(conn)

        new_match_id = -int(time.time() * 1000)
        while conn.execute('SELECT 1 FROM matches WHERE match_id = ?', (new_match_id,)).fetchone():
            new_match_id -= 1

        from . import brackets as brackets_mod
        with brackets_mod._brackets_lock:
            bdata = brackets_mod._load()
            while new_match_id in {i for e in bdata['events'] for i in brackets_mod.bk.match_ids(e)}:
                new_match_id -= 1
            brackets_mod.place_game(
                bdata, title=series_title, week=week, region=region, set_title=set_title,
                team_a=team_a, team_b=team_b, vod=vod_link,
                game=brackets_mod.make_game(
                    None if forfeit else new_match_id, winner_team,
                    forfeit=True, placeholder_id=new_match_id, vod=match_vod,
                ) if forfeit else brackets_mod.make_game(
                    new_match_id, winner_team, unavailable=True, placeholder_id=new_match_id, vod=match_vod,
                ),
            )
            brackets_mod._save(bdata)

        winning_team = team_a_side if winner_team == 'team_a' else (1 - team_a_side)
        placeholder_mi = {
            'match_id': int(new_match_id),
            'duration_s': None,
            'winning_team': int(winning_team),
            'match_outcome': None,
            'game_mode': None,
            'match_mode': None,
            'start_time': None,
            'players': [],
        }
        upsert_match(
            conn,
            placeholder_mi,
            event_title=series_title,
            event_week=week,
            event_team_a=team_a,
            event_team_b=team_b,
            event_game=game_label,
            event_team_a_ingame_side=team_a_side,
            match_vod=match_vod or None,
            event_region=region or None,
        )
        conn.commit()
        conn.close()

        return jsonify(
            {
                'ok': True,
                'created': {
                    'match_id': int(new_match_id),
                    'series_title': series_title,
                    'week': week,
                    'vod_link': vod_link or '',
                    'match_vod': match_vod or '',
                    'region': region or '',
                    'team_a': team_a,
                    'team_b': team_b,
                    'game_label': game_label,
                    'set_title': set_title or '',
                    'team_a_side': int(team_a_side),
                    'winner_team': winner_team,
                    'forfeit': bool(forfeit),
                },
            }
        )
    except Exception as e:
        if conn is not None:
            conn.rollback()
            conn.close()
        current_app.logger.exception('Match add failed')
        return jsonify({'ok': False, 'error': str(e)}), 500


@admin_bp.route('/api/access')
def admin_api_access():
    user = get_current_user()
    if not user:
        return jsonify({'ok': True, 'logged_in': False, 'is_admin': False, 'user': None})

    return jsonify(
        {
            'ok': True,
            'logged_in': True,
            'is_admin': bool(is_admin(user.get('id'))),
            'is_owner': bool(is_owner_or_co_owner(user.get('id'))),
            'can_submit': bool(has_submit_perms(user.get('id'))),
            'user': user,
        }
    )


_PROCESS_STARTED = time.time()


@admin_bp.route('/system')
@require_owners
def system_page():
    return render_template('react.html', page='system_admin')


_GIT_CACHE: Dict[str, Any] = {'at': 0.0, 'data': None}
_GIT_CACHE_TTL_S = 60


def _git(*args: str) -> str:
    repo_root = Path(__file__).resolve().parents[3]
    out = subprocess.run(
        ['git', *args], cwd=str(repo_root), capture_output=True, text=True, timeout=10, check=True
    )
    return out.stdout.strip()


def _github_base_url() -> str:
    try:
        url = _git('config', '--get', 'remote.origin.url')
    except Exception:
        return ''
    m = re.match(r'^(?:https?://(?:[^@/]+@)?github\.com/|git@github\.com:|ssh://git@github\.com/)([\w.-]+/[\w.-]+?)(?:\.git)?/?$', url)
    return f'https://github.com/{m.group(1)}' if m else ''


def _git_info() -> Dict[str, Any]:
    """Local HEAD and latest GitHub commit (same git remote the update script uses)."""
    now = time.time()
    if _GIT_CACHE['data'] is not None and now - _GIT_CACHE['at'] < _GIT_CACHE_TTL_S:
        return _GIT_CACHE['data']
    branch = os.getenv('UPDATE_BRANCH', 'main').strip() or 'main'
    info: Dict[str, Any] = {'branch': branch, 'local': None, 'remote': None, 'history': [], 'up_to_date': None}
    try:
        sha, date, author, subject = _git('log', '-1', '--format=%H%x1f%cI%x1f%an%x1f%s').split('\x1f', 3)
        info['local'] = {'sha': sha, 'date': date, 'author': author, 'subject': subject}
    except Exception:
        pass
    try:
        history = _git('log', '-8', '--format=%H%x1f%cI%x1f%an%x1f%s')
        for line in history.splitlines():
            parts = line.split('\x1f', 3)
            if len(parts) == 4:
                sha, date, author, subject = parts
                info['history'].append({'sha': sha, 'date': date, 'author': author, 'subject': subject})
    except Exception:
        pass
    try:
        line = _git('ls-remote', 'origin', f'refs/heads/{branch}')
        remote_sha = line.split()[0] if line else None
        if remote_sha:
            remote: Dict[str, Any] = {'sha': remote_sha}
            try:
                date, author, subject = _git('log', '-1', '--format=%cI%x1f%an%x1f%s', remote_sha).split('\x1f', 2)
                remote.update(date=date, author=author, subject=subject)
            except Exception:
                pass
            info['remote'] = remote
            if info['local']:
                info['up_to_date'] = info['local']['sha'] == remote_sha
    except Exception:
        pass
    base = _github_base_url()
    info['repository_url'] = base or None
    if base:
        for key in ('local', 'remote'):
            if info[key]:
                info[key]['url'] = f"{base}/commit/{info[key]['sha']}"
        for commit in info['history']:
            commit['url'] = f"{base}/commit/{commit['sha']}"
    _GIT_CACHE.update(at=now, data=info)
    return info


_SYSTEM_FILE_PATHS = (
    'backend/main.py',
    'backend/app/blueprints/admin.py',
    'backend/app/blueprints/db_api.py',
    'backend/app/blueprints/db/core.py',
    'backend/app/blueprints/db/matches.py',
    'backend/app/blueprints/db/users.py',
    'backend/app/blueprints/db/heroes.py',
    'backend/app/blueprints/db/teams.py',
    'backend/app/blueprints/db/stats.py',
    'backend/app/blueprints/db/items.py',
    'backend/app/blueprints/db/nightshift.py',
    'backend/app/blueprints/db/site.py',
    'backend/app/team_identity.py',
    'data/team_identities.json',
    'frontend/src/pages/SystemAdmin.jsx',
)


def _system_file_sizes(repo_root: Path) -> List[Dict[str, Any]]:
    sizes = []
    for relative_path in _SYSTEM_FILE_PATHS:
        try:
            size = (repo_root / relative_path).stat().st_size
        except OSError:
            size = None
        sizes.append({'path': relative_path, 'size_bytes': size})
    return sizes


@admin_bp.route('/api/system')
@require_owners
def system_info():
    repo_root = Path(__file__).resolve().parents[3]
    db_path = Path(current_app.config.get('DB_PATH', './data/dlns.sqlite3'))
    try:
        db_size = db_path.stat().st_size
    except OSError:
        db_size = None
    now = time.time()
    return jsonify({
        'ok': True,
        'started_at': _PROCESS_STARTED,
        'now': now,
        'uptime_s': now - _PROCESS_STARTED,
        'pid': os.getpid(),
        'python': platform.python_version(),
        'platform': platform.platform(),
        'threads': threading.active_count(),
        'db_size_bytes': db_size,
        'file_sizes': _system_file_sizes(repo_root),
        'restart_mode': _restart_service_name() or os.getenv('ADMIN_RESTART_MODE', 'respawn'),
        'git': _git_info(),
    })


def _restart_service_name() -> str:
    name = os.getenv('RESTART_SERVICE_NAME', '').strip()
    return name if re.fullmatch(r'[A-Za-z0-9@._:-]+', name) else ''


def _restart_process() -> None:
    """Restart via the configured systemd service, else relaunch/exit."""
    service = _restart_service_name()
    if service:
        cmd = ['systemctl', 'restart', service]
        if os.getenv('RESTART_USE_SUDO', '').lower() in ('1', 'true', 'yes'):
            cmd = ['sudo', '-n', *cmd]
        subprocess.Popen(cmd, start_new_session=True)
        return
    if os.getenv('ADMIN_RESTART_MODE', 'respawn') != 'exit':
        cmd = list(getattr(sys, 'orig_argv', None) or [sys.executable, *sys.argv])
        # Wait for the old process to release the port before relaunching.
        launcher = (
            'import json,subprocess,sys,time;'
            'time.sleep(3);'
            'subprocess.Popen(json.loads(sys.argv[1]), cwd=sys.argv[2])'
        )
        flags = subprocess.CREATE_NEW_CONSOLE if os.name == 'nt' else 0
        subprocess.Popen(
            [sys.executable, '-c', launcher, json.dumps(cmd), os.getcwd()],
            creationflags=flags,
            start_new_session=(os.name != 'nt'),
        )
    os._exit(0)


@admin_bp.route('/api/system/restart', methods=['POST'])
@require_owners
def system_restart():
    user = get_current_user() or {}
    current_app.logger.warning('Server restart requested by %s (%s)', user.get('username'), user.get('id'))
    threading.Timer(1.0, _restart_process).start()
    return jsonify({'ok': True, 'message': 'Restarting'})
