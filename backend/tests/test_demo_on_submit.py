"""Games saved through the admin panel get their demos parsed in the background.

The parser itself is replaced throughout: these tests cover when parsing starts, which
games it is given, and how the outcome reaches the submit job, never a real download.
"""
import os
import shutil
import sqlite3
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from backend.app.main_web import create_app
from backend.app.utils import demo_on_submit
from backend.main import db_connect, db_init
from backend.tests.test_admin_timeline_ingest import MATCH_ID, MATCH_INFO


def _wait_for_demo(admin_mod, job_id, timeout=10.0):
    """The job's `demo` entry once the background parse has finished."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        demo = (admin_mod._jobs.get(job_id) or {}).get("demo") or {}
        if demo.get("status") in ("done", "error"):
            return demo
        time.sleep(0.02)
    raise AssertionError(f"demo parsing for {job_id} did not finish: {admin_mod._jobs.get(job_id)}")


class _AppTestCase(unittest.TestCase):
    def setUp(self):
        self._old_env = {key: os.environ.get(key) for key in ("DB_PATH", "CACHE_DIR", "CACHE_WARMUP_ON_STARTUP")}
        self.addCleanup(self._restore_env)
        # mkdtemp + ignore_errors: Windows keeps the SQLite handle open past the job.
        self.tmpdir = Path(tempfile.mkdtemp(prefix="dlns-demo-submit-"))
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        self.db_path = self.tmpdir / "dlns.sqlite3"
        os.environ["DB_PATH"] = str(self.db_path)
        os.environ["CACHE_DIR"] = str(self.tmpdir / "cache")
        os.environ["CACHE_WARMUP_ON_STARTUP"] = "false"
        self.app = create_app()
        self.app.config["TESTING"] = True
        self.app.config["DEMO_PARSE_ON_SUBMIT"] = "true"
        self.app.config["DEMO_WORK_DIR"] = str(self.tmpdir / "work")
        self.app.config["REPLAY_INDEX_FILE_CACHE_PATH"] = str(self.tmpdir / "replay_index.json")

    def _restore_env(self):
        for key, value in self._old_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


class SubmitHookTests(_AppTestCase):
    def _payload(self):
        return {
            "title": "Night Shift",
            "week": 66,
            "vod_links": [],
            "bracket_saved": True,
            "sets": [{
                "team_a": "Abrahams",
                "team_b": "Leviathan",
                "region": "EU",
                "matches": [
                    {"match_id": MATCH_ID, "winner": "team_a", "game": "Game 1"},
                    # N/A game: a placeholder row with a synthetic negative id, no demo.
                    {"skip": True, "winner": "team_b", "game": "Game 2"},
                ],
            }],
        }

    def _submit(self, job_id, **patches):
        from backend.app.blueprints import admin as admin_mod

        with mock.patch.object(admin_mod, "fetch_match_metadata", return_value=MATCH_INFO), \
                mock.patch.object(admin_mod, "resolve_names_with_cache", return_value={}):
            admin_mod._run_bulk_submit_job(job_id, self._payload(), self.app)
        return admin_mod

    def test_saved_games_are_parsed_in_the_background(self):
        calls = []

        def fake_parse(conn, match_id, **kwargs):
            calls.append((match_id, kwargs))
            return "ok"

        with mock.patch.object(demo_on_submit, "parser_available", return_value=True), \
                mock.patch.object(demo_on_submit.demo_ingest, "parse_match", side_effect=fake_parse):
            admin_mod = self._submit("demo-1")
            demo = _wait_for_demo(admin_mod, "demo-1")

        job = admin_mod._jobs["demo-1"]
        self.assertEqual(job["status"], "done", job.get("message"))
        self.assertIn("Checking 1 game for demos in the background.", job["message"])
        self.assertEqual([match_id for match_id, _ in calls], [MATCH_ID], "placeholders must not be parsed")
        kwargs = calls[0][1]
        self.assertTrue(kwargs["try_valve"], "a just-played game should be looked up at Valve")
        self.assertEqual(kwargs["work_root"], self.tmpdir / "work")
        self.assertEqual(demo, {"status": "done", "message": "Demos: 1 parsed.", "ok": 1, "no_demo": 0, "failed": 0, "gone": 0, "already": 0, "failed_before": 0})

    def test_a_missing_demo_is_reported_as_not_available_yet(self):
        with mock.patch.object(demo_on_submit, "parser_available", return_value=True), \
                mock.patch.object(demo_on_submit.demo_ingest, "parse_match", return_value="no_demo"):
            admin_mod = self._submit("demo-2")
            demo = _wait_for_demo(admin_mod, "demo-2")
        self.assertEqual(demo["message"], "Demos: 0 parsed, 1 not available yet.")

    def test_a_parse_crash_is_reported_and_keeps_the_submission(self):
        with mock.patch.object(demo_on_submit, "parser_available", return_value=True), \
                mock.patch.object(demo_on_submit.demo_ingest, "parse_match", side_effect=RuntimeError("disk full")):
            admin_mod = self._submit("demo-3")
            demo = _wait_for_demo(admin_mod, "demo-3")

        self.assertEqual(admin_mod._jobs["demo-3"]["status"], "done")
        self.assertEqual(demo["status"], "error")
        self.assertIn("disk full", demo["message"])
        conn = sqlite3.connect(self.db_path)
        try:
            self.assertIsNotNone(conn.execute("SELECT 1 FROM matches WHERE match_id = ?", (MATCH_ID,)).fetchone())
        finally:
            conn.close()

    def test_without_a_parser_nothing_is_attempted_or_recorded(self):
        parse = mock.Mock(return_value="ok")
        with mock.patch.object(demo_on_submit, "parser_available", return_value=False), \
                mock.patch.object(demo_on_submit.demo_ingest, "parse_match", parse):
            admin_mod = self._submit("demo-4")

        job = admin_mod._jobs["demo-4"]
        self.assertEqual(job["status"], "done")
        self.assertIn("parser not available", job["message"])
        self.assertNotIn("demo", job)
        parse.assert_not_called()
        conn = sqlite3.connect(self.db_path)
        try:
            # No 'failed' rows: those are never retried by the normal sweep.
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM match_demo_parse").fetchone()[0], 0)
        finally:
            conn.close()

    def test_turned_off_leaves_the_submission_as_it_was(self):
        self.app.config["DEMO_PARSE_ON_SUBMIT"] = "false"
        available = mock.Mock(return_value=True)
        with mock.patch.object(demo_on_submit, "parser_available", available):
            admin_mod = self._submit("demo-5")

        job = admin_mod._jobs["demo-5"]
        self.assertEqual(job["message"], "Ingested 1 match, skipped 1 N/A.")
        self.assertNotIn("demo", job)
        available.assert_not_called()


class ParseMatchesTests(_AppTestCase):
    def setUp(self):
        super().setUp()
        conn = db_connect(self.db_path)
        try:
            db_init(conn)
            conn.execute("INSERT INTO matches (match_id) VALUES (?), (?)", (101, 102))
            conn.execute(
                "INSERT INTO match_demo_parse (match_id, status, parser_version) VALUES (101, 'ok', '0.19.0')"
            )
            conn.commit()
        finally:
            conn.close()

    def test_games_already_parsed_are_skipped(self):
        parse = mock.Mock(return_value="ok")
        with mock.patch.object(demo_on_submit.demo_ingest, "parse_match", parse):
            stats = demo_on_submit.parse_matches(self.app, self.db_path, [101, 102, 102, -5])
        self.assertEqual([c.args[1] for c in parse.call_args_list], [102])
        self.assertEqual(stats, {"ok": 1, "no_demo": 0, "failed": 0, "gone": 0, "already": 1, "failed_before": 0})

    def test_a_game_deleted_before_its_turn_is_skipped_and_the_rest_still_run(self):
        parse = mock.Mock(return_value="ok")
        with mock.patch.object(demo_on_submit.demo_ingest, "parse_match", parse):
            stats = demo_on_submit.parse_matches(self.app, self.db_path, [999, 102])
        self.assertEqual([c.args[1] for c in parse.call_args_list], [102])
        self.assertEqual(stats["gone"], 1)
        self.assertEqual(stats["ok"], 1)
        self.assertEqual(demo_on_submit._summary(stats), "Demos: 1 parsed, 1 removed before parsing.")

    def test_a_game_that_failed_before_is_not_downloaded_again(self):
        conn = db_connect(self.db_path)
        try:
            conn.execute("INSERT INTO matches (match_id) VALUES (103), (104)")
            conn.execute(
                "INSERT INTO match_demo_parse (match_id, status, error) VALUES "
                "(103, 'failed', 'DemoFormatError: not a demo'), (104, 'no_demo', NULL)"
            )
            conn.commit()
        finally:
            conn.close()
        parse = mock.Mock(return_value="no_demo")
        with mock.patch.object(demo_on_submit.demo_ingest, "parse_match", parse):
            stats = demo_on_submit.parse_matches(self.app, self.db_path, [103, 104])
        # 'failed' is left for -demoreparse; 'no_demo' is worth asking again.
        self.assertEqual([c.args[1] for c in parse.call_args_list], [104])
        self.assertEqual((stats["failed_before"], stats["no_demo"]), (1, 1))
        self.assertEqual(
            demo_on_submit._summary(stats),
            "Demos: 0 parsed, 1 not available yet, 1 failed before (not retried; use -demoreparse).",
        )

    def test_nothing_pending_does_not_touch_the_replay_index(self):
        load = mock.Mock()
        with mock.patch.object(demo_on_submit.demo_source, "load_replay_index", load):
            stats = demo_on_submit.parse_matches(self.app, self.db_path, [101])
        load.assert_not_called()
        self.assertEqual(stats, {"ok": 0, "no_demo": 0, "failed": 0, "gone": 0, "already": 1, "failed_before": 0})


class BracketDemoStatusTests(_AppTestCase):
    """The bracket page reads each saved game's demo parse from `_ingested`."""

    def test_each_saved_game_carries_its_latest_demo_attempt(self):
        from backend.app.blueprints import brackets as brackets_mod

        self.app.config["DB_PATH"] = str(self.db_path)
        conn = db_connect(self.db_path)
        try:
            db_init(conn)
            conn.execute("INSERT INTO matches (match_id) VALUES (201), (202), (203)")
            conn.execute(
                "INSERT INTO match_demo_parse (match_id, status, source, error) VALUES "
                "(201, 'ok', 'valve', NULL), (202, 'failed', 'cdn', 'DemoParseError: timed out')"
            )
            conn.commit()
        finally:
            conn.close()

        with self.app.app_context():
            found = brackets_mod._ingested([201, 202, 203])
        self.assertEqual(found[201]["demo"], {"status": "ok", "source": "valve", "error": None, "attempted_at": None})
        self.assertEqual(found[202]["demo"], {"status": "failed", "source": "cdn", "error": "DemoParseError: timed out", "attempted_at": None})
        self.assertIsNone(found[203]["demo"], "no attempt yet")


class SummaryTests(unittest.TestCase):
    def test_a_resave_of_parsed_games_says_so(self):
        self.assertEqual(demo_on_submit._summary({"ok": 0, "no_demo": 0, "failed": 0, "already": 3}), "Demos: all 3 already parsed.")
        self.assertEqual(
            demo_on_submit._summary({"ok": 1, "no_demo": 1, "failed": 1, "already": 2}),
            "Demos: 1 parsed, 2 already parsed, 1 not available yet, 1 failed.",
        )


class SkippedOnlySummaryTests(unittest.TestCase):
    def test_a_resave_that_tries_nothing_says_why(self):
        stats = {"ok": 0, "no_demo": 0, "failed": 0, "gone": 0, "already": 2, "failed_before": 1}
        self.assertEqual(
            demo_on_submit._summary(stats),
            "Demos: 2 already parsed, 1 failed before (not retried; use -demoreparse).",
        )


class ParserAvailableTests(unittest.TestCase):
    def setUp(self):
        demo_on_submit._parser_checks.clear()
        self.addCleanup(demo_on_submit._parser_checks.clear)

    def test_the_answer_is_cached_per_interpreter(self):
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 0))
        self.assertTrue(demo_on_submit.parser_available("py-a", run=run))
        self.assertTrue(demo_on_submit.parser_available("py-a", run=run))
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args[0], ["py-a", "-c", "import boon"])

    def test_a_failed_import_or_missing_interpreter_means_unavailable(self):
        self.assertFalse(demo_on_submit.parser_available("py-b", run=mock.Mock(return_value=subprocess.CompletedProcess([], 1))))
        self.assertFalse(demo_on_submit.parser_available("py-c", run=mock.Mock(side_effect=FileNotFoundError)))

    def test_a_failed_check_is_retried_after_a_while(self):
        # The first check times out (cold start); boon is fine by the next save.
        now = [1000.0]
        run = mock.Mock(side_effect=[subprocess.TimeoutExpired("py-d", 60), subprocess.CompletedProcess([], 0)])
        check = lambda: demo_on_submit.parser_available("py-d", run=run, clock=lambda: now[0])

        self.assertFalse(check())
        now[0] += demo_on_submit.PARSER_RECHECK_AFTER_S - 1
        self.assertFalse(check(), "a recent failure is trusted, so saves do not each spawn a check")
        self.assertEqual(run.call_count, 1)

        now[0] += 2
        self.assertTrue(check(), "an old failure is checked again")
        self.assertEqual(run.call_count, 2)

    def test_a_success_is_kept_for_good(self):
        now = [0.0]
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 0))
        self.assertTrue(demo_on_submit.parser_available("py-e", run=run, clock=lambda: now[0]))
        now[0] += 10 * demo_on_submit.PARSER_RECHECK_AFTER_S
        self.assertTrue(demo_on_submit.parser_available("py-e", run=run, clock=lambda: now[0]))
        self.assertEqual(run.call_count, 1)


if __name__ == "__main__":
    unittest.main()
