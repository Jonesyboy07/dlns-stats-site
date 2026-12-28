"""Public overlay configurations and Discord-owned saved presets."""

import json
import hashlib
import math
import re
import secrets
import sqlite3
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from pathlib import Path

from flask import Blueprint, current_app, jsonify, request

from .auth import _get_session


overlays_bp = Blueprint("overlays", __name__, url_prefix="/api/overlays")

MODES = {"matchup", "player", "score", "text", "scene", "match", "playerStats", "live", "ticker"}
ELEMENT_MODES = {"matchup", "player", "score", "text", "match", "playerStats", "live", "ticker"}
MATCH_METRICS = ("duration", "kills", "souls", "damage", "winner", "topPlayer")
PLAYER_METRICS = ("games", "wins", "kda", "kills", "deaths", "assists", "souls", "damage")
THEMES = {"dark", "light"}
LAYOUTS = {"wide", "compact"}
ACCENTS = {"violet", "cyan", "amber", "green"}
TOKEN = re.compile(r"^[A-Za-z0-9_-]{16,80}$")
PUBLIC_IDLE_SECONDS = 72 * 60 * 60
PUBLIC_WARNING_SECONDS = 12 * 60 * 60
PUBLIC_CLEANUP_SECONDS = 7 * 24 * 60 * 60
PUBLIC_TOUCH_SECONDS = 60
EXPIRED_MESSAGE = "This anonymous overlay link expired after 72 hours without use. Create a new link or sign in to save an overlay that does not expire."
_public_lock = threading.Lock()
_public_hits = {}


@contextmanager
def _db():
    path = Path(current_app.config.get("DB_PATH", "./data/dlns.sqlite3")).resolve()
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("""CREATE TABLE IF NOT EXISTS overlay_presets (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL,
            config TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        )""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_overlay_owner ON overlay_presets(owner_id)")
        conn.execute("""CREATE TABLE IF NOT EXISTS overlay_links (
            id TEXT PRIMARY KEY, config_hash TEXT NOT NULL UNIQUE, config TEXT NOT NULL,
            created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL
        )""")
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(overlay_links)")}
        if "last_used_at" not in columns:
            try:
                conn.execute("ALTER TABLE overlay_links ADD COLUMN last_used_at INTEGER")
            except sqlite3.OperationalError as error:
                if "duplicate column name" not in str(error).lower():
                    raise
            conn.execute("UPDATE overlay_links SET last_used_at = created_at WHERE last_used_at IS NULL")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_overlay_links_used ON overlay_links(last_used_at)")
        conn.execute("""CREATE TABLE IF NOT EXISTS overlay_scores (
            id TEXT PRIMARY KEY, uuid TEXT NOT NULL UNIQUE, session_hash TEXT NOT NULL,
            config TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            last_used_at INTEGER NOT NULL
        )""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_overlay_scores_used ON overlay_scores(last_used_at)")
        with conn:
            yield conn
    finally:
        conn.close()


def _owner():
    token = request.cookies.get("session_token")
    return _get_session(token) if token else None


def _text(value, limit):
    return str(value).strip()[:limit] if isinstance(value, (str, int)) and not isinstance(value, bool) else ""


def _choice(value, choices, default):
    return value if isinstance(value, str) and value in choices else default


def _score(value):
    return max(0, min(99, value)) if type(value) is int else 0


def _number(value, minimum, maximum, default):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return default
    return max(minimum, min(maximum, value))


def _color(value, default=""):
    return value if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value) else default


def _bool(value, default):
    return value if isinstance(value, bool) else default


def normalize_element(value, index):
    if not isinstance(value, dict):
        value = {}
    kind = _choice(value.get("type"), ELEMENT_MODES, "score")
    config = value.get("config") if isinstance(value.get("config"), dict) else {}
    animation = value.get("animation") if isinstance(value.get("animation"), dict) else {}
    return {
        "id": _text(value.get("id"), 64) or f"element-{index + 1}", "type": kind,
        "x": round(_number(value.get("x"), 0, 1920, 64)),
        "y": round(_number(value.get("y"), 0, 1080, min(900, 64 + index * 180))),
        "width": round(_number(value.get("width"), 180, 1400, 500 if kind == "text" else 660)),
        "scale": _number(value.get("scale"), 25, 200, 100),
        "opacity": _number(value.get("opacity"), 0, 100, 100),
        "visible": _bool(value.get("visible"), True), "locked": _bool(value.get("locked"), False),
        "config": normalize_config({**config, "mode": kind}),
        "animation": {
            "enter": _choice(animation.get("enter"), {"none", "fade", "slide"}, "none"),
            "exit": _choice(animation.get("exit"), {"none", "fade", "slide"}, "none"),
            "motion": _choice(animation.get("motion"), {"none", "scroll", "pulse"}, "scroll" if kind == "ticker" else "none"),
            "duration": _number(animation.get("duration"), 0.2, 8, 0.6),
            "delay": _number(animation.get("delay"), 0, 10, 0),
            "speed": _number(animation.get("speed"), 4, 60, 18),
        },
    }


def normalize_config(value):
    if not isinstance(value, dict):
        raise ValueError("config must be an object")
    if value.get("mode") == "scene":
        elements = value.get("elements") if isinstance(value.get("elements"), list) else []
        seen = set()
        normalized = []
        for index, element in enumerate(elements[:20]):
            item = normalize_element(element, index)
            if item["id"] in seen:
                item["id"] = f'{item["id"]}-{index}'[:64]
            seen.add(item["id"])
            normalized.append(item)
        return {
            "mode": "scene", "background": _color(value.get("background"), "#000000"),
            "backgroundOpacity": _number(value.get("backgroundOpacity"), 0, 100, 0), "elements": normalized,
        }
    fields = value.get("fields")
    mode = _choice(value.get("mode"), MODES, "matchup")
    ticker_source = _choice(value.get("tickerSource"), {"text", "match", "player"}, "text")
    metrics = MATCH_METRICS if mode == "match" or (mode == "ticker" and ticker_source == "match") else PLAYER_METRICS
    default_metrics = ["duration", "kills", "souls"] if mode == "match" or (mode == "ticker" and ticker_source == "match") else ["games", "kda", "souls"] if mode == "playerStats" or (mode == "ticker" and ticker_source == "player") else []
    return {
        "mode": mode,
        "teamA": _text(value.get("teamA"), 80),
        "teamB": _text(value.get("teamB"), 80),
        "player": _text(value.get("player"), 80),
        "playerId": _text(value.get("playerId"), 24) if str(value.get("playerId", "")).isdigit() else "",
        "scoreA": _score(value.get("scoreA")),
        "scoreB": _score(value.get("scoreB")),
        "label": _text(value.get("label"), 60),
        "theme": _choice(value.get("theme"), THEMES, "dark"),
        "layout": _choice(value.get("layout"), LAYOUTS, "wide"),
        "accent": _choice(value.get("accent"), ACCENTS, "violet"),
        "credit": value.get("credit") is not False,
        "fields": [key for key in ("record", "form", "hero") if isinstance(fields, list) and key in fields]
        if isinstance(fields, list) else ["record", "form", "hero"],
        "backgroundOpacity": _number(value.get("backgroundOpacity"), 0, 100, 0 if value.get("mode") == "text" else 100),
        "radius": _number(value.get("radius"), 0, 40, 13),
        "fontScale": _number(value.get("fontScale"), 60, 160, 100),
        "shadow": _bool(value.get("shadow"), True), "showHeader": _bool(value.get("showHeader"), True),
        "showFooter": _bool(value.get("showFooter"), True), "accentColor": _color(value.get("accentColor")),
        "align": _choice(value.get("align"), {"left", "center", "right"}, "left"),
        "text": _text(value.get("text"), 200), "textSize": _number(value.get("textSize"), 12, 120, 28 if mode == "ticker" else 42),
        "textColor": _color(value.get("textColor"), "#ffffff"),
        "matchId": _text(value.get("matchId"), 24) if str(value.get("matchId", "")).isdigit() else "",
        "latestMatch": _bool(value.get("latestMatch"), True), "tickerSource": ticker_source,
        "metrics": [key for key in metrics if key in value["metrics"]] if isinstance(value.get("metrics"), list) else default_metrics,
        "showViewers": _bool(value.get("showViewers"), True), "showTitle": _bool(value.get("showTitle"), True),
    }


def _payload():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise ValueError("A JSON object is required")
    if (request.content_length or 0) > 50000:
        raise ValueError("Scene is too large.")
    name = _text(body.get("name"), 60)
    if not name:
        raise ValueError("Give this overlay a name")
    return name, normalize_config(body.get("config"))


def _preset(row):
    return {
        "id": row["id"], "name": row["name"], "config": json.loads(row["config"]),
        "updated_at": row["updated_at"],
    }


def _new_token(prefix):
    return prefix + secrets.token_urlsafe(11)


def _public_token(token):
    return isinstance(token, str) and len(token) == 16 and token.startswith("p") and bool(TOKEN.fullmatch(token))


def _score_token(token):
    return isinstance(token, str) and len(token) == 16 and token.startswith("q") and bool(TOKEN.fullmatch(token))


def _uuid(value):
    if not isinstance(value, str):
        raise ValueError("A valid overlay session UUID is required.")
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        raise ValueError("A valid overlay session UUID is required.")
    return str(parsed)


def _session_hash():
    return hashlib.sha256(_uuid(request.headers.get("X-Overlay-Session")).encode()).hexdigest()


def _score_config(body):
    if not isinstance(body, dict):
        raise ValueError("A JSON object is required.")
    config = normalize_config(body.get("config"))
    if config["mode"] != "score":
        raise ValueError("This session only supports score overlays.")
    return config


def _public_expired(row, now):
    return now - (row["last_used_at"] if row["last_used_at"] is not None else row["created_at"]) >= PUBLIC_IDLE_SECONDS


def _touch_public(conn, row, now):
    last = row["last_used_at"] if row["last_used_at"] is not None else row["created_at"]
    if now - last >= PUBLIC_TOUCH_SECONDS:
        conn.execute("UPDATE overlay_links SET last_used_at = ? WHERE id = ?", (now, row["id"]))
        return now
    return last


def public_display_status(token):
    if not (_public_token(token) or _score_token(token)):
        return None
    with _db() as conn:
        table = "overlay_scores" if _score_token(token) else "overlay_links"
        row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (token,)).fetchone()
        if not row:
            return None
        now = int(time.time())
        if _public_expired(row, now):
            return 410
    return None


def _touch_score(conn, row, now):
    last = row["last_used_at"]
    if now - last >= PUBLIC_TOUCH_SECONDS:
        conn.execute("UPDATE overlay_scores SET last_used_at = ? WHERE id = ?", (now, row["id"]))
        return now
    return last


@overlays_bp.post("/score")
def create_score():
    if not _owner():
        return jsonify({"error": "Sign in with Discord to use the editor."}), 401
    try:
        session = _session_hash()
        if (request.content_length or 0) > 4000:
            return jsonify({"error": "Overlay configuration is too large."}), 400
        body = request.get_json(silent=True)
        config = _score_config(body)
        score_uuid = _uuid(body.get("uuid"))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    now = int(time.time())
    with _db() as conn:
        conn.execute("DELETE FROM overlay_scores WHERE last_used_at <= ?", (now - PUBLIC_CLEANUP_SECONDS,))
        row = conn.execute("SELECT * FROM overlay_scores WHERE uuid = ?", (score_uuid,)).fetchone()
        if row:
            if not secrets.compare_digest(row["session_hash"], session):
                return jsonify({"error": "This score overlay belongs to another browser session."}), 403
            if _public_expired(row, now):
                return jsonify({"error": EXPIRED_MESSAGE, "code": "overlay_expired"}), 410
            return jsonify({"id": row["id"], "uuid": row["uuid"], "config": json.loads(row["config"])})
        if _rate_limited():
            return jsonify({"error": "Too many score overlays requested. Please wait a minute."}), 429
        for _ in range(3):
            token = _new_token("q")
            try:
                conn.execute(
                    "INSERT INTO overlay_scores (id, uuid, session_hash, config, created_at, updated_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (token, score_uuid, session, json.dumps(config, ensure_ascii=False), now, now, now),
                )
                break
            except sqlite3.IntegrityError:
                if conn.execute("SELECT 1 FROM overlay_scores WHERE uuid = ?", (score_uuid,)).fetchone():
                    return jsonify({"error": "This score overlay is already in use. Please retry."}), 409
        else:
            return jsonify({"error": "Could not create a unique score overlay."}), 503
    return jsonify({"id": token, "uuid": score_uuid, "config": config}), 201


@overlays_bp.put("/score/<token>")
def update_score(token):
    if not _owner():
        return jsonify({"error": "Sign in with Discord to use the editor."}), 401
    if not _score_token(token):
        return jsonify({"error": "Score overlay not found."}), 404
    try:
        session = _session_hash()
        if (request.content_length or 0) > 4000:
            return jsonify({"error": "Overlay configuration is too large."}), 400
        config = _score_config(request.get_json(silent=True))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    now = int(time.time())
    with _db() as conn:
        row = conn.execute("SELECT * FROM overlay_scores WHERE id = ?", (token,)).fetchone()
        if not row:
            return jsonify({"error": "Score overlay not found. It may have expired."}), 404
        if not secrets.compare_digest(row["session_hash"], session):
            return jsonify({"error": "Only the browser session that created this score can update it."}), 403
        if _public_expired(row, now):
            return jsonify({"error": EXPIRED_MESSAGE, "code": "overlay_expired"}), 410
        conn.execute("UPDATE overlay_scores SET config = ?, updated_at = ?, last_used_at = ? WHERE id = ?",
                     (json.dumps(config, ensure_ascii=False), now, now, token))
    return jsonify({"id": token, "uuid": row["uuid"], "config": config, "updated_at": now})


def _rate_limited():
    now = time.monotonic()
    ip = request.remote_addr or ""
    with _public_lock:
        if len(_public_hits) > 10000:
            for key, hits in list(_public_hits.items()):
                if not hits or now - hits[-1] > 60:
                    del _public_hits[key]
        hits = _public_hits.setdefault(ip, deque())
        while hits and now - hits[0] > 60:
            hits.popleft()
        if len(hits) >= 60:
            return True
        hits.append(now)
    return False


@overlays_bp.post("/public")
def public_link():
    if not _owner():
        return jsonify({"error": "Sign in with Discord to create overlays."}), 401
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify({"error": "A JSON object is required"}), 400
    if (request.content_length or 0) > 4000:
        return jsonify({"error": "Overlay configuration is too large."}), 400
    try:
        config = normalize_config(body.get("config"))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    encoded = json.dumps(config, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    digest = hashlib.sha256(encoded.encode()).hexdigest()
    with _db() as conn:
        now = int(time.time())
        conn.execute("DELETE FROM overlay_links WHERE COALESCE(last_used_at, created_at) <= ?", (now - PUBLIC_CLEANUP_SECONDS,))
        row = conn.execute("SELECT * FROM overlay_links WHERE config_hash = ?", (digest,)).fetchone()
        if row:
            if not _public_expired(row, now):
                return jsonify({"id": row["id"]})
            conn.execute("DELETE FROM overlay_links WHERE id = ?", (row["id"],))
        if _rate_limited():
            return jsonify({"error": "Too many short links requested. Please wait a minute or use the compact URL."}), 429
        for _ in range(3):
            token = _new_token("p")
            try:
                conn.execute(
                    "INSERT INTO overlay_links (id, config_hash, config, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
                    (token, digest, encoded, now, now),
                )
                break
            except sqlite3.IntegrityError:
                row = conn.execute("SELECT id FROM overlay_links WHERE config_hash = ?", (digest,)).fetchone()
                if row:
                    return jsonify({"id": row["id"]})
        else:
            return jsonify({"error": "Could not create a unique overlay link."}), 503
    return jsonify({"id": token}), 201


@overlays_bp.after_request
def _private_headers(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@overlays_bp.get("")
def list_presets():
    user = _owner()
    if not user:
        return jsonify({"error": "Sign in to save overlays."}), 401
    with _db() as conn:
        rows = conn.execute(
            "SELECT * FROM overlay_presets WHERE owner_id = ? ORDER BY updated_at DESC, name ASC",
            (user["id"],),
        ).fetchall()
    return jsonify({"presets": [_preset(row) for row in rows]})


@overlays_bp.post("")
def create_preset():
    user = _owner()
    if not user:
        return jsonify({"error": "Sign in to save overlays."}), 401
    try:
        name, config = _payload()
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    token = _new_token("s")
    now = int(time.time())
    with _db() as conn:
        score_id = request.get_json(silent=True).get("score_id")
        if score_id:
            if not _score_token(score_id):
                return jsonify({"error": "Score overlay not found."}), 404
            score = conn.execute("SELECT * FROM overlay_scores WHERE id = ?", (score_id,)).fetchone()
            if not score:
                return jsonify({"error": "Score overlay not found."}), 404
            try:
                session = _session_hash()
            except ValueError as error:
                return jsonify({"error": str(error)}), 400
            if not secrets.compare_digest(score["session_hash"], session):
                return jsonify({"error": "Only the browser session that created this score can save it."}), 403
            if _public_expired(score, now):
                return jsonify({"error": EXPIRED_MESSAGE, "code": "overlay_expired"}), 410
            token = score_id
        conn.execute(
            "INSERT INTO overlay_presets (id, owner_id, name, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (token, user["id"], name, json.dumps(config, ensure_ascii=False), now, now),
        )
        if score_id:
            conn.execute("DELETE FROM overlay_scores WHERE id = ?", (score_id,))
    return jsonify({"preset": {"id": token, "name": name, "config": config, "updated_at": now}}), 201


@overlays_bp.route("/<token>", methods=["GET", "PUT", "DELETE"])
def preset(token):
    if not TOKEN.fullmatch(token):
        return jsonify({"error": "Overlay not found."}), 404
    with _db() as conn:
        row = conn.execute("SELECT * FROM overlay_presets WHERE id = ?", (token,)).fetchone()
        if not row:
            score = conn.execute("SELECT * FROM overlay_scores WHERE id = ?", (token,)).fetchone() if _score_token(token) else None
            if score and request.method == "GET":
                now = int(time.time())
                if _public_expired(score, now):
                    return jsonify({"error": EXPIRED_MESSAGE, "code": "overlay_expired"}), 410
                last_used = score["last_used_at"]
                near_expiry = PUBLIC_IDLE_SECONDS - (now - last_used) <= PUBLIC_WARNING_SECONDS
                last = _touch_score(conn, score, now)
                return jsonify({"config": json.loads(score["config"]), "updated_at": score["updated_at"], "mutable": True, "poll_interval": 3000, "expires_at": last + PUBLIC_IDLE_SECONDS, "near_expiry": near_expiry})
            if score:
                return jsonify({"error": "Use the score editor session to update this overlay."}), 403
            public = conn.execute("SELECT * FROM overlay_links WHERE id = ?", (token,)).fetchone()
            if public and request.method == "GET":
                now = int(time.time())
                if _public_expired(public, now):
                    return jsonify({"error": EXPIRED_MESSAGE, "code": "overlay_expired"}), 410
                last_used = public["last_used_at"] if public["last_used_at"] is not None else public["created_at"]
                near_expiry = PUBLIC_IDLE_SECONDS - (now - last_used) <= PUBLIC_WARNING_SECONDS
                last = _touch_public(conn, public, now)
                return jsonify({"config": json.loads(public["config"]), "updated_at": public["created_at"], "mutable": False, "expires_at": last + PUBLIC_IDLE_SECONDS, "near_expiry": near_expiry})
            if public:
                return jsonify({"error": "Anonymous links cannot be edited. Sign in to save an editable overlay."}), 403
            if _public_token(token):
                return jsonify({"error": "Anonymous overlay not found. It may have expired after 72 hours without use."}), 404
            if _score_token(token):
                return jsonify({"error": "Score overlay not found. It may have expired after 72 hours without use."}), 404
            return jsonify({"error": "Overlay not found."}), 404
        if request.method == "GET":
            config = json.loads(row["config"])
            has_score = config.get("mode") == "score" or (config.get("mode") == "scene" and any(item.get("type") == "score" and item.get("visible") for item in config.get("elements", [])))
            return jsonify({"config": config, "updated_at": row["updated_at"], "mutable": True, "poll_interval": 3000 if has_score else 10000})
        user = _owner()
        if not user or user["id"] != row["owner_id"]:
            return jsonify({"error": "Only the owner can change this overlay."}), 403
        if request.method == "DELETE":
            conn.execute("DELETE FROM overlay_presets WHERE id = ?", (token,))
            return jsonify({"ok": True})
        try:
            name, config = _payload()
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        now = int(time.time())
        conn.execute(
            "UPDATE overlay_presets SET name = ?, config = ?, updated_at = ? WHERE id = ?",
            (name, json.dumps(config, ensure_ascii=False), now, token),
        )
    return jsonify({"preset": {"id": token, "name": name, "config": config, "updated_at": now}})
