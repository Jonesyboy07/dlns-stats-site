"""The submitted-data page's demo tracking: which saved games still lack a demo, which of
those have a replay on the share now, and Parse now.

The parser is never run: these tests cover what the endpoints list and what they start.
"""

import gc
import json
import os
import shutil
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from backend.app.blueprints import admin as admin_mod
from backend.app.blueprints import brackets as bkmod
from backend.app.main_web import create_app
from backend.app.utils import demo_on_submit
from backend.main import db_connect, db_init


def _game(data, match_id, *, title="Night Shift", week=66, region="EU", teams=("Abrahams", "Leviathan"),
          created_at=1_700_000_000, **game_flags):
    with mock.patch.object(bkmod.time, "time", return_value=created_at):
        bkmod.place_game(
            data, title=title, week=week, region=region, set_title="Finals",
            team_a=teams[0], team_b=teams[1], vod="",
            game=bkmod.make_game(match_id, "team_a", **game_flags),
        )


class _Fixture(unittest.TestCase):
    """A logged-in owner, an empty database and a brackets.json beside it."""

    def setUp(self):
        self._old_env = {
            key: os.environ.get(key)
            for key in ("DB_PATH", "CACHE_DIR", "CACHE_WARMUP_ON_STARTUP", "DISCORD_OWNER_ID")
        }
        self.tmpdir = Path(tempfile.mkdtemp(prefix="dlns-demo-tracking-"))
        self.db_path = self.tmpdir / "dlns.sqlite3"
        self.brackets_path = self.tmpdir / "brackets.json"
        self.index_path = self.tmpdir / "replay_index.json"
        os.environ["DB_PATH"] = str(self.db_path)
        os.environ["CACHE_DIR"] = str(self.tmpdir / "cache")
        os.environ["CACHE_WARMUP_ON_STARTUP"] = "false"
        os.environ["DISCORD_OWNER_ID"] = "999"
        self.app = create_app()
        self.app.config["TESTING"] = True
        self.app.config["REPLAY_INDEX_FILE_CACHE_PATH"] = str(self.index_path)
        self.client = self.app.test_client()
        conn = db_connect(self.db_path)
        try:
            db_init(conn)
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS user_sessions (session_token TEXT PRIMARY KEY, discord_id TEXT NOT NULL,
                    username TEXT NOT NULL, avatar TEXT, created_at INTEGER NOT NULL, last_accessed_at INTEGER NOT NULL);
                INSERT INTO user_sessions VALUES ('tok', '999', 'Tester', NULL, 0, 0);
                """
            )
            conn.commit()
        finally:
            conn.close()
        self.client.set_cookie("session_token", "tok")

    def tearDown(self):
        for key, value in self._old_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        # Windows keeps the SQLite file locked until the app's connections are collected.
        self.client = None
        self.app = None
        gc.collect()
        for attempt in range(3):
            shutil.rmtree(self.tmpdir, ignore_errors=True)
            if not self.tmpdir.exists() or attempt == 2:
                break
            time.sleep(0.2)

    def _sql(self, script):
        conn = sqlite3.connect(self.db_path)
        try:
            conn.executescript(script)
            conn.commit()
        finally:
            conn.close()

    def _brackets(self, data):
        self.brackets_path.write_text(json.dumps(data), encoding="utf-8")

    def _index(self, *match_ids, built_at=1_800_000_000):
        replays = {str(m): {"name": f"{m}.zip", "path": f"/week/{m}.zip"} for m in match_ids}
        self.index_path.write_text(
            json.dumps({"version": 2, "built_at": built_at, "count": len(replays), "replays": replays}),
            encoding="utf-8",
        )


class DemoOverviewTests(_Fixture):
    def setUp(self):
        super().setUp()
        data = {"events": []}
        _game(data, 501)  # parsed
        _game(data, 502)  # no demo, replay since uploaded to the share
        _game(data, 503, teams=("Pig8", "DOG6"))  # failed, not on the share
        _game(data, 504, teams=("Pig8", "DOG6"))  # never tried
        _game(data, 505, teams=("OT", "AUSKR"))  # saved but not in stats yet
        _game(data, 506, teams=("OT", "AUSKR"), forfeit=True)  # forfeit: no demo to have
        self._brackets(data)
        self._sql(
            """
            INSERT INTO matches (match_id, start_time) VALUES
              (501, '2026-11-20T19:00:00Z'), (502, '2026-11-20T20:00:00Z'),
              (503, '2026-11-21T19:00:00Z'), (504, '2026-11-22T19:00:00Z');
            INSERT INTO match_demo_parse (match_id, status, source, error) VALUES
              (501, 'ok', 'cdn', NULL), (502, 'no_demo', 'cdn', 'not on the replay share'),
              (503, 'failed', 'valve', 'DemoParseError: timed out');
            """
        )
        self._index(501, 502)

    def _overview(self):
        with self.app.app_context():
            return bkmod._demo_overview(bkmod._load()["events"])

    def test_lists_games_without_a_parsed_demo(self):
        overview = self._overview()
        self.assertEqual(overview["parsed"], 1)
        self.assertEqual([g["match_id"] for g in overview["waiting"]], [502, 504, 503])
        self.assertEqual(overview["arrived"], 1)

    def test_a_replay_now_on_the_share_comes_first_and_is_marked(self):
        first = self._overview()["waiting"][0]
        self.assertEqual(first["match_id"], 502)
        self.assertTrue(first["on_share"])
        self.assertEqual(first["demo"]["status"], "no_demo")
        self.assertEqual((first["event_title"], first["week"], first["region"]), ("Night Shift", 66, "EU"))
        self.assertEqual((first["team_a"], first["team_b"], first["round_name"]), ("Abrahams", "Leviathan", "Finals"))

    def test_never_tried_and_failed_games_are_waiting_too(self):
        by_id = {g["match_id"]: g for g in self._overview()["waiting"]}
        self.assertIsNone(by_id[504]["demo"], "never tried")
        self.assertEqual(by_id[503]["demo"]["status"], "failed")
        self.assertFalse(by_id[503]["on_share"])

    def test_forfeits_and_games_not_in_stats_are_left_out(self):
        ids = {g["match_id"] for g in self._overview()["waiting"]}
        self.assertNotIn(505, ids)
        self.assertFalse(any(m < 0 for m in ids), "forfeit placeholders have no demo")

    def test_reports_the_share_index_it_read(self):
        index = self._overview()["index"]
        self.assertEqual((index["built_at"], index["count"]), (1_800_000_000, 2))

    def test_a_game_saved_in_two_events_is_listed_once_under_the_newest(self):
        data = json.loads(self.brackets_path.read_text(encoding="utf-8"))
        _game(data, 504, title="Night Shift APAC", week=3, region="APAC", teams=("Pig8", "DOG6"),
              created_at=1_800_000_000)
        self._brackets(data)
        listed = [g for g in self._overview()["waiting"] if g["match_id"] == 504]
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["event_title"], "Night Shift APAC")

    def test_the_event_view_marks_games_whose_replay_arrived(self):
        with self.app.app_context():
            event = bkmod._computed(bkmod._load()["events"][0])
        games = {g["match_id"]: g for s in event["series"] for g in s["games"] if g.get("match_id")}
        self.assertTrue(games[502]["on_share"])
        self.assertFalse(games[503]["on_share"])
        self.assertNotIn("on_share", games[501], "a parsed game needs no share check")

    def test_route_returns_the_overview(self):
        with mock.patch.object(bkmod, "_schedule_index_refresh") as refresh:
            res = self.client.get("/admin/brackets/api/demos", headers={"Accept": "application/json"})
        self.assertEqual(res.status_code, 200, res.get_data(as_text=True))
        body = res.get_json()
        self.assertEqual(body["arrived"], 1)
        refresh.assert_called_once_with()  # a stale index is refreshed, a fresh one left alone

    def test_route_needs_an_admin(self):
        self.client.delete_cookie("session_token")
        res = self.client.get("/admin/brackets/api/demos", headers={"Accept": "application/json"})
        self.assertNotEqual(res.status_code, 200)


class CheckShareTests(_Fixture):
    def _post(self):
        return self.client.post("/admin/brackets/api/demos/check-share", headers={"Accept": "application/json"})

    def test_starts_a_forced_rebuild(self):
        with mock.patch.object(bkmod, "_schedule_index_refresh", return_value=True) as refresh:
            body = self._post().get_json()
        refresh.assert_called_once_with(force=True)
        self.assertTrue(body["refreshing"])

    def test_says_when_the_share_was_just_checked(self):
        with mock.patch.object(bkmod, "_schedule_index_refresh", return_value=False), \
                mock.patch.object(bkmod, "replay_index_refreshing", return_value=False):
            body = self._post().get_json()
        self.assertFalse(body["refreshing"])
        self.assertIn("less than a minute ago", body["message"])

    def test_an_unconfigured_share_is_an_error(self):
        with mock.patch.object(bkmod, "_schedule_index_refresh", side_effect=ValueError("REPLAY_SHARE_API_URL is not configured")):
            res = self._post()
        self.assertEqual(res.status_code, 503)


class ParseNowTests(_Fixture):
    def _post(self, match_ids):
        return self.client.post(
            "/admin/brackets/api/demos/parse", json={"match_ids": match_ids}, headers={"Accept": "application/json"},
        )

    def test_starts_a_background_parse_that_retries_failures(self):
        with mock.patch.object(bkmod.demo_on_submit, "start", return_value="Checking 2 games") as start:
            res = self._post([502, 503, 502])
        self.assertEqual(res.status_code, 200, res.get_data(as_text=True))
        args, kwargs = start.call_args
        self.assertEqual(args[2], [502, 503])
        self.assertTrue(kwargs["retry_failed"])
        self.assertTrue(kwargs["requested"], "Parse now runs even with parse-on-save switched off")

    def test_the_job_reports_the_parse(self):
        def fake_start(app, db_path, ids, *, on_update, **kwargs):
            on_update({"status": "running", "message": "Checking 1 game"})
            on_update({"status": "done", "message": "Demos: 1 parsed."})
            return "Checking 1 game"

        with mock.patch.object(bkmod.demo_on_submit, "start", side_effect=fake_start):
            job_id = self._post([502]).get_json()["job_id"]
        job = self.client.get(f"/admin/match/job/{job_id}", headers={"Accept": "application/json"}).get_json()
        self.assertEqual(job["demo"]["message"], "Demos: 1 parsed.")

    def test_a_missing_parser_is_the_outcome(self):
        with mock.patch.object(demo_on_submit, "parser_available", return_value=False):
            job_id = self._post([502]).get_json()["job_id"]
        demo = admin_mod._jobs[job_id]["demo"]
        self.assertEqual(demo["status"], "error")
        self.assertIn("parser not available", demo["message"])

    def test_rejects_bad_input(self):
        self.assertEqual(self._post([]).status_code, 400)
        self.assertEqual(self._post(["abc"]).status_code, 400)
        self.assertEqual(self._post([-5]).status_code, 400)
        self.assertEqual(self._post(list(range(1, bkmod.MAX_PARSE_NOW + 2))).status_code, 400)


class RequestedParseTests(_Fixture):
    """demo_on_submit's options for an admin's Parse now."""

    def setUp(self):
        super().setUp()
        self._sql(
            """
            INSERT INTO matches (match_id) VALUES (601), (602);
            INSERT INTO match_demo_parse (match_id, status, error) VALUES (601, 'failed', 'DemoFormatError: bad');
            """
        )

    def test_retry_failed_parses_a_failed_game(self):
        parse = mock.Mock(return_value="ok")
        with mock.patch.object(demo_on_submit.demo_ingest, "parse_match", parse):
            stats = demo_on_submit.parse_matches(self.app, self.db_path, [601, 602], retry_failed=True)
        self.assertEqual([c.args[1] for c in parse.call_args_list], [601, 602])
        self.assertEqual(stats["failed_before"], 0)

    def test_requested_runs_with_parse_on_save_switched_off(self):
        self.app.config["DEMO_PARSE_ON_SUBMIT"] = "false"
        with mock.patch.object(demo_on_submit, "parser_available", return_value=True), \
                mock.patch.object(demo_on_submit, "parse_matches", return_value={}) as parse:
            self.assertIsNone(demo_on_submit.start(self.app, self.db_path, [602]))
            self.assertIsNotNone(demo_on_submit.start(self.app, self.db_path, [602], requested=True))
        for _ in range(100):
            if parse.called:
                break
            time.sleep(0.01)
        parse.assert_called_once()


if __name__ == "__main__":
    unittest.main()
