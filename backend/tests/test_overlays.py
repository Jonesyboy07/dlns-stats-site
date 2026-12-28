import os
import shutil
import sqlite3
import tempfile
import time
import unittest
import uuid
from pathlib import Path

from backend.app.blueprints.auth import _create_session
from backend.app.main_web import create_app


class OverlayTests(unittest.TestCase):
    def setUp(self):
        self.old = {key: os.environ.get(key) for key in ("DB_PATH", "CACHE_DIR", "CACHE_WARMUP_ON_STARTUP")}
        self.tmp = Path(tempfile.mkdtemp(prefix="dlns-overlays-"))
        os.environ["DB_PATH"] = str(self.tmp / "dlns.sqlite3")
        os.environ["CACHE_DIR"] = str(self.tmp / "cache")
        os.environ["CACHE_WARMUP_ON_STARTUP"] = "false"
        self.app = create_app()
        self.app.config["TESTING"] = True
        self.client = self.app.test_client()
        with self.app.app_context():
            self.token = _create_session("123", "Owner")
            self.other = _create_session("456", "Other")

    def tearDown(self):
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)

    def sign_in(self, token):
        self.client.set_cookie("session_token", token)

    def save(self):
        self.sign_in(self.token)
        return self.client.post("/api/overlays", json={"name": "My overlay", "config": {"mode": "score", "scoreA": 2, "teamA": "A"}})

    def test_anonymous_can_read_display_only_and_owner_can_update(self):
        response = self.save()
        self.assertEqual(response.status_code, 201)
        preset = response.json["preset"]
        self.assertEqual(len(preset["id"]), 16)
        self.assertTrue(preset["id"].startswith("s"))
        self.client.delete_cookie("session_token")
        public = self.client.get(f"/api/overlays/{preset['id']}")
        self.assertEqual(public.json["config"]["scoreA"], 2)
        self.assertTrue(public.json["mutable"])
        self.assertNotIn("owner_id", public.json)
        self.assertEqual(public.headers["Cache-Control"], "no-store")
        self.assertEqual(self.client.get("/api/overlays").status_code, 401)
        self.assertEqual(self.client.put(f"/api/overlays/{preset['id']}", json={"name": "Bad", "config": {}}).status_code, 403)
        self.sign_in(self.other)
        self.assertEqual(self.client.put(f"/api/overlays/{preset['id']}", json={"name": "Bad", "config": {}}).status_code, 403)
        self.sign_in(self.token)
        updated = self.client.put(f"/api/overlays/{preset['id']}", json={"name": "Changed", "config": {"scoreA": 4}})
        self.assertEqual(updated.json["preset"]["id"], preset["id"])
        self.assertEqual(self.client.get(f"/api/overlays/{preset['id']}").json["config"]["scoreA"], 4)
        self.assertEqual(len(self.client.get("/api/overlays").json["presets"]), 1)
        self.assertEqual(self.client.delete(f"/api/overlays/{preset['id']}").status_code, 200)
        self.assertEqual(self.client.get(f"/api/overlays/{preset['id']}").status_code, 404)

    def test_validation_and_display_shell(self):
        self.assertEqual(self.client.post("/api/overlays", json={}).status_code, 401)
        self.sign_in(self.token)
        self.assertEqual(self.client.post("/api/overlays", json={"name": "", "config": {}}).status_code, 400)
        self.assertEqual(self.client.get("/api/overlays/bad").status_code, 404)
        studio = self.client.get("/overlays")
        self.assertEqual(studio.status_code, 200)
        self.assertIn(b"react-app/matchlist.js", studio.data)
        self.assertNotIn(b"noindex", studio.data)
        display = self.client.get("/overlay/abcdefghijklmnopqrstuvwxyz012345")
        self.assertEqual(display.status_code, 200)
        self.assertIn(b'react-app/overlay.js', display.data)
        self.assertIn(b'class="overlay-display"', display.data)
        self.assertIn(b"noindex", display.data)
        self.assertIn(b'react-app/overlay.js', self.client.get("/o/abcdefghijklmnopqrstuvwxyz012345").data)
        self.assertIn(b'react-app/overlay.js', self.client.get("/o?c=e30").data)

    def test_public_short_links_are_deduplicated_and_immutable(self):
        self.sign_in(self.token)
        first = self.client.post("/api/overlays/public", json={"config": {"mode": "score", "teamA": "Équipe", "scoreA": 2}})
        self.assertEqual(first.status_code, 201)
        token = first.json["id"]
        self.assertEqual(len(token), 16)
        self.assertTrue(token.startswith("p"))
        repeat = self.client.post("/api/overlays/public", json={"config": {"scoreA": 2, "teamA": "Équipe", "mode": "score"}})
        self.assertEqual(repeat.json["id"], token)
        changed = self.client.post("/api/overlays/public", json={"config": {"mode": "score", "teamA": "Équipe", "scoreA": 3}})
        self.assertNotEqual(changed.json["id"], token)
        public = self.client.get(f"/api/overlays/{token}")
        self.assertFalse(public.json["mutable"])
        self.assertEqual(public.json["config"]["teamA"], "Équipe")
        self.assertEqual(public.headers["Cache-Control"], "no-store")
        self.assertEqual(self.client.put(f"/api/overlays/{token}", json={"name": "Bad", "config": {}}).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/overlays/{token}").status_code, 403)
        self.sign_in(self.token)
        self.assertEqual(self.client.get("/api/overlays").json["presets"], [])
        self.assertEqual(self.client.delete(f"/api/overlays/{token}").status_code, 403)

    def test_old_long_saved_tokens_still_work(self):
        old = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEF_"
        conn = sqlite3.connect(self.app.config["DB_PATH"])
        try:
            conn.execute("""CREATE TABLE IF NOT EXISTS overlay_presets (
                id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL,
                config TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
            )""")
            conn.execute("INSERT INTO overlay_presets VALUES (?, ?, ?, ?, ?, ?)", (old, "123", "Old", "{}", 1, 1))
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(self.client.get(f"/api/overlays/{old}").json["config"], {})
        self.assertEqual(self.client.get(f"/o/{old}").status_code, 200)

    def test_anonymous_expiry_is_sliding_and_signed_presets_do_not_expire(self):
        self.sign_in(self.token)
        created = self.client.post("/api/overlays/public", json={"config": {"mode": "score", "scoreA": 2}}).json["id"]
        now = int(time.time())
        conn = sqlite3.connect(self.app.config["DB_PATH"])
        try:
            conn.execute("UPDATE overlay_links SET last_used_at = ? WHERE id = ?", (now - 60 * 60 * 71, created))
            conn.commit()
        finally:
            conn.close()
        repeat = self.client.post("/api/overlays/public", json={"config": {"mode": "score", "scoreA": 2}})
        self.assertEqual(repeat.json["id"], created)
        conn = sqlite3.connect(self.app.config["DB_PATH"])
        try:
            self.assertEqual(conn.execute("SELECT last_used_at FROM overlay_links WHERE id = ?", (created,)).fetchone()[0], now - 60 * 60 * 71)
        finally:
            conn.close()
        used = self.client.get(f"/api/overlays/{created}")
        self.assertEqual(used.status_code, 200)
        self.assertTrue(used.json["near_expiry"])
        self.assertGreaterEqual(used.json["expires_at"], now + 72 * 60 * 60)
        conn = sqlite3.connect(self.app.config["DB_PATH"])
        try:
            conn.execute("UPDATE overlay_links SET last_used_at = ? WHERE id = ?", (now - 72 * 60 * 60, created))
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(self.client.get(f"/o/{created}").status_code, 410)
        expired = self.client.get(f"/api/overlays/{created}")
        self.assertEqual(expired.status_code, 410)
        self.assertEqual(expired.json["code"], "overlay_expired")
        self.assertIn("72 hours", expired.json["error"])
        recreated = self.client.post("/api/overlays/public", json={"config": {"mode": "score", "scoreA": 2}}).json["id"]
        self.assertNotEqual(recreated, created)
        saved = self.save().json["preset"]["id"]
        conn = sqlite3.connect(self.app.config["DB_PATH"])
        try:
            conn.execute("UPDATE overlay_presets SET updated_at = ? WHERE id = ?", (now - 10 * 24 * 60 * 60, saved))
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(self.client.get(f"/api/overlays/{saved}").status_code, 200)

    def test_legacy_anonymous_rows_use_creation_time_for_expiry(self):
        token = "p123456789012345"
        now = int(time.time())
        conn = sqlite3.connect(self.app.config["DB_PATH"])
        try:
            conn.execute("""CREATE TABLE overlay_links (
                id TEXT PRIMARY KEY, config_hash TEXT NOT NULL UNIQUE, config TEXT NOT NULL,
                created_at INTEGER NOT NULL
            )""")
            conn.execute("INSERT INTO overlay_links VALUES (?, ?, ?, ?)", (token, "old-hash", "{}", now - 72 * 60 * 60))
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(self.client.get(f"/api/overlays/{token}").status_code, 410)
        conn = sqlite3.connect(self.app.config["DB_PATH"])
        try:
            self.assertEqual(conn.execute("SELECT last_used_at FROM overlay_links WHERE id = ?", (token,)).fetchone()[0], now - 72 * 60 * 60)
        finally:
            conn.close()

    def test_score_uuid_reuses_link_and_only_its_session_can_update(self):
        self.sign_in(self.token)
        session = str(uuid.uuid4())
        other = str(uuid.uuid4())
        score_uuid = str(uuid.uuid4())
        headers = {"X-Overlay-Session": session}
        initial = self.client.post("/api/overlays/score", headers=headers, json={"uuid": score_uuid, "config": {"mode": "score", "scoreA": 0}})
        self.assertEqual(initial.status_code, 201)
        token = initial.json["id"]
        self.assertTrue(token.startswith("q"))
        self.assertEqual(len(token), 16)
        retry = self.client.post("/api/overlays/score", headers=headers, json={"uuid": score_uuid, "config": {"mode": "score", "scoreA": 1}})
        self.assertEqual(retry.json["id"], token)
        self.assertEqual(retry.json["config"]["scoreA"], 0)
        wrong = self.client.put(f"/api/overlays/score/{token}", headers={"X-Overlay-Session": other}, json={"config": {"mode": "score", "scoreA": 4}})
        self.assertEqual(wrong.status_code, 403)
        updated = self.client.put(f"/api/overlays/score/{token}", headers=headers, json={"config": {"mode": "score", "scoreA": 2}})
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json["id"], token)
        public = self.client.get(f"/api/overlays/{token}")
        self.assertEqual(public.json["config"]["scoreA"], 2)
        self.assertTrue(public.json["mutable"])
        self.assertEqual(public.json["poll_interval"], 3000)
        self.assertNotIn("session_hash", public.json)
        self.assertEqual(self.client.get(f"/o/{token}").status_code, 200)
        self.assertEqual(self.client.post("/api/overlays/score", headers={"X-Overlay-Session": other}, json={"uuid": score_uuid, "config": {"mode": "score"}}).status_code, 403)

    def test_claiming_score_keeps_its_url_and_disables_anonymous_editing(self):
        self.sign_in(self.token)
        session = str(uuid.uuid4())
        headers = {"X-Overlay-Session": session}
        score = self.client.post("/api/overlays/score", headers=headers, json={"uuid": str(uuid.uuid4()), "config": {"mode": "score", "scoreA": 3}}).json
        self.sign_in(self.token)
        claimed = self.client.post("/api/overlays", headers=headers, json={"name": "Score", "config": {"mode": "score", "scoreA": 3}, "score_id": score["id"]})
        self.assertEqual(claimed.status_code, 201)
        self.assertEqual(claimed.json["preset"]["id"], score["id"])
        self.assertEqual(self.client.put(f"/api/overlays/score/{score['id']}", headers=headers, json={"config": {"mode": "score", "scoreA": 4}}).status_code, 404)
        self.assertEqual(self.client.get(f"/api/overlays/{score['id']}").json["config"]["scoreA"], 3)

    def test_scene_saves_multiple_elements_and_requires_discord_to_edit(self):
        scene = {"mode": "scene", "background": "#102030", "backgroundOpacity": 20, "elements": [
            {"id": "score", "type": "score", "x": 40, "y": 50, "width": 600, "config": {"mode": "score", "scoreA": 2}},
            {"id": "text", "type": "text", "x": 100, "y": 250, "config": {"mode": "text", "text": "LIVE", "textSize": 60}},
        ]}
        self.assertEqual(self.client.post("/api/overlays", json={"name": "Scene", "config": scene}).status_code, 401)
        self.assertEqual(self.client.post("/api/overlays/public", json={"config": scene}).status_code, 401)
        self.assertEqual(self.client.post("/api/overlays/score", json={"config": {"mode": "score"}}).status_code, 401)
        self.sign_in(self.token)
        saved = self.client.post("/api/overlays", json={"name": "Scene", "config": scene})
        self.assertEqual(saved.status_code, 201)
        token = saved.json["preset"]["id"]
        self.client.delete_cookie("session_token")
        public = self.client.get(f"/api/overlays/{token}")
        self.assertEqual(public.status_code, 200)
        self.assertEqual(len(public.json["config"]["elements"]), 2)
        self.assertEqual(public.json["config"]["background"], "#102030")
        self.assertEqual(public.json["poll_interval"], 3000)
        self.assertEqual(self.client.put(f"/api/overlays/{token}", json={"name": "No", "config": scene}).status_code, 403)

    def test_scene_accepts_twenty_animated_stat_elements(self):
        self.sign_in(self.token)
        scene = {"mode": "scene", "elements": [
            {"id": str(index), "type": "match" if index == 0 else "live" if index == 1 else "ticker", "animation": {"enter": "fade", "exit": "slide", "motion": "scroll", "speed": 12},
             "config": {"mode": "match" if index == 0 else "live" if index == 1 else "ticker", "matchId": "123", "metrics": ["kills"]}}
            for index in range(21)
        ]}
        saved = self.client.post("/api/overlays", json={"name": "Many", "config": scene})
        self.assertEqual(saved.status_code, 201)
        elements = saved.json["preset"]["config"]["elements"]
        self.assertEqual(len(elements), 20)
        self.assertEqual(elements[0]["config"]["matchId"], "123")
        self.assertEqual(elements[0]["animation"]["enter"], "fade")
        self.assertEqual(elements[1]["type"], "live")


if __name__ == "__main__":
    unittest.main()
