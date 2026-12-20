# Text and label reference

This is a navigation aid, not a content source. Text remains in its existing files; use these pointers to find headings, labels, help copy, examples, and messages to review or edit.

## Server-rendered pages

Page copy and many labels are inline in Jinja templates:

- Shared navigation, page shell, search, footer, and common controls: `templates/base.html`
- Home and match list: `templates/home.html`
- Match detail and player-table labels: `templates/match.html`
- Player detail and match filters: `templates/user.html`
- Search and empty states: `templates/search.html`
- Site statistics: `templates/statistics.html`
- Community links: `templates/community.html`
- Help page rendering: `templates/help.html`
- API documentation, endpoint descriptions, and usage examples: `templates/api_docs.html`
- Account/profile, updates, and other page copy: `templates/profile.html`, `templates/updates.html`
- Admin and exporter forms, notes, and labels: `templates/admin/` and `templates/dlns_exporter/`

## React pages and components

Most interactive-page copy is inline in JSX:

- Page titles, descriptions, empty states, filters, and page-specific buttons: `frontend/src/pages/`
- Shared header, navigation, controls, badges, and errors: `frontend/src/components/`
- Navigation item labels: `frontend/src/components/nav/navConfig.js`
- Home-page widgets and series labels: `frontend/src/components/home/`
- Match display and timeline labels: `frontend/src/components/Match*.jsx`, `frontend/src/components/Timeline*.jsx`, and `frontend/src/components/laning/`
- Player profile sections and labels: `frontend/src/components/player/`
- Team and roster labels: `frontend/src/components/team/`
- Statistics filters and section labels: `frontend/src/components/stats/`
- Hero and item detail labels: `frontend/src/components/heroes/` and `frontend/src/components/items/`
- Week, bracket, and leaderboard labels: `frontend/src/components/week/`
- Shared error and notification wording: `frontend/src/components/ErrorMessage.jsx`, `frontend/src/components/ErrorBoundary.jsx`, and `frontend/src/utils/toast.js`

Longer React copy is particularly likely in `frontend/src/pages/Help.jsx`, `frontend/src/pages/Privacy.jsx`, `frontend/src/pages/Community.jsx`, `frontend/src/pages/Updates.jsx`, and `frontend/src/pages/interviews.jsx`.

## Configured and data-backed text

- Help-page defaults and fallback copy: `backend/app/help_config.py`
- Help-page configured content, when present: `data/help_config.json` (runtime-created/configured file; it may not exist in a fresh checkout)
- Community descriptions and link labels: `data/community.json`
- Release/update notes displayed on the site: `data/update.md`
- Hero names and metadata used for display: `data/hero_names.json` and `data/hero_meta.json`
- Team names and identities: `data/team_identities.json`
- Bracket/event labels and match titles: `data/brackets.json` and `data/matches.json`

## Backend-generated wording and metadata

Some user-visible text is returned or assembled by backend code rather than templates:

- Web routes, page metadata, and route-level messages: `backend/app/main_web.py`
- JSON API response messages, validation errors, and admin forms: `backend/app/blueprints/`
- Submission/API response wording: `backend/app/blueprints/match_submit.py` and `backend/app/blueprints/db/`
- Help content loading and normalization: `backend/app/help_config.py`
- Search-engine titles/descriptions and structured metadata: `backend/app/seo.py` and the page routes in `backend/app/main_web.py`
- Machine-readable endpoint summaries and descriptions: `docs/openapi_spec.json` (served at `/api/openapi.json`)

## Other copy and a quick search

- Legacy browser-side messages and controls: `public/js/`
- User-facing documentation and operational instructions: `docs/`, `README.md`, and `data/update.md`
- To search likely text-bearing source files from the repository root:

  ```sh
  rg -n 'aria-label=|placeholder=|title=|>[^<{]+<' templates frontend/src
  rg -n 'flash\\(|jsonify\\(|abort\\(|toast\\(' backend/app
  ```

These searches are starting points; interpolated strings, configured data, and messages assembled at runtime may need to be followed to their source.
