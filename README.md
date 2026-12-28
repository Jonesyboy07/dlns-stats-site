# DLNS Stats Site

DLNS Stats is a Flask and React application for exploring Deadlock Night Shift matches, players, teams, heroes, and event statistics. Match data is stored in SQLite, with a batch ingester for importing and enriching match records.

## Features

- Server-rendered pages and multi-entry React pages for match, player, hero, team, and stats workflows.
- JSON endpoints for matches, users, heroes, teams, and statistics.
- Discord authentication and administrative tools.
- Replay lookup, persistent replay URL caching, and a periodically refreshed replay index.
- An [OBS overlay studio](docs/OVERLAYS.md) for team matchups, player spotlights, and manually controlled series scores.
- OpenAPI documentation at `/api/docs` and `/api/openapi.json`.

## Requirements

- Python and pip.
- Node.js and npm to develop or build the React frontend.
- A SQLite database. The application creates/upgrades its schema on startup; match data is populated by the ingester.

## Run locally

```bash
python -m venv .venv
source .venv/bin/activate        # Windows PowerShell: .venv\Scripts\Activate.ps1
python -m pip install -r backend/requirements.txt
cp .env.example .env             # Windows: copy .env.example .env
```

The [`.env.example`](.env.example) file documents the available settings. Edit your local `.env` as needed; a Steam API key is needed for match ingestion, not for simply starting the site. See [configuration and operations](docs/CONFIGURATION.md) before enabling external integrations or deploying.

That command installs backend dependencies from [`backend/requirements.txt`](backend/requirements.txt). Start the Flask app with [`run.py`](run.py):

```bash
python run.py
```

Open <http://127.0.0.1:5050>. For the Flask debug server, use `python run_debug.py` instead; its entry point is [`run_debug.py`](run_debug.py).

### Frontend development

In a second terminal, install the dependencies declared in [`frontend/package.json`](frontend/package.json) and start Vite:

```bash
cd frontend
npm install
npm run dev
```

Vite serves the frontend on port 5173 and proxies backend requests to the Flask server on port 5050. Its entries and build settings are in [`frontend/vite.config.js`](frontend/vite.config.js). To produce deployable React bundles instead, run `npm run build`; Vite writes them to [`public/react-app/`](public/react-app/).

### Local text editor

The desktop editor lets you search site text, select wording in an isolated preview, and use the **Verification queue** to highlight migrated text in green and advance with **Verify and next**. English catalog files are grouped under [`localisation/en/`](localisation/en/). After installing the backend and frontend dependencies above, install the editor once:

```bash
cd tools/text-editor
npm install
npm start
```

On Windows, subsequent launches can use [`scripts/start_text_editor.bat`](scripts/start_text_editor.bat). See [the text editor guide](docs/AGENTS.md#site-text) for editing, preview isolation and current limitations.

## Data ingestion

Match ingestion is separate from running the website. The ingester in [`backend/main.py`](backend/main.py) reads [`data/matches.json`](data/matches.json) and records checked IDs in [`data/matches_status.json`](data/matches_status.json). Given a match feed in the supported JSON format:

```bash
python backend/main.py -matchfile data/matches.json
```

It skips checked IDs by default. To reprocess every match in the feed:

```bash
python backend/main.py -matchfile data/matches.json -recheckall true
```

For the full option reference, input format, and repository scripts, see [data ingestion](docs/INGESTION.md).

Replay demos can also be parsed for per-second souls, K/D/A, assists, damage and timed events. That needs the optional parser from [`backend/requirements-demo.txt`](backend/requirements-demo.txt):

```bash
python backend/main.py -demoparse true
```

See [demo parsing](docs/INGESTION.md#demo-parsing).

## Project map

| Area | Contents |
| --- | --- |
| [`backend/`](backend/) | Flask application, API blueprints, and data ingester |
| [`data/`](data/) | Tracked source data and runtime database/cache files |
| [`docs/`](docs/) | Project, API, schema, setup, and operations documentation |
| [`frontend/`](frontend/) | React source, Vite configuration, and frontend tests |
| [`public/`](public/) | Public assets and generated React bundles |
| [`scripts/`](scripts/) | Build, server-start, data-update, and replay-index scripts |
| [`static/`](static/) | Legacy/static site assets |
| [`templates/`](templates/) | Flask/Jinja templates |
| [`extras/`](extras/) | Supplementary utilities |
| [`run.py`](run.py), [`run_debug.py`](run_debug.py), [`wsgi.py`](wsgi.py) | Local, debug, and WSGI entry points |

The application factory is [`backend/app/main_web.py`](backend/app/main_web.py); registered blueprints are listed in [`backend/app/blueprints/registry.json`](backend/app/blueprints/registry.json). See the [project structure](docs/PROJECT_STRUCTURE.md) and [development guide](docs/AGENTS.md) for more detail.

## Routes and API

The primary JSON API is under `/db`. Site pages include `/`, `/search`, `/matches/<match_id>`, `/users/<account_id>`, `/week` (Night Shift, which opens the latest week), `/week/<n>`, `/stats/`, `/help`, and `/community`. Other blueprint routes support authentication, admin functions, interviews, and the DLNS exporter.

- Interactive API reference: <http://localhost:5050/api/docs>
- OpenAPI JSON: <http://localhost:5050/api/openapi.json> or [`docs/openapi_spec.json`](docs/openapi_spec.json)
- Endpoint notes: [`docs/db_api_schema.md`](docs/db_api_schema.md)
- Database tables: [`docs/db_schema.md`](docs/db_schema.md)
- API specification source and sync command: [`backend/app/openapi_spec.py`](backend/app/openapi_spec.py), [`scripts/sync_openapi.py`](scripts/sync_openapi.py)

## Tests

Backend tests live in [`backend/tests/`](backend/tests/). Run them from the repository root:

```bash
python -m unittest discover -s backend/tests
```

Frontend tests live alongside the source in [`frontend/src/`](frontend/src/). Run them from `frontend/`:

```bash
npm test
```

## Documentation

Start with the [documentation index](docs/README.md). It links to local setup and configuration, data ingestion, development conventions, API details, and the database schema.

## License

MIT. See [LICENSE](LICENSE).

Demo parsing uses [boon](https://github.com/pnxenopoulos/boon) by Peter Xenopoulos (MIT).
