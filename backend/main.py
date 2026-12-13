from __future__ import annotations

import os
import argparse
import asyncio
import json
import math
import time
import requests
import random
import sqlite3
import struct
import zlib

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple

import asqlite

from dotenv import load_dotenv

# Asset endpoints are shared with the web app (see backend/constants.py) so a
# host move is a one-line change. This script is launched as
# `python backend/main.py`, so `constants` resolves as a top-level module; the
# fallback covers `python -m backend.main`.
try:
    from constants import HERO_DETAILS_URL as _ASSETS_HERO_DETAILS_URL
except ImportError:  # pragma: no cover - module execution
    from backend.constants import HERO_DETAILS_URL as _ASSETS_HERO_DETAILS_URL

try:
    from game_version import resolve_game_version
except ImportError:  # pragma: no cover - module execution
    from backend.game_version import resolve_game_version


# ----------------- Config -----------------

# Load environment variables from a .env file if present
load_dotenv()

DEFAULT_DATA_DIR = Path.cwd() / "data"


def _default_db_path(env: Optional[Mapping[str, str]] = None) -> Path:
	"""The database the CLI should work on.

	The web app takes its database from DB_PATH when that is set (see
	backend/app/main_web.py), so the CLI resolves the same file. Defaulting to a path
	inside this checkout instead lets a maintenance pass report success while writing to
	a database the server never reads.
	"""
	source = os.environ if env is None else env
	configured = source.get("DB_PATH")
	return Path(configured) if configured else DEFAULT_DATA_DIR / "dlns.sqlite3"


DEFAULT_DB_PATH = _default_db_path()
DEFAULT_CACHE_PATH = DEFAULT_DATA_DIR / "user_cache.json"
DEFAULT_AVATAR_CACHE_PATH = DEFAULT_DATA_DIR / "avatar_cache.json"
DEFAULT_STATUS_PATH = DEFAULT_DATA_DIR / "matches_status.json"
DEFAULT_HERO_CACHE_PATH = DEFAULT_DATA_DIR / "hero_names.json"
DEFAULT_MATCH_CONCURRENCY = 4
DEFAULT_MAX_RETRY_WAIT_S = 20.0

# Deadlock + Steam APIs
MATCH_METADATA_URL = "https://api.deadlock-api.com/v1/matches/{match_id}/metadata"
# Hero caches pin language + the client version their payloads were validated
# against, so the query string is added on top of the shared base URL.
HERO_DETAILS_URL = f"{_ASSETS_HERO_DETAILS_URL}?language=english&client_version=6181"
STEAM_GET_SUMMARIES_URL = "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/"

# Steam API key must be provided via environment (or .env). No hardcoded default.
STEAM_API_KEY = os.getenv("STEAM_API_KEY", "")


# ----------------- Utilities -----------------

class SkipMatchSilent(Exception):
	"""Internal signal to silently skip processing a match (e.g., API 500).

	This should be caught by the outer loop and result in no logs, no status updates.
	"""
	pass

def ensure_dirs(*paths: Path) -> None:
	for p in paths:
		p.mkdir(parents=True, exist_ok=True)


def load_json(path: Path, default: Any) -> Any:
	if not path.exists():
		return default
	try:
		# Accept UTF-8 files with or without BOM.
		with path.open("r", encoding="utf-8-sig") as f:
			return json.load(f)
	except Exception:
		return default


def save_json(path: Path, data: Any) -> None:
	path.parent.mkdir(parents=True, exist_ok=True)
	tmp = path.with_suffix(path.suffix + ".tmp")
	with tmp.open("w", encoding="utf-8") as f:
		json.dump(data, f, indent=2, ensure_ascii=False)
	tmp.replace(path)


def now_iso() -> str:
	return datetime.now(timezone.utc).isoformat()


def parse_time_to_iso(value: Any) -> Optional[str]:
	"""Parse various time formats to ISO-8601 UTC string.

	Accepts:
	- int/float epoch seconds
	- ISO strings (with optional trailing 'Z')
	Returns ISO string or None if parsing fails.
	"""
	if value is None:
		return None
	try:
		# epoch seconds
		if isinstance(value, (int, float)):
			return datetime.fromtimestamp(float(value), tz=timezone.utc).isoformat()
		s = str(value).strip()
		if not s:
			return None
		# numeric string
		if s.isdigit():
			return datetime.fromtimestamp(float(s), tz=timezone.utc).isoformat()
		# ISO format; support trailing Z
		if s.endswith('Z'):
			s = s[:-1] + '+00:00'
		try:
			return datetime.fromisoformat(s).astimezone(timezone.utc).isoformat()
		except Exception:
			return None
	except Exception:
		return None


def parse_bool(val: Optional[str]) -> bool:
	if val is None:
		return False
	v = str(val).strip().lower()
	return v in {"1", "true", "yes", "y"}


def _optional_int(val: Optional[str]) -> Optional[int]:
	"""An integer argument, or None when the value is not one (including "false")."""
	try:
		return int(str(val).strip())
	except (TypeError, ValueError):
		return None


def to_steamid64(account_id: int) -> str:
	return str(int(account_id) + 76561197960265728)


def chunked(items: List[Any], size: int = 100) -> Iterable[List[Any]]:
	for i in range(0, len(items), size):
		yield items[i : i + size]


def team_from_slot(player_slot: Optional[int]) -> Optional[int]:
	if player_slot is None:
		return None
	try:
		ps = int(player_slot)
		if 1 <= ps <= 6:
			return 0
		if 7 <= ps <= 12:
			return 1
	except Exception:
		pass
	return None


def last_stats(stats: Optional[List[Dict[str, Any]]]) -> Dict[str, Any]:
	if not stats:
		return {}
	return stats[-1] if isinstance(stats, list) else {}


def safe_get_stat(player: Dict[str, Any], key: str) -> Any:
	# Prefer top-level stat, then fallback to last snapshot in stats array.
	if key in player:
		return player.get(key)
	return last_stats(player.get("stats")).get(key)


def extract_int(value: Any) -> Optional[int]:
	try:
		if value is None:
			return None
		return int(value)
	except Exception:
		return None


def extract_float(value: Any) -> Optional[float]:
	try:
		if value is None:
			return None
		return float(value)
	except Exception:
		return None


# ----------------- External fetchers -----------------

def fetch_match_metadata(match_id: int) -> Dict[str, Any]:
	url = MATCH_METADATA_URL.format(match_id=match_id)
	# Retry rate-limit/network issues, but do not retry server 5xx for this endpoint.
	r = http_get_with_retries(
		url,
		timeout=30,
		max_retries=6,
		retry_server_errors=False,
		max_retry_wait_s=DEFAULT_MAX_RETRY_WAIT_S,
	)
	if r.status_code == 500:
		# Pretend this match doesn't exist: no logging, no status updates
		raise SkipMatchSilent()
	r.raise_for_status()
	data = r.json()
	if not isinstance(data, dict) or "match_info" not in data:
		raise ValueError("Unexpected response shape from match metadata API")
	return data["match_info"]


def fetch_player_summaries(steam_api_key: str, steam_ids64: List[str]) -> Dict[str, Dict[str, str]]:
	if not steam_ids64:
		return {}
	params = {"key": steam_api_key, "steamids": ",".join(steam_ids64)}
	r = http_get_with_retries(STEAM_GET_SUMMARIES_URL, params=params, timeout=30)
	r.raise_for_status()
	data = r.json() or {}
	players = ((data.get("response") or {}).get("players") or [])
	result: Dict[str, Dict[str, str]] = {}
	for p in players:
		sid = p.get("steamid")
		persona = p.get("personaname") or p.get("realname")
		if sid and persona:
			result[str(sid)] = {
				"persona_name": str(persona),
				"avatar_url": str(p.get("avatarfull") or ""),
			}
	return result


def http_get_with_retries(
	url: str,
	params: Optional[Dict[str, Any]] = None,
	timeout: int = 30,
	max_retries: Optional[int] = None,
	backoff: float = 1.0,
	max_backoff: float = 60.0,
	retry_server_errors: bool = True,
	max_retry_wait_s: Optional[float] = None,
) -> requests.Response:
	"""Perform GET with retries on 429/5xx and request exceptions.

	- Honors Retry-After header when present on 429.
	- Exponential backoff with jitter.
	- If max_retries is None, retries indefinitely on retryable statuses/errors.
	"""
	attempt = 0
	while True:
		try:
			resp = requests.get(url, params=params, timeout=timeout)
			# If rate limited, sleep per Retry-After or backoff.
			if resp.status_code == 429:
				retry_after = resp.headers.get("Retry-After")
				try:
					wait_s = float(retry_after) if retry_after is not None else None
				except ValueError:
					wait_s = None
				if wait_s is None:
					wait_s = min(backoff * (2 ** attempt), max_backoff)
					# add small jitter +/- 20%
					wait_s = wait_s * random.uniform(0.8, 1.2)
				if max_retry_wait_s is not None:
					wait_s = min(wait_s, float(max_retry_wait_s))
				# If finite retries and we've exhausted, return response
				if max_retries is not None and attempt >= max_retries - 1:
					return resp
				print(f"[rate-limit] 429 received. Retrying in {wait_s:.1f}s...")
				time.sleep(wait_s)
				attempt += 1
				continue

			# Retry on transient 5xx when enabled.
			if retry_server_errors and 500 <= resp.status_code < 600:
				if max_retries is not None and attempt >= max_retries - 1:
					return resp
				wait_s = min(backoff * (2 ** attempt), max_backoff)
				wait_s = wait_s * random.uniform(0.8, 1.2)
				print(f"[retry] {resp.status_code} from {url}. Retrying in {wait_s:.1f}s...")
				time.sleep(wait_s)
				attempt += 1
				continue

			return resp
		except requests.RequestException as e:
			if max_retries is not None and attempt >= max_retries - 1:
				raise
			wait_s = min(backoff * (2 ** attempt), max_backoff)
			wait_s = wait_s * random.uniform(0.8, 1.2)
			print(f"[retry] Request error: {e}. Retrying in {wait_s:.1f}s...")
			time.sleep(wait_s)
			attempt += 1
			continue


def resolve_names_with_cache(
	account_ids: List[int],
	cache: Dict[str, str],
	steam_api_key: str,
	avatar_cache: Optional[Dict[str, str]] = None,
) -> Dict[int, str]:
	# cache maps account_id (as string) -> persona
	# avatar_cache maps account_id (as string) -> avatar_url (or empty string if none)
	to_lookup: List[int] = []
	for aid in account_ids:
		if aid is None:
			continue
		s = str(int(aid))
		if s not in cache or not cache[s]:
			to_lookup.append(int(aid))
		elif avatar_cache is not None and s not in avatar_cache:
			# Have a cached name but never fetched avatar — re-fetch to get it
			to_lookup.append(int(aid))

	resolved: Dict[int, str] = {}
	if to_lookup:
		try:
			steam_ids64 = [to_steamid64(a) for a in to_lookup]
			data_by_sid: Dict[str, Dict[str, str]] = {}
			for chunk in chunked(steam_ids64, 100):
				data_by_sid.update(fetch_player_summaries(steam_api_key, chunk))
			for a in to_lookup:
				sid64 = to_steamid64(a)
				entry = data_by_sid.get(sid64) or {}
				persona = entry.get("persona_name") or "Unknown"
				cache[str(a)] = persona
				resolved[a] = persona
				if avatar_cache is not None:
					avatar_url = entry.get("avatar_url") or ""
					# Store even if empty — prevents re-fetching users with no Steam avatar
					avatar_cache[str(a)] = avatar_url
		except requests.RequestException as e:
			print(f"[warn] Steam API failed for name resolution ({e}). Using cached/unknown names.")
			# Fall back: mark uncached IDs as Unknown
			for a in to_lookup:
				s = str(int(a))
				if s not in cache or not cache[s]:
					cache[str(a)] = "Unknown"
					resolved[int(a)] = "Unknown"

	# fill any already-cached values
	for aid in account_ids:
		if aid is None:
			continue
		s = str(int(aid))
		if s in cache and cache[s]:
			resolved[int(aid)] = cache[s]
	return resolved


def refetch_all_cached_users(
	cache: Dict[str, str],
	steam_api_key: str,
	avatar_cache: Optional[Dict[str, str]] = None,
) -> Dict[str, str]:
	ids = [int(k) for k in cache.keys() if k.isdigit()]
	steam_ids64 = [to_steamid64(a) for a in ids]
	new_data: Dict[str, Dict[str, str]] = {}
	for chunk in chunked(steam_ids64, 100):
		new_data.update(fetch_player_summaries(steam_api_key, chunk))
	# update cache in place
	for aid in ids:
		sid64 = to_steamid64(aid)
		entry = new_data.get(sid64) or {}
		persona = entry.get("persona_name")
		if persona:
			cache[str(aid)] = persona
		if avatar_cache is not None:
			avatar_url = entry.get("avatar_url") or ""
			# Store even if empty — prevents re-fetching users with no Steam avatar
			avatar_cache[str(aid)] = avatar_url
	return cache


# ----------------- DB Layer (SQLite) -----------------

SCHEMA_SQL = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS users (
  account_id INTEGER PRIMARY KEY,
  persona_name TEXT,
  avatar_url TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS matches (
  match_id INTEGER PRIMARY KEY,
  duration_s INTEGER,
  winning_team INTEGER,
  match_outcome INTEGER,
  game_mode INTEGER,
  match_mode INTEGER,
	event_title TEXT,
	event_week INTEGER,
	event_team_a TEXT,
	event_team_b TEXT,
	event_game TEXT,
	event_team_a_ingame_side INTEGER,
	match_vod TEXT,
	event_region TEXT,
	start_time TEXT,
	game_version INTEGER,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS players (
  match_id INTEGER NOT NULL,
  account_id INTEGER,
  player_slot INTEGER,
  team INTEGER,
  lane INTEGER,
  lane_real INTEGER,
  hero_id INTEGER,
  level INTEGER,
  kills INTEGER,
  deaths INTEGER,
  assists INTEGER,
  net_worth INTEGER,
  last_hits INTEGER,
  denies INTEGER,
  creep_kills INTEGER,
  shots_hit INTEGER,
  shots_missed INTEGER,
  player_damage INTEGER,
  obj_damage INTEGER,
  player_healing INTEGER,
  pings_count INTEGER,
  result TEXT,
  items TEXT,
  item_build TEXT,
  ability_order TEXT,
  raw_items_json TEXT,
  PRIMARY KEY (match_id, account_id),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id) REFERENCES users(account_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_players_match ON players(match_id);
CREATE INDEX IF NOT EXISTS idx_players_account ON players(account_id);

CREATE TABLE IF NOT EXISTS user_stats (
	account_id INTEGER PRIMARY KEY,
	matches_played INTEGER,
	wins INTEGER,
	losses INTEGER,
	kills INTEGER,
	deaths INTEGER,
	assists INTEGER,
	last_hits INTEGER,
	denies INTEGER,
	creep_kills INTEGER,
	shots_hit INTEGER,
	shots_missed INTEGER,
	player_damage INTEGER,
	obj_damage INTEGER,
	player_healing INTEGER,
	pings_count INTEGER,
	avg_kda REAL,
	winrate REAL,
	updated_at TEXT,
	FOREIGN KEY (account_id) REFERENCES users(account_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS player_snapshots (
  match_id INTEGER NOT NULL,
  account_id INTEGER,
  snapshot_index INTEGER NOT NULL,
  net_worth INTEGER,
  kills INTEGER,
  deaths INTEGER,
  assists INTEGER,
  player_damage INTEGER,
  player_healing INTEGER,
  time_stamp_s INTEGER,
  PRIMARY KEY (match_id, account_id, snapshot_index),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_snapshots_match ON player_snapshots(match_id);

CREATE TABLE IF NOT EXISTS player_deaths (
  match_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  death_index INTEGER NOT NULL,
  death_time_s INTEGER,
  position_x REAL,
  position_y REAL,
  position_z REAL,
  midpoint_distance_x REAL,
  midpoint_distance_y REAL,
  midpoint_distance_z REAL,
  midpoint_distance REAL,
  -- Precise per-death detail from the metadata API's death_details list. Null for
  -- a death the API gave no detail for (the fallback path, see _death_rows_from_match).
  killer_player_slot INTEGER,
  time_to_kill_s REAL,
  death_duration_s INTEGER,
  -- Where the killer stood when the blow landed, so the map can draw the line from
  -- killer to victim. Same source as the fields above, and null with them.
  killer_position_x REAL,
  killer_position_y REAL,
  killer_position_z REAL,
  PRIMARY KEY (match_id, account_id, death_index),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_player_deaths_match ON player_deaths(match_id);

CREATE TABLE IF NOT EXISTS player_gold_sources (
  match_id INTEGER NOT NULL,
  account_id INTEGER,
  source INTEGER NOT NULL,
  kills INTEGER,
  damage INTEGER,
  gold INTEGER,
  gold_orbs INTEGER,
  PRIMARY KEY (match_id, account_id, source),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_goldsrc_match ON player_gold_sources(match_id);

CREATE TABLE IF NOT EXISTS player_damage_sources (
  match_id INTEGER NOT NULL,
  account_id INTEGER,
  source TEXT NOT NULL,
  damage INTEGER,
  PRIMARY KEY (match_id, account_id, source),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_dmgsrc_match ON player_damage_sources(match_id);

-- Hero bans per game, made outside the game and entered in the bracket editor.
-- team is the event side ('team_a' / 'team_b', matching matches.event_team_a/b).
CREATE TABLE IF NOT EXISTS match_bans (
  match_id INTEGER NOT NULL,
  ban_order INTEGER NOT NULL,
  team TEXT NOT NULL,
  team_name TEXT,
  hero_id INTEGER NOT NULL,
  PRIMARY KEY (match_id, ban_order),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bans_hero ON match_bans(hero_id);

-- Match timeline: objective destructions (walkers, Titan, shield generators,
-- barrack bosses, Core) as reported by match metadata. `team` is the side that
-- OWNS the objective -- the one that lost it, verified against `winning_team` on
-- the Patron -- and `destroyed_time_s` is 0 when it survived. Rows exist for every
-- objective the API reports, destroyed or not.
CREATE TABLE IF NOT EXISTS match_objectives (
  match_id INTEGER NOT NULL,
  team INTEGER NOT NULL,
  objective_id INTEGER NOT NULL,
  destroyed_time_s INTEGER,
  first_damage_time_s INTEGER,
  player_damage INTEGER,
  creep_damage INTEGER,
  player_spirit_damage INTEGER,
  PRIMARY KEY (match_id, team, objective_id),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_match_objectives_match ON match_objectives(match_id);

-- Mid boss (Rejuvenator) kills, in the order the API reports them.
CREATE TABLE IF NOT EXISTS match_mid_boss (
  match_id INTEGER NOT NULL,
  boss_index INTEGER NOT NULL,
  team_killed INTEGER,
  team_claimed INTEGER,
  destroyed_time_s INTEGER,
  PRIMARY KEY (match_id, boss_index),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_match_mid_boss_match ON match_mid_boss(match_id);

-- Per-player position trails from the metadata API's match_paths block: one row per
-- player per match holding the whole match's samples in compressed blobs, rather than
-- ~25,000 rows per match. `positions` is what the map replay draws; health/move_type/
-- combat_type are stored from the same payload so a richer replay needs no re-fetch.
CREATE TABLE IF NOT EXISTS match_player_paths (
  match_id INTEGER NOT NULL,
  player_slot INTEGER NOT NULL,
  account_id INTEGER,
  interval_s REAL,
  sample_count INTEGER NOT NULL,
  -- World-coordinate extent of this player's trail, for framing the map.
  world_min_x REAL,
  world_max_x REAL,
  world_min_y REAL,
  world_max_y REAL,
  -- zlib-compressed little-endian int16, x and y interleaved. See _path_world_samples.
  positions BLOB NOT NULL,
  -- One byte per sample, zlib-compressed.
  health BLOB,
  move_type BLOB,
  combat_type BLOB,
  PRIMARY KEY (match_id, player_slot),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_match_player_paths_match ON match_player_paths(match_id);

-- Demo parsing (backend/demo_parsing). Everything below comes from a match's replay
-- file rather than the metadata API, and is written by `-demoparse`.
--
-- One row per match that has been attempted, whatever the outcome, so a sweep knows
-- what is done, what has no demo, and what failed (and with which parser version, so
-- a boon upgrade can re-run exactly the matches an older version produced).
CREATE TABLE IF NOT EXISTS match_demo_parse (
  match_id INTEGER PRIMARY KEY,
  -- 'ok' | 'no_demo' | 'failed'
  status TEXT NOT NULL,
  -- 'cdn' (the replay share) or 'valve' (Valve's replay host)
  source TEXT,
  parser TEXT,
  -- the boon version that produced the stored rows
  parser_version TEXT,
  demo_build INTEGER,
  duration_s REAL,
  attempted_at TEXT,
  parsed_at TEXT,
  error TEXT,
  -- the boon version behind the latest attempt, whatever its outcome
  attempted_parser_version TEXT,
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

-- Per-player stats every second of the match, packed one row per player (the same
-- reason as match_player_paths: ~17k rows per match otherwise). `fields` names the
-- packed series in order; `data` is each field as zlib-compressed little-endian int32
-- deltas, concatenated. See demo_parsing/store.py (pack_series / unpack_series).
CREATE TABLE IF NOT EXISTS match_player_series (
  match_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  hero_id INTEGER,
  team INTEGER,
  step_s INTEGER NOT NULL,
  sample_count INTEGER NOT NULL,
  fields TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (match_id, account_id),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

-- Every kill with its assisters, which the metadata API does not record. Joined to
-- player_deaths by victim and time (the two agree to within a second).
CREATE TABLE IF NOT EXISTS match_kill_assists (
  match_id INTEGER NOT NULL,
  kill_index INTEGER NOT NULL,
  time_s REAL NOT NULL,
  victim_account_id INTEGER,
  killer_account_id INTEGER,
  -- JSON array of account ids.
  assister_account_ids TEXT NOT NULL,
  PRIMARY KEY (match_id, kill_index),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

-- Hero-on-hero damage summed per second, attacker x victim, so any window (a team
-- fight) can be totalled without storing every damage event.
CREATE TABLE IF NOT EXISTS match_hero_damage (
  match_id INTEGER NOT NULL,
  time_s INTEGER NOT NULL,
  attacker_account_id INTEGER NOT NULL,
  victim_account_id INTEGER NOT NULL,
  damage INTEGER NOT NULL,
  PRIMARY KEY (match_id, time_s, attacker_account_id, victim_account_id)
) WITHOUT ROWID;

-- Timed events only the demo has: breakables, the mid boss kill and Rejuvenator
-- pickups (camp clears later). `kind` says which; `name` is the breakable subclass.
CREATE TABLE IF NOT EXISTS match_demo_events (
  match_id INTEGER NOT NULL,
  event_index INTEGER NOT NULL,
  kind TEXT NOT NULL,
  time_s REAL NOT NULL,
  team INTEGER,
  account_id INTEGER,
  name TEXT,
  x REAL,
  y REAL,
  z REAL,
  PRIMARY KEY (match_id, event_index),
  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_match_demo_events_kind ON match_demo_events(match_id, kind);

-- Team identity. Matches only ever store the raw feed spelling of a team name, so a
-- rename would otherwise fork a team into two partial records. `teams` is the
-- identity and `team_names` maps every spelling the feed used onto it; the read
-- path resolves a requested name to all of its spellings (see app/team_identity.py).
CREATE TABLE IF NOT EXISTS teams (
  team_id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  logo_key TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS team_names (
  -- LOWER(name), the key every team query already groups on.
  name_key TEXT PRIMARY KEY,
  team_id INTEGER NOT NULL,
  display_name TEXT NOT NULL,
  -- Event weeks the spelling was in effect; null means open-ended.
  valid_from_week INTEGER,
  valid_to_week INTEGER,
  logo_key TEXT,
  -- 'seed' rows are owned by data/team_identities.json, 'admin' rows by the site.
  source TEXT NOT NULL DEFAULT 'seed',
  note TEXT,
  created_at TEXT,
  FOREIGN KEY (team_id) REFERENCES teams(team_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_team_names_team ON team_names(team_id);
"""


def db_connect(db_path: Path) -> sqlite3.Connection:
	# Writer/normal connection with reasonable lock wait
	conn = sqlite3.connect(db_path, timeout=15)
	conn.execute("PRAGMA foreign_keys=ON;")
	conn.execute("PRAGMA busy_timeout=5000;")
	return conn


def match_child_tables(conn: sqlite3.Connection, *, without_cascade: bool = False) -> List[str]:
	"""Every table holding per-match rows, read from the schema rather than listed by hand.

	That is any table other than `matches` with a `match_id` column -- whether or not it
	declares a foreign key, because `match_hero_damage` (and possibly future tables)
	does not. A hand-kept list drifts the moment a table is added: an admin rename then
	leaves the new table's rows behind and fails the deferred foreign-key check.

	With `without_cascade`, only the tables a DELETE on `matches` does not clean up
	(no `REFERENCES matches ... ON DELETE CASCADE`), which a delete must clear itself.
	"""
	tables: List[str] = []
	names = [row[0] for row in conn.execute(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
	)]
	for name in names:
		if name == "matches":
			continue
		quoted = '"' + name.replace('"', '""') + '"'
		if "match_id" not in {row[1] for row in conn.execute(f"PRAGMA table_info({quoted})")}:
			continue
		if without_cascade:
			cascades = any(
				fk[2] == "matches" and fk[3] == "match_id" and str(fk[6]).upper() == "CASCADE"
				for fk in conn.execute(f"PRAGMA foreign_key_list({quoted})")
			)
			if cascades:
				continue
		tables.append(name)
	return tables


def db_connect_readonly(db_path: Path) -> sqlite3.Connection:
	"""Open a read-only connection suitable for website usage while writer runs.

	Uses SQLite URI with mode=ro and shared cache. Will not acquire write locks.
	"""
	uri = f"file:{db_path.as_posix()}?mode=ro&cache=shared"
	conn = sqlite3.connect(uri, uri=True, timeout=15)
	conn.execute("PRAGMA foreign_keys=ON;")
	conn.execute("PRAGMA busy_timeout=5000;")
	return conn


def db_init(conn: sqlite3.Connection) -> bool:
	"""Initialize DB schema and run migrations.

	Returns True when a migration added columns that require broad backfill.
	"""
	conn.executescript(SCHEMA_SQL)
	large_table_change = False

	# Migrations: ensure new columns exist on old DBs
	try:
		cur = conn.execute("PRAGMA table_info(matches)")
		cols = {r[1] for r in cur.fetchall()}
		if "start_time" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN start_time TEXT")
			large_table_change = True
		if "event_title" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_title TEXT")
			large_table_change = True
		if "event_week" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_week INTEGER")
			large_table_change = True
		if "event_team_a" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_team_a TEXT")
			large_table_change = True
		if "event_team_b" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_team_b TEXT")
			large_table_change = True
		if "event_game" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_game TEXT")
			large_table_change = True
		if "event_team_a_ingame_side" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_team_a_ingame_side INTEGER")
			large_table_change = True
		if "match_vod" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN match_vod TEXT")
			large_table_change = True
		if "event_region" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_region TEXT")
			large_table_change = True
		if "event_subtitle" not in cols:
			conn.execute("ALTER TABLE matches ADD COLUMN event_subtitle TEXT")
			large_table_change = True
		if "game_version" not in cols:
			# Derived from start_time, so filled by -versionbackfill rather than a refetch.
			conn.execute("ALTER TABLE matches ADD COLUMN game_version INTEGER")
		conn.commit()
	except Exception:
		pass
	try:
		cur = conn.execute("PRAGMA table_info(users)")
		cols = {r[1] for r in cur.fetchall()}
		if "avatar_url" not in cols:
			conn.execute("ALTER TABLE users ADD COLUMN avatar_url TEXT")
		conn.commit()
	except Exception:
		pass
	try:
		cur = conn.execute("PRAGMA table_info(players)")
		cols = {r[1] for r in cur.fetchall()}
		if "items" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN items TEXT")
		if "item_build" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN item_build TEXT")
		if "ability_order" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN ability_order TEXT")
		if "raw_items_json" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN raw_items_json TEXT")
		if "lane" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN lane INTEGER")
		if "lane_real" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN lane_real INTEGER")
		if "self_healing" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN self_healing INTEGER")
		if "teammate_healing" not in cols:
			conn.execute("ALTER TABLE players ADD COLUMN teammate_healing INTEGER")
		conn.commit()
	except Exception:
		pass
	try:
		conn.execute("""
			CREATE TABLE IF NOT EXISTS player_snapshots (
			  match_id INTEGER NOT NULL,
			  account_id INTEGER,
			  snapshot_index INTEGER NOT NULL,
			  net_worth INTEGER,
			  kills INTEGER,
			  deaths INTEGER,
			  assists INTEGER,
			  player_damage INTEGER,
			  player_healing INTEGER,
			  time_stamp_s INTEGER,
			  PRIMARY KEY (match_id, account_id, snapshot_index),
			  FOREIGN KEY (match_id) REFERENCES matches(match_id) ON DELETE CASCADE
			)
		""")
		conn.execute("CREATE INDEX IF NOT EXISTS idx_snapshots_match ON player_snapshots(match_id)")
		conn.commit()
	except Exception:
		pass
	try:
		cur = conn.execute("PRAGMA table_info(player_deaths)")
		death_cols = {r[1] for r in cur.fetchall()}
		for column, column_type in (
			("position_x", "REAL"),
			("position_y", "REAL"),
			("position_z", "REAL"),
			("midpoint_distance_x", "REAL"),
			("midpoint_distance_y", "REAL"),
			("midpoint_distance_z", "REAL"),
			("killer_player_slot", "INTEGER"),
			("time_to_kill_s", "REAL"),
			("death_duration_s", "INTEGER"),
			("killer_position_x", "REAL"),
			("killer_position_y", "REAL"),
			("killer_position_z", "REAL"),
		):
			if column not in death_cols:
				conn.execute(f"ALTER TABLE player_deaths ADD COLUMN {column} {column_type}")
		conn.commit()
	except Exception:
		pass
	try:
		cur = conn.execute("PRAGMA table_info(player_snapshots)")
		snap_cols = {r[1] for r in cur.fetchall()}
		if "time_stamp_s" not in snap_cols:
			conn.execute("ALTER TABLE player_snapshots ADD COLUMN time_stamp_s INTEGER")
			conn.commit()
	except Exception:
		pass
	try:
		# The boon version behind the latest attempt, so a failed re-parse after an
		# upgrade is not retried by every sweep (see demo_parsing/ingest.select_matches).
		cur = conn.execute("PRAGMA table_info(match_demo_parse)")
		if "attempted_parser_version" not in {r[1] for r in cur.fetchall()}:
			conn.execute("ALTER TABLE match_demo_parse ADD COLUMN attempted_parser_version TEXT")
			conn.commit()
	except Exception:
		pass
	# Read-path indexes (hero pages, event/week filters, recent-match ordering). They
	# come last because the event_* columns are added by the migrations above.
	for ddl in (
		"CREATE INDEX IF NOT EXISTS idx_players_hero ON players(hero_id, match_id)",
		"CREATE INDEX IF NOT EXISTS idx_players_account_hero ON players(account_id, hero_id)",
		"CREATE INDEX IF NOT EXISTS idx_matches_event ON matches(event_title, event_week)",
		"CREATE INDEX IF NOT EXISTS idx_matches_start ON matches(start_time)",
	):
		try:
			conn.execute(ddl)
		except Exception:
			pass
	conn.commit()
	return large_table_change


def upsert_player_snapshots(conn: sqlite3.Connection, match_id: int, account_id: Optional[int], stats: Any) -> None:
	"""Store per-snapshot stats for a player. Skips if no stats array or account_id missing."""
	if account_id is None or not isinstance(stats, list) or not stats:
		return
	# Delete existing snapshots for this player/match before re-inserting (re-ingest safe)
	conn.execute(
		"DELETE FROM player_snapshots WHERE match_id=? AND account_id=?",
		(match_id, account_id),
	)
	for idx, snap in enumerate(stats):
		if not isinstance(snap, dict):
			continue
		conn.execute(
			"INSERT OR IGNORE INTO player_snapshots"
			"(match_id, account_id, snapshot_index, net_worth, kills, deaths, assists, player_damage, player_healing, time_stamp_s) "
			"VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			(
				match_id,
				account_id,
				idx,
				extract_int(snap.get("net_worth")),
				extract_int(snap.get("kills")),
				extract_int(snap.get("deaths")),
				extract_int(snap.get("assists")),
				extract_int(snap.get("player_damage")),
				extract_int(snap.get("player_healing")),
				extract_int(snap.get("time_stamp_s")),
			),
		)


async def upsert_player_snapshots_async(conn: Any, match_id: int, account_id: Optional[int], stats: Any) -> None:
	"""Async version of upsert_player_snapshots."""
	if account_id is None or not isinstance(stats, list) or not stats:
		return
	await conn.execute(
		"DELETE FROM player_snapshots WHERE match_id=? AND account_id=?",
		(match_id, account_id),
	)
	for idx, snap in enumerate(stats):
		if not isinstance(snap, dict):
			continue
		await conn.execute(
			"INSERT OR IGNORE INTO player_snapshots"
			"(match_id, account_id, snapshot_index, net_worth, kills, deaths, assists, player_damage, player_healing, time_stamp_s) "
			"VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			(
				match_id,
				account_id,
				idx,
				extract_int(snap.get("net_worth")),
				extract_int(snap.get("kills")),
				extract_int(snap.get("deaths")),
				extract_int(snap.get("assists")),
				extract_int(snap.get("player_damage")),
				extract_int(snap.get("player_healing")),
				extract_int(snap.get("time_stamp_s")),
			),
		)


def _xyz(value: Any) -> Dict[str, Optional[float]]:
	"""`{x, y, z}` from an API position object; missing axes come back as None."""
	position = value if isinstance(value, dict) else {}
	return {axis: extract_float(position.get(axis)) for axis in ("x", "y", "z")}


def _death_row(
	account_id: int,
	death_index: int,
	death_time_s: Optional[int],
	positions: Dict[str, Optional[float]],
	killer_player_slot: Optional[int],
	time_to_kill_s: Optional[float],
	death_duration_s: Optional[int],
	killer_positions: Optional[Dict[str, Optional[float]]] = None,
) -> Tuple[Any, ...]:
	midpoint_distance = (
		math.sqrt(sum(positions[axis] ** 2 for axis in ("x", "y", "z")))
		if all(positions[axis] is not None for axis in ("x", "y", "z"))
		else None
	)
	# The killer's position comes from the same detail entry as the victim's, but only
	# the detail path has it; the snapshot fallback reports no killer at all.
	killer = killer_positions or {}
	return (
		account_id, death_index, death_time_s,
		positions["x"], positions["y"], positions["z"],
		positions["x"], positions["y"], positions["z"],
		midpoint_distance,
		killer_player_slot, time_to_kill_s, death_duration_s,
		killer.get("x"), killer.get("y"), killer.get("z"),
	)


def _death_rows_from_match(match_info: Dict[str, Any]) -> List[Tuple[Any, ...]]:
	"""Return each player's deaths with exact 3D position and midpoint distances.

	`death_details` is the source when present: it carries the exact death time and
	position plus the killer, and its length matches the per-player death count the
	rest of the site shows. Falling back to increases in the stats snapshots (for
	payloads without it) only dates a death to the snapshot that first reported it
	and can over-count the final death, so it is deliberately the second choice.
	"""
	match_paths = match_info.get("match_paths") or {}
	interval = extract_float(match_paths.get("interval_s")) or 1.0
	paths_by_slot = {
		extract_int(path.get("player_slot")): path
		for path in match_paths.get("paths") or []
		if isinstance(path, dict) and extract_int(path.get("player_slot")) is not None
	}
	rows = []
	for player in match_info.get("players") or []:
		if not isinstance(player, dict):
			continue
		account_id = extract_int(player.get("account_id"))
		player_slot = extract_int(player.get("player_slot"))
		if account_id is None or player_slot is None:
			continue

		details = [d for d in (player.get("death_details") or []) if isinstance(d, dict)]
		if details:
			for death_index, detail in enumerate(details, start=1):
				positions = _xyz(detail.get("death_pos"))
				# The API reports the killer's own position alongside the victim's, which
				# is what the timeline's killer-to-victim lines are drawn from.
				killer_positions = _xyz(detail.get("killer_pos"))
				rows.append(_death_row(
					account_id,
					death_index,
					extract_int(detail.get("game_time_s")),
					positions,
					extract_int(detail.get("killer_player_slot")),
					extract_float(detail.get("time_to_kill_s")),
					extract_int(detail.get("death_duration_s")),
					killer_positions,
				))
			continue

		stats = player.get("stats")
		if not isinstance(stats, list):
			continue
		path = paths_by_slot.get(player_slot) or {}
		position_fields = {
			"x": path.get("x_pos") or [],
			"y": path.get("y_pos") or [],
			"z": path.get("z_pos") or [],
		}
		previous_deaths = 0
		for snapshot in stats:
			if not isinstance(snapshot, dict):
				continue
			deaths = extract_int(snapshot.get("deaths"))
			if deaths is None:
				continue
			if deaths < previous_deaths:
				previous_deaths = deaths
				continue
			death_time_s = extract_int(snapshot.get("time_stamp_s"))
			positions = {}
			if death_time_s is not None:
				for axis, samples in position_fields.items():
					if samples:
						position_index = min(len(samples) - 1, max(0, round(death_time_s / interval)))
						positions[axis] = extract_float(samples[position_index])
					else:
						positions[axis] = None
			else:
				positions = {"x": None, "y": None, "z": None}
			for death_index in range(previous_deaths + 1, deaths + 1):
				rows.append(_death_row(account_id, death_index, death_time_s, positions, None, None, None))
			previous_deaths = deaths
	return rows


_DEATH_INSERT_SQL = (
	"INSERT INTO player_deaths(match_id, account_id, death_index, death_time_s, position_x, "
	"position_y, position_z, midpoint_distance_x, midpoint_distance_y, midpoint_distance_z, "
	"midpoint_distance, killer_player_slot, time_to_kill_s, death_duration_s, "
	"killer_position_x, killer_position_y, killer_position_z) "
	"VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)


def ingest_player_deaths(conn: sqlite3.Connection, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Store one record for every death in a match."""
	conn.execute("DELETE FROM player_deaths WHERE match_id=?", (match_id,))
	conn.executemany(
		_DEATH_INSERT_SQL,
		[(match_id, *row) for row in _death_rows_from_match(match_info)],
	)


async def ingest_player_deaths_async(conn: Any, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Async version of ingest_player_deaths."""
	await conn.execute("DELETE FROM player_deaths WHERE match_id=?", (match_id,))
	for row in _death_rows_from_match(match_info):
		await conn.execute(_DEATH_INSERT_SQL, (match_id, *row))


def _objective_rows_from_match(match_id: int, match_info: Dict[str, Any]) -> List[Tuple[Any, ...]]:
	"""One row per team objective the API reports, destroyed or not."""
	rows = []
	for entry in match_info.get("objectives") or []:
		if not isinstance(entry, dict):
			continue
		team = extract_int(entry.get("team"))
		objective_id = extract_int(entry.get("team_objective_id"))
		if team is None or objective_id is None:
			continue
		rows.append((
			match_id,
			team,
			objective_id,
			extract_int(entry.get("destroyed_time_s")) or 0,
			extract_int(entry.get("first_damage_time_s")),
			extract_int(entry.get("player_damage")),
			extract_int(entry.get("creep_damage")),
			extract_int(entry.get("player_spirit_damage")),
		))
	return rows


_OBJECTIVE_UPSERT_SQL = (
	"INSERT OR REPLACE INTO match_objectives(match_id, team, objective_id, destroyed_time_s, "
	"first_damage_time_s, player_damage, creep_damage, player_spirit_damage) "
	"VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
)


def ingest_match_objectives(conn: sqlite3.Connection, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Store the match's objective destructions. Re-ingest safe."""
	conn.execute("DELETE FROM match_objectives WHERE match_id=?", (match_id,))
	conn.executemany(_OBJECTIVE_UPSERT_SQL, _objective_rows_from_match(match_id, match_info))


async def ingest_match_objectives_async(conn: Any, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Async version of ingest_match_objectives."""
	await conn.execute("DELETE FROM match_objectives WHERE match_id=?", (match_id,))
	for row in _objective_rows_from_match(match_id, match_info):
		await conn.execute(_OBJECTIVE_UPSERT_SQL, row)


def _mid_boss_rows_from_match(match_id: int, match_info: Dict[str, Any]) -> List[Tuple[Any, ...]]:
	"""One row per mid boss kill, indexed in the order the API reports them."""
	rows = []
	for entry in match_info.get("mid_boss") or []:
		if not isinstance(entry, dict):
			continue
		rows.append((
			match_id,
			len(rows),
			extract_int(entry.get("team_killed")),
			extract_int(entry.get("team_claimed")),
			extract_int(entry.get("destroyed_time_s")),
		))
	return rows


_MID_BOSS_UPSERT_SQL = (
	"INSERT OR REPLACE INTO match_mid_boss(match_id, boss_index, team_killed, team_claimed, "
	"destroyed_time_s) VALUES (?, ?, ?, ?, ?)"
)


def ingest_match_mid_boss(conn: sqlite3.Connection, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Store the match's mid boss kills. Re-ingest safe."""
	conn.execute("DELETE FROM match_mid_boss WHERE match_id=?", (match_id,))
	conn.executemany(_MID_BOSS_UPSERT_SQL, _mid_boss_rows_from_match(match_id, match_info))


async def ingest_match_mid_boss_async(conn: Any, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Async version of ingest_match_mid_boss."""
	await conn.execute("DELETE FROM match_mid_boss WHERE match_id=?", (match_id,))
	for row in _mid_boss_rows_from_match(match_id, match_info):
		await conn.execute(_MID_BOSS_UPSERT_SQL, row)


# Trail samples are normalised per player into a 0..resolution grid, so the bounds in
# the same entry are what map a sample back to world space. Every payload seen so far
# reports 16383, used only when a payload omits its own.
_PATH_DEFAULT_RESOLUTION = 16383.0


def _path_world_samples(path: Dict[str, Any], resolution_x: float, resolution_y: float) -> List[int]:
	"""One player's trail as interleaved integer world coordinates (x0, y0, x1, y1, ...).

	`x_pos`/`y_pos` are on a 0..resolution grid that the player's own bounding box was
	normalised into, so `x_min`/`x_max`/`y_min`/`y_max` from the same entry are what put
	the sample back on the map. Checked against 558 deaths across 8 matches: median
	error 224-689 world units on a 21504-unit map, which is the 1 Hz sample spacing
	rather than a transform error. Samples are one second apart, so index i is second i.
	"""
	xs = path.get("x_pos") or []
	ys = path.get("y_pos") or []
	x_min = extract_float(path.get("x_min"))
	x_max = extract_float(path.get("x_max"))
	y_min = extract_float(path.get("y_min"))
	y_max = extract_float(path.get("y_max"))
	if not xs or not ys or None in (x_min, x_max, y_min, y_max):
		return []
	span_x = x_max - x_min
	span_y = y_max - y_min
	if span_x <= 0 or span_y <= 0 or resolution_x <= 0 or resolution_y <= 0:
		return []
	coords: List[int] = []
	# Dropping a sample would desync index from elapsed time, so hold the last position.
	last_x, last_y = int(round(x_min)), int(round(y_min))
	for index in range(min(len(xs), len(ys))):
		grid_x = extract_float(xs[index])
		grid_y = extract_float(ys[index])
		if grid_x is not None and grid_y is not None:
			last_x = int(round(x_min + (grid_x / resolution_x) * span_x))
			last_y = int(round(y_min + (grid_y / resolution_y) * span_y))
		coords.extend((last_x, last_y))
	return coords


def _path_byte_series(values: Any, count: int) -> bytes:
	"""One 0-255 series as exactly `count` bytes, holding the last known value."""
	series = values if isinstance(values, list) else []
	out = bytearray()
	last = 0
	for index in range(count):
		value = extract_int(series[index]) if index < len(series) else None
		if value is not None:
			last = max(0, min(255, value))
		out.append(last)
	return bytes(out)


_PATH_INSERT_SQL = (
	"INSERT OR REPLACE INTO match_player_paths(match_id, player_slot, account_id, interval_s, "
	"sample_count, world_min_x, world_max_x, world_min_y, world_max_y, positions, health, "
	"move_type, combat_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)


def _path_rows_from_match(match_id: int, match_info: Dict[str, Any]) -> List[Tuple[Any, ...]]:
	"""One row per player trail the API reports for the match."""
	match_paths = match_info.get("match_paths")
	if not isinstance(match_paths, dict):
		return []
	entries = match_paths.get("paths")
	if not isinstance(entries, list):
		return []
	resolution_x = extract_float(match_paths.get("x_resolution")) or _PATH_DEFAULT_RESOLUTION
	resolution_y = extract_float(match_paths.get("y_resolution")) or _PATH_DEFAULT_RESOLUTION
	interval_s = extract_float(match_paths.get("interval_s"))
	account_by_slot: Dict[int, Optional[int]] = {}
	for player in match_info.get("players") or []:
		if not isinstance(player, dict):
			continue
		player_slot = extract_int(player.get("player_slot"))
		if player_slot is not None:
			account_by_slot[player_slot] = extract_int(player.get("account_id"))
	rows = []
	for path in entries:
		if not isinstance(path, dict):
			continue
		player_slot = extract_int(path.get("player_slot"))
		if player_slot is None:
			continue
		coords = _path_world_samples(path, resolution_x, resolution_y)
		if not coords:
			continue
		count = len(coords) // 2
		xs = coords[0::2]
		ys = coords[1::2]

		def optional_series(key: str) -> Optional[bytes]:
			values = path.get(key)
			return zlib.compress(_path_byte_series(values, count), 6) if values else None

		rows.append((
			match_id,
			player_slot,
			account_by_slot.get(player_slot),
			interval_s,
			count,
			min(xs),
			max(xs),
			min(ys),
			max(ys),
			zlib.compress(struct.pack(f"<{len(coords)}h", *coords), 6),
			optional_series("health"),
			optional_series("move_type"),
			optional_series("combat_type"),
		))
	return rows


def ingest_player_paths(conn: sqlite3.Connection, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Store the match's per-player position trails. Re-ingest safe."""
	conn.execute("DELETE FROM match_player_paths WHERE match_id=?", (match_id,))
	conn.executemany(_PATH_INSERT_SQL, _path_rows_from_match(match_id, match_info))


async def ingest_player_paths_async(conn: Any, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Async version of ingest_player_paths."""
	await conn.execute("DELETE FROM match_player_paths WHERE match_id=?", (match_id,))
	for row in _path_rows_from_match(match_id, match_info):
		await conn.execute(_PATH_INSERT_SQL, row)


def upsert_player_gold_sources(conn: sqlite3.Connection, match_id: int, account_id: Optional[int], stats: Any) -> None:
	"""Store the final snapshot's soul-income breakdown (gold_sources) for a player."""
	if account_id is None or not isinstance(stats, list) or not stats:
		return
	last = stats[-1] if isinstance(stats[-1], dict) else {}
	sources = last.get("gold_sources")
	if not isinstance(sources, list) or not sources:
		return
	conn.execute(
		"DELETE FROM player_gold_sources WHERE match_id=? AND account_id=?",
		(match_id, account_id),
	)
	for ent in sources:
		if not isinstance(ent, dict):
			continue
		src = extract_int(ent.get("source"))
		if src is None:
			continue
		conn.execute(
			"INSERT OR IGNORE INTO player_gold_sources"
			"(match_id, account_id, source, kills, damage, gold, gold_orbs) "
			"VALUES (?, ?, ?, ?, ?, ?, ?)",
			(
				match_id,
				account_id,
				src,
				extract_int(ent.get("kills")),
				extract_int(ent.get("damage")),
				extract_int(ent.get("gold")),
				extract_int(ent.get("gold_orbs")),
			),
		)


async def upsert_player_gold_sources_async(conn: Any, match_id: int, account_id: Optional[int], stats: Any) -> None:
	"""Async version of upsert_player_gold_sources."""
	if account_id is None or not isinstance(stats, list) or not stats:
		return
	last = stats[-1] if isinstance(stats[-1], dict) else {}
	sources = last.get("gold_sources")
	if not isinstance(sources, list) or not sources:
		return
	await conn.execute(
		"DELETE FROM player_gold_sources WHERE match_id=? AND account_id=?",
		(match_id, account_id),
	)
	for ent in sources:
		if not isinstance(ent, dict):
			continue
		src = extract_int(ent.get("source"))
		if src is None:
			continue
		await conn.execute(
			"INSERT OR IGNORE INTO player_gold_sources"
			"(match_id, account_id, source, kills, damage, gold, gold_orbs) "
			"VALUES (?, ?, ?, ?, ?, ?, ?)",
			(
				match_id,
				account_id,
				src,
				extract_int(ent.get("kills")),
				extract_int(ent.get("damage")),
				extract_int(ent.get("gold")),
				extract_int(ent.get("gold_orbs")),
			),
		)


def _aggregate_match_damage_sources(match_info: Dict[str, Any]) -> Dict[int, Dict[str, int]]:
	"""Collapse the match damage_matrix into per-account {source_name: hero damage}.

	Filters to damage stat_type (0) vs hero targets (player_slot 1-12, excluding the
	slot-0 non-hero aggregate), takes the final cumulative sample per source, and halves
	the result because deadlock-api reports damage_matrix values at exactly 2x the
	snapshot player_damage (verified: ratio == 2.0 for every player across matches).
	"""
	players = match_info.get("players") or []
	dm = match_info.get("damage_matrix") or {}
	if not players or not dm:
		return {}
	sd = dm.get("source_details") or {}
	stat_types = sd.get("stat_type") or []
	source_names = sd.get("source_name") or []
	slot_to_acct: Dict[int, int] = {}
	for p in players:
		slot = extract_int(p.get("player_slot"))
		acct = extract_int(p.get("account_id"))
		if slot is not None and acct is not None:
			slot_to_acct[slot] = acct
	result: Dict[int, Dict[str, int]] = {}
	for dealer in dm.get("damage_dealers") or []:
		if not isinstance(dealer, dict):
			continue
		slot = extract_int(dealer.get("dealer_player_slot"))
		if slot is None or slot == 0:
			continue
		acct = slot_to_acct.get(slot)
		if acct is None:
			continue
		per_source: Dict[str, int] = {}
		for entry in dealer.get("damage_sources") or []:
			if not isinstance(entry, dict):
				continue
			idx = extract_int(entry.get("source_details_index"))
			if idx is None or idx < 0 or idx >= len(stat_types) or stat_types[idx] != 0:
				continue
			name = source_names[idx] if idx < len(source_names) else f"source_{idx}"
			total = 0
			for tgt in entry.get("damage_to_players") or []:
				arr = tgt.get("damage") or []
				if arr and tgt.get("target_player_slot") != 0:
					total += int(arr[-1])
			if total:
				per_source[name] = per_source.get(name, 0) + total
		if per_source:
			result[acct] = {name: int(round(v / 2)) for name, v in per_source.items()}
	return result


def ingest_match_damage_sources(conn: sqlite3.Connection, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Store per-player damage-by-source (hero damage) for a match."""
	agg = _aggregate_match_damage_sources(match_info)
	for acct, per_source in agg.items():
		conn.execute(
			"DELETE FROM player_damage_sources WHERE match_id=? AND account_id=?",
			(match_id, acct),
		)
		for name, dmg in per_source.items():
			if dmg <= 0:
				continue
			conn.execute(
				"INSERT OR IGNORE INTO player_damage_sources (match_id, account_id, source, damage) "
				"VALUES (?, ?, ?, ?)",
				(match_id, acct, name, dmg),
			)


async def ingest_match_damage_sources_async(conn: Any, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Async version of ingest_match_damage_sources."""
	agg = _aggregate_match_damage_sources(match_info)
	for acct, per_source in agg.items():
		await conn.execute(
			"DELETE FROM player_damage_sources WHERE match_id=? AND account_id=?",
			(match_id, acct),
		)
		for name, dmg in per_source.items():
			if dmg <= 0:
				continue
			await conn.execute(
				"INSERT OR IGNORE INTO player_damage_sources (match_id, account_id, source, damage) "
				"VALUES (?, ?, ?, ?)",
				(match_id, acct, name, dmg),
			)


def upsert_user(conn: sqlite3.Connection, account_id: int, persona_name: Optional[str], avatar_url: Optional[str] = None) -> None:
	conn.execute(
		"INSERT INTO users(account_id, persona_name, avatar_url, updated_at) VALUES(?, ?, ?, ?) "
		"ON CONFLICT(account_id) DO UPDATE SET persona_name=excluded.persona_name, "
		"avatar_url=COALESCE(excluded.avatar_url, avatar_url), updated_at=excluded.updated_at",
		(account_id, persona_name or "Unknown", avatar_url or None, now_iso()),
	)


def upsert_match(
	conn: sqlite3.Connection,
	mi: Dict[str, Any],
	event_title: Optional[str] = None,
	event_week: Optional[int] = None,
	event_team_a: Optional[str] = None,
	event_team_b: Optional[str] = None,
	event_game: Optional[str] = None,
	event_team_a_ingame_side: Optional[int] = None,
	match_vod: Optional[str] = None,
	event_region: Optional[str] = None,
	event_subtitle: Optional[str] = None,
	only_fill_missing: bool = False,
) -> None:
	# Normalize team names to title case so casing variants are treated as the same team
	event_team_a = event_team_a.strip().title() if event_team_a else None
	event_team_b = event_team_b.strip().title() if event_team_b else None
	# Try to locate a start time from API payload with several fallback keys
	st = (
		mi.get("start_time")
		or mi.get("started_at")
		or mi.get("start")
		or mi.get("startTime")
		or mi.get("match_start_time")
	)
	parsed_start = parse_time_to_iso(st)
	start_iso = parsed_start or now_iso()
	# A missing API start time falls back to now, which says nothing about the version.
	game_version = resolve_game_version(parsed_start) if parsed_start else None
	updates = "duration_s, winning_team, match_outcome, game_mode, match_mode, event_title, event_week, event_team_a, event_team_b, event_game, event_team_a_ingame_side, match_vod, event_region, event_subtitle, start_time".split(", ")
	if only_fill_missing:
		update_sql = ", ".join(f"{col}=COALESCE({col}, excluded.{col})" for col in updates)
		update_sql += ", game_version=COALESCE(game_version, excluded.game_version)"
	else:
		update_sql = ", ".join(f"{col}=excluded.{col}" for col in updates)
		update_sql += ", game_version=COALESCE(excluded.game_version, game_version)"
	conn.execute(
		"INSERT INTO matches(match_id, duration_s, winning_team, match_outcome, game_mode, match_mode, event_title, event_week, event_team_a, event_team_b, event_game, event_team_a_ingame_side, match_vod, event_region, event_subtitle, start_time, game_version, created_at) "
		"VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
		"ON CONFLICT(match_id) DO UPDATE SET " + update_sql,
		(
			mi.get("match_id"),
			extract_int(mi.get("duration_s")),
			extract_int(mi.get("winning_team")),
			extract_int(mi.get("match_outcome")),
			extract_int(mi.get("game_mode")),
			extract_int(mi.get("match_mode")),
			event_title,
			event_week,
			event_team_a,
			event_team_b,
			event_game,
			event_team_a_ingame_side,
			match_vod or None,
			event_region or None,
			event_subtitle or None,
			start_iso,
			game_version,
			now_iso(),  # scraped time
		),
	)


def upsert_player(conn: sqlite3.Connection, match_id: int, player: Dict[str, Any], winning_team: Optional[int], name_by_id: Dict[int, str]) -> None:
	account_id = extract_int(player.get("account_id"))
	player_slot = extract_int(player.get("player_slot"))
	team = team_from_slot(player_slot)
	lane = extract_int(player.get("assigned_lane"))
	hero_id = extract_int(player.get("hero_id"))
	level = extract_int(player.get("level")) or extract_int(safe_get_stat(player, "level"))

	kills = extract_int(safe_get_stat(player, "kills"))
	deaths = extract_int(safe_get_stat(player, "deaths"))
	assists = extract_int(safe_get_stat(player, "assists"))
	net_worth = extract_int(safe_get_stat(player, "net_worth"))
	last_hits = extract_int(safe_get_stat(player, "last_hits"))
	denies = extract_int(safe_get_stat(player, "denies"))

	# creep_kills: explicitly read from the last stats snapshot
	_last = last_stats(player.get("stats"))
	creep_kills = extract_int(_last.get("creep_kills"))
	# optional fallback to last_hits if snapshot is missing that field
	if creep_kills is None:
		creep_kills = last_hits

	# Optional damage/heal fields
	player_damage = extract_int(safe_get_stat(player, "player_damage"))
	obj_damage = extract_int(safe_get_stat(player, "boss_damage"))  # proxy for objective damage
	player_healing = extract_int(safe_get_stat(player, "player_healing"))
	self_healing = extract_int(safe_get_stat(player, "self_healing"))
	teammate_healing = extract_int(safe_get_stat(player, "teammate_healing"))

	# Shots hit/missed: attempt to derive from snapshots if present
	shots_hit, shots_missed = derive_shots(player)

	# Pings count: length of the pings array if present
	pings = player.get("pings") or []
	pings_count = len(pings) if isinstance(pings, list) else None

	# Result for this player
	result: Optional[str] = None
	if team is not None and winning_team is not None:
		result = "Win" if int(team) == int(winning_team) else "Loss"

	# Items: store only unsold items as JSON list of item_ids, deduplicated to avoid
	# upgrade components appearing multiple times (base components stay with sold_time_s=0
	# even after being consumed into an upgrade).
	# item_build stores [{item_id, game_time_s}, ...] sorted by purchase time.
	# ability_order stores [{ability_id, game_time_s, tier}, ...] sorted by game_time_s.
	raw_items = player.get("items") or []
	# Group all raw entries by item_id to detect abilities (appear more than once or have upgrade_id != 0)
	item_groups: Dict[Any, list] = {}
	for i in raw_items:
		if isinstance(i, dict) and i.get("item_id") is not None:
			iid = i["item_id"]
			if iid not in item_groups:
				item_groups[iid] = []
			item_groups[iid].append(i)
	seen_item_ids: set = set()
	unsold_item_ids = []
	build_items = []
	ability_events = []
	for iid, entries in item_groups.items():
		is_ability = len(entries) > 1 or any(e.get("upgrade_id", 0) != 0 for e in entries)
		if is_ability:
			for tier, entry in enumerate(sorted(entries, key=lambda x: x.get("game_time_s") or 0)):
				ability_events.append({"ability_id": iid, "game_time_s": entry.get("game_time_s"), "tier": tier})
		else:
			for entry in entries:
				if entry.get("sold_time_s", 0) == 0 and iid not in seen_item_ids:
					seen_item_ids.add(iid)
					unsold_item_ids.append(iid)
					build_items.append({"item_id": iid, "game_time_s": entry.get("game_time_s")})
	build_items.sort(key=lambda x: (x["game_time_s"] is None, x["game_time_s"] or 0))
	ability_events.sort(key=lambda x: (x["game_time_s"] is None, x["game_time_s"] or 0))
	items_json = json.dumps(unsold_item_ids) if unsold_item_ids else None
	item_build_json = json.dumps(build_items) if build_items else None
	ability_order_json = json.dumps(ability_events) if ability_events else None
	# Store the complete raw items list so the build endpoint can re-classify
	# using the item catalog (required because upgrade_id semantics changed in API).
	raw_items_json = json.dumps(raw_items) if raw_items else None
	if account_id is not None:
		upsert_user(conn, account_id, name_by_id.get(account_id, "Unknown"))

	conn.execute(
		(
			"INSERT INTO players(match_id, account_id, player_slot, team, lane, hero_id, level, kills, deaths, assists, net_worth, last_hits, denies, creep_kills, shots_hit, shots_missed, player_damage, obj_damage, player_healing, self_healing, teammate_healing, pings_count, result, items, item_build, ability_order, raw_items_json) "
			"VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
			"ON CONFLICT(match_id, account_id) DO UPDATE SET "
			"player_slot=excluded.player_slot, team=excluded.team, lane=excluded.lane, hero_id=excluded.hero_id, level=excluded.level, "
			"kills=excluded.kills, deaths=excluded.deaths, assists=excluded.assists, net_worth=excluded.net_worth, "
			"last_hits=excluded.last_hits, denies=excluded.denies, creep_kills=excluded.creep_kills, "
			"shots_hit=excluded.shots_hit, shots_missed=excluded.shots_missed, player_damage=excluded.player_damage, "
			"obj_damage=excluded.obj_damage, player_healing=excluded.player_healing, self_healing=excluded.self_healing, teammate_healing=excluded.teammate_healing, pings_count=excluded.pings_count, result=excluded.result, items=excluded.items, item_build=excluded.item_build, ability_order=excluded.ability_order, raw_items_json=excluded.raw_items_json"
		),
		(
			match_id,
			account_id,
			player_slot,
			team,
			lane,
			hero_id,
			level,
			kills,
			deaths,
			assists,
			net_worth,
			last_hits,
			denies,
			creep_kills,
			shots_hit,
			shots_missed,
			player_damage,
			obj_damage,
			player_healing,
			self_healing,
			teammate_healing,
			pings_count,
			result,
			items_json,
			item_build_json,
			ability_order_json,
			raw_items_json,
		),
	)
	upsert_player_snapshots(conn, match_id, account_id, player.get("stats"))
	upsert_player_gold_sources(conn, match_id, account_id, player.get("stats"))



def derive_shots(player):
	"""Attempt to find and aggregate shots hit/missed across available data.

	We look for common keys in the player's last stats snapshot and across all snapshots if available.
	Returns (shots_hit, shots_missed) which may be None if unavailable.
	"""
	keys_hit = {"shots_hit", "hit_shots", "hits"}
	keys_miss = {"shots_missed", "missed_shots", "misses"}

	# helper to scan a stat dict
	def scan(d: Dict[str, Any]) -> Tuple[Optional[int], Optional[int]]:
		sh = None
		sm = None
		for k in d.keys():
			lk = str(k).lower()
			if lk in keys_hit:
				sh = extract_int(d.get(k))
			if lk in keys_miss:
				sm = extract_int(d.get(k))
		return sh, sm

	# 1) try last snapshot
	ls = last_stats(player.get("stats"))
	sh, sm = scan(ls)

	# 2) fallback to top-level if not found
	if sh is None or sm is None:
		tsh, tsm = scan(player)
		sh = sh if sh is not None else tsh
		sm = sm if sm is not None else tsm

	# 3) If still None, attempt to aggregate over all snapshots
	if (sh is None or sm is None) and isinstance(player.get("stats"), list):
		agg_hit = 0
		agg_miss = 0
		found_hit = False
		found_miss = False
		for s in player.get("stats") or []:
			h, m = scan(s)
			if h is not None:
				agg_hit += h
				found_hit = True
			if m is not None:
				agg_miss += m
				found_miss = True
		sh = agg_hit if found_hit else sh
		sm = agg_miss if found_miss else sm

	return sh, sm


def recompute_user_stats(conn: sqlite3.Connection, account_id: int) -> None:
	"""Recompute aggregate stats for a single user from players table."""
	cur = conn.execute(
		"""
		SELECT
			COUNT(*) AS matches_played,
			SUM(CASE WHEN p.result = 'Win' THEN 1 ELSE 0 END) AS wins,
			SUM(CASE WHEN p.result = 'Loss' THEN 1 ELSE 0 END) AS losses,
			SUM(COALESCE(p.kills,0)) AS kills,
			SUM(COALESCE(p.deaths,0)) AS deaths,
			SUM(COALESCE(p.assists,0)) AS assists,
			SUM(COALESCE(p.last_hits,0)) AS last_hits,
			SUM(COALESCE(p.denies,0)) AS denies,
			SUM(COALESCE(p.creep_kills,0)) AS creep_kills,
			SUM(COALESCE(p.shots_hit,0)) AS shots_hit,
			SUM(COALESCE(p.shots_missed,0)) AS shots_missed,
			SUM(COALESCE(p.player_damage,0)) AS player_damage,
			SUM(COALESCE(p.obj_damage,0)) AS obj_damage,
			SUM(COALESCE(p.player_healing,0)) AS player_healing,
			SUM(COALESCE(p.pings_count,0)) AS pings_count
		FROM players p
		WHERE p.account_id = ?
		""",
		(account_id,),
	)
	row = cur.fetchone()
	if not row:
		# No matches yet; clear stats
		conn.execute(
			"INSERT INTO user_stats(account_id, matches_played, wins, losses, kills, deaths, assists, last_hits, denies, creep_kills, shots_hit, shots_missed, player_damage, obj_damage, player_healing, pings_count, avg_kda, winrate, updated_at) "
			"VALUES(?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.0, 0.0, ?) "
			"ON CONFLICT(account_id) DO UPDATE SET matches_played=0, wins=0, losses=0, kills=0, deaths=0, assists=0, last_hits=0, denies=0, creep_kills=0, shots_hit=0, shots_missed=0, player_damage=0, obj_damage=0, player_healing=0, pings_count=0, avg_kda=0.0, winrate=0.0, updated_at=excluded.updated_at",
			(account_id, now_iso()),
		)
		return

	(
		matches_played,
		wins,
		losses,
		kills,
		deaths,
		assists,
		last_hits,
		denies,
		creep_kills,
		shots_hit,
		shots_missed,
		player_damage,
		obj_damage,
		player_healing,
		pings_count,
	) = row

	# Compute derived metrics
	avg_kda = 0.0
	if matches_played and matches_played > 0:
		# Use overall totals to compute KDA; avoid div-by-zero
		denom = deaths if deaths and deaths > 0 else 1
		avg_kda = float(kills + assists) / float(denom)
	winrate = float(wins) / float(matches_played) if matches_played and matches_played > 0 else 0.0

	conn.execute(
		"""
		INSERT INTO user_stats(
			account_id, matches_played, wins, losses, kills, deaths, assists, last_hits, denies, creep_kills, shots_hit, shots_missed, player_damage, obj_damage, player_healing, pings_count, avg_kda, winrate, updated_at
		) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) 
		ON CONFLICT(account_id) DO UPDATE SET 
			matches_played=excluded.matches_played,
			wins=excluded.wins,
			losses=excluded.losses,
			kills=excluded.kills,
			deaths=excluded.deaths,
			assists=excluded.assists,
			last_hits=excluded.last_hits,
			denies=excluded.denies,
			creep_kills=excluded.creep_kills,
			shots_hit=excluded.shots_hit,
			shots_missed=excluded.shots_missed,
			player_damage=excluded.player_damage,
			obj_damage=excluded.obj_damage,
			player_healing=excluded.player_healing,
			pings_count=excluded.pings_count,
			avg_kda=excluded.avg_kda,
			winrate=excluded.winrate,
			updated_at=excluded.updated_at
		""",
		(
			account_id,
			matches_played or 0,
			wins or 0,
			losses or 0,
			kills or 0,
			deaths or 0,
			assists or 0,
			last_hits or 0,
			denies or 0,
			creep_kills or 0,
			shots_hit or 0,
			shots_missed or 0,
			player_damage or 0,
			obj_damage or 0,
			player_healing or 0,
			pings_count or 0,
			avg_kda,
			winrate,
			now_iso(),
		),
	)


def recompute_user_stats_bulk(conn: sqlite3.Connection, account_ids: List[int]) -> None:
	for aid in account_ids:
		if aid is None:
			continue
		recompute_user_stats(conn, int(aid))


# ----------------- Async DB Layer (asqlite) -----------------

async def adb_connect(db_path: Path) -> asqlite.Connection:
	conn = await asqlite.connect(str(db_path), timeout=15)
	await conn.execute("PRAGMA foreign_keys=ON;")
	await conn.execute("PRAGMA busy_timeout=5000;")
	return conn


async def db_init_async(conn: asqlite.Connection) -> bool:
	"""Async schema init + migrations.

	Returns True when a migration added columns that require broad backfill.
	"""
	await conn.executescript(SCHEMA_SQL)
	large_table_change = False
	try:
		cur = await conn.execute("PRAGMA table_info(matches)")
		rows = await cur.fetchall()
		await cur.close()
		cols = {r[1] for r in rows}
		if "start_time" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN start_time TEXT")
			large_table_change = True
		if "event_title" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_title TEXT")
			large_table_change = True
		if "event_week" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_week INTEGER")
			large_table_change = True
		if "event_team_a" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_team_a TEXT")
			large_table_change = True
		if "event_team_b" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_team_b TEXT")
			large_table_change = True
		if "event_game" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_game TEXT")
			large_table_change = True
		if "event_team_a_ingame_side" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_team_a_ingame_side INTEGER")
			large_table_change = True
		if "match_vod" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN match_vod TEXT")
			large_table_change = True
		if "event_region" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_region TEXT")
			large_table_change = True
		if "event_subtitle" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN event_subtitle TEXT")
			large_table_change = True
		if "game_version" not in cols:
			await conn.execute("ALTER TABLE matches ADD COLUMN game_version INTEGER")
		await conn.commit()
	except Exception:
		pass
	try:
		cur = await conn.execute("PRAGMA table_info(users)")
		rows = await cur.fetchall()
		await cur.close()
		cols = {r[1] for r in rows}
		if "avatar_url" not in cols:
			await conn.execute("ALTER TABLE users ADD COLUMN avatar_url TEXT")
		await conn.commit()
	except Exception:
		pass
	try:
		cur = await conn.execute("PRAGMA table_info(player_deaths)")
		rows = await cur.fetchall()
		await cur.close()
		death_cols = {r[1] for r in rows}
		for column, column_type in (
			("position_x", "REAL"),
			("position_y", "REAL"),
			("position_z", "REAL"),
			("midpoint_distance_x", "REAL"),
			("midpoint_distance_y", "REAL"),
			("midpoint_distance_z", "REAL"),
			("killer_player_slot", "INTEGER"),
			("time_to_kill_s", "REAL"),
			("death_duration_s", "INTEGER"),
			("killer_position_x", "REAL"),
			("killer_position_y", "REAL"),
			("killer_position_z", "REAL"),
		):
			if column not in death_cols:
				await conn.execute(f"ALTER TABLE player_deaths ADD COLUMN {column} {column_type}")
		await conn.commit()
	except Exception:
		pass
	try:
		cur = await conn.execute("PRAGMA table_info(players)")
		rows = await cur.fetchall()
		await cur.close()
		cols = [r[1] for r in rows]
		if "self_healing" not in cols:
			await conn.execute("ALTER TABLE players ADD COLUMN self_healing INTEGER")
		if "teammate_healing" not in cols:
			await conn.execute("ALTER TABLE players ADD COLUMN teammate_healing INTEGER")
		await conn.commit()
	except Exception:
		pass

	try:
		cur = await conn.execute("PRAGMA table_info(players)")
		rows = await cur.fetchall()
		await cur.close()
		cols = {r[1] for r in rows}
		if "items" not in cols:
			await conn.execute("ALTER TABLE players ADD COLUMN items TEXT")
			large_table_change = True
		await conn.commit()
	except Exception:
		pass

	await conn.commit()
	return large_table_change


async def upsert_user_async(conn: asqlite.Connection, account_id: int, persona_name: Optional[str], avatar_url: Optional[str] = None) -> None:
	await conn.execute(
		"INSERT INTO users(account_id, persona_name, avatar_url, updated_at) VALUES(?, ?, ?, ?) "
		"ON CONFLICT(account_id) DO UPDATE SET persona_name=excluded.persona_name, "
		"avatar_url=COALESCE(excluded.avatar_url, avatar_url), updated_at=excluded.updated_at",
		(account_id, persona_name or "Unknown", avatar_url or None, now_iso()),
	)


async def upsert_match_async(
	conn: asqlite.Connection,
	mi: Dict[str, Any],
	event_title: Optional[str] = None,
	event_week: Optional[int] = None,
	event_team_a: Optional[str] = None,
	event_team_b: Optional[str] = None,
	event_game: Optional[str] = None,
	event_team_a_ingame_side: Optional[int] = None,
	match_vod: Optional[str] = None,
	event_region: Optional[str] = None,
	event_subtitle: Optional[str] = None,
) -> None:
	st = (
		mi.get("start_time")
		or mi.get("started_at")
		or mi.get("start")
		or mi.get("startTime")
		or mi.get("match_start_time")
	)
	parsed_start = parse_time_to_iso(st)
	start_iso = parsed_start or now_iso()
	# Blocking HTTP only on a cache miss; run off the event loop.
	game_version = (
		await asyncio.to_thread(resolve_game_version, parsed_start) if parsed_start else None
	)
	await conn.execute(
		"INSERT INTO matches(match_id, duration_s, winning_team, match_outcome, game_mode, match_mode, event_title, event_week, event_team_a, event_team_b, event_game, event_team_a_ingame_side, match_vod, event_region, event_subtitle, start_time, game_version, created_at) "
		"VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
		"ON CONFLICT(match_id) DO UPDATE SET duration_s=excluded.duration_s, winning_team=excluded.winning_team, match_outcome=excluded.match_outcome, game_mode=excluded.game_mode, match_mode=excluded.match_mode, event_title=excluded.event_title, event_week=excluded.event_week, event_team_a=excluded.event_team_a, event_team_b=excluded.event_team_b, event_game=excluded.event_game, event_team_a_ingame_side=excluded.event_team_a_ingame_side, match_vod=excluded.match_vod, event_region=excluded.event_region, event_subtitle=excluded.event_subtitle, start_time=excluded.start_time, game_version=COALESCE(excluded.game_version, game_version)",
		(
			mi.get("match_id"),
			extract_int(mi.get("duration_s")),
			extract_int(mi.get("winning_team")),
			extract_int(mi.get("match_outcome")),
			extract_int(mi.get("game_mode")),
			extract_int(mi.get("match_mode")),
			event_title,
			event_week,
			event_team_a,
			event_team_b,
			event_game,
			event_team_a_ingame_side,
			match_vod or None,
			event_region or None,
			event_subtitle or None,
			start_iso,
			game_version,
			now_iso(),
		),
	)


async def upsert_player_async(
	conn: asqlite.Connection,
	match_id: int,
	player: Dict[str, Any],
	winning_team: Optional[int],
	name_by_id: Dict[int, str],
) -> None:
	account_id = extract_int(player.get("account_id"))
	player_slot = extract_int(player.get("player_slot"))
	team = team_from_slot(player_slot)
	lane = extract_int(player.get("assigned_lane"))
	hero_id = extract_int(player.get("hero_id"))
	level = extract_int(player.get("level")) or extract_int(safe_get_stat(player, "level"))

	kills = extract_int(safe_get_stat(player, "kills"))
	deaths = extract_int(safe_get_stat(player, "deaths"))
	assists = extract_int(safe_get_stat(player, "assists"))
	net_worth = extract_int(safe_get_stat(player, "net_worth"))
	last_hits = extract_int(safe_get_stat(player, "last_hits"))
	denies = extract_int(safe_get_stat(player, "denies"))

	_last = last_stats(player.get("stats"))
	creep_kills = extract_int(_last.get("creep_kills"))
	if creep_kills is None:
		creep_kills = last_hits

	player_damage = extract_int(safe_get_stat(player, "player_damage"))
	obj_damage = extract_int(safe_get_stat(player, "boss_damage"))
	player_healing = extract_int(safe_get_stat(player, "player_healing"))
	self_healing = extract_int(safe_get_stat(player, "self_healing"))
	teammate_healing = extract_int(safe_get_stat(player, "teammate_healing"))
	shots_hit, shots_missed = derive_shots(player)
	pings = player.get("pings") or []
	pings_count = len(pings) if isinstance(pings, list) else None

	result: Optional[str] = None
	if team is not None and winning_team is not None:
		result = "Win" if int(team) == int(winning_team) else "Loss"

	raw_items = player.get("items") or []
	item_groups: Dict[Any, list] = {}
	for i in raw_items:
		if isinstance(i, dict) and i.get("item_id") is not None:
			iid = i["item_id"]
			if iid not in item_groups:
				item_groups[iid] = []
			item_groups[iid].append(i)
	seen_item_ids: set = set()
	unsold_item_ids = []
	build_items = []
	ability_events = []
	for iid, entries in item_groups.items():
		is_ability = len(entries) > 1 or any(e.get("upgrade_id", 0) != 0 for e in entries)
		if is_ability:
			for tier, entry in enumerate(sorted(entries, key=lambda x: x.get("game_time_s") or 0)):
				ability_events.append({"ability_id": iid, "game_time_s": entry.get("game_time_s"), "tier": tier})
		else:
			for entry in entries:
				if entry.get("sold_time_s", 0) == 0 and iid not in seen_item_ids:
					seen_item_ids.add(iid)
					unsold_item_ids.append(iid)
					build_items.append({"item_id": iid, "game_time_s": entry.get("game_time_s")})
	build_items.sort(key=lambda x: (x["game_time_s"] is None, x["game_time_s"] or 0))
	ability_events.sort(key=lambda x: (x["game_time_s"] is None, x["game_time_s"] or 0))
	items_json = json.dumps(unsold_item_ids) if unsold_item_ids else None
	item_build_json = json.dumps(build_items) if build_items else None
	ability_order_json = json.dumps(ability_events) if ability_events else None
	raw_items_json = json.dumps(raw_items) if raw_items else None

	if account_id is not None:
		await upsert_user_async(conn, account_id, name_by_id.get(account_id, "Unknown"))

	await conn.execute(
		(
			"INSERT INTO players(match_id, account_id, player_slot, team, lane, hero_id, level, kills, deaths, assists, net_worth, last_hits, denies, creep_kills, shots_hit, shots_missed, player_damage, obj_damage, player_healing, self_healing, teammate_healing, pings_count, result, items, item_build, ability_order, raw_items_json) "
			"VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
			"ON CONFLICT(match_id, account_id) DO UPDATE SET "
			"player_slot=excluded.player_slot, team=excluded.team, lane=excluded.lane, hero_id=excluded.hero_id, level=excluded.level, "
			"kills=excluded.kills, deaths=excluded.deaths, assists=excluded.assists, net_worth=excluded.net_worth, "
			"last_hits=excluded.last_hits, denies=excluded.denies, creep_kills=excluded.creep_kills, "
			"shots_hit=excluded.shots_hit, shots_missed=excluded.shots_missed, player_damage=excluded.player_damage, "
			"obj_damage=excluded.obj_damage, player_healing=excluded.player_healing, self_healing=excluded.self_healing, teammate_healing=excluded.teammate_healing, pings_count=excluded.pings_count, result=excluded.result, items=excluded.items, item_build=excluded.item_build, ability_order=excluded.ability_order, raw_items_json=excluded.raw_items_json"
		),
		(
			match_id,
			account_id,
			player_slot,
			team,
			lane,
			hero_id,
			level,
			kills,
			deaths,
			assists,
			net_worth,
			last_hits,
			denies,
			creep_kills,
			shots_hit,
			shots_missed,
			player_damage,
			obj_damage,
			player_healing,
			self_healing,
			teammate_healing,
			pings_count,
			result,
			items_json,
			item_build_json,
			ability_order_json,
			raw_items_json,
		),
	)
	await upsert_player_snapshots_async(conn, match_id, account_id, player.get("stats"))
	await upsert_player_gold_sources_async(conn, match_id, account_id, player.get("stats"))


def _derive_player_item_payloads(raw_items: Any) -> Tuple[Optional[str], Optional[str], Optional[str], Optional[str]]:
	"""Return items_json, item_build_json, ability_order_json, raw_items_json from API raw item list."""
	raw_list = raw_items if isinstance(raw_items, list) else []
	item_groups: Dict[Any, list] = {}
	for i in raw_list:
		if isinstance(i, dict) and i.get("item_id") is not None:
			iid = i["item_id"]
			if iid not in item_groups:
				item_groups[iid] = []
			item_groups[iid].append(i)

	seen_item_ids: set = set()
	unsold_item_ids: List[Any] = []
	build_items: List[Dict[str, Any]] = []
	ability_events: List[Dict[str, Any]] = []

	for iid, entries in item_groups.items():
		is_ability = len(entries) > 1 or any(e.get("upgrade_id", 0) != 0 for e in entries)
		if is_ability:
			for tier, entry in enumerate(sorted(entries, key=lambda x: x.get("game_time_s") or 0)):
				ability_events.append({"ability_id": iid, "game_time_s": entry.get("game_time_s"), "tier": tier})
		else:
			for entry in entries:
				if entry.get("sold_time_s", 0) == 0 and iid not in seen_item_ids:
					seen_item_ids.add(iid)
					unsold_item_ids.append(iid)
					build_items.append({"item_id": iid, "game_time_s": entry.get("game_time_s")})

	build_items.sort(key=lambda x: (x["game_time_s"] is None, x["game_time_s"] or 0))
	ability_events.sort(key=lambda x: (x["game_time_s"] is None, x["game_time_s"] or 0))

	items_json = json.dumps(unsold_item_ids) if unsold_item_ids else None
	item_build_json = json.dumps(build_items) if build_items else None
	ability_order_json = json.dumps(ability_events) if ability_events else None
	raw_items_json = json.dumps(raw_list) if raw_list else None
	return items_json, item_build_json, ability_order_json, raw_items_json


def backfill_all_player_items(conn: sqlite3.Connection) -> None:
	"""Breaking behavior: refresh item columns for every current match on every run."""
	rows = conn.execute(
		'''
		SELECT DISTINCT match_id FROM matches
		WHERE match_id > 0
		ORDER BY match_id DESC
		'''
	).fetchall()
	match_ids = [int(r[0]) for r in rows]
	if not match_ids:
		print("[backfill-items] No current matches found.")
		return

	print(f"[backfill-items] Full sweep enabled. Checking {len(match_ids)} matches.")
	updated_matches = 0
	updated_players = 0
	skipped = 0
	errors = 0

	for idx, match_id in enumerate(match_ids, start=1):
		print(f"[backfill-items] {idx}/{len(match_ids)} match {match_id}...")
		try:
			mi = fetch_match_metadata(match_id)
		except SkipMatchSilent:
			skipped += 1
			continue
		except Exception as e:
			print(f"[backfill-items] Fetch failed for {match_id}: {e}")
			errors += 1
			continue

		players = mi.get("players") or []
		if not players:
			skipped += 1
			continue

		match_updated = False
		for player in players:
			account_id = extract_int(player.get("account_id"))
			if account_id is None:
				continue
			items_json, item_build_json, ability_order_json, raw_items_json = _derive_player_item_payloads(player.get("items") or [])
			cur = conn.execute(
				'''
				UPDATE players
				SET items = ?, item_build = ?, ability_order = ?, raw_items_json = ?
				WHERE match_id = ? AND account_id = ?
				''',
				(items_json, item_build_json, ability_order_json, raw_items_json, match_id, account_id),
			)
			if cur.rowcount and cur.rowcount > 0:
				updated_players += 1
				match_updated = True

		if match_updated:
			updated_matches += 1

	conn.commit()
	print(
		f"[backfill-items] Done. Updated {updated_players} players across {updated_matches} matches. "
		f"Skipped {skipped}. Errors {errors}."
	)


def backfill_all_player_lanes(conn: sqlite3.Connection) -> None:
	"""Targeted backfill: populate players.lane from the match metadata's assigned_lane.

	Only visits matches that still have at least one player with a NULL lane, so it is
	cheap to re-run. Matches that never expose assigned_lane stay NULL (the frontend
	falls back to deriving the lane from player_slot).
	"""
	rows = conn.execute(
		'''
		SELECT DISTINCT match_id FROM players
		WHERE lane IS NULL
		ORDER BY match_id DESC
		'''
	).fetchall()
	match_ids = [int(r[0]) for r in rows]
	if not match_ids:
		print("[backfill-lanes] No matches missing lane data.")
		return

	print(f"[backfill-lanes] Checking {len(match_ids)} matches missing lane data.")
	updated_players = 0
	updated_matches = 0
	skipped = 0
	errors = 0

	for idx, match_id in enumerate(match_ids, start=1):
		print(f"[backfill-lanes] {idx}/{len(match_ids)} match {match_id}...")
		try:
			mi = fetch_match_metadata(match_id)
		except SkipMatchSilent:
			skipped += 1
			continue
		except Exception as e:
			print(f"[backfill-lanes] Fetch failed for {match_id}: {e}")
			errors += 1
			continue

		players = mi.get("players") or []
		if not players:
			skipped += 1
			continue

		match_updated = False
		for player in players:
			account_id = extract_int(player.get("account_id"))
			lane = extract_int(player.get("assigned_lane"))
			if account_id is None or lane is None:
				continue
			cur = conn.execute(
				"UPDATE players SET lane = ? WHERE match_id = ? AND account_id = ?",
				(lane, match_id, account_id),
			)
			if cur.rowcount and cur.rowcount > 0:
				updated_players += 1
				match_updated = True

		if match_updated:
			updated_matches += 1

	conn.commit()
	print(
		f"[backfill-lanes] Done. Updated {updated_players} players across {updated_matches} matches. "
		f"Skipped {skipped}. Errors {errors}."
	)


def backfill_all_player_gold_sources(conn: sqlite3.Connection) -> None:
	"""Populate player_gold_sources (soul income) for matches that have players but no rows yet."""
	rows = conn.execute(
		"SELECT DISTINCT p.match_id FROM players p "
		"WHERE NOT EXISTS (SELECT 1 FROM player_gold_sources g WHERE g.match_id = p.match_id) "
		"ORDER BY p.match_id DESC"
	).fetchall()
	match_ids = [int(r[0]) for r in rows]
	if not match_ids:
		print("[backfill-goldsrc] No matches missing gold source data.")
		return
	print(f"[backfill-goldsrc] Checking {len(match_ids)} matches missing gold source data.")
	updated_matches = 0
	skipped = 0
	errors = 0
	for idx, match_id in enumerate(match_ids, start=1):
		try:
			mi = fetch_match_metadata(match_id)
		except SkipMatchSilent:
			skipped += 1
			continue
		except Exception as e:
			print(f"[backfill-goldsrc] Fetch failed for {match_id}: {e}")
			errors += 1
			continue
		players = mi.get("players") or []
		if not players:
			skipped += 1
			continue
		for player in players:
			account_id = extract_int(player.get("account_id"))
			if account_id is not None:
				upsert_player_gold_sources(conn, match_id, account_id, player.get("stats"))
		updated_matches += 1
		if idx % 10 == 0:
			conn.commit()
	conn.commit()
	print(
		f"[backfill-goldsrc] Done. Updated {updated_matches} matches. "
		f"Skipped {skipped}. Errors {errors}."
	)


def backfill_all_player_damage_sources(conn: sqlite3.Connection) -> None:
	"""Populate player_damage_sources (damage by source) for matches that have players but no rows yet."""
	rows = conn.execute(
		"SELECT DISTINCT p.match_id FROM players p "
		"WHERE NOT EXISTS (SELECT 1 FROM player_damage_sources g WHERE g.match_id = p.match_id) "
		"ORDER BY p.match_id DESC"
	).fetchall()
	match_ids = [int(r[0]) for r in rows]
	if not match_ids:
		print("[backfill-dmgsrc] No matches missing damage source data.")
		return
	print(f"[backfill-dmgsrc] Checking {len(match_ids)} matches missing damage source data.")
	updated_matches = 0
	skipped = 0
	errors = 0
	for idx, match_id in enumerate(match_ids, start=1):
		try:
			mi = fetch_match_metadata(match_id)
		except SkipMatchSilent:
			skipped += 1
			continue
		except Exception as e:
			print(f"[backfill-dmgsrc] Fetch failed for {match_id}: {e}")
			errors += 1
			continue
		if not (mi.get("players") or mi.get("damage_matrix")):
			skipped += 1
			continue
		ingest_match_damage_sources(conn, match_id, mi)
		updated_matches += 1
		if idx % 10 == 0:
			conn.commit()
			print(f"[backfill-dmgsrc] {idx}/{len(match_ids)} matches processed ({updated_matches} updated, {errors} errors)")
	conn.commit()
	print(
		f"[backfill-dmgsrc] Done. Updated {updated_matches} matches. "
		f"Skipped {skipped}. Errors {errors}."
	)


def backfill_all_match_timeline(
	conn: sqlite3.Connection,
	only_match_id: Optional[int] = None,
	since_week: Optional[int] = None,
) -> None:
	"""Populate match_objectives / match_mid_boss and the death detail columns.

	Targets matches that have players but no objective rows, which is every match
	ingested before the timeline tables existed, plus matches whose deaths predate a
	column added to `player_deaths` since -- re-running the deaths is what fills
	those, so the second arm keeps a new column from silently staying empty on the
	matches that already have objectives. One metadata request per match.

	`only_match_id` does just that match; `since_week` keeps the sweep to matches
	from that event week onwards, so a repair after a bad night need not walk the
	whole history.
	"""
	if only_match_id is not None:
		match_ids = [int(only_match_id)]
		print(f"[timelinebackfill] Backfilling timeline rows for match {only_match_id}.")
	else:
		sql = (
			"SELECT DISTINCT p.match_id FROM players p "
			"WHERE ("
			"NOT EXISTS (SELECT 1 FROM match_objectives o WHERE o.match_id = p.match_id) "
			"OR EXISTS ("
			"SELECT 1 FROM player_deaths d WHERE d.match_id = p.match_id "
			"AND d.killer_player_slot IS NOT NULL AND d.killer_position_x IS NULL"
			")"
			")"
		)
		params: List[Any] = []
		scope = ""
		if since_week is not None:
			sql += " AND p.match_id IN (SELECT match_id FROM matches WHERE event_week >= ?)"
			params.append(int(since_week))
			scope = f" since week {int(since_week)}"
		sql += " ORDER BY p.match_id DESC"
		rows = conn.execute(sql, tuple(params)).fetchall()
		match_ids = [int(r[0]) for r in rows]
		if not match_ids:
			print(f"[timelinebackfill] No matches missing timeline data{scope}.")
			return
		print(f"[timelinebackfill] Checking {len(match_ids)} matches missing timeline data{scope}.")
	updated_matches = 0
	skipped = 0
	errors = 0
	for idx, match_id in enumerate(match_ids, start=1):
		try:
			mi = fetch_match_metadata(match_id)
		except SkipMatchSilent:
			skipped += 1
			continue
		except Exception as e:
			print(f"[timelinebackfill] Fetch failed for {match_id}: {e}")
			errors += 1
			continue
		if not (mi.get("objectives") or mi.get("players")):
			skipped += 1
			continue
		ingest_match_objectives(conn, match_id, mi)
		ingest_match_mid_boss(conn, match_id, mi)
		# Re-running deaths is what fills the new death-detail columns.
		ingest_player_deaths(conn, match_id, mi)
		updated_matches += 1
		if idx % 10 == 0:
			conn.commit()
			print(f"[timelinebackfill] {idx}/{len(match_ids)} matches processed ({updated_matches} updated, {errors} errors)")
	conn.commit()
	print(
		f"[timelinebackfill] Done. Updated {updated_matches} matches. "
		f"Skipped {skipped}. Errors {errors}."
	)


def backfill_all_player_paths(
	conn: sqlite3.Connection,
	only_match_id: Optional[int] = None,
	since_week: Optional[int] = None,
) -> None:
	"""Populate match_player_paths for matches missing trails, or for one named match.

	One metadata request per match, and the metadata payload carries every player's
	whole-match trail, so a full sweep is heavy: expect it to be slow and to pull a
	couple of megabytes per match. Re-running only fetches what is still missing,
	and `since_week` keeps a sweep to matches from that event week onwards.
	"""
	if only_match_id is not None:
		match_ids = [int(only_match_id)]
		print(f"[pathsbackfill] Backfilling position trails for match {only_match_id}.")
	else:
		sql = (
			"SELECT DISTINCT p.match_id FROM players p "
			"WHERE NOT EXISTS (SELECT 1 FROM match_player_paths t WHERE t.match_id = p.match_id)"
		)
		params: List[Any] = []
		scope = ""
		if since_week is not None:
			sql += " AND p.match_id IN (SELECT match_id FROM matches WHERE event_week >= ?)"
			params.append(int(since_week))
			scope = f" since week {int(since_week)}"
		sql += " ORDER BY p.match_id DESC"
		rows = conn.execute(sql, tuple(params)).fetchall()
		match_ids = [int(r[0]) for r in rows]
		if not match_ids:
			# "Nothing is missing" and "there is nothing here" are very different
			# answers, and the second one usually means the wrong database was used.
			if since_week is not None:
				known = conn.execute(
					"SELECT COUNT(DISTINCT p.match_id) FROM players p "
					"WHERE p.match_id IN (SELECT match_id FROM matches WHERE event_week >= ?)",
					(int(since_week),),
				).fetchone()[0]
			else:
				known = conn.execute("SELECT COUNT(DISTINCT match_id) FROM players").fetchone()[0]
			if not known:
				if since_week is None:
					print("[pathsbackfill] This database has no matches recorded, so there is nothing to backfill.")
				else:
					print(f"[pathsbackfill] No matches recorded{scope}, so there is nothing to backfill.")
			else:
				print(f"[pathsbackfill] All {known} matches{scope} already have position trails.")
			return
		print(f"[pathsbackfill] Fetching position trails for {len(match_ids)} matches{scope}.")
	updated_matches = 0
	skipped = 0
	errors = 0
	for idx, match_id in enumerate(match_ids, start=1):
		try:
			match_info = fetch_match_metadata(match_id)
		except SkipMatchSilent:
			skipped += 1
			continue
		except Exception as e:
			print(f"[pathsbackfill] Fetch failed for {match_id}: {e}")
			errors += 1
			continue
		if not match_info.get("match_paths"):
			skipped += 1
			print(f"[pathsbackfill] Match {match_id} has no position trails in its metadata.")
			continue
		ingest_player_paths(conn, match_id, match_info)
		updated_matches += 1
		if idx % 10 == 0:
			conn.commit()
			print(f"[pathsbackfill] {idx}/{len(match_ids)} matches processed ({updated_matches} updated, {errors} errors)")
	conn.commit()
	print(
		f"[pathsbackfill] Done. Updated {updated_matches} matches. "
		f"Skipped {skipped}. Errors {errors}."
	)


# Lane ids for the DLNS 3-lane map (callouts): 1=York(Yellow), 4=Broadway(Blue), 6=Greenwich(Green).
# Lanes sit at fixed map X positions; from leftmost to rightmost X the corridors are
# lane 1, lane 4, lane 6. Valve's map data agrees: objective lane slots 1/3/4 are lanes
# 1/4/6, and those towers sit at relative X 0.07 / 0.45 / 0.78. Scoring all six orderings
# against the API's assigned_lane over 456 players across 39 matches rates (1, 4, 6)
# highest; the previous (1, 6, 4) rated lowest of the six.
LANE_BY_XPOS = (1, 4, 6)
# Laning window used for positional clustering (seconds of game time).
LANE_INFER_START_S = 120
LANE_INFER_END_S = 300


def infer_lanes_from_paths(mi: Dict[str, Any]) -> Dict[int, int]:
	"""Infer each player's real lane from match_paths positions during laning.

	Returns {player_slot: lane_id} for players we could infer; empty dict if
	match_paths is missing or incomplete. Player slots are 1-12 (same numbering as
	the players array): team0 = 1-6, team1 = 7-12. (The damage/paths indexing slot
	0 is a non-hero aggregate and is never a real player.)

	Method: mean world X per player over the laning window (LANE_INFER_START_S..END_S,
	2-5 min), split each team's six players into three lane pairs by X order
	(exactly 2 per lane), pair the two teams' lanes by nearest mean X (same
	corridor), then label the 3 lanes by fixed map geometry (LANE_BY_XPOS).
	assigned_lane is NOT used for labeling - it is noise (players swap freely).

	Positions are converted to world coordinates first because `x_pos` is normalised
	into each player's own bounding box (`x_min`/`x_max`), so raw grid values are not
	a shared axis and cannot be compared between players.
	"""
	players = mi.get("players") or []
	by_slot: Dict[int, Dict[str, Any]] = {}
	for p in players:
		ps = extract_int(p.get("player_slot"))
		if ps is not None:
			by_slot[ps] = p

	mp = mi.get("match_paths") or {}
	paths: Dict[int, Dict[str, Any]] = {}
	for p in mp.get("paths") or []:
		ps = extract_int(p.get("player_slot"))
		if ps is not None:
			paths[ps] = p
	if not paths or len(paths) < 12:
		return {}

	resolution_x = extract_float(mp.get("x_resolution")) or _PATH_DEFAULT_RESOLUTION
	resolution_y = extract_float(mp.get("y_resolution")) or _PATH_DEFAULT_RESOLUTION
	interval = extract_float(mp.get("interval_s")) or 1.0
	i0 = int(LANE_INFER_START_S / interval)
	i1 = int(LANE_INFER_END_S / interval)
	mean_x: Dict[int, float] = {}
	for ps, p in paths.items():
		# `x_pos` is normalised into each player's own bounding box, so two players in
		# the same lane can carry wildly different grid values. Convert to world X (the
		# same transform the ingest uses) so the means are comparable across players.
		xs = _path_world_samples(p, resolution_x, resolution_y)[0::2][i0:i1]
		if xs:
			mean_x[ps] = sum(xs) / len(xs)
	if len(mean_x) < 12:
		return {}

	def team_of(ps: int) -> int:
		return 0 if ps <= 6 else 1

	def cluster_team(tid: int):
		slots = sorted((s for s in mean_x if s in by_slot and team_of(s) == tid))
		if len(slots) != 6:
			return None
		items = sorted((mean_x[s], s) for s in slots)
		# Exactly 2 players per lane per team (3 lanes of 2).
		return [[s for _, s in items[i:i + 2]] for i in range(0, 6, 2)]

	t0_groups = cluster_team(0)
	t1_groups = cluster_team(1)
	if not t0_groups or not t1_groups:
		return {}

	# Pair each team0 lane with the team1 lane whose mean X is nearest (same corridor).
	lanes = []
	used1 = set()
	for g0 in t0_groups:
		x0 = sum(mean_x[s] for s in g0) / len(g0)
		best, bestd = None, float("inf")
		for gi, g1 in enumerate(t1_groups):
			if gi in used1:
				continue
			x1 = sum(mean_x[s] for s in g1) / len(g1)
			d = abs(x0 - x1)
			if d < bestd:
				bestd = d
				best = gi
		used1.add(best)
		lanes.append((g0, t1_groups[best]))

	# Label by fixed map geometry: order the lanes left->right by mean X and map
	# xpos -> lane id via LANE_BY_XPOS. No assigned_lane involvement.
	lanes_sorted = sorted(
		lanes,
		key=lambda lane: (sum(mean_x[s] for s in lane[0]) + sum(mean_x[s] for s in lane[1]))
		/ (len(lane[0]) + len(lane[1])),
	)
	result: Dict[int, int] = {}
	for xpos, (g0, g1) in enumerate(lanes_sorted):
		label = LANE_BY_XPOS[xpos]
		for s in g0 + g1:
			result[s] = label
	return result


def backfill_all_player_lanes_real(conn: sqlite3.Connection, force: bool = False) -> None:
	"""Backfill players.lane_real from positional inference over match_paths.

	Only visits matches that still have at least one player with a NULL lane_real,
	so it is cheap to re-run. `force` re-infers every match instead, which is what a
	correction to the lane geometry (LANE_BY_XPOS) needs to reach rows that were
	inferred before the fix.
	so it is cheap to re-run. Matches without usable match_paths stay NULL (the
	frontend can fall back to the game's assigned_lane via players.lane).
	"""
	rows = conn.execute(
		"SELECT DISTINCT match_id FROM players"
		+ ("" if force else " WHERE lane_real IS NULL")
		+ " ORDER BY match_id DESC"
	).fetchall()
	match_ids = [int(r[0]) for r in rows]
	if not match_ids:
		print("[laneinfer] No matches to process.")
		return

	if force:
		print(f"[laneinfer] Re-inferring lane_real for all {len(match_ids)} matches.")
	else:
		print(f"[laneinfer] Checking {len(match_ids)} matches missing lane_real data.")
	updated_players = 0
	updated_matches = 0
	skipped = 0
	errors = 0

	for idx, match_id in enumerate(match_ids, start=1):
		print(f"[laneinfer] {idx}/{len(match_ids)} match {match_id}...")
		try:
			mi = fetch_match_metadata(match_id)
		except SkipMatchSilent:
			skipped += 1
			continue
		except Exception as e:
			print(f"[laneinfer] Fetch failed for {match_id}: {e}")
			errors += 1
			continue

		inferred = infer_lanes_from_paths(mi)
		if not inferred:
			skipped += 1
			continue

		slot_to_account = {}
		for p in mi.get("players") or []:
			ps = extract_int(p.get("player_slot"))
			acct = extract_int(p.get("account_id"))
			if ps is not None and acct is not None:
				slot_to_account[ps] = acct

		match_updated = False
		for slot, lane in inferred.items():
			account_id = slot_to_account.get(slot)
			if account_id is None:
				continue
			cur = conn.execute(
				"UPDATE players SET lane_real = ? WHERE match_id = ? AND account_id = ?",
				(lane, match_id, account_id),
			)
			if cur.rowcount and cur.rowcount > 0:
				updated_players += 1
				match_updated = True

		if match_updated:
			updated_matches += 1

	conn.commit()
	print(
		f"[laneinfer] Done. Updated {updated_players} players across {updated_matches} matches. "
		f"Skipped {skipped}. Errors {errors}."
	)


async def recompute_user_stats_async(conn: asqlite.Connection, account_id: int) -> None:
	cur = await conn.execute(
		"""
		SELECT
			COUNT(*) AS matches_played,
			SUM(CASE WHEN p.result = 'Win' THEN 1 ELSE 0 END) AS wins,
			SUM(CASE WHEN p.result = 'Loss' THEN 1 ELSE 0 END) AS losses,
			SUM(COALESCE(p.kills,0)) AS kills,
			SUM(COALESCE(p.deaths,0)) AS deaths,
			SUM(COALESCE(p.assists,0)) AS assists,
			SUM(COALESCE(p.last_hits,0)) AS last_hits,
			SUM(COALESCE(p.denies,0)) AS denies,
			SUM(COALESCE(p.creep_kills,0)) AS creep_kills,
			SUM(COALESCE(p.shots_hit,0)) AS shots_hit,
			SUM(COALESCE(p.shots_missed,0)) AS shots_missed,
			SUM(COALESCE(p.player_damage,0)) AS player_damage,
			SUM(COALESCE(p.obj_damage,0)) AS obj_damage,
			SUM(COALESCE(p.player_healing,0)) AS player_healing,
			SUM(COALESCE(p.pings_count,0)) AS pings_count
		FROM players p
		WHERE p.account_id = ?
		""",
		(account_id,),
	)
	row = await cur.fetchone()
	await cur.close()
	if not row:
		await conn.execute(
			"INSERT INTO user_stats(account_id, matches_played, wins, losses, kills, deaths, assists, last_hits, denies, creep_kills, shots_hit, shots_missed, player_damage, obj_damage, player_healing, pings_count, avg_kda, winrate, updated_at) "
			"VALUES(?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.0, 0.0, ?) "
			"ON CONFLICT(account_id) DO UPDATE SET matches_played=0, wins=0, losses=0, kills=0, deaths=0, assists=0, last_hits=0, denies=0, creep_kills=0, shots_hit=0, shots_missed=0, player_damage=0, obj_damage=0, player_healing=0, pings_count=0, avg_kda=0.0, winrate=0.0, updated_at=excluded.updated_at",
			(account_id, now_iso()),
		)
		return

	(
		matches_played,
		wins,
		losses,
		kills,
		deaths,
		assists,
		last_hits,
		denies,
		creep_kills,
		shots_hit,
		shots_missed,
		player_damage,
		obj_damage,
		player_healing,
		pings_count,
	) = row

	avg_kda = 0.0
	if matches_played and matches_played > 0:
		denom = deaths if deaths and deaths > 0 else 1
		avg_kda = float(kills + assists) / float(denom)
	winrate = float(wins) / float(matches_played) if matches_played and matches_played > 0 else 0.0

	await conn.execute(
		"""
		INSERT INTO user_stats(
			account_id, matches_played, wins, losses, kills, deaths, assists, last_hits, denies, creep_kills, shots_hit, shots_missed, player_damage, obj_damage, player_healing, pings_count, avg_kda, winrate, updated_at
		) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id) DO UPDATE SET
			matches_played=excluded.matches_played,
			wins=excluded.wins,
			losses=excluded.losses,
			kills=excluded.kills,
			deaths=excluded.deaths,
			assists=excluded.assists,
			last_hits=excluded.last_hits,
			denies=excluded.denies,
			creep_kills=excluded.creep_kills,
			shots_hit=excluded.shots_hit,
			shots_missed=excluded.shots_missed,
			player_damage=excluded.player_damage,
			obj_damage=excluded.obj_damage,
			player_healing=excluded.player_healing,
			pings_count=excluded.pings_count,
			avg_kda=excluded.avg_kda,
			winrate=excluded.winrate,
			updated_at=excluded.updated_at
		""",
		(
			account_id,
			matches_played or 0,
			wins or 0,
			losses or 0,
			kills or 0,
			deaths or 0,
			assists or 0,
			last_hits or 0,
			denies or 0,
			creep_kills or 0,
			shots_hit or 0,
			shots_missed or 0,
			player_damage or 0,
			obj_damage or 0,
			player_healing or 0,
			pings_count or 0,
			avg_kda,
			winrate,
			now_iso(),
		),
	)


async def recompute_user_stats_bulk_async(conn: asqlite.Connection, account_ids: List[int]) -> None:
	for aid in account_ids:
		if aid is None:
			continue
		await recompute_user_stats_async(conn, int(aid))


# ----------------- Core processing -----------------

def update_matches_status(status_path: Path, match_ids: List[int]) -> Dict[str, Any]:
	status = load_json(status_path, default={"matches": {}})
	matches = status.setdefault("matches", {})
	for mid in match_ids:
		key = str(int(mid))
		if key not in matches:
			matches[key] = {"checked": False, "last_checked": None, "error": None}
	save_json(status_path, status)
	return status


def mark_match_checked(status: Dict[str, Any], match_id: int, ok: bool, error: Optional[str] = None) -> None:
	rec = status.setdefault("matches", {}).setdefault(str(int(match_id)), {})
	rec["checked"] = ok
	rec["last_checked"] = now_iso()
	rec["error"] = (error or None)


# Columns the FEED authors, as opposed to the data the match API returns.
FEED_METADATA_FIELDS: Tuple[str, ...] = (
	"event_title",
	"event_week",
	"event_team_a",
	"event_team_b",
	"event_game",
	"event_team_a_ingame_side",
	"match_vod",
	"event_region",
	"event_subtitle",
)

TITLE_CASED_FEED_FIELDS = {"event_team_a", "event_team_b"}


def _feed_value_matches(existing: Any, proposed: Any, field: str) -> bool:
	"""Whether the stored value already says what the feed says.

	Team names are compared CASE-INSENSITIVELY on purpose. Python's `.title()`
	is lossy on esports names (`PKP` -> `Pkp`, `1win Team` -> `1Win Team`,
	`Virtus.pro` -> `Virtus.Pro`), so re-applying the feed must not be allowed to
	cosmetically rewrite a name that is already correct -- only a real identity
	change (a typo, a rename) should move a team name.
	"""
	if field in TITLE_CASED_FEED_FIELDS:
		return str(existing or "").strip().casefold() == str(proposed or "").strip().casefold()
	return existing == proposed


def sync_feed_metadata(
	conn: sqlite3.Connection,
	match_ids: List[int],
	context_by_id: Dict[int, Dict[str, Any]],
) -> Dict[str, int]:
	"""Re-apply the feed's authored metadata to matches that are ALREADY in the DB.

	Why this exists: the ingest loop skips any match already marked `checked` in
	matches_status.json, so correcting an EXISTING match in data/brackets.json (a
	team-name typo, a flipped `team_a_side`, a moved week) never reaches the
	database -- only new matches are ingested. This pass applies just those
	hand-authored columns and makes NO API calls, so it is cheap, idempotent and
	safe to run on every deploy.

	A field the feed does not provide is left untouched rather than nulled, so this
	can never blank data that is already correct. Team names additionally ignore
	cosmetic casing (see `_feed_value_matches`), so this only fixes real identity
	changes. Matches absent from the DB are left for the normal ingest to pick up.
	"""
	updated = 0
	unchanged = 0
	not_in_db = 0

	select_sql = "SELECT " + ", ".join(FEED_METADATA_FIELDS) + " FROM matches WHERE match_id = ?"

	for mid in match_ids:
		ctx = context_by_id.get(mid) or {}
		changes: Dict[str, Any] = {}
		for field in FEED_METADATA_FIELDS:
			value = ctx.get(field)
			if value is None:
				continue
			if field in TITLE_CASED_FEED_FIELDS:
				value = str(value).strip().title()
			changes[field] = value

		row = conn.execute(select_sql, (mid,)).fetchone()
		if row is None:
			not_in_db += 1
			continue

		existing = dict(zip(FEED_METADATA_FIELDS, row))
		differing = {
			field: value
			for field, value in changes.items()
			if not _feed_value_matches(existing.get(field), value, field)
		}
		if not differing:
			unchanged += 1
			continue

		# Field names come from the module constant above, never from user data.
		set_clause = ", ".join(f"{field} = ?" for field in differing)
		conn.execute(
			f"UPDATE matches SET {set_clause} WHERE match_id = ?",
			tuple(differing.values()) + (mid,),
		)
		updated += 1

	conn.commit()
	return {"updated": updated, "unchanged": unchanged, "not_in_db": not_in_db}


def backfill_game_versions(conn: sqlite3.Connection, force: bool = False) -> Dict[str, int]:
	"""Fill matches.game_version from start_time. No match-API calls.

	Rows are processed oldest first so one GitHub request covers many matches.
	With force=True every match is recomputed, otherwise only those still NULL.
	"""
	where = "start_time IS NOT NULL" + ("" if force else " AND game_version IS NULL")
	rows = conn.execute(
		f"SELECT match_id, start_time FROM matches WHERE {where} ORDER BY start_time ASC"
	).fetchall()
	updated = 0
	unresolved = 0
	for mid, start_time in rows:
		version = resolve_game_version(start_time)
		if version is None:
			unresolved += 1
			continue
		conn.execute("UPDATE matches SET game_version = ? WHERE match_id = ?", (version, mid))
		updated += 1
	conn.commit()
	return {"updated": updated, "unresolved": unresolved}


def read_match_plan_file(path: Path) -> Tuple[List[int], Dict[int, Dict[str, Any]]]:
	"""Read match IDs and context from JSON.

	Supported shapes:
	1) Single series at root:
	{
	  "title": "Night Shift",
	  "weeks": [
	    {"week": 31, "match_ids": [70457488, 70471960]},
	    {
	      "week": 32,
	      "games": [
	        {
	          "team_a": "Abrahams",
	          "team_b": "Lowkey",
	          "matches": [
	            {"game": 1, "match_id": 70457488},
	            {"game": 2, "match_id": 70471960}
	          ]
	        }
	      ]
	    }
	  ]
	}

	2) Multiple series:
	{
	  "series": [
	    {"title": "Fight Night", "weeks": [...]},
	    {"title": "Night Shift", "weeks": [...]} 
	  ]
	}

	The loader also accepts "events" as an alias for "weeks".
	"""
	if not path.exists():
		raise FileNotFoundError(f"Match IDs file not found: {path}")

	payload = load_json(path, default=None)
	if not isinstance(payload, dict):
		raise ValueError(f"Match IDs JSON must be an object: {path}")

	# data/brackets.json: {"events": [{"rounds": [...], "series": [{"games": [...]}]}]}.
	# Reshape it into the title -> week -> set -> games layout handled below.
	events_payload = payload.get("events")
	if (
		isinstance(events_payload, list)
		and events_payload
		and all(isinstance(e, dict) and isinstance(e.get("series"), list) and "rounds" in e for e in events_payload)
	):
		import importlib.util
		spec = importlib.util.spec_from_file_location(
			"_dlns_bracket_model", Path(__file__).resolve().parent / "app" / "utils" / "brackets.py"
		)
		module = importlib.util.module_from_spec(spec)
		spec.loader.exec_module(module)
		payload = module.to_schedule(events_payload)

	ids: List[int] = []
	context_by_id: Dict[int, Dict[str, Any]] = {}

	def _clean_str(value: Any) -> Optional[str]:
		if value is None:
			return None
		s = str(value).strip()
		return s or None

	root_title_s = _clean_str(payload.get("title"))

	series_groups: List[Tuple[Optional[str], List[Any]]] = []
	series_payload = payload.get("series")
	if isinstance(series_payload, list):
		for series_obj in series_payload:
			if not isinstance(series_obj, dict):
				continue
			groups = series_obj.get("weeks")
			if not isinstance(groups, list):
				groups = series_obj.get("events")
			if not isinstance(groups, list):
				continue
			series_groups.append((_clean_str(series_obj.get("title")), groups))

	if not series_groups:
		groups = payload.get("weeks")
		if not isinstance(groups, list):
			groups = payload.get("events")
		if not isinstance(groups, list):
			raise ValueError("Match IDs JSON must contain either 'series' or a root 'weeks' array")
		series_groups.append((root_title_s, groups))

	def _iter_game_records(series: Dict[str, Any]) -> Iterable[Tuple[Optional[str], Any]]:
		"""Yield (game_label, match_id_value) tuples from a game/series object."""
		nested_games = series.get("matches")
		if not isinstance(nested_games, list):
			nested_games = series.get("games")
		if isinstance(nested_games, list):
			for g in nested_games:
				if isinstance(g, dict):
					yield (
						_clean_str(g.get("game") or g.get("game_label") or g.get("label") or g.get("name") or g.get("round")),
						g.get("match_id") if "match_id" in g else g.get("id"),
					)
				else:
					yield (None, g)
			return

		flat_ids = series.get("match_ids")
		if isinstance(flat_ids, list):
			for idx, value in enumerate(flat_ids, start=1):
				yield (f"Game {idx}", value)
			return

		single = series.get("match_id") if isinstance(series, dict) else None
		if single is not None:
			yield (_clean_str(series.get("game") or series.get("game_label")), single)

	for series_title, groups in series_groups:
		for group in groups:
			if not isinstance(group, dict):
				continue
			week = extract_int(group.get("week"))
			group_title_s = _clean_str(group.get("title"))
			event_title = series_title or group_title_s or root_title_s

			# Backward-compatible support for the old flat week.match_ids format.
			group_ids = group.get("match_ids")
			if isinstance(group_ids, list):
				for value in group_ids:
					try:
						mid = int(value)
						ids.append(mid)
						if mid not in context_by_id:
							context_by_id[mid] = {
								"event_title": event_title,
								"event_week": week,
								"event_team_a": None,
								"event_team_b": None,
								"event_game": None,
							}
					except (TypeError, ValueError):
						continue

			games = group.get("games")
			if not isinstance(games, list):
				continue

			for series in games:
				if not isinstance(series, dict):
					continue
				team_a = _clean_str(series.get("team_a") or series.get("team1") or series.get("left_team"))
				team_b = _clean_str(series.get("team_b") or series.get("team2") or series.get("right_team"))
				game_title = _clean_str(series.get("title"))
				for game_label, value in _iter_game_records(series):
					try:
						mid = int(value)
						ids.append(mid)
						# team_a_side: 0 = team_a played Amber, 1 = team_a played Sapphire
						# Can be set per-game on the match entry or per-series on the series object
						team_a_side: Optional[int] = None
						nested = series.get("matches") or series.get("games")
						if isinstance(nested, list):
							for g in nested:
								if isinstance(g, dict) and (g.get("match_id") or g.get("id")) == mid:
									if "team_a_side" in g:
										team_a_side = extract_int(g["team_a_side"])
									break
						if team_a_side is None and "team_a_side" in series:
							team_a_side = extract_int(series["team_a_side"])

						new_ctx = {
							"event_title": event_title,
							"event_week": week,
							"event_team_a": team_a,
							"event_team_b": team_b,
							"event_game": game_label,
							"event_team_a_ingame_side": team_a_side,
							"match_vod": _clean_str(series.get("match_vod")),
							"event_region": _clean_str(series.get("region")),
							"event_subtitle": game_title,
						}

						existing_ctx = context_by_id.get(mid)
						if existing_ctx is None:
							context_by_id[mid] = new_ctx
						else:
							existing_has_teams = bool(existing_ctx.get("event_team_a") and existing_ctx.get("event_team_b"))
							new_has_teams = bool(new_ctx.get("event_team_a") and new_ctx.get("event_team_b"))
							# Prefer richer duplicate metadata when an earlier entry was teamless.
							if (not existing_has_teams and new_has_teams) or (
								existing_ctx.get("event_team_a_ingame_side") is None and new_ctx.get("event_team_a_ingame_side") is not None
							):
								merged = dict(existing_ctx)
								for k in ("event_title", "event_week", "event_team_a", "event_team_b", "event_game", "event_team_a_ingame_side", "match_vod", "event_region", "event_subtitle"):
									if new_ctx.get(k) is not None:
										merged[k] = new_ctx[k]
								context_by_id[mid] = merged
					except (TypeError, ValueError):
						# Skip invalid placeholders such as "No Match".
						continue
	return ids, context_by_id


def read_match_ids_file(path: Path) -> List[int]:
	"""Backward-compatible wrapper that returns only IDs."""
	ids, _ = read_match_plan_file(path)
	return ids


def split_placeholder_ids(match_ids: Iterable[int]) -> Tuple[List[int], List[int]]:
	"""Split a plan into fetchable ids and placeholder ids.

	Forfeit and unavailable games are filed in the feed under negative placeholder
	ids (see `brackets.stats_id`). The match API rejects them with a 400, so a fetch
	only spends request quota that real matches need. Placeholder rows still receive
	their authored metadata through `-metasync`, which reads the plan directly.
	"""
	fetchable: List[int] = []
	placeholders: List[int] = []
	seen_placeholders: set[int] = set()
	for mid in match_ids:
		if mid > 0:
			fetchable.append(mid)
		elif mid not in seen_placeholders:
			seen_placeholders.add(mid)
			placeholders.append(mid)
	return fetchable, placeholders


def ingest_match_extras(conn: sqlite3.Connection, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Everything a match's metadata carries beyond its players.

	Damage by source, death details, objective destructions, mid boss kills and the
	per-player position trails. Feed ingest and the admin submit path both go through
	this, so a game saved from a panel is as complete as one ingested from the feed.
	Every step replaces that match's rows, so re-running it is safe.
	"""
	# Per-player damage-by-source from the match damage_matrix
	ingest_match_damage_sources(conn, match_id, match_info)
	ingest_player_deaths(conn, match_id, match_info)
	# Timeline rows: objective destructions and mid boss kills
	ingest_match_objectives(conn, match_id, match_info)
	ingest_match_mid_boss(conn, match_id, match_info)
	# Per-player position trails for the map replay
	ingest_player_paths(conn, match_id, match_info)


async def ingest_match_extras_async(conn: Any, match_id: int, match_info: Dict[str, Any]) -> None:
	"""Async twin of ingest_match_extras, for the feed's concurrent ingest."""
	await ingest_match_damage_sources_async(conn, match_id, match_info)
	await ingest_player_deaths_async(conn, match_id, match_info)
	await ingest_match_objectives_async(conn, match_id, match_info)
	await ingest_match_mid_boss_async(conn, match_id, match_info)
	await ingest_player_paths_async(conn, match_id, match_info)


def process_match_into_db(
	conn: sqlite3.Connection,
	match_id: int,
	cache: Dict[str, str],
	cache_path: Path,
	steam_api_key: str,
	event_title: Optional[str] = None,
	event_week: Optional[int] = None,
	event_team_a: Optional[str] = None,
	event_team_b: Optional[str] = None,
	event_game: Optional[str] = None,
	event_team_a_ingame_side: Optional[int] = None,
	match_vod: Optional[str] = None,
	event_region: Optional[str] = None,
	event_subtitle: Optional[str] = None,
) -> None:
	match_info = fetch_match_metadata(match_id)

	# Upsert match row
	upsert_match(
		conn,
		match_info,
		event_title=event_title,
		event_week=event_week,
		event_team_a=event_team_a,
		event_team_b=event_team_b,
		event_game=event_game,
		event_team_a_ingame_side=event_team_a_ingame_side,
		match_vod=match_vod,
		event_region=event_region,
		event_subtitle=event_subtitle,
	)

	# Load persisted avatar cache
	avatar_cache_path = Path(cache_path).parent / "avatar_cache.json"
	avatar_cache: Dict[str, str] = load_json(avatar_cache_path, default={})
	if not isinstance(avatar_cache, dict):
		avatar_cache = {}

	# Resolve names for all players (cached + API as needed) — also fetches missing avatars
	players = (match_info.get("players") or [])
	account_ids = [p.get("account_id") for p in players if p.get("account_id") is not None]
	account_ids_int = [int(a) for a in account_ids]
	name_map = resolve_names_with_cache(account_ids_int, cache, steam_api_key, avatar_cache)

	winning_team = match_info.get("winning_team")

	for p in players:
		upsert_player(conn, match_id, p, winning_team, name_map)

	# Damage sources, deaths, objectives, mid boss and position trails
	ingest_match_extras(conn, match_id, match_info)

	# Also persist updated users from cache to DB
	for aid in account_ids_int:
		upsert_user(conn, aid, name_map.get(aid) or cache.get(str(aid)), avatar_cache.get(str(aid)))

	# Persist avatar cache to disk
	save_json(avatar_cache_path, avatar_cache)

	# Recompute aggregates for all users in this match
	recompute_user_stats_bulk(conn, account_ids_int)

	conn.commit()


async def process_match_into_db_async(
	conn: asqlite.Connection,
	match_id: int,
	cache: Dict[str, str],
	cache_path: Path,
	steam_api_key: str,
	db_lock: asyncio.Lock,
	cache_lock: asyncio.Lock,
	event_title: Optional[str] = None,
	event_week: Optional[int] = None,
	event_team_a: Optional[str] = None,
	event_team_b: Optional[str] = None,
	event_game: Optional[str] = None,
	event_team_a_ingame_side: Optional[int] = None,
	match_vod: Optional[str] = None,
	event_region: Optional[str] = None,
	event_subtitle: Optional[str] = None,
) -> None:
	match_info = await asyncio.to_thread(fetch_match_metadata, match_id)

	players = (match_info.get("players") or [])
	account_ids = [p.get("account_id") for p in players if p.get("account_id") is not None]
	account_ids_int = [int(a) for a in account_ids]

	async with cache_lock:
		# Load persisted avatar cache
		avatar_cache_path = Path(cache_path).parent / "avatar_cache.json"
		avatar_cache: Dict[str, str] = await asyncio.to_thread(load_json, avatar_cache_path, {})
		if not isinstance(avatar_cache, dict):
			avatar_cache = {}
		name_map = await asyncio.to_thread(resolve_names_with_cache, account_ids_int, cache, steam_api_key, avatar_cache)

	winning_team = match_info.get("winning_team")

	async with db_lock:
		await upsert_match_async(
			conn,
			match_info,
			event_title=event_title,
			event_week=event_week,
			event_team_a=event_team_a,
			event_team_b=event_team_b,
			event_game=event_game,
			event_team_a_ingame_side=event_team_a_ingame_side,
			match_vod=match_vod,
			event_region=event_region,
			event_subtitle=event_subtitle,
		)

		for p in players:
			await upsert_player_async(conn, match_id, p, winning_team, name_map)

		# Damage sources, deaths, objectives, mid boss and position trails
		await ingest_match_extras_async(conn, match_id, match_info)

		for aid in account_ids_int:
			await upsert_user_async(conn, aid, name_map.get(aid) or cache.get(str(aid)), avatar_cache.get(str(aid)))

	async with cache_lock:
		await asyncio.to_thread(save_json, avatar_cache_path, avatar_cache)

		await recompute_user_stats_bulk_async(conn, account_ids_int)
		await conn.commit()


async def run_match_ingest_async(
	conn: asqlite.Connection,
	to_process: List[int],
	match_context_by_id: Dict[int, Dict[str, Any]],
	cache: Dict[str, str],
	cache_path: Path,
	status: Dict[str, Any],
	status_path: Path,
	steam_api_key: str,
	concurrency: int,
) -> None:
	sem = asyncio.Semaphore(max(1, int(concurrency)))
	db_lock = asyncio.Lock()
	cache_lock = asyncio.Lock()
	counter_lock = asyncio.Lock()
	counter = {"done": 0, "total": len(to_process)}

	async def worker(mid: int) -> None:
		async with sem:
			async with counter_lock:
				counter["done"] += 1
				idx = counter["done"]
				total = counter["total"]
			print(f"[{idx}/{total}] Processing match {mid}...")
			try:
				ctx = match_context_by_id.get(mid, {})
				await process_match_into_db_async(
					conn,
					mid,
					cache,
					cache_path,
					steam_api_key,
					db_lock,
					cache_lock,
					event_title=ctx.get("event_title"),
					event_week=ctx.get("event_week"),
					event_team_a=ctx.get("event_team_a"),
					event_team_b=ctx.get("event_team_b"),
					event_game=ctx.get("event_game"),
					event_team_a_ingame_side=ctx.get("event_team_a_ingame_side"),
					match_vod=ctx.get("match_vod"),
					event_region=ctx.get("event_region"),
					event_subtitle=ctx.get("event_subtitle"),
				)
				async with cache_lock:
					save_json(cache_path, cache)
				mark_match_checked(status, mid, ok=True)
				save_json(status_path, status)
				print(f"[{idx}/{total}] Match {mid} done.")
			except SkipMatchSilent:
				return
			except requests.HTTPError as e:
				status_code = e.response.status_code if getattr(e, "response", None) is not None else None
				if status_code == 404:
					print(f"Match {mid} not found (404); marking as checked and skipping.")
					mark_match_checked(status, mid, ok=True, error="404 not found")
					save_json(status_path, status)
					return
				msg = f"HTTP error for match {mid}: {e}"
				print(msg)
				mark_match_checked(status, mid, ok=False, error=str(e))
				save_json(status_path, status)
			except Exception as e:
				msg = f"Error for match {mid}: {e}"
				print(msg)
				mark_match_checked(status, mid, ok=False, error=str(e))
				save_json(status_path, status)

	await asyncio.gather(*(worker(mid) for mid in to_process))


def refresh_user_cache_only(conn: sqlite3.Connection, cache_path: Path, steam_api_key: str) -> None:
	cache = load_json(cache_path, default={})
	if not isinstance(cache, dict):
		cache = {}
	avatar_cache_path = cache_path.parent / "avatar_cache.json"
	avatar_cache: Dict[str, str] = load_json(avatar_cache_path, default={})
	if not isinstance(avatar_cache, dict):
		avatar_cache = {}
	refetch_all_cached_users(cache, steam_api_key, avatar_cache)
	save_json(cache_path, cache)
	save_json(avatar_cache_path, avatar_cache)

	# Mirror to DB users table
	for k, v in cache.items():
		if not str(k).isdigit():
			continue
		upsert_user(conn, int(k), str(v) if v is not None else "Unknown", avatar_cache.get(str(k)))
	# Recompute aggregates for all cached users
	ids = [int(k) for k in cache.keys() if str(k).isdigit()]
	recompute_user_stats_bulk(conn, ids)
	conn.commit()


# ----------------- Hero details fetchers -----------------

def load_hero_cache(cache_path: Path) -> Dict[str, Any]:
    data = load_json(cache_path, default={"heroes": {}})
    if not isinstance(data, dict):
        return {"heroes": {}}
    if "heroes" not in data or not isinstance(data["heroes"], dict):
        data["heroes"] = {}
    return data

def fetch_hero_details(hero_id: int) -> Optional[Dict[str, Any]]:
    url = HERO_DETAILS_URL.format(hero_id=hero_id)
    resp = http_get_with_retries(url, timeout=30, max_retries=3)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    try:
        data = resp.json()
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict):
        return None
    return data

def update_hero_cache_range(
    cache_path: Path,
    start: int,
    end: int,
    force: bool = False,
    delay: float = 0.2,
) -> None:
    cache = load_hero_cache(cache_path)
    heroes = cache.setdefault("heroes", {})
    fetched = 0
    skipped = 0

    for hero_id in range(int(start), int(end) + 1):
        key = str(int(hero_id))
        if not force and key in heroes and heroes[key]:
            print(f"Hero {hero_id}: cached, skip")
            skipped += 1
            continue

        data = fetch_hero_details(hero_id)
        if data is None:
            print(f"Hero {hero_id}: no data")
        else:
            heroes[key] = data
            cache["updated_at"] = now_iso()
            save_json(cache_path, cache)
            print(f"Hero {hero_id}: cached")
            fetched += 1

        if delay and delay > 0:
            time.sleep(float(delay))

    print(f"Heroes done. Fetched: {fetched}, Skipped: {skipped}, Total in cache: {len(heroes)}")
    save_json(cache_path, cache)


# ----------------- Hero name fetchers (ID -> Name) -----------------

def load_hero_name_cache(cache_path: Path) -> Dict[str, Any]:
    """Load hero name cache. Migrates any old full-payload entries to just names."""
    data = load_json(cache_path, default={"heroes": {}})
    if not isinstance(data, dict):
        data = {"heroes": {}}
    heroes = data.get("heroes")
    if not isinstance(heroes, dict):
        data["heroes"] = {}
        heroes = data["heroes"]

    # Migrate: if any value is a dict with a 'name', replace with that name
    changed = False
    for k, v in list(heroes.items()):
        if isinstance(v, dict):
            name = v.get("name")
            if isinstance(name, str) and name:
                heroes[k] = name
                changed = True
            else:
                # Drop invalid entries
                del heroes[k]
                changed = True
    if changed:
        data["updated_at"] = now_iso()
        save_json(cache_path, data)
    return data

def fetch_hero_name(hero_id: int, timeout: int = 20) -> Optional[str]:
    url = HERO_DETAILS_URL.format(hero_id=hero_id)
    try:
        resp = requests.get(url, timeout=timeout)
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        payload = resp.json()
        name = payload.get("name")
        if isinstance(name, str) and name:
            return name
    except (requests.RequestException, json.JSONDecodeError):
        return None
    return None

def update_hero_name_cache_range(
    cache_path: Path,
    start: int,
    end: int,
    force: bool = False,
    delay: float = 0.2,
) -> None:
    cache = load_hero_name_cache(cache_path)
    heroes: Dict[str, str] = cache.setdefault("heroes", {})
    fetched = 0
    skipped = 0

    for hero_id in range(int(start), int(end) + 1):
        key = str(hero_id)
        if not force and key in heroes and isinstance(heroes[key], str) and heroes[key]:
            print(f"Hero {hero_id}: cached, skip")
            skipped += 1
            continue

        name = fetch_hero_name(hero_id)
        if name is None:
            print(f"Hero {hero_id}: no data")
        else:
            heroes[key] = name
            cache["updated_at"] = now_iso()
            save_json(cache_path, cache)  # incremental save
            print(f"Hero {hero_id}: {name}")
            fetched += 1

        if delay and delay > 0:
            time.sleep(float(delay))

    print(f"Heroes done. Fetched: {fetched}, Skipped: {skipped}, Total in cache: {len(heroes)}")
    save_json(cache_path, cache)


# ----------------- Match timeline probe -----------------

# Names for the API's `team_objective_id`. Values come from Valve's
# ECitadelTeamObjective enum as generated for the Deadlock GC protobufs, so the
# probe and any future timeline ingest agree on the labels.
TEAM_OBJECTIVE_NAMES: Dict[int, str] = {
	0: "Core (Patron)",
	1: "Tier 1 Walker (Lane 1)",
	2: "Tier 1 Walker (Lane 2)",
	3: "Tier 1 Walker (Lane 3)",
	4: "Tier 1 Walker (Lane 4)",
	5: "Tier 2 Walker (Lane 1)",
	6: "Tier 2 Walker (Lane 2)",
	7: "Tier 2 Walker (Lane 3)",
	8: "Tier 2 Walker (Lane 4)",
	9: "Titan (Base Guardian)",
	10: "Titan Shield Generator 1",
	11: "Titan Shield Generator 2",
	12: "Barrack Boss (Lane 1)",
	13: "Barrack Boss (Lane 2)",
	14: "Barrack Boss (Lane 3)",
	15: "Barrack Boss (Lane 4)",
}


def objective_name(team_objective_id: Optional[int]) -> str:
	if team_objective_id is None:
		return "Unknown objective (missing id)"
	return TEAM_OBJECTIVE_NAMES.get(int(team_objective_id), f"Unknown objective {team_objective_id}")


# Objective id -> lane id (the 1/4/6 numbering `players.lane` uses). Valve's map
# data pairs the enum's lane slots with lanes 1, 4 and 6, so the slot numbers are
# NOT the lane ids: slot 1 is lane 1, slot 3 is lane 4, slot 4 is lane 6
# (deadlock-api's map extractor maps lanenum -> slot as {1: 1, 4: 3, 6: 4}).
# Slot 2 has no lane on the current map, so no match reports it; Titan, the shield
# generators and the Core belong to no single lane.
TEAM_OBJECTIVE_LANES: Dict[int, int] = {
	1: 1, 5: 1, 12: 1,   # Tier 1 / Tier 2 / barrack boss, lane 1
	3: 4, 7: 4, 14: 4,   # ... lane 4
	4: 6, 8: 6, 15: 6,   # ... lane 6
}


def objective_lane(team_objective_id: Optional[int]) -> Optional[int]:
	"""Lane id (1/4/6, matching `players.lane`) for a lane objective, else None."""
	if team_objective_id is None:
		return None
	return TEAM_OBJECTIVE_LANES.get(int(team_objective_id))


def _timeline_death(entry: Dict[str, Any]) -> Dict[str, Any]:
	return {
		"game_time_s": extract_int(entry.get("game_time_s")),
		"killer_player_slot": extract_int(entry.get("killer_player_slot")),
		"time_to_kill_s": extract_float(entry.get("time_to_kill_s")),
		"death_duration_s": extract_int(entry.get("death_duration_s")),
		"killer_pos": _xyz(entry.get("killer_pos")),
	}


def summarize_match_timeline(match_info: Dict[str, Any]) -> Dict[str, Any]:
	"""Timeline-relevant view of one match metadata payload.

	Pure (no I/O, no network) so the probe can print it and tests can assert on it.
	Only fields a timeline needs are expanded; the raw payload keeps the rest.
	"""
	objectives = []
	for entry in match_info.get("objectives") or []:
		if not isinstance(entry, dict):
			continue
		objective_id = extract_int(entry.get("team_objective_id"))
		destroyed_time_s = extract_int(entry.get("destroyed_time_s"))
		objectives.append({
			"team": extract_int(entry.get("team")),
			"objective_id": objective_id,
			"objective": objective_name(objective_id),
			"lane": objective_lane(objective_id),
			"destroyed": bool((destroyed_time_s or 0) > 0),
			"destroyed_time_s": destroyed_time_s,
			"first_damage_time_s": extract_int(entry.get("first_damage_time_s")),
			"player_damage": extract_int(entry.get("player_damage")),
			"creep_damage": extract_int(entry.get("creep_damage")),
			"player_spirit_damage": extract_int(entry.get("player_spirit_damage")),
		})
	# Destroyed objectives lead, oldest first; the rest follow, ordered by when
	# they first took damage (an untouched objective keeps a 0 and lands last).
	objectives.sort(key=lambda o: (not o["destroyed"], o["destroyed_time_s"] or o["first_damage_time_s"] or 0))

	players = []
	for player in match_info.get("players") or []:
		if not isinstance(player, dict):
			continue
		buffs = [b for b in (player.get("power_up_buffs") or []) if isinstance(b, dict)]
		buff_types = sorted({str(b.get("type")) for b in buffs if b.get("type")})
		buff_pickup_times = [
			t for b in buffs for t in (extract_int(v) for v in (b.get("pickup_times_s") or [])) if t is not None
		]
		items = [i for i in (player.get("items") or []) if isinstance(i, dict)]
		stats = [s for s in (player.get("stats") or []) if isinstance(s, dict)]
		players.append({
			"account_id": extract_int(player.get("account_id")),
			"player_slot": extract_int(player.get("player_slot")),
			"team": extract_int(player.get("team")),
			"hero_id": extract_int(player.get("hero_id")),
			"deaths": [_timeline_death(d) for d in (player.get("death_details") or []) if isinstance(d, dict)],
			"item_purchases": [
				{
					"item_id": extract_int(i.get("item_id")),
					"game_time_s": extract_int(i.get("game_time_s")),
					"sold_time_s": extract_int(i.get("sold_time_s")),
				}
				for i in items
			],
			"buff_entry_count": len(buffs),
			"buff_types": buff_types,
			"buff_pickup_times_s": sorted(buff_pickup_times),
			"snapshot_times_s": [extract_int(s.get("time_stamp_s")) for s in stats],
		})
	players.sort(key=lambda p: (p["player_slot"] is None, p["player_slot"] or 0))

	paths = match_info.get("match_paths") or {}
	path_samples = {
		str(extract_int(p.get("player_slot"))): len(p.get("x_pos") or [])
		for p in (paths.get("paths") or [])
		if isinstance(p, dict)
	}

	return {
		"match_id": extract_int(match_info.get("match_id")),
		"duration_s": extract_int(match_info.get("duration_s")),
		"winning_team": extract_int(match_info.get("winning_team")),
		"objective_count": len(objectives),
		"objectives_destroyed": sum(1 for o in objectives if o["destroyed"]),
		"objectives": objectives,
		"mid_boss": [
			{
				"team_killed": extract_int(e.get("team_killed")),
				"team_claimed": extract_int(e.get("team_claimed")),
				"destroyed_time_s": extract_int(e.get("destroyed_time_s")),
			}
			for e in (match_info.get("mid_boss") or [])
			if isinstance(e, dict)
		],
		"pauses": [
			{
				"game_time_s": extract_int(e.get("game_time_s")),
				"pause_duration_s": extract_int(e.get("pause_duration_s")),
				"player_slot": extract_int(e.get("player_slot")),
			}
			for e in (match_info.get("match_pauses") or [])
			if isinstance(e, dict)
		],
		"path_interval_s": extract_float(paths.get("interval_s")),
		"path_samples_by_slot": path_samples,
		"players": players,
	}


def probe_match_timeline(match_id: int, out_dir: Path) -> int:
	"""Fetch one match, dump its raw metadata, and print a timeline summary.

	Read-only development aid: it writes only the raw dump under ``out_dir`` and
	never touches the database, the match feed, or the status file.
	"""
	print(f"[timelineprobe] Fetching metadata for match {match_id}...")
	match_info = fetch_match_metadata(match_id)

	out_dir = Path(out_dir)
	out_dir.mkdir(parents=True, exist_ok=True)
	raw_path = out_dir / f"match_{match_id}.raw.json"
	save_json(raw_path, match_info)

	summary = summarize_match_timeline(match_info)
	print(json.dumps(summary, indent=2, sort_keys=True, ensure_ascii=False))
	print(f"[timelineprobe] Raw metadata written to {raw_path}")
	return 0


# ----------------- CLI -----------------

def main(argv: Optional[List[str]] = None) -> int:
	parser = argparse.ArgumentParser(description="DLNS batch processor for matches + user cache")
	parser.add_argument("-matchfile", dest="matchfile", type=str, default=None, help="Path to JSON file of match IDs grouped by week")
	parser.add_argument("-matchjson", dest="matchfile", type=str, default=None, help="Alias for -matchfile (JSON input)")
	parser.add_argument("-recheckall", dest="recheckall", type=str, default="false", help="If true, process all IDs from the input file, ignoring checked status")
	parser.add_argument("-concurrency", dest="concurrency", type=int, default=DEFAULT_MATCH_CONCURRENCY, help="Concurrent match workers for async ingestion")
	parser.add_argument("-userfetch", dest="userfetch", type=str, default="false", help="If true, only refetch usernames for all cached users")
	parser.add_argument("-itembackfill", dest="itembackfill", type=str, default="false", help="If true, run full item backfill sweep across all current matches and exit")
	parser.add_argument("-lanebackfill", dest="lanebackfill", type=str, default="false", help="If true, run targeted lane backfill across matches missing lane data and exit")
	parser.add_argument("-laneinfer", dest="laneinfer", type=str, default="false", help="If true, run positional lane inference backfill (lane_real) from match_paths and exit. Use 'force' to re-infer matches that already have lane_real.")
	parser.add_argument("-goldbackfill", dest="goldbackfill", type=str, default="false", help="If true, backfill player_gold_sources (soul income) for matches missing it and exit")
	parser.add_argument("-dmgbackfill", dest="dmgbackfill", type=str, default="false", help="If true, backfill player_damage_sources (damage by source) for matches missing it and exit")
	parser.add_argument("-timelinebackfill", dest="timelinebackfill", type=str, default="false", help="If true, backfill match_objectives, match_mid_boss and the player_deaths detail columns for matches missing them and exit. Pass a match id instead to backfill just that match")
	parser.add_argument("-pathsbackfill", dest="pathsbackfill", type=str, default="false", help="If true, backfill match_player_paths (per-player position trails for the map replay) for matches missing them and exit. Pass a match id instead to backfill just that match. One large metadata fetch per match.")
	parser.add_argument("-sinceweek", dest="sinceweek", type=int, default=None, help="Limit the -timelinebackfill, -pathsbackfill and -demoparse sweeps to matches from this event week onwards")
	parser.add_argument("-demoparse", dest="demoparse", type=str, default="false", help="If true, parse replay demos (per-second souls/K/D/A, assists, damage, events) for matches not yet parsed and exit. Pass a match id instead to parse just that match. Needs boon (backend/requirements-demo.txt) in this interpreter or in DEMO_PYTHON.")
	parser.add_argument("-demoreparse", dest="demoreparse", type=str, default="false", help="With -demoparse: also re-run matches already parsed or that failed (e.g. after upgrading boon)")
	parser.add_argument("-demotimeout", dest="demotimeout", type=int, default=600, help="With -demoparse: seconds one demo may take before it is abandoned")
	parser.add_argument("-demokeep", dest="demokeep", type=str, default="false", help="With -demoparse: keep each match's downloaded and decompressed files (debugging)")
	parser.add_argument("-metasync", dest="metasync", type=str, default="false", help="If true, re-apply the feed's authored metadata (teams, week, side, vod) to matches already in the DB and exit. No API calls.")
	parser.add_argument("-versionbackfill", dest="versionbackfill", type=str, default="false", help="If true, fill matches.game_version from start_time (GameTracking-Deadlock commits, cached locally) and exit. Use 'force' to recompute every match.")
	parser.add_argument("-db", dest="db_path", type=str, default=str(DEFAULT_DB_PATH), help="Path to SQLite DB file")
	parser.add_argument("-cache", dest="cache_path", type=str, default=str(DEFAULT_CACHE_PATH), help="Path to user cache JSON {account_id: persona}")
	parser.add_argument("-status", dest="status_path", type=str, default=str(DEFAULT_STATUS_PATH), help="Path to matches status JSON")
	parser.add_argument("-timelineprobe", dest="timelineprobe", type=int, default=None, help="Fetch one match's metadata, print a timeline summary, dump the raw JSON under -probedir, and exit. Read-only dev aid.")
	parser.add_argument("-probedir", dest="probedir", type=str, default=str(DEFAULT_DATA_DIR / "_probe"), help="Output directory for -timelineprobe raw metadata dumps")

	# Hero details fetch controls
	parser.add_argument("-herofetch", dest="herofetch", type=str, default="false", help="If true, fetch hero details and update hero cache")
	parser.add_argument("-herostart", dest="herostart", type=int, default=1, help="Hero ID start (inclusive)")
	parser.add_argument("-heroend", dest="heroend", type=int, default=36, help="Hero ID end (inclusive)")
	parser.add_argument("-herocache", dest="herocache", type=str, default=str(DEFAULT_HERO_CACHE_PATH), help="Path to hero details cache JSON")
	parser.add_argument("-heroforce", dest="heroforce", type=str, default="false", help="If true, refetch even if cached")
	parser.add_argument("-herodelay", dest="herodelay", type=float, default=0.2, help="Delay between hero requests in seconds")

	args = parser.parse_args(argv)

	db_path = Path(args.db_path)
	cache_path = Path(args.cache_path)
	status_path = Path(args.status_path)
	hero_cache_path = Path(args.herocache)

	# Ensure output directories exist
	ensure_dirs(
		DEFAULT_DATA_DIR,
		db_path.parent,
		cache_path.parent,
		status_path.parent,
		hero_cache_path.parent,
	)

	# Match timeline probe (independent of DB; read-only)
	if args.timelineprobe is not None:
		try:
			return probe_match_timeline(int(args.timelineprobe), Path(args.probedir))
		except SkipMatchSilent:
			print(f"[timelineprobe] Match {args.timelineprobe} is not available from the API.")
			return 1

	# Hero-only mode (independent of DB)
	if parse_bool(args.herofetch):
		start = int(args.herostart)
		end = int(args.heroend)
		if start < 1 or end < start:
			print("Invalid hero range.")
			return 2
		update_hero_name_cache_range(
			Path(args.herocache),
			start=start,
			end=end,
			force=parse_bool(args.heroforce),
			delay=float(args.herodelay),
		)
		return 0

	if parse_bool(args.userfetch):
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[userfetch] Refreshing usernames for all users in cache...")
			refresh_user_cache_only(conn, cache_path, STEAM_API_KEY)
			print("[userfetch] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.itembackfill):
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[backfill-items] Running full match sweep...")
			backfill_all_player_items(conn)
			print("[backfill-items] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.lanebackfill):
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[backfill-lanes] Running targeted lane backfill...")
			backfill_all_player_lanes(conn)
			print("[backfill-lanes] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.laneinfer) or str(args.laneinfer).strip().lower() == "force":
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[laneinfer] Running positional lane inference backfill...")
			backfill_all_player_lanes_real(conn, force=str(args.laneinfer).strip().lower() == "force")
			print("[laneinfer] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.goldbackfill):
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[backfill-goldsrc] Running soul-source backfill...")
			backfill_all_player_gold_sources(conn)
			print("[backfill-goldsrc] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.dmgbackfill):
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[backfill-dmgsrc] Running damage-source backfill...")
			backfill_all_player_damage_sources(conn)
			print("[backfill-dmgsrc] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.timelinebackfill) or _optional_int(args.timelinebackfill) is not None:
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[timelinebackfill] Running objective/boss/death-detail backfill...")
			backfill_all_match_timeline(
				conn,
				only_match_id=None if parse_bool(args.timelinebackfill) else _optional_int(args.timelinebackfill),
				since_week=args.sinceweek,
			)
			print("[timelinebackfill] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.pathsbackfill) or _optional_int(args.pathsbackfill) is not None:
		conn = db_connect(db_path)
		db_init(conn)
		try:
			# Naming the resolved database keeps a wrong-target run obvious instead of
			# looking like a job that was already finished.
			print(f"[pathsbackfill] Database: {db_path}")
			backfill_all_player_paths(
				conn,
				only_match_id=None if parse_bool(args.pathsbackfill) else _optional_int(args.pathsbackfill),
				since_week=args.sinceweek,
			)
			print("[pathsbackfill] Done.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.demoparse) or _optional_int(args.demoparse) is not None:
		# Imported here so the normal ingest never touches the demo package.
		try:
			from demo_parsing.ingest import run_demo_parse
		except ImportError:  # pragma: no cover - module execution
			from backend.demo_parsing.ingest import run_demo_parse
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print(f"[demoparse] Database: {db_path}")
			stats = run_demo_parse(
				conn,
				only_match_id=None if parse_bool(args.demoparse) else _optional_int(args.demoparse),
				since_week=args.sinceweek,
				reparse=parse_bool(args.demoreparse),
				timeout_s=args.demotimeout,
				keep_files=parse_bool(args.demokeep),
			)
			return 1 if stats.get("failed") and not stats.get("ok") else 0
		finally:
			conn.close()

	if parse_bool(args.versionbackfill) or str(args.versionbackfill).strip().lower() == "force":
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print("[versionbackfill] Resolving game versions from match start times...")
			stats = backfill_game_versions(conn, force=str(args.versionbackfill).strip().lower() == "force")
			print(f"[versionbackfill] Updated {stats['updated']} - unresolved {stats['unresolved']}.")
			return 0
		finally:
			conn.close()

	if parse_bool(args.metasync):
		if not args.matchfile:
			print("No -matchfile provided.")
			return 2
		feed_ids, feed_context = read_match_plan_file(Path(args.matchfile))
		conn = db_connect(db_path)
		db_init(conn)
		try:
			print(f"[metasync] Re-applying feed metadata for {len(feed_ids)} feed matches...")
			stats = sync_feed_metadata(conn, feed_ids, feed_context)
			print(
				f"[metasync] Updated {stats['updated']} - unchanged {stats['unchanged']} - "
				f"not in DB yet {stats['not_in_db']}."
			)
			print("[metasync] Done.")
			return 0
		finally:
			conn.close()

	# Normal mode: process matches from a file
	if not args.matchfile:
		print("No -matchfile provided.")
		return 2

	matchfile = Path(args.matchfile)
	match_ids, match_context_by_id = read_match_plan_file(matchfile)
	if not match_ids:
		print("No match IDs found in match JSON.")
		return 0

	# Forfeit/unavailable games are filed under negative placeholder ids that the match
	# API rejects. Fetching them wastes quota, so only real ids are ingested; their feed
	# metadata still reaches the DB through -metasync.
	match_ids, placeholder_ids = split_placeholder_ids(match_ids)
	if placeholder_ids:
		print(f"Skipping {len(placeholder_ids)} placeholder match id(s) (forfeit/unavailable games).")
	if not match_ids:
		print("No fetchable match IDs found in match JSON.")
		return 0

	status = update_matches_status(status_path, match_ids)
	cache = load_json(cache_path, default={})
	if not isinstance(cache, dict):
		cache = {}

	# Always bring DB schema up to date before deciding what to process.
	conn = db_connect(db_path)
	try:
		had_large_table_change = db_init(conn)
	finally:
		conn.close()

	force_recheck_all = parse_bool(args.recheckall) or had_large_table_change
	if had_large_table_change:
		print("Detected a large table schema update. Forcing full match refetch for this run.")

	to_process: List[int] = []
	seen: set[int] = set()
	for mid in match_ids:
		if mid in seen:
			continue
		seen.add(mid)
		if force_recheck_all or not status.get("matches", {}).get(str(mid), {}).get("checked"):
			to_process.append(mid)

	print(f"Found {len(to_process)} matches to process.")

	async def _run_async() -> None:
		aconn = await adb_connect(db_path)
		try:
			await db_init_async(aconn)
			await run_match_ingest_async(
				aconn,
				to_process,
				match_context_by_id,
				cache,
				cache_path,
				status,
				status_path,
				STEAM_API_KEY,
				concurrency=max(1, int(args.concurrency)),
			)
		finally:
			await aconn.close()

	asyncio.run(_run_async())

	print("All done.")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
