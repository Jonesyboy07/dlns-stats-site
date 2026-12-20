import { siteText as __dlnsSiteText } from "./siteText.js";
/**
 * Soul-income source ids from deadlock-api's `gold_sources` array, user-confirmed
 * against the in-game breakdown. `player_gold_sources.source` stores the id, so
 * the labels live here and the match tooltip and the player profile import the
 * same map — they can never disagree about what a source id means.
 */
export const SOUL_SOURCES = [
  { id: 1, label: __dlnsSiteText("frontend_utils.soulSources_Enemy_Kills") },
  { id: 2, label: __dlnsSiteText("frontend_utils.soulSources_Troopers") },
  { id: 3, label: __dlnsSiteText("frontend_utils.soulSources_Neutral_Enemies") },
  { id: 4, label: __dlnsSiteText("frontend_utils.soulSources_Objectives") },
  { id: 5, label: __dlnsSiteText("frontend_utils.soulSources_Urn") },
  { id: 6, label: __dlnsSiteText("frontend_utils.soulSources_Kill_Assists") },
  { id: 7, label: __dlnsSiteText("frontend_utils.soulSources_Denies") },
  { id: 8, label: __dlnsSiteText("frontend_utils.soulSources_Team_Catch_Up") },
  { id: 9, label: __dlnsSiteText("frontend_utils.soulSources_Ability_Assassinate") },
  { id: 10, label: __dlnsSiteText("frontend_utils.soulSources_Trophy_Collector") },
  { id: 11, label: __dlnsSiteText("frontend_utils.soulSources_Cultist_Sacrifice") },
  { id: 12, label: __dlnsSiteText("frontend_utils.soulSources_Breakable_Pickups") },
  { id: 13, label: __dlnsSiteText("frontend_utils.soulSources_Golden_Goose_Egg") },
];

/** id -> label, for sparse payloads (a match only reports the sources it used). */
export const SOUL_SOURCE_LABELS = Object.fromEntries(
  SOUL_SOURCES.map(({ id, label }) => [id, label]),
);

/** Label for a source id that may be newer than this map. */
export const soulSourceLabel = (source) => SOUL_SOURCE_LABELS[source] ?? `Source ${source}`;
