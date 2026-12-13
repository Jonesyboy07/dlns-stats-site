# Match submission API

This guide is for services that send match results to DLNS Stats after a game.
The API accepts **one match per request**; submitting multiple matches means
sending multiple requests.

> The match IDs and winners below are illustrative. Replace them with actual
> results before sending. The event and team names demonstrate existing formatting.

## Authentication

Send the integration key in the `X-API-Key` header over HTTPS. The website
operator sets `DLNS_SUBMIT_KEY` on the server and provides the key separately.
It is not the Steam API key. Keep it in the integration's secret store or
environment, not in source code, a URL, a browser client, or logs.

Base URL: `https://dlns-stats.co.uk`

## Submit one match

```http
POST /api/match-submissions HTTP/1.1
Host: dlns-stats.co.uk
X-API-Key: <DLNS_SUBMIT_KEY>
Content-Type: application/json
```

```json
{
  "match_id": 12345678,
  "title": "Night Shift",
  "week": 1,
  "team_a": "Hydra Nation",
  "team_b": "PKP",
  "winner": "team_a",
  "game_number": 1,
  "region": "NA",
  "set_title": "Finals"
}
```

| Field | Required | Description |
| --- | --- | --- |
| `match_id` | Yes | Positive integer identifying the match. |
| `title` | Yes | Event title, such as `Night Shift`. |
| `week` | Yes | Positive integer event week. |
| `team_a`, `team_b` | Yes | Distinct team names; keep their spelling and order consistent for the series. |
| `winner` | Yes | `team_a` or `team_b`, referring to the named team, not its in-game side. |
| `game_number` | Yes | Positive integer position within the series, starting at 1. |
| `region` | No | Event region, such as `NA` or `EU`. |
| `set_title` | No | Round or set title, such as `Finals`. |
| `vod_link` | No | Series VOD URL. |

Use the same event title, week, region, and teams for each game in a series.
Game numbers preserve the intended order even if submissions arrive out of order.
The API rejects unknown fields; numeric fields must be JSON numbers, not strings.

## Submit multiple matches

The following Python example requires the `requests` package and reads the key
from the integration environment. It sends a separate POST for each game and
reports failures individually. There is no bulk endpoint and the list itself
must not be posted as one JSON body.

```python
import os
import sys

import requests

url = "https://dlns-stats.co.uk/api/match-submissions"
headers = {"X-API-Key": os.environ["DLNS_SUBMIT_KEY"]}

matches = [
    {
        "match_id": 12345678,
        "title": "Night Shift",
        "week": 1,
        "team_a": "Hydra Nation",
        "team_b": "PKP",
        "winner": "team_a",
        "game_number": 1,
        "region": "NA",
        "set_title": "Finals",
    },
    {
        "match_id": 12345679,
        "title": "Night Shift",
        "week": 1,
        "team_a": "Hydra Nation",
        "team_b": "PKP",
        "winner": "team_b",
        "game_number": 2,
        "region": "NA",
        "set_title": "Finals",
    },
]

failed = False
for match in matches:
    try:
        response = requests.post(url, headers=headers, json=match, timeout=15)
        print(match["match_id"], response.status_code, response.text)
        response.raise_for_status()
    except requests.RequestException as error:
        print(f"Submission {match['match_id']} failed: {error}", file=sys.stderr)
        failed = True

if failed:
    sys.exit(1)
```

If a request times out, its acceptance is unknown. Check its status or resend
the **same** payload rather than creating a different match ID.

## Responses and status

A new submission returns HTTP **202 Accepted**. This means queued, not
necessarily ingested. A repeated identical submission returns **200** with its
current state. Example response (timestamps are illustrative Unix seconds):

```json
{
  "ok": true,
  "match_id": 12345678,
  "status": "queued",
  "attempts": 0,
  "message": "Queued",
  "next_attempt": 1800000000.0,
  "updated_at": 1800000000.0
}
```

Use the same key to check progress:

```http
GET /api/match-submissions/12345678 HTTP/1.1
Host: dlns-stats.co.uk
X-API-Key: <DLNS_SUBMIT_KEY>
```

| Status | Meaning |
| --- | --- |
| `queued` | Waiting to be processed. |
| `processing` | An attempt is in progress. |
| `retrying` | The match was unavailable or its fetch failed temporarily; another attempt is scheduled. |
| `done` | Ingestion finished. Check `message` for any timeline or demo warnings. |
| `failed` | Needs attention; inspect `message`. |

`next_attempt` is a Unix timestamp for `queued` or `retrying`, and `null`
otherwise. Temporary fetch failures are retried automatically, beginning after
one minute and backing off to 30 minutes.

To request another attempt explicitly:

```http
POST /api/match-submissions/12345678/requeue HTTP/1.1
Host: dlns-stats.co.uk
X-API-Key: <DLNS_SUBMIT_KEY>
```

Requeue returns **202**, or **409** if the match is currently processing.
Website submitters can also queue and requeue games through MatchAdmin.

| HTTP status | Meaning |
| --- | --- |
| 400 | Invalid or missing fields. |
| 401 | Missing or invalid API key. |
| 404 | No submission exists for that ID. |
| 409 | The ID already has different submission details, or a requeue is already processing. |
| 503 | The server has not configured the submission key. |

The API preserves existing website-authored match and bracket data while filling
missing match data. An API-origin submission in `failed` state can be posted
again with corrected details. The API cannot replace a website-origin request.
For queue operations and deployment details, see [Data ingestion](INGESTION.md).
The machine-readable contract is in [OpenAPI](openapi_spec.json).
