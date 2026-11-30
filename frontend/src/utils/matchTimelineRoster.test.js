import { describe, expect, it } from "vitest";
import { clock, matchTimeParam, parseMatchTime } from "./matchTimeline";
import { aliveCount, buildRoster, playerStates, teamScores } from "./matchTimelineRoster";

const players = [
  { account_id: 101, player_slot: 1, team: 0, hero_id: 11, persona_name: "ABL" },
  { account_id: 102, player_slot: 2, team: 0, hero_id: 12, persona_name: "sanya" },
  { account_id: 107, player_slot: 7, team: 1, hero_id: 22, persona_name: "Zerggy" },
  { account_id: 108, player_slot: 8, team: 1, hero_id: 23, persona_name: "quilt" },
];

const kill = (id, timeS, team, victimAccountId, untilS, extra = {}) => ({
  id, timeS, team, victimAccountId, untilS, killerAccountId: 999, ...extra,
});

describe("parseMatchTime", () => {
  it("reads m:ss", () => {
    expect(parseMatchTime("17:45")).toBe(1065);
    expect(parseMatchTime("0:00")).toBe(0);
  });

  it("reads bare seconds", () => {
    expect(parseMatchTime("1065")).toBe(1065);
    expect(parseMatchTime(1065)).toBe(1065);
  });

  it("round-trips with the clock", () => {
    expect(parseMatchTime(clock(1065))).toBe(1065);
    expect(matchTimeParam(1065)).toBe("17:45");
  });

  it("returns null for anything unusable rather than seeking to zero", () => {
    // Number(null) and Number("") are 0, which would read as the start of the match.
    expect(parseMatchTime(null)).toBeNull();
    expect(parseMatchTime(undefined)).toBeNull();
    expect(parseMatchTime("")).toBeNull();
    expect(parseMatchTime("   ")).toBeNull();
    expect(parseMatchTime("nonsense")).toBeNull();
    expect(parseMatchTime("1:xx")).toBeNull();
  });

  it("never returns a negative time", () => {
    expect(parseMatchTime("-30")).toBe(0);
  });
});

describe("teamScores", () => {
  const kills = [
    kill(0, 100, 0, 107, 130),
    kill(1, 200, 1, 101, 230),
    kill(2, 300, 0, 108, 340),
    kill(3, 400, null, 102, 430),  // no recorded killer
  ];

  it("counts each side's kills up to the clock", () => {
    expect(teamScores(kills, 250)).toEqual({ 0: 1, 1: 1 });
    expect(teamScores(kills, 500)).toEqual({ 0: 2, 1: 1 });
  });

  it("does not credit a death with no killer to either side", () => {
    expect(teamScores(kills, 500)[0] + teamScores(kills, 500)[1]).toBe(3);
  });

  it("counts everything when there is no clock", () => {
    expect(teamScores(kills)).toEqual({ 0: 2, 1: 1 });
  });

  it("is zero with no kills", () => {
    expect(teamScores([], 500)).toEqual({ 0: 0, 1: 0 });
  });
});

describe("playerStates", () => {
  // ABL dies at 600 and is down for 40s.
  const kills = [kill(0, 600, 1, 101, 640)];

  it("marks a player dead inside the respawn window", () => {
    const states = playerStates(players, kills, 620);
    expect(states[0]).toMatchObject({ dead: true, remainingS: 20 });
    expect(states[1].dead).toBe(false);
  });

  it("brings them back when the respawn ends", () => {
    expect(playerStates(players, kills, 640)[0].dead).toBe(false);
  });

  it("is not dead before the death", () => {
    expect(playerStates(players, kills, 599)[0].dead).toBe(false);
  });

  it("rounds a countdown up so it never reads 0s while still dead", () => {
    expect(playerStates(players, kills, 639.5)[0].remainingS).toBe(1);
  });

  it("treats a death with no known respawn as alive", () => {
    const unknown = [kill(0, 600, 1, 101, null)];
    expect(playerStates(players, unknown, 700)[0].dead).toBe(false);
  });

  it("counts the living per side", () => {
    const states = playerStates(players, kills, 620);
    expect(aliveCount(states, 0)).toBe(1);
    expect(aliveCount(states, 1)).toBe(2);
  });

  it("is everyone alive before the first kill", () => {
    const states = playerStates(players, kills, 0);
    expect(states.every((state) => !state.dead)).toBe(true);
  });
});

describe("buildRoster", () => {
  const kills = [kill(0, 600, 1, 101, 640)];

  it("splits the sides in order and counts the living", () => {
    const roster = buildRoster({ players, kills, t: 620 });
    expect(roster.map((side) => side.team)).toEqual([0, 1]);
    expect(roster[0].members.map((member) => member.persona_name)).toEqual(["ABL", "sanya"]);
    expect(roster[0].alive).toBe(1);
    expect(roster[1].alive).toBe(2);
  });

  it("orders members by their in-game slot", () => {
    const shuffled = [players[3], players[2]];
    const roster = buildRoster({ players: shuffled, kills, t: 0 });
    expect(roster[1].members.map((member) => member.player_slot)).toEqual([7, 8]);
  });

  it("carries the killer's name for the countdown tooltip", () => {
    const roster = buildRoster({ players, kills, t: 620 });
    expect(roster[0].members[0].killerName).toBeNull();  // the fixture records no name
  });

  it("counts kills and deaths up to the clock", () => {
    const fightKills = [
      kill(0, 100, 1, 107, 120, { killerAccountId: 101 }),
      kill(1, 200, 1, 108, 220, { killerAccountId: 101 }),
      kill(2, 300, 0, 101, 320, { killerAccountId: 107 }),
    ];
    const at = (t) => buildRoster({ players, kills: fightKills, t });
    const abl = (roster) => roster[0].members.find((m) => m.account_id === 101);
    expect([abl(at(150)).kills, abl(at(150)).deaths]).toEqual([1, 0]);
    expect([abl(at(400)).kills, abl(at(400)).deaths]).toEqual([2, 1]);
  });

  it("reads souls from the last snapshot, never between two, and leaves them out without any", () => {
    const timelinePlayers = {
      101: { snapshots: [{ time_stamp_s: 180, net_worth: 1800 }, { time_stamp_s: 360, net_worth: 5400 }] },
    };
    const roster = buildRoster({ players, kills: [], t: 270, timelinePlayers, durationS: 1800 });
    expect(roster[0].members[0]).toMatchObject({ souls: 1800, soulsFrom: "snapshot", soulsAsOfS: 180 });
    expect(roster[0].members[1]).toMatchObject({ souls: null, soulsFrom: null, soulsAsOfS: null });
  });

  it("has no souls before the first snapshot", () => {
    const timelinePlayers = { 101: { snapshots: [{ time_stamp_s: 180, net_worth: 1800 }] } };
    const roster = buildRoster({ players, kills: [], t: 120, timelinePlayers, durationS: 1800 });
    expect(roster[0].members[0]).toMatchObject({ souls: null, soulsFrom: null });
  });

  it("reads the last souls when the clock is unset", () => {
    const timelinePlayers = { 101: { snapshots: [{ time_stamp_s: 180, net_worth: 1800 }] } };
    const roster = buildRoster({ players, kills: [], t: null, timelinePlayers });
    expect(roster[0].members[0].souls).toBe(1800);
  });

  it("reads souls and assists for the exact second from a parsed demo", () => {
    const timelinePlayers = {
      101: { snapshots: [{ time_stamp_s: 180, net_worth: 1800, assists: 2 }] },
    };
    const demo = {
      available: true,
      step_s: 1,
      players: { 101: { souls: [0, 50, 75, 4321], assists: [0, 0, 1, 3] } },
    };
    const roster = buildRoster({ players, kills: [], t: 3, timelinePlayers, durationS: 1800, demo });
    // The demo wins over the snapshots, which would have interpolated a guess.
    expect(roster[0].members[0]).toMatchObject({ souls: 4321, assists: 3, soulsFrom: "demo", soulsAsOfS: null });
    // A player the demo has no series for falls back to the snapshots (none here).
    expect(roster[0].members[1]).toMatchObject({ souls: null, assists: null });
  });

  it("blanks souls but keeps assists when souls are switched off", () => {
    const timelinePlayers = {
      101: { snapshots: [{ time_stamp_s: 180, net_worth: 1800, assists: 2 }] },
    };
    const roster = buildRoster({
      players, kills: [], t: 300, timelinePlayers, durationS: 1800, showSouls: false,
    });
    expect(roster[0].members[0]).toMatchObject({ souls: null, assists: 2 });
  });

  it("reads assists from the last snapshot at or before the clock", () => {
    const timelinePlayers = {
      101: {
        snapshots: [
          { time_stamp_s: 180, net_worth: 1800, assists: 2 },
          { time_stamp_s: 480, net_worth: 4200, assists: 5 },
        ],
      },
    };
    // 300s sits between the snapshots: souls and assists both take the earlier one.
    const between = buildRoster({ players, kills: [], t: 300, timelinePlayers, durationS: 1800 });
    expect(between[0].members[0]).toMatchObject({ souls: 1800, assists: 2, soulsAsOfS: 180 });

    const later = buildRoster({ players, kills: [], t: 600, timelinePlayers, durationS: 1800 });
    expect(later[0].members[0].assists).toBe(5);
  });

  it("has no assists before the first snapshot, or without snapshots", () => {
    const timelinePlayers = {
      101: { snapshots: [{ time_stamp_s: 180, net_worth: 1800, assists: 2 }] },
    };
    const early = buildRoster({ players, kills: [], t: 60, timelinePlayers, durationS: 1800 });
    expect(early[0].members[0].assists).toBeNull();

    const none = buildRoster({ players, kills: [], t: 600, durationS: 1800 });
    expect(none[0].members[0].assists).toBeNull();
  });

  it("handles an empty call", () => {
    const roster = buildRoster();
    expect(roster).toHaveLength(2);
    expect(roster[0].members).toEqual([]);
    expect(roster[0].alive).toBe(0);
  });
});
