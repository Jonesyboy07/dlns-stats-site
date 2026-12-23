import importlib.util
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from functools import lru_cache

from flask import Flask


SCRIPT = Path(__file__).with_name("preview.py")
spec = importlib.util.spec_from_file_location("text_editor_preview", SCRIPT)
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class SnapshotTests(unittest.TestCase):
    def test_snapshot_uses_a_sqlite_backup_and_excludes_environment_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "repo"
            snapshot = Path(temporary) / "snapshot"
            snapshot.mkdir()
            for name in ("backend", "templates", "public", "static", "localisation", "frontend", "data"):
                (root / name).mkdir(parents=True)
            (root / "frontend" / ".env").write_text("SECRET=not-for-preview", encoding="utf-8")
            (root / "data" / "community.json").write_text("{}", encoding="utf-8")
            database = root / "data" / "dlns.sqlite3"
            with closing(sqlite3.connect(database)) as original:
                original.execute("PRAGMA journal_mode=WAL")
                original.execute("CREATE TABLE sample (value TEXT)")
                original.execute("INSERT INTO sample VALUES ('original')")
                original.commit()
                preview.prepare_snapshot(root, snapshot)
                with closing(sqlite3.connect(snapshot / "data" / "dlns.sqlite3")) as copied:
                    self.assertEqual(copied.execute("SELECT value FROM sample").fetchone()[0], "original")
                    copied.execute("UPDATE sample SET value = 'preview'")
                self.assertEqual(original.execute("SELECT value FROM sample").fetchone()[0], "original")
            self.assertFalse((snapshot / "frontend" / ".env").exists())
            self.assertTrue((snapshot / "data" / "community.json").exists())

    def test_snapshot_refuses_existing_or_in_repository_destinations(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.assertRaises(ValueError):
                preview.prepare_snapshot(root, root)
            inside = root / "preview"
            inside.mkdir()
            with self.assertRaises(ValueError):
                preview.prepare_snapshot(root, inside)

    def test_outgoing_network_is_blocked(self):
        code = (
            "import importlib.util, socket, sys; "
            "s=importlib.util.spec_from_file_location('preview',sys.argv[1]); "
            "m=importlib.util.module_from_spec(s); s.loader.exec_module(m); "
            "m.block_outgoing_network(); "
            "sock=socket.socket(); "
            "sock.connect(('127.0.0.1', 1))"
        )
        result = subprocess.run([sys.executable, "-c", code, str(SCRIPT)],
                                capture_output=True, text=True, env=os.environ.copy())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Outgoing connections are disabled", result.stderr)


class PreviewGuardTests(unittest.TestCase):
    def test_requires_token_and_blocks_writes_and_admin(self):
        app = Flask(__name__)
        app.add_url_rule("/", endpoint="home", view_func=lambda: "ok", methods=["GET", "POST"])
        app.add_url_rule("/admin/test", endpoint="admin", view_func=lambda: "admin")
        preview.protect_app(app, "test-token")
        client = app.test_client()
        headers = {"X-DLNS-Preview-Token": "test-token"}
        self.assertEqual(client.get("/").status_code, 403)
        self.assertEqual(client.get("/", headers=headers).status_code, 200)
        self.assertEqual(client.post("/", headers=headers).status_code, 405)
        self.assertEqual(client.get("/admin/test", headers=headers).status_code, 403)

    def test_preview_reloads_changed_catalog_without_restarting(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            catalog = directory / "sample.json"
            catalog.write_text("first", encoding="utf-8")

            @lru_cache(maxsize=1)
            def load():
                return {"value": catalog.read_text(encoding="utf-8")}

            app = Flask(__name__)
            preview.reload_catalog_on_change(app, directory, load)
            app.add_url_rule("/", view_func=lambda: app.jinja_env.globals["site_text"]["value"])
            client = app.test_client()
            self.assertEqual(client.get("/").text, "first")
            catalog.write_text("updated", encoding="utf-8")
            self.assertEqual(client.get("/").text, "updated")

    def test_legacy_match_template_uses_read_only_match_data(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            database = directory / "sample.sqlite3"
            with closing(sqlite3.connect(database)) as connection:
                connection.executescript("CREATE TABLE matches(match_id INTEGER); CREATE TABLE players(match_id INTEGER,account_id INTEGER); CREATE TABLE users(account_id INTEGER,persona_name TEXT); INSERT INTO matches VALUES(42); INSERT INTO players VALUES(42,7); INSERT INTO users VALUES(7,'Example');")
            (directory / "templates").mkdir()
            (directory / "templates" / "match.html").write_text(
                "{{ match.match_id if match else 'missing' }} {{ players[0].persona_name if players else '' }}", encoding="utf-8")
            app = Flask(__name__, template_folder=str(directory / "templates"))
            preview.add_template_preview(app, database)
            preview.protect_app(app, "test-token")
            headers = {"X-DLNS-Preview-Token": "test-token"}
            client = app.test_client()
            self.assertEqual(client.get("/__text-editor/template/match/42", headers=headers).text, "42 Example")
            self.assertEqual(client.get("/__text-editor/template/match/0", headers=headers).text, "missing ")


class PublicAssetsTests(unittest.TestCase):
    def test_extracts_only_image_and_font_links_from_the_site_cdn(self):
        html = """
        <script>window.DLNS_SITE_ASSETS = {
          "images/hero.png": "https://cdn.dlns-stats.co.uk/__site_assets/images/hero.123.png",
          "fonts/font.ttf": "https://cdn.dlns-stats.co.uk/__site_assets/fonts/font.123.ttf",
          "react-app/app.js": "https://cdn.dlns-stats.co.uk/__site_assets/react-app/app.js",
          "images/evil.png": "https://evil.test/__site_assets/images/evil.png"
        };</script>
        """
        self.assertEqual(preview.parse_public_assets(html), {
            "images/hero.png": "https://cdn.dlns-stats.co.uk/__site_assets/images/hero.123.png",
            "fonts/font.ttf": "https://cdn.dlns-stats.co.uk/__site_assets/fonts/font.123.ttf",
        })

    def test_missing_asset_map_is_reported(self):
        with self.assertRaisesRegex(ValueError, "did not contain"):
            preview.parse_public_assets("<html><script>window.other = {};</script></html>")


if __name__ == "__main__":
    unittest.main()
