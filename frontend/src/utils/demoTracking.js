import { siteText as __dlnsSiteText } from "./siteText.js";
/**
 * Demo tracking on the submitted-data page: what a saved game's demo state means, and
 * the "Waiting for demos" list built from /admin/brackets/api/demos.
 *
 * A game's demo comes from match_demo_parse (`demo`: {status, source, error}, or null
 * when no attempt was made) plus `on_share`: the share index lists its replay now, so
 * Parse now can fetch it.
 */

const SOURCE_LABEL = { cdn: 'from the replay share', valve: 'from Valve' };

/**
 * The Demo cell for one game: {label, tone, detail, canParse}, or null when the game
 * can have no demo (forfeit, N/A, not in stats yet).
 *
 * tone: 'ok' parsed, 'arrived' replay on the share (newly uploaded, or there all along
 * but never tried) and parseable now, 'warn' not found, 'error' failed, 'muted' never
 * checked.
 */
export function demoCell(game) {
  if (!game || game.forfeit || game.unavailable || !game.ingested) return null;
  const demo = game.demo || null;
  if (demo?.status === 'ok') {
    return { label: __dlnsSiteText("frontend_utils.demoTracking_Parsed"), tone: 'ok', detail: SOURCE_LABEL[demo.source] || '', canParse: false };
  }
  if (demo?.status === 'failed') {
    return {
      label: __dlnsSiteText("frontend_utils.demoTracking_Failed"),
      tone: 'error',
      detail: demo.error || '',
      // A failure is often a bad copy; one on the share now is worth another try.
      canParse: Boolean(game.on_share),
    };
  }
  if (game.on_share) {
    return { label: __dlnsSiteText("frontend_utils.demoTracking_Replay_on_share"), tone: 'arrived', detail: 'On the replay share now', canParse: true };
  }
  if (demo?.status === 'no_demo') {
    return { label: __dlnsSiteText("frontend_utils.demoTracking_No_demo_yet"), tone: 'warn', detail: 'Not on the replay share', canParse: false };
  }
  return { label: __dlnsSiteText("frontend_utils.demoTracking_Not_checked"), tone: 'muted', detail: 'No parse attempted yet', canParse: false };
}

/** "Night Shift · Week 66 · EU" for a waiting game or an event. */
export function eventLabel(item) {
  if (!item) return '';
  return [item.event_title ?? item.title, item.week != null ? `Week ${item.week}` : '', item.region]
    .filter(Boolean)
    .join(' · ');
}

/** How long ago the share index was built: "just now", "12 min ago", "3 h ago", "2 days ago". */
export function indexAge(builtAtS, nowMs = Date.now()) {
  if (!builtAtS) return 'never';
  const minutes = Math.max(0, Math.floor((nowMs / 1000 - Number(builtAtS)) / 60));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** The waiting list split into replays that arrived (parse them) and the rest. */
export function splitWaiting(waiting) {
  const arrived = [];
  const rest = [];
  for (const game of waiting || []) (game.on_share ? arrived : rest).push(game);
  return { arrived, rest };
}

/** The summary line above the list. */
export function overviewSummary(overview) {
  if (!overview) return '';
  const waiting = overview.waiting?.length || 0;
  const parts = [`${overview.parsed || 0} parsed`, `${waiting} without a demo`];
  if (overview.arrived) parts.push(`${overview.arrived} with a replay on the share now`);
  return parts.join(' · ');
}

/** Parse now covers at most this many games per click (the server's MAX_PARSE_NOW). */
export const MAX_PARSE_NOW = 50;

/** The match IDs a "Parse all arrived" click sends: the first MAX_PARSE_NOW arrivals. */
export function parseAllIds(waiting) {
  return splitWaiting(waiting).arrived.slice(0, MAX_PARSE_NOW).map((g) => g.match_id);
}
