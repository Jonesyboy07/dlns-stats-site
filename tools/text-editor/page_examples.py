"""Find real example IDs for the editor without modifying the database."""

import json
from pathlib import Path
import sqlite3
import sys
def example_routes(database):
    database = Path(database)
    if not database.is_file():
        return {}
    with sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True) as connection:
        def first(sql):
            try:
                return connection.execute(sql).fetchone()
            except sqlite3.OperationalError as error:
                if "no such table" in str(error) or "no such column" in str(error):
                    return None
                raise
        def all_rows(sql):
            try:
                return [row[0] for row in connection.execute(sql).fetchall()]
            except sqlite3.OperationalError as error:
                if "no such table" in str(error) or "no such column" in str(error):
                    return []
                raise

        result = {}
        row = first("SELECT m.match_id FROM matches m JOIN players p ON p.match_id=m.match_id GROUP BY m.match_id HAVING COUNT(*) >= 2 ORDER BY m.start_time DESC, m.match_id DESC LIMIT 1")
        if row:
            result["match"] = row[0]
        bans = all_rows("""SELECT m.match_id FROM match_bans b JOIN matches m ON m.match_id=b.match_id
            WHERE b.hero_id > 0 AND b.team IN ('team_a', 'team_b') GROUP BY m.match_id
            ORDER BY m.start_time DESC, m.match_id DESC LIMIT 20""")
        if bans:
            result["matchBans"] = bans[0]
            result["matchBansPages"] = bans
        vods = all_rows("""SELECT match_id FROM matches WHERE match_vod IS NOT NULL AND TRIM(match_vod) != ''
            ORDER BY start_time DESC, match_id DESC LIMIT 20""")
        if vods:
            result["matchVod"] = vods[0]
            result["matchVodPages"] = vods
        row = first("SELECT account_id FROM players WHERE account_id > 0 GROUP BY account_id ORDER BY COUNT(*) DESC, account_id LIMIT 1")
        if row:
            result["player"] = row[0]
        row = first("SELECT hero_id FROM players WHERE hero_id > 0 GROUP BY hero_id ORDER BY COUNT(*) DESC, hero_id LIMIT 1")
        if row:
            result["hero"] = row[0]
        row = first("SELECT account_id, hero_id FROM players WHERE account_id > 0 AND hero_id > 0 GROUP BY account_id, hero_id ORDER BY COUNT(*) DESC, account_id, hero_id LIMIT 1")
        if row:
            result["playerHero"] = {"player": row[0], "hero": row[1]}
        row = first("SELECT event_week FROM matches WHERE event_week > 0 GROUP BY event_week ORDER BY event_week DESC LIMIT 1")
        if row:
            result["week"] = row[0]
        row = first("SELECT event_team_a FROM matches WHERE event_team_a IS NOT NULL AND TRIM(event_team_a) != '' GROUP BY event_team_a ORDER BY COUNT(*) DESC, event_team_a LIMIT 1")
        if row:
            result["team"] = row[0]
        row = first("""SELECT json_extract(entry.value, '$.item_id') AS item FROM players p,
            json_each(CASE WHEN json_valid(p.raw_items_json) THEN p.raw_items_json ELSE '[]' END) entry
            WHERE json_valid(p.raw_items_json) AND json_extract(entry.value, '$.item_id') > 0
            GROUP BY item ORDER BY COUNT(*) DESC, item LIMIT 1""")
        if row:
            result["item"] = row[0]
        return result


if __name__ == "__main__":
    print(json.dumps(example_routes(sys.argv[1])))
