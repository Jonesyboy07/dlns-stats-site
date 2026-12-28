# OBS overlays

Open `/overlays` to preview the studio. **Discord sign-in is required to edit or save**; existing display links still work without signing in. The editor combines multiple elements into one scene: **Team matchup**, **Player spotlight**, **Series score**, **Text**, **Match stats**, **Player stats**, **Is live**, and **Ticker**.

## OBS setup

1. Sign in with Discord. Add elements from the left panel and select a team or player where relevant. Team names can also be entered manually; player stats require selecting a search suggestion.
2. Click or drag up to twenty elements onto the 1920 × 1080 canvas, use arrow keys for fine positioning, or enter exact coordinates. Drag layers to reorder them. Choose layout, theme, accent, opacity, corner radius, font scale and motion; duplicate, hide or lock elements in the layer list.
3. Save the scene and copy its OBS URL. In OBS add a **Browser Source**, paste the URL, and set width **1920** and height **1080**. The scene uses a single source; grid and safe-area guides are editor-only.
4. Keep **Shutdown source when not visible** off if you want it to keep polling when hidden. The checkerboard shown in the studio is not part of the graphic.

Legacy anonymous team and player snapshots remain viewable but new edits require Discord. **Anonymous links expire after 72 hours without use.** Opening the link renews it; an open OBS source checks in hourly to keep it active. Signed-in scenes do not expire and have stable short URLs; auto-save is on after the first save, and OBS checks for changes every three seconds when a visible score is present (otherwise ten seconds). Saving a copy creates a separate URL. Deleting a saved scene invalidates its URL. Anyone with a display URL can view it, but cannot edit it or access the owner’s account.

**Series scores** can be elements in a scene. The scene URL stays the same when scores, teams, or styles change. Legacy anonymous score URLs still display, but editing now requires Discord; signing in and saving an existing browser score draft claims the same URL for your account.

Team and player stats use recorded data, not a live in-game feed. Recent form shows up to the last five decided games, oldest to newest; if none are available the graphic says so. Team history and player history use the same recorded data as their site profiles and may span events. A series score is manually entered and is never inferred from a live match.

**Match stats** can use a match ID or follow the latest recorded match. **Player stats** show recorded averages and a KDA ratio; select a player from search. **Is live** uses the configured Night Shift Twitch channel and distinguishes unavailable status from offline. **Ticker** scrolls custom text or selected match/player metrics. Motion controls support fade/slide entrances and exits, plus scrolling and pulse; use **Preview motion** before saving. Exit transitions play when an element is hidden in OBS.

## Implementation

- Studio: `/overlays`; standalone transparent display: `/o/<token>` or `/o?c=…` (compact fallback). Older `/overlay?config=…` and `/overlay/<token>` links are still supported.
- Anonymous snapshots: `POST /api/overlays/public` stores a configuration without an owner and returns a short token. The configuration is hashed for deduplication; snapshots are read-only and never appear in anyone’s saved list. Creating or looking up a snapshot in the studio does not renew it; only opening the display or its API does. Expired reads return `410`; inactive records are also eligible for opportunistic cleanup after seven days. Legacy anonymous rows use their creation time as their initial last-use time.
- Legacy editable score endpoints: `POST /api/overlays/score` and `PUT /api/overlays/score/<token>` require Discord plus the original `X-Overlay-Session` UUID. The server stores only a hash of the editor session; the public display URL contains only a short token.
- Saved configurations: `GET/POST /api/overlays`; `GET/PUT/DELETE /api/overlays/<token>`. List and writes require Discord; public display reads return only configuration and update time. The database table `overlay_presets` is created lazily on first use in the configured SQLite database.
- Preset ownership uses the existing Discord session. Display links are separate random tokens, not login cookies, and never contain Discord IDs.
