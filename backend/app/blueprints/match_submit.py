from __future__ import annotations

import hmac
import json
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path

from flask import Blueprint, current_app, jsonify, request

from ...main import db_connect
from ..utils.auth import require_submit_perms
from . import admin


match_submit_bp = Blueprint("match_submit", __name__, url_prefix="/api/match-submissions")
_POLL_SECONDS = 10
_LEASE_SECONDS = 600
_MAX_ID = 9223372036854775807


@match_submit_bp.after_request
def _no_store(response):
    response.headers["Cache-Control"] = "no-store"
    return response


def _connect(app):
    conn = db_connect(Path(app.config["DB_PATH"]))
    conn.execute(
        """CREATE TABLE IF NOT EXISTS api_match_submissions (
            external_id INTEGER PRIMARY KEY,
            payload TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'api',
            status TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            message TEXT NOT NULL,
            next_attempt REAL NOT NULL,
            updated_at REAL NOT NULL,
            lease_token TEXT,
            lease_until REAL
        )"""
    )
    conn.commit()
    return conn


def _authorized():
    key = current_app.config.get("DLNS_SUBMIT_KEY", "")
    if not key:
        return jsonify(ok=False, error="Match submission API is not configured"), 503
    supplied = request.headers.get("X-API-Key", "")
    if not hmac.compare_digest(supplied.encode("utf-8"), key.encode("utf-8")):
        return jsonify(ok=False, error="Invalid API key"), 401
    return None


def _validate(data, *, allow_missing_week=False):
    if not isinstance(data, dict):
        raise ValueError("A JSON object is required")
    allowed = {"match_id", "title", "week", "team_a", "team_b", "winner", "game_number",
               "region", "set_title", "vod_link"}
    if set(data) - allowed:
        raise ValueError("Unknown fields: " + ", ".join(sorted(set(data) - allowed)))
    result = {}
    for name in ("match_id", "week", "game_number"):
        value = data.get(name)
        if name == "week" and value is None and allow_missing_week:
            result[name] = None
            continue
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= _MAX_ID:
            raise ValueError(f"{name} must be a positive integer")
        result[name] = value
    for name in ("title", "team_a", "team_b", "winner", "region", "set_title", "vod_link"):
        value = data.get(name, "")
        if not isinstance(value, str) or len(value) > (2048 if name == "vod_link" else 200):
            raise ValueError(f"{name} must be a string of at most {2048 if name == 'vod_link' else 200} characters")
        result[name] = value.strip()
    if not all(result[name] for name in ("title", "team_a", "team_b", "winner")):
        raise ValueError("title, team_a, team_b and winner are required")
    if result["team_a"].casefold() == result["team_b"].casefold():
        raise ValueError("team_a and team_b must be different")
    result["winner"] = result["winner"].lower()
    if result["winner"] not in ("team_a", "team_b"):
        raise ValueError("winner must be team_a or team_b")
    return result


def _response(row):
    return {
        "ok": True, "match_id": row[0], "status": row[1], "attempts": row[2],
        "message": row[3], "next_attempt": row[4] if row[1] in ("queued", "retrying") else None,
        "updated_at": row[5],
    }


@match_submit_bp.post("")
def submit_match():
    denied = _authorized()
    if denied is not None:
        return denied
    try:
        payload = _validate(request.get_json(silent=True))
    except ValueError as exc:
        return jsonify(ok=False, error=str(exc)), 400
    serialized = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    now = time.time()
    conn = _connect(current_app)
    try:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT payload, status, source FROM api_match_submissions WHERE external_id = ?", (payload["match_id"],)
        ).fetchone()
        if existing and existing[1] == "failed" and existing[2] == "api":
            conn.execute(
                "UPDATE api_match_submissions SET payload=?, status='queued', attempts=0, message='Queued', "
                "next_attempt=?, updated_at=? WHERE external_id=?",
                (serialized, now, now, payload["match_id"]),
            )
        elif existing and existing[0] != serialized:
            conn.rollback()
            return jsonify(ok=False, error="This match ID was already submitted with different details"), 409
        if not existing:
            conn.execute(
                "INSERT INTO api_match_submissions (external_id, payload, status, message, next_attempt, updated_at) "
                "VALUES (?, ?, 'queued', 'Queued', ?, ?)",
                (payload["match_id"], serialized, now, now),
            )
        conn.commit()
        row = conn.execute(
            "SELECT external_id, status, attempts, message, next_attempt, updated_at "
            "FROM api_match_submissions WHERE external_id = ?", (payload["match_id"],)
        ).fetchone()
    finally:
        conn.close()
    return jsonify(_response(row)), 200 if existing else 202


@match_submit_bp.get("/<int:match_id>")
def submission_status(match_id):
    denied = _authorized()
    if denied is not None:
        return denied
    if match_id > _MAX_ID:
        return jsonify(ok=False, error="Submission not found"), 404
    conn = _connect(current_app)
    try:
        row = conn.execute(
            "SELECT external_id, status, attempts, message, next_attempt, updated_at "
            "FROM api_match_submissions WHERE external_id = ?", (match_id,)
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return jsonify(ok=False, error="Submission not found"), 404
    return jsonify(_response(row))


def _requeue(conn, match_id, now):
    row = conn.execute("SELECT status FROM api_match_submissions WHERE external_id=?", (match_id,)).fetchone()
    if row is None:
        return "not_found"
    if row[0] == "processing":
        return "processing"
    conn.execute(
        "UPDATE api_match_submissions SET status='queued', attempts=0, message='Queued for retry', "
        "next_attempt=?, updated_at=? WHERE external_id=?", (now, now, match_id),
    )
    return "queued"


@match_submit_bp.post("/<int:match_id>/requeue")
def requeue_match(match_id):
    denied = _authorized()
    if denied is not None:
        return denied
    if match_id > _MAX_ID:
        return jsonify(ok=False, error="Submission not found"), 404
    conn = _connect(current_app)
    try:
        conn.execute("BEGIN IMMEDIATE")
        status = _requeue(conn, match_id, time.time())
        conn.commit()
    finally:
        conn.close()
    if status != "queued":
        return jsonify(ok=False, error="Submission not found" if status == "not_found" else "Submission is processing"), 404 if status == "not_found" else 409
    start_worker(current_app._get_current_object(), force=True)
    return jsonify(ok=True, match_id=match_id, status="queued"), 202


@admin.admin_bp.post("/match/requeue")
@require_submit_perms
def admin_requeue():
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not isinstance(body.get("sets"), list) or not body["sets"]:
        return jsonify(ok=False, error="A title, week and sets are required"), 400
    entries = []
    try:
        for item in body["sets"]:
            if not isinstance(item, dict) or not isinstance(item.get("matches"), list):
                raise ValueError("Each set needs a matches list")
            for idx, match in enumerate(item["matches"], 1):
                if not isinstance(match, dict):
                    raise ValueError("Each match must be an object")
                if match.get("skip") or match.get("forfeit"):
                    continue
                a, b = item.get("team_a"), item.get("team_b")
                winner = match.get("winner")
                if not all(isinstance(v, str) for v in (a, b, winner)):
                    raise ValueError("Each match needs teams and a winner")
                side = admin._winner_hint_to_team_a_side(winner, a, b, 0)
                if side is None:
                    raise ValueError("Winner must identify team A or team B")
                entries.append(_validate({
                    "match_id": match.get("match_id"), "title": body.get("title"),
                    "week": body.get("week"), "game_number": idx,
                    "team_a": a, "team_b": b, "winner": "team_a" if side == 0 else "team_b",
                    "region": item.get("region", ""), "set_title": item.get("set_title", ""),
                    "vod_link": item.get("vod_link", ""),
                }, allow_missing_week=True))
        if not entries:
            raise ValueError("At least one real match is required")
        if len({entry["match_id"] for entry in entries}) != len(entries):
            raise ValueError("Duplicate match IDs are not allowed")
    except ValueError as exc:
        return jsonify(ok=False, error=str(exc)), 400

    conn = _connect(current_app)
    try:
        conn.execute("BEGIN IMMEDIATE")
        now = time.time()
        for data in entries:
            status = _requeue(conn, data["match_id"], now)
            if status == "processing":
                conn.rollback()
                return jsonify(ok=False, error=f"Match {data['match_id']} is processing"), 409
            if status == "not_found":
                conn.execute(
                    "INSERT INTO api_match_submissions (external_id, payload, source, status, message, next_attempt, updated_at) "
                    "VALUES (?, ?, 'website', 'queued', 'Queued for retry', ?, ?)",
                    (data["match_id"], json.dumps(data, sort_keys=True, separators=(",", ":")), now, now),
                )
        conn.commit()
    finally:
        conn.close()
    start_worker(current_app._get_current_object(), force=True)
    return jsonify(ok=True, match_ids=[data["match_id"] for data in entries], status="queued"), 202


@admin.admin_bp.get("/match/requeue/<int:match_id>")
@require_submit_perms
def admin_requeue_status(match_id):
    if match_id > _MAX_ID:
        return jsonify(ok=False, error="Submission not found"), 404
    conn = _connect(current_app)
    try:
        row = conn.execute(
            "SELECT external_id, status, attempts, message, next_attempt, updated_at "
            "FROM api_match_submissions WHERE external_id = ?", (match_id,)
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return jsonify(ok=False, error="Submission not found"), 404
    return jsonify(_response(row))


def _claim(app):
    now = time.time()
    conn = _connect(app)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE api_match_submissions SET status='retrying', message='Worker interrupted; retrying', "
            "next_attempt=?, updated_at=?, lease_token=NULL, lease_until=NULL "
            "WHERE status='processing' AND lease_until < ?", (now, now, now)
        )
        if conn.execute("SELECT 1 FROM api_match_submissions WHERE status='processing' LIMIT 1").fetchone():
            conn.commit()
            return None
        row = conn.execute(
            "SELECT external_id, payload, attempts FROM api_match_submissions "
            "WHERE status IN ('queued', 'retrying') AND next_attempt <= ? ORDER BY next_attempt, external_id LIMIT 1",
            (now,),
        ).fetchone()
        if not row:
            conn.commit()
            return None
        token = uuid.uuid4().hex
        conn.execute(
            "UPDATE api_match_submissions SET status='processing', attempts=attempts+1, message='Processing', "
            "updated_at=?, lease_token=?, lease_until=? WHERE external_id=?",
            (now, token, now + _LEASE_SECONDS, row[0]),
        )
        conn.commit()
        return row[0], json.loads(row[1]), row[2] + 1, token
    finally:
        conn.close()


def _heartbeat(app, external_id, token, stopped):
    while not stopped.wait(30):
        try:
            conn = _connect(app)
            try:
                conn.execute(
                    "UPDATE api_match_submissions SET lease_until=? WHERE external_id=? AND lease_token=?",
                    (time.time() + _LEASE_SECONDS, external_id, token),
                )
                conn.commit()
            finally:
                conn.close()
        except sqlite3.Error:
            app.logger.exception("Could not renew match submission lease for %s", external_id)


def _bracket_metadata(app, data):
    from . import brackets

    with app.app_context(), brackets._brackets_lock:
        bracket_data = brackets._load()
        for event in bracket_data["events"]:
            if data["match_id"] not in brackets.bk.match_ids(event):
                continue
            for series in brackets.bk.compute(event, {}).get("series") or []:
                for idx, game in enumerate(series.get("games") or [], 1):
                    if brackets.bk.stats_id(game) != data["match_id"]:
                        continue
                    if not series.get("team_a") or not series.get("team_b") or game.get("winner") not in ("team_a", "team_b"):
                        raise ValueError("Existing bracket game needs both teams and a winner before it can be fetched.")
                    return {
                        **data, "title": event.get("title"), "week": event.get("week"),
                        "region": event.get("region") or "", "team_a": series["team_a"],
                        "team_b": series["team_b"], "winner": game["winner"], "game_number": idx,
                        "set_title": next((r.get("name") or "" for r in event.get("rounds") or []
                                           if r.get("round") == series.get("round")), ""),
                        "vod_link": series.get("vod") or "",
                    }
        conn = db_connect(Path(app.config["DB_PATH"]))
        try:
            has_matches = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='matches'"
            ).fetchone()
            row = conn.execute(
                "SELECT event_title, event_week, event_team_a, event_team_b, event_game, "
                "event_team_a_ingame_side, winning_team, match_vod, event_region "
                "FROM matches WHERE match_id=?", (data["match_id"],)
            ).fetchone() if has_matches else None
        finally:
            conn.close()
        if row:
            title, week, team_a, team_b, game, side, winning_team, vod, region = row
            teams_changed = (
                (team_a and team_a.casefold() != data["team_a"].casefold())
                or (team_b and team_b.casefold() != data["team_b"].casefold())
            )
            if side in (0, 1) and winning_team in (0, 1):
                winner = "team_a" if side == winning_team else "team_b"
            elif teams_changed:
                raise ValueError("Existing match teams differ and its winner cannot be determined.")
            else:
                winner = data["winner"]
            game_match = re.fullmatch(r"Game\s+([1-9]\d*)", game or "", re.IGNORECASE)
            data = {
                **data, "title": title or data["title"], "week": week if week is not None else data["week"],
                "team_a": team_a or data["team_a"], "team_b": team_b or data["team_b"],
                "winner": winner, "game_number": int(game_match.group(1)) if game_match else data["game_number"],
                "vod_link": vod or data["vod_link"], "region": region or data["region"],
            }
        for event in bracket_data["events"]:
            if (brackets._norm(event.get("title")) != brackets._norm(data["title"])
                    or event.get("week") != data["week"]
                    or (data["region"] and brackets._norm(event.get("region")) != brackets._norm(data["region"]))):
                continue
            series, _ = brackets._find_series(event, data["team_a"], data["team_b"])
            if series and any(
                game.get("series_game_number", game.get("game")) == data["game_number"]
                for game in series.get("games") or []
            ):
                raise ValueError(f"Game {data['game_number']} is already occupied in this series.")
            break
    return data


def process_next(app):
    claimed = _claim(app)
    if claimed is None:
        return False
    external_id, data, attempts, token = claimed
    stopped = threading.Event()
    heartbeat = threading.Thread(target=_heartbeat, args=(app, external_id, token, stopped), daemon=True)
    heartbeat.start()
    try:
        try:
            data = _bracket_metadata(app, data)
            payload = {
                "title": data["title"], "week": data["week"], "fill_missing": True, "sets": [{
                    "team_a": data["team_a"], "team_b": data["team_b"],
                    "region": data["region"], "set_title": data["set_title"], "vod_link": data["vod_link"],
                    "matches": [{
                        "match_id": external_id, "winner": data["winner"],
                        "game": f"Game {data['game_number']}", "series_game_number": data["game_number"],
                    }],
                }],
            }
            result = admin._run_bulk_submit_job(f"api-{external_id}", payload, app, track_job=False)
            if result["status"] == "done":
                from . import brackets
                with app.app_context():
                    brackets.fill_missing_bans(external_id)
        except (ValueError, KeyError, TypeError) as exc:
            app.logger.exception("Invalid existing bracket data for match %s", external_id)
            result = {"status": "error", "message": str(exc), "retryable": False}
        except sqlite3.Error as exc:
            app.logger.exception("Could not save bracket bans for match %s", external_id)
            result = {"status": "error", "message": f"Could not save bracket bans: {exc}", "retryable": False}
        status = "done" if result["status"] == "done" else "retrying" if result["retryable"] else "failed"
        now = time.time()
        delay = min(60 * 2 ** min(attempts - 1, 5), 1800)
        conn = _connect(app)
        try:
            cursor = conn.execute(
                "UPDATE api_match_submissions SET status=?, message=?, next_attempt=?, updated_at=?, "
                "lease_token=NULL, lease_until=NULL WHERE external_id=? AND lease_token=?",
                (status, result["message"], now + delay, now, external_id, token),
            )
            conn.commit()
            if cursor.rowcount != 1:
                app.logger.error("Lost match submission lease for %s", external_id)
        finally:
            conn.close()
    finally:
        stopped.set()
        heartbeat.join()
    return True


def start_worker(app, *, force=False):
    if app.extensions.get("match_submit_worker"):
        return
    if not force and not app.config.get("DLNS_SUBMIT_KEY"):
        db_path = Path(app.config["DB_PATH"])
        if not db_path.exists():
            return
        conn = sqlite3.connect(str(db_path))
        try:
            exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='api_match_submissions'"
            ).fetchone()
        finally:
            conn.close()
        if not exists:
            return
    stopped = threading.Event()

    def run():
        while not stopped.is_set():
            try:
                if process_next(app):
                    continue
            except Exception:
                app.logger.exception("Match submission worker failed")
            stopped.wait(_POLL_SECONDS)

    thread = threading.Thread(target=run, name="match-submission-worker", daemon=True)
    app.extensions["match_submit_worker"] = {"stop": stopped, "thread": thread}
    thread.start()
