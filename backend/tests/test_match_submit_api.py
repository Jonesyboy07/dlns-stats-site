import copy
import json
import sqlite3
import threading
import time
from pathlib import Path
from unittest import mock

import pytest
from flask import Flask

from backend.app.blueprints import admin, brackets, match_submit
from backend.app.utils import auth
from backend.main import SkipMatchSilent
from backend.tests.test_admin_timeline_ingest import MATCH_INFO


@pytest.fixture
def app(tmp_path, monkeypatch):
    app = Flask(__name__)
    app.config.update(TESTING=True, DB_PATH=str(tmp_path / "test.sqlite3"), DLNS_SUBMIT_KEY="secret")
    app.register_blueprint(admin.admin_bp)
    app.register_blueprint(match_submit.match_submit_bp)
    monkeypatch.setattr(match_submit, "start_worker", lambda *args, **kwargs: None)
    monkeypatch.setattr(admin.demo_on_submit, "start", lambda *args, **kwargs: None)
    monkeypatch.setattr(admin, "STEAM_API_KEY", "")
    return app


@pytest.fixture
def client(app):
    return app.test_client()


def payload(match_id=555001, game_number=1):
    return {
        "match_id": match_id, "title": "Night Shift", "week": 61,
        "team_a": "Abrahams", "team_b": "Leviathan", "winner": "team_a",
        "game_number": game_number, "region": "EU",
    }


HEADERS = {"X-API-Key": "secret"}
START_WORKER = match_submit.start_worker


def post(client, data):
    return client.post("/api/match-submissions", json=data, headers=HEADERS)


def status(client, match_id=555001):
    return client.get(f"/api/match-submissions/{match_id}", headers=HEADERS).get_json()


def metadata(match_id):
    info = copy.deepcopy(MATCH_INFO)
    info["match_id"] = match_id
    return info


def test_key_validation_and_idempotency(app, client):
    assert client.post("/api/match-submissions", json=payload()).status_code == 401
    assert client.get("/api/match-submissions/555001").status_code == 401
    app.config["DLNS_SUBMIT_KEY"] = ""
    assert post(client, payload()).status_code == 503
    app.config["DLNS_SUBMIT_KEY"] = "secret"
    assert post(client, {**payload(), "game_number": True}).status_code == 400
    assert post(client, {**payload(), "unexpected": 1}).status_code == 400
    assert post(client, payload()).status_code == 202
    assert client.get("/api/match-submissions/999999999999999999999999", headers=HEADERS).status_code == 404
    assert post(client, payload()).status_code == 200
    assert post(client, {**payload(), "winner": "team_b"}).status_code == 409
    assert status(client)["status"] == "queued"


def test_retry_persists_then_ingests(app, client, monkeypatch):
    assert post(client, payload()).status_code == 202
    monkeypatch.setattr(admin, "fetch_match_metadata", mock.Mock(side_effect=SkipMatchSilent()))
    assert match_submit.process_next(app)
    first = status(client)
    assert first["status"] == "retrying"
    assert first["attempts"] == 1
    assert first["next_attempt"] > time.time()
    assert not match_submit.process_next(app)

    res = client.post("/api/match-submissions/555001/requeue", headers=HEADERS)
    assert res.status_code == 202
    monkeypatch.setattr(admin, "fetch_match_metadata", lambda mid: metadata(mid))
    assert match_submit.process_next(app)
    assert status(client)["status"] == "done"
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        assert conn.execute("SELECT event_title FROM matches WHERE match_id=555001").fetchone()[0] == "Night Shift"
        assert conn.execute("SELECT COUNT(*) FROM match_player_paths WHERE match_id=555001").fetchone()[0] == 1
    bracket = json.loads((Path(app.config["DB_PATH"]).parent / "brackets.json").read_text())
    assert bracket["events"][0]["series"][0]["games"][0]["match_id"] == 555001


def test_out_of_order_games_are_placed_in_number_order(app, client, monkeypatch):
    monkeypatch.setattr(admin, "fetch_match_metadata", lambda mid: metadata(mid))
    assert post(client, payload(555002, 2)).status_code == 202
    assert match_submit.process_next(app)
    assert post(client, payload(555001, 1)).status_code == 202
    assert match_submit.process_next(app)
    with app.app_context():
        games = brackets._load()["events"][0]["series"][0]["games"]
    assert [(g["match_id"], g["game"]) for g in games] == [(555001, 1), (555002, 2)]


def test_existing_website_data_is_not_overwritten(app, client, monkeypatch):
    monkeypatch.setattr(admin, "fetch_match_metadata", lambda mid: metadata(mid))
    original = {
        "title": "Website Event", "week": 40,
        "sets": [{"team_a": "Original A", "team_b": "Original B", "region": "NA",
                  "matches": [{"match_id": 555001, "winner": "team_b", "game": "Game 1"}]}],
    }
    assert admin._run_bulk_submit_job("existing", original, app)["status"] == "done"
    bracket_path = Path(app.config["DB_PATH"]).parent / "brackets.json"
    before = bracket_path.read_bytes()
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        conn.execute("UPDATE matches SET duration_s=1234 WHERE match_id=555001")
        conn.execute("UPDATE players SET level=12 WHERE match_id=555001")
        conn.execute("DELETE FROM match_player_paths WHERE match_id=555001")
    assert post(client, payload()).status_code == 202
    assert match_submit.process_next(app)
    assert status(client)["status"] == "done"
    assert bracket_path.read_bytes() == before
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        row = conn.execute(
            "SELECT event_title, event_week, event_team_a, event_team_b, event_team_a_ingame_side, duration_s "
            "FROM matches WHERE match_id=555001"
        ).fetchone()
        assert row == ("Website Event", 40, "Original A", "Original B", 1, 1234)
        assert conn.execute("SELECT level FROM players WHERE match_id=555001").fetchone()[0] == 12
        assert conn.execute("SELECT COUNT(*) FROM match_player_paths WHERE match_id=555001").fetchone()[0] == 1


def test_website_can_queue_and_requeue_shared_submission(app, client, monkeypatch):
    body = {"title": "Night Shift", "week": 61, "sets": [{
        "team_a": "Abrahams", "team_b": "Leviathan",
        "matches": [{"match_id": 555001, "winner": "Abrahams"}],
    }]}
    assert client.post("/admin/match/requeue", json=body).status_code == 401
    monkeypatch.setattr(auth, "is_logged_in", lambda: True)
    monkeypatch.setattr(auth, "has_submit_perms", lambda: True)
    response = client.post("/admin/match/requeue", json=body)
    assert response.status_code == 202
    assert response.get_json()["match_ids"] == [555001]
    assert client.get("/admin/match/requeue/555001").get_json()["status"] == "queued"
    monkeypatch.setattr(admin, "fetch_match_metadata", mock.Mock(side_effect=SkipMatchSilent()))
    assert match_submit.process_next(app)
    assert status(client)["status"] == "retrying"
    assert client.post("/admin/match/requeue", json=body).status_code == 202
    assert status(client)["status"] == "queued"


def test_api_cannot_replace_failed_website_submission(app, client, monkeypatch):
    body = {"title": "Website Event", "week": 61, "sets": [{
        "team_a": "Abrahams", "team_b": "Leviathan",
        "matches": [{"match_id": 555001, "winner": "Abrahams"}],
    }]}
    monkeypatch.setattr(auth, "is_logged_in", lambda: True)
    monkeypatch.setattr(auth, "has_submit_perms", lambda: True)
    assert client.post("/admin/match/requeue", json=body).status_code == 202
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        conn.execute("UPDATE api_match_submissions SET status='failed'")
    assert post(client, payload()).status_code == 409
    assert client.post("/api/match-submissions/555001/requeue", headers=HEADERS).status_code == 202


def test_existing_bracket_without_database_match_remains_authoritative(app, client, monkeypatch):
    with app.app_context():
        data = {"events": []}
        brackets.place_game(
            data, title="Existing", week=22, region="NA", set_title="Final",
            team_a="First", team_b="Second", vod="",
            game={**brackets.make_game(555001, "team_b"),
                  "bans": [{"order": 1, "team": "team_a", "hero_id": 11}]},
        )
        brackets._save(data)
    path = Path(app.config["DB_PATH"]).parent / "brackets.json"
    original = path.read_bytes()
    monkeypatch.setattr(admin, "fetch_match_metadata", lambda mid: metadata(mid))
    post(client, payload())
    assert match_submit.process_next(app)
    assert status(client)["status"] == "done"
    assert path.read_bytes() == original
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        assert conn.execute(
            "SELECT event_title, event_week, event_team_a, event_team_b, event_team_a_ingame_side "
            "FROM matches WHERE match_id=555001"
        ).fetchone() == ("Existing", 22, "First", "Second", 1)
        assert conn.execute("SELECT ban_order, team, team_name, hero_id FROM match_bans WHERE match_id=555001").fetchone() == (1, "team_a", "First", 11)
        conn.execute("UPDATE match_bans SET hero_id=12 WHERE match_id=555001")
    assert client.post("/api/match-submissions/555001/requeue", headers=HEADERS).status_code == 202
    assert match_submit.process_next(app)
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        assert conn.execute("SELECT hero_id FROM match_bans WHERE match_id=555001").fetchone()[0] == 12


def test_failed_submission_can_be_corrected(app, client, monkeypatch):
    monkeypatch.setattr(admin, "fetch_match_metadata", lambda mid: metadata(mid))
    post(client, payload(555002, 1))
    assert match_submit.process_next(app)
    post(client, payload(555001, 1))
    assert match_submit.process_next(app)
    assert status(client)["status"] == "failed"
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        assert conn.execute("SELECT 1 FROM matches WHERE match_id=555001").fetchone() is None
    assert post(client, payload(555001, 2)).status_code == 200
    assert match_submit.process_next(app)
    assert status(client)["status"] == "done"


def test_existing_database_metadata_is_used_when_bracket_is_missing(app, client, monkeypatch):
    monkeypatch.setattr(admin, "fetch_match_metadata", lambda mid: metadata(mid))
    original = {
        "title": "Original Event", "week": 40, "bracket_saved": True,
        "sets": [{"team_a": "Original A", "team_b": "Original B", "region": "NA",
                  "matches": [{"match_id": 555001, "winner": "team_b", "game": "Game 1"}]}],
    }
    assert admin._run_bulk_submit_job("existing-no-bracket", original, app)["status"] == "done"
    assert post(client, payload()).status_code == 202
    assert match_submit.process_next(app)
    assert status(client)["status"] == "done"
    with app.app_context():
        event = brackets._load()["events"][0]
    assert (event["title"], event["week"], event["region"]) == ("Original Event", 40, "NA")
    series = event["series"][0]
    assert (series["team_a"], series["team_b"], series["games"][0]["winner"]) == ("Original A", "Original B", "team_b")


def test_stale_claim_is_recovered_and_active_claim_blocks_other_workers(app, client):
    post(client, payload())
    claim = match_submit._claim(app)
    assert claim is not None
    assert match_submit._claim(app) is None
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        conn.execute("UPDATE api_match_submissions SET lease_until=0")
    next_claim = match_submit._claim(app)
    assert next_claim[0] == claim[0]
    assert next_claim[3] != claim[3]


def test_worker_resumes_existing_queue_without_api_key(app, client, monkeypatch):
    post(client, payload())
    app.config["DLNS_SUBMIT_KEY"] = ""
    monkeypatch.setattr(admin, "fetch_match_metadata", lambda mid: metadata(mid))
    finished = threading.Event()
    run_one = match_submit.process_next

    def run_then_stop(worker_app):
        try:
            return run_one(worker_app)
        finally:
            worker_app.extensions["match_submit_worker"]["stop"].set()
            finished.set()

    monkeypatch.setattr(match_submit, "process_next", run_then_stop)
    START_WORKER(app)
    assert finished.wait(10)
    app.extensions["match_submit_worker"]["thread"].join(timeout=10)
    with sqlite3.connect(app.config["DB_PATH"]) as conn:
        assert conn.execute("SELECT status FROM api_match_submissions WHERE external_id=555001").fetchone()[0] == "done"
