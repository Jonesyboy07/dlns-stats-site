export const MODES = [
  { id: "matchup", title: "Team matchup", description: "Compare two teams before a series.", icon: "vs" },
  { id: "player", title: "Player spotlight", description: "Put a player and their DLNS history on stream.", icon: "01" },
  { id: "score", title: "Series score", description: "Keep a clean, manually controlled score.", icon: "0:0" },
];
export const ELEMENT_MODES = [
  ...MODES, { id: "text", title: "Text", description: "Add a title, note or callout.", icon: "T" },
  { id: "match", title: "Match stats", description: "Show a recorded match and its highlights.", icon: "M" },
  { id: "playerStats", title: "Player stats", description: "Show averages and a player's league record.", icon: "P" },
  { id: "live", title: "Is live", description: "Show whether Night Shift is live on Twitch.", icon: "●" },
  { id: "ticker", title: "Ticker", description: "Scroll text, match stats or player stats.", icon: "→" },
];
export const SCENE_WIDTH = 1920;
export const SCENE_HEIGHT = 1080;
export const MAX_ELEMENTS = 20;
export const MATCH_METRICS = ["duration", "kills", "souls", "damage", "winner", "topPlayer"];
export const PLAYER_METRICS = ["games", "wins", "kda", "kills", "deaths", "assists", "souls", "damage"];
export const ANIMATIONS = ["none", "fade", "slide"];
export const MOTIONS = ["none", "scroll", "pulse"];

export const ACCENTS = { violet: "#b58aff", cyan: "#55dce8", amber: "#ffbd62", green: "#71e6a2" };
export const DEFAULT_CONFIG = {
  mode: "matchup", teamA: "", teamB: "", player: "", playerId: "", scoreA: 0, scoreB: 0,
  label: "", theme: "dark", layout: "wide", accent: "violet", credit: true,
  fields: ["record", "form", "hero"],
  backgroundOpacity: 100, radius: 13, fontScale: 100, shadow: true, showHeader: true, showFooter: true,
  accentColor: "", align: "left", text: "", textSize: 42, textColor: "#ffffff",
  matchId: "", latestMatch: true, tickerSource: "text", metrics: [], showViewers: true, showTitle: true,
};

const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
const choice = (value, choices, fallback) => choices.includes(value) ? value : fallback;
const score = (value) => Number.isInteger(value) ? Math.min(99, Math.max(0, value)) : 0;
const number = (value, min, max, fallback) => Number.isFinite(Number(value)) && value !== "" && value != null ? Math.min(max, Math.max(min, Number(value))) : fallback;
const color = (value, fallback = "") => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const bool = (value, fallback) => typeof value === "boolean" ? value : fallback;

export function newElementId() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `el-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function normalizeElement(value = {}, index = 0) {
  if (!value || typeof value !== "object") value = {};
  const type = choice(value.type, ELEMENT_MODES.map((item) => item.id), "score");
  const config = normalizeConfig({ ...value.config, mode: type });
  return {
    id: text(value.id, 64) || `element-${index + 1}`, type,
    x: Math.round(number(value.x, 0, SCENE_WIDTH, 64)), y: Math.round(number(value.y, 0, SCENE_HEIGHT, Math.min(900, 64 + index * 180))),
    width: Math.round(number(value.width, 180, 1400, type === "text" ? 500 : 660)),
    scale: number(value.scale, 25, 200, 100), opacity: number(value.opacity, 0, 100, 100),
    visible: bool(value.visible, true), locked: bool(value.locked, false), config,
    animation: {
      enter: choice(value.animation?.enter, ANIMATIONS, "none"), exit: choice(value.animation?.exit, ANIMATIONS, "none"),
      motion: choice(value.animation?.motion, MOTIONS, type === "ticker" ? "scroll" : "none"),
      duration: number(value.animation?.duration, 0.2, 8, 0.6), delay: number(value.animation?.delay, 0, 10, 0),
      speed: number(value.animation?.speed, 4, 60, 18),
    },
  };
}

export function sceneConfig(elements = []) {
  return { mode: "scene", elements, background: "#000000", backgroundOpacity: 0 };
}

export function defaultScene() {
  return sceneConfig([normalizeElement({ id: newElementId(), type: "score", x: 64, y: 64 })]);
}

export function asScene(config) {
  if (config?.mode === "scene") return normalizeConfig(config);
  return sceneConfig([normalizeElement({ id: newElementId(), type: config?.mode || "score", x: 64, y: 64, config })]);
}

export function moveElement(scene, id, x, y, snap = 1) {
  const step = snap > 1 ? snap : 1;
  return { ...scene, elements: scene.elements.map((element) => element.id === id ? { ...element, x: Math.round(number(x, 0, SCENE_WIDTH, element.x) / step) * step, y: Math.round(number(y, 0, SCENE_HEIGHT, element.y) / step) * step } : element) };
}

export function reorderElement(scene, id, offset) {
  const index = scene.elements.findIndex((element) => element.id === id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= scene.elements.length) return scene;
  const elements = [...scene.elements];
  [elements[index], elements[target]] = [elements[target], elements[index]];
  return { ...scene, elements };
}

export function reorderTo(scene, id, target) {
  const index = scene.elements.findIndex((element) => element.id === id);
  if (index < 0 || target < 0 || target >= scene.elements.length || index === target) return scene;
  const elements = [...scene.elements];
  const [item] = elements.splice(index, 1);
  elements.splice(target, 0, item);
  return { ...scene, elements };
}

export function pollInterval(config) {
  return config?.mode === "score" || (config?.mode === "scene" && config.elements.some((element) => element.visible && element.type === "score")) ? 3000 : 10000;
}

export function normalizeConfig(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) value = {};
  if (value.mode === "scene") {
    const items = Array.isArray(value.elements) ? value.elements.slice(0, MAX_ELEMENTS) : [];
    const seen = new Set();
    return {
      mode: "scene", background: color(value.background, "#000000"), backgroundOpacity: number(value.backgroundOpacity, 0, 100, 0),
      elements: items.map((element, index) => {
        const next = normalizeElement(element, index);
        if (seen.has(next.id)) next.id = `${next.id}-${index}`;
        seen.add(next.id);
        return next;
      }),
    };
  }
  const fields = Array.isArray(value.fields) ? value.fields.filter((key) => DEFAULT_CONFIG.fields.includes(key)) : DEFAULT_CONFIG.fields;
  const playerId = typeof value.playerId === "number" ? String(value.playerId) : text(value.playerId, 24);
  const matchId = typeof value.matchId === "number" ? String(value.matchId) : text(value.matchId, 24);
  const metrics = value.mode === "match" || (value.mode === "ticker" && value.tickerSource === "match") ? MATCH_METRICS : PLAYER_METRICS;
  const selectedMetrics = Array.isArray(value.metrics) ? value.metrics.filter((key) => metrics.includes(key)) : value.mode === "match" || (value.mode === "ticker" && value.tickerSource === "match") ? ["duration", "kills", "souls"] : value.mode === "playerStats" || (value.mode === "ticker" && value.tickerSource === "player") ? ["games", "kda", "souls"] : [];
  return {
    mode: choice(value.mode, ELEMENT_MODES.map((item) => item.id), DEFAULT_CONFIG.mode),
    teamA: text(value.teamA, 80), teamB: text(value.teamB, 80), player: text(value.player, 80),
    playerId: /^\d+$/.test(playerId) ? playerId : "", scoreA: score(value.scoreA), scoreB: score(value.scoreB),
    label: text(value.label, 60), theme: choice(value.theme, ["dark", "light"], "dark"),
    layout: choice(value.layout, ["wide", "compact"], "wide"),
    accent: choice(value.accent, Object.keys(ACCENTS), "violet"), credit: value.credit !== false, fields,
    backgroundOpacity: number(value.backgroundOpacity, 0, 100, value.mode === "text" ? 0 : 100), radius: number(value.radius, 0, 40, 13),
    fontScale: number(value.fontScale, 60, 160, 100), shadow: bool(value.shadow, true),
    showHeader: bool(value.showHeader, true), showFooter: bool(value.showFooter, true),
    accentColor: color(value.accentColor), align: choice(value.align, ["left", "center", "right"], "left"),
    text: text(value.text, 200), textSize: number(value.textSize, 12, 120, value.mode === "ticker" ? 28 : 42), textColor: color(value.textColor, "#ffffff"),
    matchId: /^\d+$/.test(matchId) ? matchId : "", latestMatch: bool(value.latestMatch, true),
    tickerSource: choice(value.tickerSource, ["text", "match", "player"], "text"), metrics: selectedMetrics,
    showViewers: bool(value.showViewers, true), showTitle: bool(value.showTitle, true),
  };
}

export function encodeConfig(config) {
  return new URLSearchParams({ config: JSON.stringify(normalizeConfig(config)) }).toString();
}

const COMPACT = { teamA: "a", teamB: "b", player: "p", playerId: "i", scoreA: "x", scoreB: "y", label: "n" };
const MODES_SHORT = { matchup: "m", player: "p", score: "s", text: "t", match: "ma", playerStats: "ps", live: "li", ticker: "ti" };
const THEMES_SHORT = { dark: "d", light: "l" };
const LAYOUTS_SHORT = { wide: "w", compact: "c" };
const ACCENTS_SHORT = { violet: "v", cyan: "c", amber: "a", green: "g" };
const fieldMask = (fields) => fields.reduce((mask, field) => mask | (1 << DEFAULT_CONFIG.fields.indexOf(field)), 0);

export function compactConfig(config) {
  const value = normalizeConfig(config);
  if (value.mode === "scene") return { m: "scene", e: value.elements, bg: value.background, bo: value.backgroundOpacity };
  const compact = {};
  for (const [key, short] of Object.entries(COMPACT)) if (value[key] !== DEFAULT_CONFIG[key]) compact[short] = value[key];
  if (value.mode !== DEFAULT_CONFIG.mode) compact.m = MODES_SHORT[value.mode];
  if (value.theme !== DEFAULT_CONFIG.theme) compact.t = THEMES_SHORT[value.theme];
  if (value.layout !== DEFAULT_CONFIG.layout) compact.l = LAYOUTS_SHORT[value.layout];
  if (value.accent !== DEFAULT_CONFIG.accent) compact.c = ACCENTS_SHORT[value.accent];
  if (!value.credit) compact.h = 1;
  if (fieldMask(value.fields) !== fieldMask(DEFAULT_CONFIG.fields)) compact.f = fieldMask(value.fields);
  if (value.backgroundOpacity !== 100) compact.bg = value.backgroundOpacity;
  if (value.radius !== 13) compact.r = value.radius;
  if (value.fontScale !== 100) compact.fs = value.fontScale;
  if (!value.shadow) compact.sh = 0;
  if (!value.showHeader) compact.hh = 0;
  if (!value.showFooter) compact.hf = 0;
  if (value.accentColor) compact.ac = value.accentColor;
  if (value.align !== "left") compact.al = value.align;
  if (value.text) compact.tx = value.text;
  if (value.textSize !== 42) compact.ts = value.textSize;
  if (value.textColor !== "#ffffff") compact.tc = value.textColor;
  if (value.matchId) compact.mi = value.matchId;
  if (!value.latestMatch) compact.lm = 0;
  if (value.tickerSource !== "text") compact.tsrc = value.tickerSource;
  if (value.metrics.length) compact.mt = value.metrics.join(",");
  if (!value.showViewers) compact.sv = 0;
  if (!value.showTitle) compact.st = 0;
  return compact;
}

const fromShort = (mapping, short, fallback) => Object.keys(mapping).find((key) => mapping[key] === short) || fallback;

export function encodeCompactConfig(config) {
  const bytes = new TextEncoder().encode(JSON.stringify(compactConfig(config)));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function decodeConfig(query) {
  const params = new URLSearchParams(query);
  const raw = params.get("config");
  if (!raw && !params.has("c")) return DEFAULT_CONFIG;
  if (!raw) {
    try {
      const encoded = params.get("c");
      if (encoded.length > 30000 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error();
      const binary = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
      const compact = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
      if (!compact || typeof compact !== "object" || Array.isArray(compact)) throw new Error();
      if (compact.m === "scene") return normalizeConfig({ mode: "scene", elements: compact.e, background: compact.bg, backgroundOpacity: compact.bo });
      const config = {};
      for (const [key, short] of Object.entries(COMPACT)) if (Object.hasOwn(compact, short)) config[key] = compact[short];
      config.mode = fromShort(MODES_SHORT, compact.m, DEFAULT_CONFIG.mode);
      config.theme = fromShort(THEMES_SHORT, compact.t, DEFAULT_CONFIG.theme);
      config.layout = fromShort(LAYOUTS_SHORT, compact.l, DEFAULT_CONFIG.layout);
      config.accent = fromShort(ACCENTS_SHORT, compact.c, DEFAULT_CONFIG.accent);
      config.credit = compact.h !== 1;
      if (Number.isInteger(compact.f) && compact.f >= 0 && compact.f <= 7) config.fields = DEFAULT_CONFIG.fields.filter((field, index) => compact.f & (1 << index));
      if (compact.m === "t") config.mode = "text";
      for (const [short, key] of Object.entries({ bg: "backgroundOpacity", r: "radius", fs: "fontScale", ac: "accentColor", al: "align", tx: "text", ts: "textSize", tc: "textColor" })) if (Object.hasOwn(compact, short)) config[key] = compact[short];
      if (compact.sh === 0) config.shadow = false;
      if (compact.hh === 0) config.showHeader = false;
      if (compact.hf === 0) config.showFooter = false;
      if (compact.mi) config.matchId = compact.mi;
      if (compact.lm === 0) config.latestMatch = false;
      if (compact.tsrc) config.tickerSource = compact.tsrc;
      if (typeof compact.mt === "string") config.metrics = compact.mt.split(",");
      if (compact.sv === 0) config.showViewers = false;
      if (compact.st === 0) config.showTitle = false;
      return normalizeConfig(config);
    } catch {
      throw new Error("This overlay link is invalid.");
    }
  }
  if (raw.length > 30000) throw new Error("This overlay link is too long.");
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return normalizeConfig(parsed);
  } catch {
    throw new Error("This overlay link is invalid.");
  }
}

export function overlayUrl(config, token, origin = window.location.origin) {
  return token ? `${origin}/o/${encodeURIComponent(token)}` : `${origin}/o?c=${encodeCompactConfig(config)}`;
}

export function teamStats(data) {
  if (!data) return null;
  const record = data.record?.games || {};
  const wins = Number(record.wins || 0), losses = Number(record.losses || 0);
  return {
    name: data.team_name,
    record: wins + losses ? `${wins}–${losses}` : null,
    form: (data.form || []).slice(-5).map((item) => item.result).filter((item) => item === "W" || item === "L"),
  };
}

export function playerStats(user, matches) {
  if (!user) return null;
  const list = Array.isArray(matches) ? matches : [];
  const decided = list.filter((item) => item.result === "Win" || item.result === "Loss");
  const heroes = {};
  for (const match of list) {
    if (!match.hero_id) continue;
    const key = String(match.hero_id);
    if (!heroes[key]) heroes[key] = { name: match.hero_name || `Hero ${match.hero_id}`, games: 0 };
    heroes[key].games++;
  }
  const hero = Object.values(heroes).sort((a, b) => b.games - a.games)[0];
  return {
    name: user.persona_name, avatar: user.avatar_url,
    record: decided.length ? `${decided.filter((item) => item.result === "Win").length}–${decided.filter((item) => item.result === "Loss").length}` : null,
    form: decided.slice(0, 5).reverse().map((item) => item.result === "Win" ? "W" : "L"),
    hero: hero ? `${hero.name} · ${hero.games} ${hero.games === 1 ? "game" : "games"}` : null,
  };
}

const average = (rows, key) => {
    const values = rows.map((row) => row[key]).filter((value) => typeof value === "number");
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
};
const sum = (rows, key) => rows.some((row) => typeof row[key] === "number") ? rows.reduce((total, row) => total + (row[key] || 0), 0) : null;
const display = (value) => value == null ? "—" : Number(value).toLocaleString("en-GB", { maximumFractionDigits: 1 });

export function matchStats(meta, players = []) {
    if (!meta) return null;
    const top = [...players].filter((row) => typeof row.kills === "number").sort((a, b) => b.kills - a.kills)[0];
    const side = meta.winning_team;
    const winner = side == null || meta.event_team_a_ingame_side == null ? null : side === meta.event_team_a_ingame_side ? meta.event_team_a : meta.event_team_b;
    return {
      id: meta.match_id, teams: [meta.event_team_a, meta.event_team_b].filter(Boolean).join(" vs "),
      duration: meta.duration_s ? `${Math.floor(meta.duration_s / 60)}:${String(meta.duration_s % 60).padStart(2, "0")}` : null,
      kills: display(sum(players, "kills")), souls: display(sum(players, "net_worth")), damage: display(sum(players, "player_damage")),
      winner, topPlayer: top ? `${top.persona_name || "Unknown"} (${top.kills})` : null,
    };
}

export function playerPerformance(user, matches = []) {
    if (!user) return null;
    const rows = Array.isArray(matches) ? matches : [];
    const kills = sum(rows, "kills"), deaths = sum(rows, "deaths"), assists = sum(rows, "assists");
    return {
      name: user.persona_name, games: rows.length, wins: rows.filter((row) => row.result === "Win").length,
      kda: kills != null && deaths != null && assists != null ? ((kills + assists) / Math.max(deaths, 1)).toFixed(2) : null,
      kills: display(average(rows, "kills")), deaths: display(average(rows, "deaths")), assists: display(average(rows, "assists")),
      souls: display(average(rows, "net_worth")), damage: display(average(rows, "player_damage")),
    };
}

export function liveStatus(payload) {
    if (!payload || payload.configured === false || payload.error) return { state: "unavailable", label: "STATUS UNAVAILABLE" };
    return { state: payload.live ? "live" : "offline", label: payload.live ? "LIVE" : "OFFLINE", title: payload.title, viewers: payload.viewer_count, channel: payload.channel_url };
}

export const METRIC_LABELS = { duration: "Duration", kills: "Kills", souls: "Souls", damage: "Damage", winner: "Winner", topPlayer: "Top kills", games: "Games", wins: "Wins", kda: "KDA ratio", deaths: "Deaths", assists: "Assists" };

export function metricRows(data, metrics = []) {
    return metrics.map((key) => ({ key, label: METRIC_LABELS[key] || key, value: data?.[key] ?? "—" }));
}

export function tickerText(config, data) {
    if (config.tickerSource === "text") return config.text || "Add your ticker text";
    const rows = metricRows(data, config.metrics);
    const name = data?.name || data?.teams || (config.tickerSource === "match" ? "Match" : "Player");
    return [name, ...rows.map((row) => `${row.label}: ${row.value}`)].join("  •  ");
}

export async function jsonRequest(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code;
    try { const data = await response.json(); message = data.error || message; code = data.code; } catch { /* retain HTTP status */ }
    const error = new Error(message);
    error.status = response.status;
    error.code = code;
    throw error;
  }
  return response.json();
}
