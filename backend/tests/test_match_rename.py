"""Changing a match's ID moves every row that belongs to it, and deleting one clears them.

The admin edit (PATCH /admin/match/edit) relabels a whole match record under a new ID,
or under a negative placeholder ID when it is marked forfeit. The per-match tables have
no ON UPDATE CASCADE, so each one's rows are moved by hand inside a transaction whose
foreign keys are checked at COMMIT. The tables used to be a hand-kept list that had
fallen behind the schema: once demo parsing wrote a match_demo_parse row (every game
saved through the panel), the rename failed with "FOREIGN KEY constraint failed".
"""
import os
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from backend.app.blueprints import brackets as brackets_mod
from backend.app.main_web import create_app
from backend.demo_parsing import store as demo_store
from backend.main import (
    db_connect,
    db_init,
    ingest_match_extras,
    match_child_tables,
    upsert_match,
    upsert_player,
    upsert_user,
)
from backend.tests.test_admin_timeline_ingest import MATCH_ID, MATCH_INFO
from backend.tests.test_demo_parsing import sample_result

NEW_ID = 777001


def _counts(conn, match_id):
    return {
        table: conn.execute(f'SELECT COUNT(*) FROM "{table}" WHERE match_id = ?', (match_id,)).fetchone()[0]
        for table in match_child_tables(conn)
    }


class _DbCase(unittest.TestCase):
    def setUp(self):
        self._old_env = {
            key: os.environ.get(key)
            for key in ("DB_PATH", "CACHE_DIR", "CACHE_WARMUP_ON_STARTUP", "DISCORD_OWNER_ID")
        }
        self.addCleanup(self._restore_env)
        # mkdtemp + ignore_errors: Windows keeps the SQLite handle open past a request.
        self.tmpdir = Path(tempfile.mkdtemp(prefix="dlns-rename-"))
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        self.db_path = self.tmpdir / "dlns.sqlite3"
        os.environ["DB_PATH"] = str(self.db_path)
        os.environ["CACHE_DIR"] = str(self.tmpdir / "cache")
        os.environ["CACHE_WARMUP_ON_STARTUP"] = "false"
        os.environ["DISCORD_OWNER_ID"] = "999"
        self._seed_match()

    def _restore_env(self):
        for key, value in self._old_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def _seed_match(self):
        """A saved game with rows in as many per-match tables as ingest and demo write."""
        conn = db_connect(self.db_path)
        try:
            db_init(conn)
            upsert_match(conn, MATCH_INFO, event_title="Night Shift", event_week=61, event_team_a="Abrahams",
                         event_team_b="Leviathan", event_game="Game 1", event_team_a_ingame_side=0)
            upsert_user(conn, 4242, "ABL", None)
            for player in MATCH_INFO["players"]:
                upsert_player(conn, MATCH_ID, player, MATCH_INFO["winning_team"], {})
            ingest_match_extras(conn, MATCH_ID, MATCH_INFO)
            conn.execute(
                "INSERT INTO match_bans (match_id, team, hero_id, ban_order) VALUES (?, 'team_a', 11, 1)", (MATCH_ID,)
            )
            conn.commit()
            demo_store.write_result(conn, MATCH_ID, sample_result(match_id=MATCH_ID), source="cdn")
            self.before = _counts(conn, MATCH_ID)
        finally:
            conn.close()


class RenameTests(_DbCase):
    def setUp(self):
        super().setUp()
        self.app = create_app()
        self.app.config["TESTING"] = True
        self.client = self.app.test_client()
        conn = sqlite3.connect(self.db_path)
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS user_sessions (session_token TEXT PRIMARY KEY, discord_id TEXT NOT NULL,
                    username TEXT NOT NULL, avatar TEXT, created_at INTEGER NOT NULL, last_accessed_at INTEGER NOT NULL);
                INSERT INTO user_sessions VALUES ('tok', '999', 'Tester', NULL, 0, 0);
                """
            )
        finally:
            conn.close()
        self.client.set_cookie("session_token", "tok")
        # The edit also files the change in brackets.json; that is not what is tested here.
        patcher = mock.patch.object(brackets_mod, "place_edit")
        patcher.start()
        self.addCleanup(patcher.stop)

    def _edit(self, **overrides):
        body = {
            "original_match_id": MATCH_ID,
            "match_id": NEW_ID,
            "series_title": "Night Shift",
            "team_a": "Abrahams",
            "team_b": "Leviathan",
            "game_label": "Game 1",
            "week": 61,
            "team_a_side": 0,
        }
        body.update(overrides)
        return self.client.patch("/admin/match/edit", json=body)

    def test_the_seed_covers_the_tables_that_used_to_break(self):
        populated = {table for table, count in self.before.items() if count}
        for table in ("match_demo_parse", "match_player_series", "match_hero_damage",
                      "match_objectives", "match_player_paths", "players"):
            self.assertIn(table, populated)

    def test_renaming_moves_every_row_including_demo_data(self):
        response = self._edit()
        self.assertEqual(response.status_code, 200, response.get_json())

        conn = sqlite3.connect(self.db_path)
        try:
            self.assertEqual(_counts(conn, NEW_ID), self.before)
            self.assertFalse(any(_counts(conn, MATCH_ID).values()), "rows were left under the old ID")
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
        finally:
            conn.close()

    def test_marking_forfeit_moves_the_game_to_a_placeholder_id(self):
        response = self._edit(match_id=None, forfeit=True)
        self.assertEqual(response.status_code, 200, response.get_json())
        placeholder = response.get_json()["updated"]["match_id"]
        self.assertLess(placeholder, 0)

        conn = sqlite3.connect(self.db_path)
        try:
            self.assertEqual(_counts(conn, placeholder), self.before)
            self.assertEqual(
                conn.execute("SELECT status FROM match_demo_parse WHERE match_id = ?", (placeholder,)).fetchone(),
                ("ok",),
            )
        finally:
            conn.close()


class ChildTableDiscoveryTests(_DbCase):
    def test_a_table_added_later_is_found_without_editing_a_list(self):
        conn = db_connect(self.db_path)
        try:
            conn.execute(
                "CREATE TABLE match_future_stat (match_id INTEGER NOT NULL REFERENCES matches(match_id) "
                "ON DELETE CASCADE, value INTEGER)"
            )
            self.assertIn("match_future_stat", match_child_tables(conn))
            self.assertNotIn("matches", match_child_tables(conn))
        finally:
            conn.close()

    def test_only_tables_without_a_cascading_key_need_clearing_by_hand(self):
        conn = db_connect(self.db_path)
        try:
            self.assertEqual(match_child_tables(conn, without_cascade=True), ["match_hero_damage"])
        finally:
            conn.close()

    def test_deleting_a_match_leaves_no_hero_damage_behind(self):
        conn = db_connect(self.db_path)
        try:
            brackets_mod._remove_match(conn, MATCH_ID)
            conn.commit()
            self.assertFalse(any(_counts(conn, MATCH_ID).values()))
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
