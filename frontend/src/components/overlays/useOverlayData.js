import { useEffect, useState } from "react";
import { jsonRequest, liveStatus, matchStats, playerPerformance, playerStats, teamStats } from "./overlayModel";

const cache = new Map();
function shared(key, load, ttl = 60000) {
  const now = Date.now(), cached = cache.get(key);
  if (cached?.pending) return cached.pending;
  if (cached && cached.until > now) return Promise.resolve(cached.value);
  const pending = load().then((value) => { cache.set(key, { value, until: Date.now() + ttl }); return value; }).catch((error) => { cache.delete(key); throw error; });
  cache.set(key, { pending });
  return pending;
}

async function fetchTeam(name) {
  if (!name) return null;
  const data = await jsonRequest(`/db/team/${encodeURIComponent(name)}`);
  if (!data.total_matches) return null;
  return teamStats(data);
}

async function fetchPlayer(id) {
  if (!id) return null;
  const [profile, history] = await Promise.all([
    shared(`user:${id}`, () => jsonRequest(`/db/users/${encodeURIComponent(id)}`)),
    shared(`history:${id}`, () => jsonRequest(`/db/users/${encodeURIComponent(id)}/matches`)),
  ]);
  return playerStats(profile.user, history.matches);
}

async function fetchPerformance(id) {
  if (!id) return null;
  const [profile, history] = await Promise.all([
    shared(`user:${id}`, () => jsonRequest(`/db/users/${encodeURIComponent(id)}`)),
    shared(`history:${id}`, () => jsonRequest(`/db/users/${encodeURIComponent(id)}/matches`)),
  ]);
  return playerPerformance(profile.user, history.matches);
}

async function fetchMatch(id, latest) {
  if (!id && latest) {
    const recent = await shared("latest", () => jsonRequest("/db/matches/latest"), 30000);
    id = recent.matches?.find((match) => match.match_id > 0 && match.duration_s > 0)?.match_id || recent.matches?.find((match) => match.match_id > 0)?.match_id;
  }
  if (!id) return null;
  const [meta, roster] = await Promise.all([
    shared(`match:${id}`, () => jsonRequest(`/db/matches/${encodeURIComponent(id)}/adjacent`)),
    shared(`roster:${id}`, () => jsonRequest(`/db/matches/${encodeURIComponent(id)}/players`)),
  ]);
  if (!meta.start_time && !meta.event_team_a && !meta.event_team_b && !roster.players?.length) return null;
  return matchStats({ ...meta, match_id: id }, roster.players || []);
}

export default function useOverlayData(config) {
  const [state, setState] = useState({ data: {}, loading: {}, errors: {} });
  const { mode, teamA, teamB, playerId, matchId, latestMatch, tickerSource } = config;
  useEffect(() => {
    let alive = true;
    const targets = mode === "matchup" ? { teamA, teamB } : mode === "player" ? { player: playerId } : mode === "playerStats" || (mode === "ticker" && tickerSource === "player") ? { performance: playerId } : mode === "match" || (mode === "ticker" && tickerSource === "match") ? { match: matchId || (latestMatch ? "latest" : "") } : mode === "live" ? { live: true } : {};
    const keys = Object.keys(targets);
    setState({ data: {}, loading: Object.fromEntries(keys.filter((key) => targets[key]).map((key) => [key, true])), errors: {} });
    const run = async () => {
      await Promise.all(keys.map(async (key) => {
        if (!targets[key]) return;
        try {
          const value = key === "player" ? await shared(`player:${targets[key]}`, () => fetchPlayer(targets[key])) : key === "performance" ? await fetchPerformance(targets[key]) : key === "match" ? await fetchMatch(matchId, latestMatch) : key === "live" ? liveStatus(await shared("live", () => jsonRequest("/db/stream/status"), 30000)) : await shared(`team:${targets[key]}`, () => fetchTeam(targets[key]));
          if (alive) setState((old) => ({ ...old, data: { ...old.data, [key]: value }, loading: { ...old.loading, [key]: false }, errors: { ...old.errors, [key]: value ? null : "No recorded games" } }));
        } catch (error) {
          if (alive) setState((old) => ({ ...old, loading: { ...old.loading, [key]: false }, errors: { ...old.errors, [key]: error.message } }));
        }
      }));
    };
    const initial = setTimeout(run, 350);
    if (!keys.some((key) => targets[key])) return () => { alive = false; clearTimeout(initial); };
    const timer = setInterval(run, mode === "live" ? 30000 : 60000);
    return () => { alive = false; clearTimeout(initial); clearInterval(timer); };
  }, [mode, teamA, teamB, playerId, matchId, latestMatch, tickerSource]);
  return state;
}
