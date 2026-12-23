# Development guide

This guide summarizes the current repository workflows and conventions for contributors. See the [README](../README.md) for setup and the [project structure](PROJECT_STRUCTURE.md) for the source layout.

## Commands

Run commands from the repository root unless noted.

### Backend

```bash
python -m pip install -r backend/requirements.txt
python run.py                 # Local Flask server at 127.0.0.1:5050
python run_debug.py           # Debug server at 127.0.0.1:5050
python -m unittest discover -s backend/tests
```

For production, [`wsgi.py`](../wsgi.py) exposes the Flask app as `wsgi:app`. [`scripts/start_web.sh`](../scripts/start_web.sh) and [`scripts/start_web.bat`](../scripts/start_web.bat) build the frontend and run Waitress. See [configuration and operations](CONFIGURATION.md).

### Frontend

```bash
cd frontend
npm install
npm run dev          # Vite development server (port 5173)
npm run build        # Bundles to ../public/react-app/
npm run build:watch  # Rebuild on source changes
npm test             # Run Vitest tests
```

The proxy entries are configured in [`frontend/vite.config.js`](../frontend/vite.config.js); they forward backend paths such as `/db`, `/auth`, `/admin`, `/interviews`, `/dlns`, `/public`, and `/static` to port 5050.

### Data ingestion

```bash
python backend/main.py -matchfile data/matches.json
python backend/main.py -matchfile data/matches.json -recheckall true
python backend/main.py -matchfile data/matches.json -metasync true
python backend/main.py -db data/dlns.sqlite3 -laneinfer true
```

See [data ingestion](INGESTION.md) for the supported input shape, all maintenance options, and wrapper scripts.

## Architecture

- **Flask/Jinja:** shared site layout and server-rendered pages use templates in [`templates/`](../templates/).
- **React:** interactive pages use separate entry points in [`frontend/src/entries/`](../frontend/src/entries/); page components live in [`frontend/src/pages/`](../frontend/src/pages/).
- **Routes:** Flask blueprints are listed in [`backend/app/blueprints/registry.json`](../backend/app/blueprints/registry.json) and loaded by [`backend/app/blueprints/loader.py`](../backend/app/blueprints/loader.py).
- **Database:** SQLite is initialized by the application/ingester. The `/db` API uses read-only connections for query endpoints. Schema details are in [db_schema.md](db_schema.md).
- **API:** the primary JSON API lives in the [`backend/app/blueprints/db/`](../backend/app/blueprints/db/) package, split by area (`matches`, `users`, `heroes`, `teams`, `stats`, `nightshift`, `site`) with shared helpers in [`core.py`](../backend/app/blueprints/db/core.py). All modules attach routes to one blueprint mounted at `/db`; [`db_api.py`](../backend/app/blueprints/db_api.py) imports them and re-exports their names. Its OpenAPI reference is available at `/api/docs`.

When adding a React page, follow an existing page's pattern: add the entry under [`frontend/src/entries/`](../frontend/src/entries/), include it in [`frontend/vite.config.js`](../frontend/vite.config.js), and add or update the matching Flask page route/template as appropriate.

## Site text

The [local text editor](../tools/text-editor/) searches candidate wording in React, Jinja templates, browser JavaScript, backend responses, and selected content files. Install its dependencies with `npm install` in `tools/text-editor`, then run `npm start` there or launch [`scripts/start_text_editor.bat`](../scripts/start_text_editor.bat) on Windows. The backend and frontend dependencies and a local `data/dlns.sqlite3` are also required. The editor uses `.venv` or `venv` when present, otherwise `python` on PATH.

1. Use **Select text** and click wording in the preview, or search the inventory. If multiple entries match, choose the intended source.
2. Edit the text and select **Save text**. Supported source strings are moved into a file under [`localisation/en/`](../localisation/en/) according to their source area; existing catalog entries are updated in their original file. Keep placeholders such as `{{value1}}` to display dynamic values. An empty value hides text without deleting a referenced key.
3. Use **Verification queue** to review catalog entries. The editor suggests a page when it can, opens known navigation menus or component tabs, scrolls to the text and highlights it in green; repeated wording can highlight several blocks. Some text requires particular data, filters or a different page, and protected admin pages cannot be previewed. Edit the value to rebuild the temporary preview after a short delay, then use the green **Verify and next** button to save it, mark it verified and open the next entry. Switching entries or leaving the queue discards unaccepted preview edits. Changing a verified value puts it back in the queue. Verification and source locations are stored in [`localisation/verification.json`](../localisation/verification.json).
4. Selected dynamic content, such as the help configuration and updates, remains in its existing `data` content file. The **Needs manual review** filter contains possible wording mixed with code and dynamic expressions; these are not necessarily user-facing strings.

The preview builds a temporary copy of the code and a SQLite backup. It blocks site write requests, admin and sign-in routes, and backend outbound connections. It obtains public image and font asset links from the live site's CDN; JavaScript and CSS are built from the local source so edits appear in the preview. The copy is removed when the editor closes, but this is not an operating-system security sandbox. Editing text saves to the real working tree; the preview itself does not update the original database.

Example routes are chosen from the local SQLite data (for example, a real match, player and hero) and cached in `%APPDATA%/DLNS Text Editor/editor-cache.json` on Windows. The cache also stores the last preview page, selected catalog key, queue state and locations where wording was found. It is separate from the project and is reused on later launches; changing the database invalidates the example IDs. **Open example page** retries the suggested page, and the queue tries other known pages when the selected wording is not found.

Each English JSON filename is a top-level namespace: for example, `navigation.home` comes from `en/navigation.json`. Both Flask and Vite load the files in that directory. The catalog is English-only groundwork, not language selection or a complete migration: untouched strings remain in source, and database-derived names and statistics are not catalog entries. For a normal deployment, restart Flask and rebuild the frontend after changing catalog values.

Static labels and literal display props can be moved into the catalog without moving computed expressions or changing data-driven content. Review candidates before migrating: the inventory also finds code and other strings that are not site wording.

Run editor unit tests with `npm test` in `tools/text-editor`, preview tests with `python -m unittest discover -s tools/text-editor -p test_preview.py`, and the optional desktop smoke test with `npm run test:ui` in the editor directory. The smoke test copies the local database into a temporary fixture.

## Test locations

- Backend: [`backend/tests/`](../backend/tests/) (Python `unittest`).
- Frontend: Vitest tests live under [`frontend/src/`](../frontend/src/) and use the `*.test.js` / `*.test.jsx` naming convention.

## Key files

| File | Purpose |
| --- | --- |
| [`run.py`](../run.py) | Local Flask entry point |
| [`run_debug.py`](../run_debug.py) | Debug Flask entry point |
| [`wsgi.py`](../wsgi.py) | WSGI application object |
| [`backend/app/main_web.py`](../backend/app/main_web.py) | Flask app factory and configuration |
| [`backend/app/blueprints/registry.json`](../backend/app/blueprints/registry.json) | Registered blueprint list |
| [`backend/app/blueprints/db_api.py`](../backend/app/blueprints/db_api.py) | Entry point for the `/db` JSON API (imports the `db/` modules) |
| [`backend/app/blueprints/db/`](../backend/app/blueprints/db/) | `/db` route modules by area; shared helpers in `core.py` |
| [`backend/app/team_identity.py`](../backend/app/team_identity.py) | Team identity: resolves a team name to every spelling it played under, and syncs `data/team_identities.json` |
| [`frontend/vite.config.js`](../frontend/vite.config.js) | Vite entries, build output, dev proxies, and Vitest config |
| [`frontend/src/data/mapAssets.json`](../frontend/src/data/mapAssets.json) | Vendored map geometry (lane ziplines and objective positions); regenerate with `node scripts/fetch_map_assets.mjs` |
| [`docs/openapi_spec.json`](openapi_spec.json) | Tracked OpenAPI specification |
| [`docs/db_schema.md`](db_schema.md) | SQLite schema reference |
| [`docs/db_api_schema.md`](db_api_schema.md) | `/db` endpoint notes |
