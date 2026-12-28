import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, MAX_ELEMENTS, asScene, decodeConfig, encodeCompactConfig, encodeConfig, liveStatus, matchStats, moveElement, normalizeConfig, overlayUrl, playerPerformance, playerStats, pollInterval, reorderElement, sceneConfig, teamStats, tickerText } from "./overlayModel";

describe("overlay config", () => {
  it("round trips Unicode and only known fields", () => {
    const config = normalizeConfig({ mode: "score", teamA: "Équipe", scoreA: 3, theme: "light", fields: ["form", "invalid"], extra: "no" });
    expect(decodeConfig(encodeConfig(config))).toEqual(config);
    expect(config).toMatchObject({ teamA: "Équipe", scoreA: 3, theme: "light", fields: ["form"] });
    expect(config).not.toHaveProperty("extra");
  });
  it("clamps scores and rejects invalid links without silently resetting them", () => {
    expect(normalizeConfig({ scoreA: -4, scoreB: 100, accent: "invalid" })).toMatchObject({ scoreA: 0, scoreB: 99, accent: "violet" });
    expect(() => decodeConfig("config=broken")).toThrow("invalid");
    expect(() => decodeConfig("config=%5B%5D")).toThrow("invalid");
    expect(decodeConfig("")).toEqual(DEFAULT_CONFIG);
  });
  it("keeps saved links stable, separate from encoded anonymous links", () => {
    expect(overlayUrl({ teamA: "A" }, "s123456789012345", "https://example.test")).toBe("https://example.test/o/s123456789012345");
    expect(overlayUrl({ teamA: "B" }, "s123456789012345", "https://example.test")).toBe("https://example.test/o/s123456789012345");
    expect(overlayUrl({ teamA: "A" }, null, "https://example.test")).not.toBe(overlayUrl({ teamA: "B" }, null, "https://example.test"));
  });
  it("uses a short compact fallback and still decodes old long links", () => {
    const config = normalizeConfig({ mode: "score", teamA: "Alpha", teamB: "Beta", scoreA: 2, scoreB: 1, layout: "compact", accent: "cyan" });
    const encoded = encodeCompactConfig(config);
    expect(encoded.length).toBeLessThan(90);
    expect(decodeConfig(`c=${encoded}`)).toEqual(config);
    expect(decodeConfig(encodeConfig(config))).toEqual(config);
    expect(decodeConfig(`c=${encodeCompactConfig({})}`)).toEqual(DEFAULT_CONFIG);
    expect(() => decodeConfig("c=bad!")).toThrow("invalid");
  });
  it("preserves Unicode and optional fields in compact links", () => {
    const config = normalizeConfig({ mode: "player", player: "Équipe 🌙", playerId: "123", fields: [], credit: false, theme: "light" });
    expect(decodeConfig(`c=${encodeCompactConfig(config)}`)).toEqual(config);
  });
  it("normalizes scenes, deduplicates layer IDs and preserves compact scene links", () => {
    const scene = normalizeConfig(sceneConfig([
      { id: "same", type: "score", x: -20, y: 3000, width: 2000 },
      { id: "same", type: "text", config: { text: "LIVE" } },
    ]));
    expect(scene.elements.map((item) => item.id)).toEqual(["same", "same-1"]);
    expect(scene.elements[0]).toMatchObject({ x: 0, y: 1080, width: 1400 });
    expect(decodeConfig(`c=${encodeCompactConfig(scene)}`)).toEqual(scene);
    expect(pollInterval(scene)).toBe(3000);
  });
  it("wraps legacy graphics and reorders or moves layers without mutating them", () => {
    const scene = asScene({ mode: "score", scoreA: 2 });
    const id = scene.elements[0].id;
    const moved = moveElement(scene, id, 123, 148, 10);
    expect(moved.elements[0]).toMatchObject({ x: 120, y: 150 });
    expect(scene.elements[0]).toMatchObject({ x: 64, y: 64 });
    const two = { ...scene, elements: [...scene.elements, { ...scene.elements[0], id: "second" }] };
    expect(reorderElement(two, "second", -1).elements.map((item) => item.id)).toEqual(["second", id]);
  });
  it("allows 20 elements and preserves animation and new element settings", () => {
    expect(MAX_ELEMENTS).toBe(20);
    const scene = normalizeConfig(sceneConfig(Array.from({ length: 20 }, (_, index) => ({ id: `el${index}`, type: "ticker", animation: { enter: "fade", exit: "slide", motion: "scroll", speed: 12 } }))));
    expect(scene.elements).toHaveLength(20);
    expect(scene.elements[0].animation).toMatchObject({ enter: "fade", exit: "slide", motion: "scroll", speed: 12 });
    expect(decodeConfig(`c=${encodeCompactConfig(scene)}`)).toEqual(scene);
  });
});

describe("overlay data", () => {
  it("keeps recent team games oldest to newest and does not invent a record", () => {
    expect(teamStats({ team_name: "A", record: { games: { wins: 0, losses: 0 } }, form: [] })).toEqual({ name: "A", record: null, form: [] });
    expect(teamStats({ form: ["W", "L", "W", "W", "L", "W"].map((result) => ({ result })) }).form).toEqual(["L", "W", "W", "L", "W"]);
  });
  it("only counts decided player results and ignores unknown games in recent form", () => {
    expect(playerStats({ persona_name: "Player" }, [
      { result: "Win", hero_id: 1, hero_name: "Haze" }, { result: null, hero_id: 1, hero_name: "Haze" }, { result: "Loss", hero_id: 2, hero_name: "Ivy" },
    ])).toEqual({ name: "Player", avatar: undefined, record: "1–1", form: ["L", "W"], hero: "Haze · 2 games" });
    expect(playerStats({ persona_name: "Player" }, []).record).toBeNull();
  });
  it("shows match totals and player averages without inventing missing data", () => {
    expect(matchStats({ match_id: 1, duration_s: 125, event_team_a: "A", event_team_b: "B", event_team_a_ingame_side: 0, winning_team: 1 }, [{ persona_name: "P", kills: 4, net_worth: 100 }, { kills: 2, net_worth: 50 }])).toMatchObject({ duration: "2:05", kills: "6", souls: "150", winner: "B", topPlayer: "P (4)" });
    expect(playerPerformance({ persona_name: "P" }, [{ kills: 4, deaths: 2, assists: 2, net_worth: 100, result: "Win" }, { kills: 2, deaths: 2, assists: 0, net_worth: 200, result: "Loss" }])).toMatchObject({ games: 2, wins: 1, kda: "2.00", kills: "3", souls: "150" });
    expect(playerPerformance({ persona_name: "P" }, []).kills).toBe("—");
  });
  it("distinguishes unavailable Twitch status from offline and builds ticker text", () => {
    expect(liveStatus({ configured: false, live: false }).state).toBe("unavailable");
    expect(liveStatus({ configured: true, live: false }).state).toBe("offline");
    expect(liveStatus({ configured: true, live: true, viewer_count: 12 }).viewers).toBe(12);
    expect(tickerText({ tickerSource: "match", metrics: ["kills"] }, { teams: "A vs B", kills: "6" })).toBe("A vs B  •  Kills: 6");
  });
});
