"""Prepare and serve a disposable, offline copy of the site for the text editor."""

import hmac
import json
import os
import re
from contextlib import closing
from html.parser import HTMLParser
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


DATA_FILES = (
    "brackets.json",
    "community.json",
    "guesstherank.json",
    "help_config.json",
    "hero_meta.json",
    "hero_names.json",
    "matches.json",
    "site_banner.json",
    "team_identities.json",
    "update.md",
)

PUBLIC_SITE = "https://dlns-stats.co.uk/"
MAX_SITE_HTML = 3 * 1024 * 1024


class _InlineScripts(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = []
        self.current = None

    def handle_starttag(self, tag, attrs):
        if tag == "script" and not any(name == "src" for name, _ in attrs):
            self.current = []

    def handle_data(self, data):
        if self.current is not None:
            self.current.append(data)

    def handle_endtag(self, tag):
        if tag == "script" and self.current is not None:
            self.scripts.append("".join(self.current))
            self.current = None


def parse_public_assets(html):
    parser = _InlineScripts()
    parser.feed(html)
    for script in parser.scripts:
        match = re.search(r"\bwindow\.DLNS_SITE_ASSETS\s*=\s*", script)
        if not match:
            continue
        assets, _ = json.JSONDecoder().raw_decode(script[match.end():])
        if not isinstance(assets, dict):
            raise ValueError("The live site asset map is not an object.")
        filtered = {}
        for name, url in assets.items():
            if not isinstance(name, str) or not isinstance(url, str):
                continue
            category = next((part for part in ("images/", "fonts/") if name.startswith(part)), None)
            parsed = urlsplit(url)
            if (category and parsed.scheme == "https" and
                    parsed.netloc == "cdn.dlns-stats.co.uk" and
                    parsed.path.startswith(f"/__site_assets/{category}")):
                filtered[name] = url
        if not filtered:
            raise ValueError("The live site contained no usable image or font CDN links.")
        return filtered
    raise ValueError("The live site did not contain an asset map.")


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise URLError("The public site redirected; its asset map was not fetched.")


def fetch_public_assets():
    request = Request(PUBLIC_SITE, headers={
        "Accept": "text/html",
        "User-Agent": "DLNS-Text-Editor/1.0",
    })
    with build_opener(_NoRedirect).open(request, timeout=10) as response:
        content = response.read(MAX_SITE_HTML + 1)
    if len(content) > MAX_SITE_HTML:
        raise ValueError("The live site's HTML exceeded the preview size limit.")
    return parse_public_assets(content.decode("utf-8"))


def _ignore_files(directory, names):
    base = Path(directory)
    return {
        name for name in names
        if name in {"__pycache__", "node_modules", "react-app", ".env", ".git", "tests"}
        or name.startswith(".env.")
        or (base / name).is_symlink()
        or getattr(base / name, "is_junction", lambda: False)()
    }


def prepare_snapshot(root, snapshot):
    root = Path(root).resolve()
    snapshot = Path(snapshot).resolve()
    if snapshot == root or root in snapshot.parents or any(snapshot.iterdir()):
        raise ValueError("The preview directory must be empty and outside the repository.")
    for name in ("backend", "templates", "public", "static", "localisation", "frontend"):
        shutil.copytree(root / name, snapshot / name, ignore=_ignore_files)
    data = snapshot / "data"
    data.mkdir()
    for name in DATA_FILES:
        source = root / "data" / name
        if source.is_file() and not source.is_symlink():
            shutil.copy2(source, data / name)
    interviews = root / "data" / "interviews"
    if interviews.is_dir() and not interviews.is_symlink():
        shutil.copytree(interviews, data / "interviews", ignore=_ignore_files)

    original = root / "data" / "dlns.sqlite3"
    if not original.is_file():
        raise FileNotFoundError(f"Local database not found: {original}")
    with closing(sqlite3.connect(original.as_uri() + "?mode=ro", uri=True)) as source:
        with closing(sqlite3.connect(data / "dlns.sqlite3")) as destination:
            source.backup(destination)


def build_frontend(root, snapshot):
    node = shutil.which("node")
    vite = root / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
    if not node or not vite.is_file():
        raise RuntimeError("Node.js and frontend dependencies are required. Run npm install in frontend first.")
    subprocess.run(
        [node, "-e",
         "require('node:fs').symlinkSync(process.argv[1], process.argv[2], "
         "process.platform === 'win32' ? 'junction' : 'dir')",
         str(root / "frontend" / "node_modules"), str(snapshot / "frontend" / "node_modules")],
        check=True,
        capture_output=True,
        text=True,
    )
    result = subprocess.run(
        [node, str(vite), "build", "--configLoader", "runner",
         "--outDir", str(snapshot / "public" / "react-app")],
        cwd=snapshot / "frontend",
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode:
        raise RuntimeError(f"Frontend build failed:\n{result.stdout}\n{result.stderr}")


def block_outgoing_network():
    def blocked(*_args, **_kwargs):
        raise OSError("Outgoing connections are disabled in the text editor preview")

    original_getaddrinfo = socket.getaddrinfo

    def local_address_only(host, *args, **kwargs):
        if host not in ("127.0.0.1", "::1", "localhost"):
            raise OSError("DNS lookups are disabled in the text editor preview")
        return original_getaddrinfo(host, *args, **kwargs)

    socket.socket.connect = blocked
    socket.socket.connect_ex = blocked
    socket.socket.sendto = blocked
    socket.create_connection = blocked
    socket.getaddrinfo = local_address_only


def protect_app(app, token):
    from flask import abort, request

    def preview_guard():
        supplied = request.headers.get("X-DLNS-Preview-Token", "")
        if not hmac.compare_digest(supplied, token):
            abort(403)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            abort(405)
        if (request.path.startswith("/admin") or
                (request.path.startswith("/auth") and request.path != "/auth/api/me")):
            abort(403)

    app.before_request_funcs.setdefault(None, []).insert(0, preview_guard)


def reload_catalog_on_change(app, directory, load_catalog):
    from flask import request

    signature = None

    @app.before_request
    def refresh_catalog():
        nonlocal signature
        if request.path.startswith(("/public/", "/static/")):
            return
        current = tuple(
            (path.name, path.stat().st_mtime_ns, path.stat().st_size)
            for path in sorted(directory.glob("*.json"))
        )
        if current != signature:
            load_catalog.cache_clear()
            app.jinja_env.globals["site_text"] = load_catalog()
            signature = current


def add_template_preview(app, database):
    from flask import render_template, request

    @app.get("/__text-editor/template/match/<int:match_id>")
    def template_match(match_id):
        with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            match = connection.execute("SELECT * FROM matches WHERE match_id = ?", (match_id,)).fetchone()
            players = connection.execute(
                "SELECT p.*, u.persona_name FROM players p LEFT JOIN users u ON u.account_id = p.account_id WHERE p.match_id = ?",
                (match_id,),
            ).fetchall() if match else []
        return render_template("match.html", match=dict(match) if match else None,
                               players=[dict(player) for player in players],
                               team_filter=request.args.get("team"), **{"N/A": "N/A"})


def run(root, snapshot, token):
    prepare_snapshot(root, snapshot)
    build_frontend(root, snapshot)
    warnings = []
    try:
        assets = fetch_public_assets()
    except (OSError, ValueError, UnicodeError) as error:
        assets = {}
        warnings.append(f"Could not load live CDN asset links: {error}")
    os.chdir(snapshot)
    os.environ.update({
        "DB_PATH": str(snapshot / "data" / "dlns.sqlite3"),
        "CACHE_DIR": str(snapshot / "_cache" / "flask_cache"),
        "LOG_DIR": str(snapshot / "logs"),
        "CACHE_WARMUP_ON_STARTUP": "false",
        "CANONICAL_REDIRECTS": "0",
        "SEO_PRERENDER": "1",
    })
    sys.path.insert(0, str(snapshot))
    block_outgoing_network()

    import dotenv
    dotenv.load_dotenv = lambda *args, **kwargs: False
    from backend.app import cdn_site_assets
    cdn_site_assets.site_asset_urls = lambda: assets
    from backend.app.blueprints import match_submit
    match_submit.start_worker = lambda *args, **kwargs: None
    from backend.app.main_web import create_app
    from backend.app.localisation import english_catalog
    from werkzeug.serving import make_server

    app = create_app()
    reload_catalog_on_change(app, snapshot / "localisation" / "en", english_catalog)
    add_template_preview(app, snapshot / "data" / "dlns.sqlite3")
    protect_app(app, token)
    server = make_server("127.0.0.1", 0, app, threaded=True)
    print("DLNS_PREVIEW_READY=" + json.dumps({
        "port": server.server_port,
        "cdnAssetCount": len(assets),
        "warnings": warnings,
    }), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: preview.py REPOSITORY SNAPSHOT")
    preview_token = os.environ.pop("DLNS_PREVIEW_TOKEN", "")
    if not preview_token:
        raise SystemExit("A preview token is required.")
    run(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), preview_token)
