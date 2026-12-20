import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import HeroIcon from '../components/HeroIcon.jsx';

const API = '/admin/brackets/api';

const inputCls = 'w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm';
const labelCls = 'space-y-1 text-sm';
const sectionCls = 'rounded-xl border border-gray-700/60 bg-gray-800/20 p-4 md:p-5 space-y-4';
const btnPrimary = 'px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold disabled:opacity-50';
const btnGhost = 'text-xs px-3 py-2 rounded border border-gray-600 text-gray-200 hover:bg-gray-700/40 disabled:opacity-50';

export const readJson = async (res, fallback) => {
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) {
    throw new Error('Request returned HTML (likely a login redirect). Sign in again on this host and retry.');
  }
  const data = await res.json();
  if (!res.ok || !data?.ok) {
    const err = new Error(data?.error || fallback);
    // The server sends the detail alongside the message (a week warning, a job that
    // failed), so keep the whole body reachable from the catch.
    err.payload = data;
    err.status = res.status;
    throw err;
  }
  return data;
};

/** Confirmation for a save the server refused because the week looks wrong. */
function WeekWarning({ message, busy, onConfirm, onDismiss }) {
  return (
    <div className="rounded-lg border border-amber-500/60 bg-amber-500/10 p-3 space-y-2 text-sm text-amber-100">
      <p className="whitespace-pre-wrap">{message}</p>
      <div className="flex gap-2">
        <button type="button" onClick={onConfirm} disabled={busy} className={btnPrimary}>{__dlnsSiteText("frontend_pages.BracketAdmin_Save_anyway")}</button>
        <button type="button" onClick={onDismiss} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_Cancel")}</button>
      </div>
    </div>
  );
}

export const api = async (path, opts = {}, fallback = 'Request failed') => {
  const res = await fetch(`${API}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...opts,
  });
  return readJson(res, fallback);
};

const pollJob = async (jobId, onUpdate) => {
  for (;;) {
    const res = await fetch(`/admin/match/job/${jobId}`, { credentials: 'include', headers: { Accept: 'application/json' } });
    const data = await readJson(res, 'Failed to read job status');
    onUpdate(data);
    if (data.status === 'done' || data.status === 'error') return data;
    await new Promise((r) => setTimeout(r, 1200));
  }
};

// A save is done before its demos are: the server parses them afterwards, ~25 s a game,
// and reports on the same job as `demo`. Keep reading it while that runs. `isAlive`
// stops the loop once the editor has closed; a read error ends it quietly, since the
// per-game lines show the outcome anyway after the next reload.
export const followDemo = async (jobId, onUpdate, isAlive = () => true, delayMs = 3000) => {
  let data = null;
  while (isAlive()) {
    try {
      const res = await fetch(`/admin/match/job/${jobId}`, { credentials: 'include', headers: { Accept: 'application/json' } });
      data = await readJson(res, 'Failed to read job status');
    } catch {
      return data;
    }
    if (!isAlive()) return data;
    onUpdate(data);
    if (data.demo?.status !== 'running') return data;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return data;
};

/**
 * Follow a save's demos to the end, for an editor whose job box shows them.
 *
 * Two lifetimes, kept apart. The job box belongs to the editor: `followRef` is its
 * token (bumped when it closes or switches series), and once it moves the box is no
 * longer updated -- or a late answer would land on another series. The outcome belongs
 * to the page: `onDone` runs when parsing ends however the editor has moved since, so
 * the page can bring the per-game demo lines up to date (see `demosParsed`).
 */
export const followDemoInto = (jobId, followRef, setJob, onDone, delayMs) => {
  const token = followRef.current;
  const editorOpen = () => followRef.current === token;
  return followDemo(jobId, (data) => { if (editorOpen()) setJob(data); }, () => true, delayMs).then((last) => {
    if (last?.demo && last.demo.status !== 'running') onDone(last);
    return last;
  });
};

/**
 * What the page does when an event's demos finish parsing: 'load' it again so the
 * per-game demo lines catch up, 'defer' that until the open event form closes (a reload
 * resets the form), or 'ignore' it because another event is shown now.
 */
export const demoRefreshAction = ({ parsedEventId, shownEventId, eventFormOpen }) => {
  if (!parsedEventId || parsedEventId !== shownEventId) return 'ignore';
  return eventFormOpen ? 'defer' : 'load';
};

const SOURCE_LABEL = { cdn: 'the replay share', valve: 'Valve' };

// What a saved game's demo parse (match_demo_parse) means for the admin, or null when
// no attempt has been made yet.
export const demoStatusLine = (demo, matchId) => {
  if (!demo?.status) return null;
  if (demo.status === 'ok') {
    const from = SOURCE_LABEL[demo.source];
    return { tone: 'ok', text: `Demo parsed${from ? ` from ${from}` : ''}. Souls, assists and fight stats are on the timeline.` };
  }
  if (demo.status === 'no_demo') {
    // `source` records how far the search went (see parse_match): Valve is only asked
    // about recent matches, so only 'valve' may say it has none. Rows from before that
    // was recorded have no source and say nothing about Valve.
    const where =
      demo.source === 'valve'
        ? 'not on the replay share, and Valve has none (it deletes replays within weeks).'
        : demo.source === 'cdn'
          ? "not on the replay share. Valve wasn't asked: it is only checked for matches from the last 30 days."
          : 'not on the replay share.';
    return {
      tone: 'warn',
      text: `No demo found yet: ${where} If the replay is uploaded to the share later, it shows under Waiting for demos on View submitted data, with Parse now.`,
    };
  }
  return {
    tone: 'error',
    text: `Demo parse failed${demo.error ? `: ${demo.error}` : ''}. Retry with -demoparse ${matchId ?? '<match id>'} -demoreparse true.`,
  };
};

const DEMO_TONE = {
  ok: 'border-emerald-500 bg-emerald-900/20 text-emerald-100',
  warn: 'border-amber-400 bg-amber-900/20 text-amber-100',
  error: 'border-red-500 bg-red-900/20 text-red-200',
};

function DemoLine({ demo, matchId }) {
  const line = demoStatusLine(demo, matchId);
  if (!line) return <div className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_Demo_not_parsed_yet")}</div>;
  return <div className={`text-xs rounded border-l-2 px-2 py-1 ${DEMO_TONE[line.tone]}`}>{line.text}</div>;
}

// The save message plus, once the server has started on the demos, a line for them.
function JobStatus({ job }) {
  if (!job) return null;
  const demo = job.demo;
  return (
    <div className={`text-xs rounded border px-3 py-2 space-y-1 ${job.status === 'error' ? 'border-red-500/50 text-red-200' : 'border-gray-700/60 text-gray-200'}`}>
      <div>{job.status}: {job.message}</div>
      {demo && (
        <div className={demo.status === 'error' ? 'text-red-200' : demo.status === 'running' ? 'text-gray-400' : 'text-emerald-200'}>
          {demo.status === 'running' ? __dlnsSiteText("frontend_pages.BracketAdmin_Demos_value1_This_can_take_25_s_a_game_you_can_", { value1: `${demo.message}` }) : demo.message}
        </div>
      )}
    </div>
  );
}

export const formatDuration = (s) => {
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return '';
  return `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
};

export const formatStart = (iso) => {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return '';
  }
};

// ---------------------------------------------------------------------------
// Create event
// ---------------------------------------------------------------------------

const GAUNTLET_DEFAULT = [
  { name: 'Challenger', best_of: 1 },
  { name: 'Finals', best_of: 3 },
];

function BanPatternSelect({ id, value, onChange }) {
  return (
    <label className={labelCls}>
      <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Ban_order")}</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        {Object.entries(BAN_PATTERNS).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function BansPerTeamSelect({ id, value, onChange }) {
  return (
    <label className={labelCls}>
      <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Bans_per_team")}</span>
      <select
        id={id}
        value={perTeamOf(value)}
        onChange={(e) => onChange(Number(e.target.value))}
        className={inputCls}
      >
        {Object.entries(BANS_PER_TEAM).map(([count, label]) => (
          <option key={count} value={count}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function CreateEvent({ onCreated, onCancel, defaultBanPattern, defaultBansPerTeam }) {
  const [title, setTitle] = useState('Night Shift');
  const [banPattern, setBanPattern] = useState(defaultBanPattern || DEFAULT_BAN_PATTERN);
  const [bansPerTeam, setBansPerTeam] = useState(perTeamOf(defaultBansPerTeam));
  const [week, setWeek] = useState('');
  const [region, setRegion] = useState('EU');
  const [format, setFormat] = useState('gauntlet');
  const [rounds, setRounds] = useState(GAUNTLET_DEFAULT);
  const [elimBo, setElimBo] = useState(1);
  const [finalBo, setFinalBo] = useState(3);
  const [teamsText, setTeamsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const teams = useMemo(() => teamsText.split('\n').map((t) => t.trim()).filter(Boolean), [teamsText]);
  const hasQualifiers = rounds.some((r) => r.name.toLowerCase() === 'qualifiers');

  const elimRounds = teams.length >= 2 ? Math.ceil(Math.log2(teams.length)) : 0;
  const elimSize = elimRounds ? 2 ** elimRounds : 0;

  const toggleQualifiers = () => {
    setRounds((prev) =>
      hasQualifiers
        ? prev.filter((r) => r.name.toLowerCase() !== 'qualifiers')
        : [{ name: 'Qualifiers', best_of: 1 }, ...prev],
    );
  };

  const updateRound = (i, field, value) =>
    setRounds((prev) => prev.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)));

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    const body = { title, week, region, format, teams, ban_pattern: banPattern, bans_per_team: bansPerTeam };
    if (format === 'gauntlet') {
      body.round_names = rounds.map((r) => r.name);
      body.best_of = rounds.map((r) => Number(r.best_of) || 1);
    } else {
      const bos = Array.from({ length: elimRounds }, (_, i) => (i === elimRounds - 1 ? Number(finalBo) : Number(elimBo)));
      body.best_of = bos.length ? bos : [Number(elimBo)];
    }
    setSaving(true);
    try {
      const data = await api('/events', { method: 'POST', body: JSON.stringify(body) }, 'Failed to create event');
      onCreated(data.event, data.warning);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className={sectionCls}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-white uppercase tracking-wider">{__dlnsSiteText("frontend_pages.BracketAdmin_Create_event")}</h2>
        {onCancel && (
          <button type="button" onClick={onCancel} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_Cancel_2")}</button>
        )}
      </div>
      <div className="grid md:grid-cols-3 gap-3">
        <label className={labelCls}>
          <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Event")}</span>
          <input id="ev-title" value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} required />
        </label>
        <label className={labelCls}>
          <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Week")}</span>
          <input id="ev-week" type="number" value={week} onChange={(e) => setWeek(e.target.value)} className={inputCls} placeholder="58" />
        </label>
        <label className={labelCls}>
          <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Region")}</span>
          <input id="ev-region" value={region} onChange={(e) => setRegion(e.target.value)} className={inputCls} placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_EU")} />
        </label>
      </div>
      <div className="grid md:grid-cols-2 gap-3 max-w-xl">
        <BanPatternSelect id="ev-ban-pattern" value={banPattern} onChange={setBanPattern} />
        <BansPerTeamSelect id="ev-bans-per-team" value={bansPerTeam} onChange={setBansPerTeam} />
      </div>

      <div className="space-y-2">
        <span className="text-sm text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Format")}</span>
        <div className="flex flex-wrap gap-2">
          {[
            ['gauntlet', 'Gauntlet (Challenger → Finals)'],
            ['single_elim', 'Single elimination'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFormat(key)}
              aria-pressed={format === key}
              className={`text-sm px-3 py-1.5 rounded-full border ${
                format === key ? 'bg-white text-gray-900 border-white' : 'border-gray-600 text-gray-200 hover:bg-gray-700/40'
              }`}
            >
              {label}
            </button>
          ))}
          <span className="text-xs text-gray-500 self-center">{__dlnsSiteText("frontend_pages.BracketAdmin_Double_elim_round_robin_and_swiss_come_later")}</span>
        </div>
      </div>

      {format === 'gauntlet' ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Rounds_each_winner_moves_up_to_the_next")}</span>
            <button type="button" onClick={toggleQualifiers} className="text-xs px-2 py-1 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/20">
              {hasQualifiers ? __dlnsSiteText("frontend_pages.BracketAdmin_Remove_Qualifiers") : __dlnsSiteText("frontend_pages.BracketAdmin_Add_Qualifiers_before_Challenger")}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {rounds.map((r, i) => (
              <React.Fragment key={i}>
                <div className="flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-900/60 px-2 py-1">
                  <input
                    id={`round-name-${i}`}
                    aria-label={__dlnsSiteText("frontend_pages.BracketAdmin_Round_name")}
                    value={r.name}
                    onChange={(e) => updateRound(i, 'name', e.target.value)}
                    className="bg-transparent text-white text-sm w-28 outline-none"
                  />
                  <select
                    id={`round-bo-${i}`}
                    aria-label={__dlnsSiteText("frontend_pages.BracketAdmin_Best_of")}
                    value={r.best_of}
                    onChange={(e) => updateRound(i, 'best_of', Number(e.target.value))}
                    className="bg-gray-800 text-gray-200 text-xs rounded px-1 py-0.5"
                  >
                    {[1, 3, 5, 7].map((n) => (
                      <option key={n} value={n}>{__dlnsSiteText("frontend_pages.BracketAdmin_Bo_3")}{n}
                      </option>
                    ))}
                  </select>
                </div>
                {i < rounds.length - 1 && <span className="text-gray-500">→</span>}
              </React.Fragment>
            ))}
          </div>
          <p className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_Needs")}{rounds.length + 1}{__dlnsSiteText("frontend_pages.BracketAdmin_teams_Seed_1_is_the_defending_champion_and_wait")}{rounds[rounds.length - 1]?.name || __dlnsSiteText("frontend_pages.BracketAdmin_the_last_round")}{__dlnsSiteText("frontend_pages.BracketAdmin_the_two_lowest_seeds_play")}{rounds[0]?.name || __dlnsSiteText("frontend_pages.BracketAdmin_round_1")}.
          </p>
        </div>
      ) : (
        <div className="grid md:grid-cols-3 gap-3">
          <label className={labelCls}>
            <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Best_of_all_rounds")}</span>
            <select id="elim-bo" value={elimBo} onChange={(e) => setElimBo(Number(e.target.value))} className={inputCls}>
              {[1, 3, 5].map((n) => (
                <option key={n} value={n}>{__dlnsSiteText("frontend_pages.BracketAdmin_Bo_4")}{n}
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Final_best_of")}</span>
            <select id="elim-final-bo" value={finalBo} onChange={(e) => setFinalBo(Number(e.target.value))} className={inputCls}>
              {[1, 3, 5, 7].map((n) => (
                <option key={n} value={n}>{__dlnsSiteText("frontend_pages.BracketAdmin_Bo_5")}{n}
                </option>
              ))}
            </select>
          </label>
          <div className="text-xs text-gray-400 self-end pb-2">
            {elimRounds
              ? __dlnsSiteText("frontend_pages.BracketAdmin_value1_teams_value2_rounds_value3_series_value4", { value1: `${teams.length}`, value2: `${elimRounds}`, value3: `${elimSize - 1}`, value4: `${elimSize > teams.length ? `, ${elimSize - teams.length} byes` : ''}` })
              : __dlnsSiteText("frontend_pages.BracketAdmin_Paste_at_least_2_teams")}
          </div>
        </div>
      )}

      <label className={`${labelCls} block`}>
        <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Teams_in_seed_order_one_per_line")}{format === 'gauntlet' && __dlnsSiteText("frontend_pages.BracketAdmin_optional_can_be_filled_per_series_later")}</span>
        <textarea
          id="ev-teams"
          value={teamsText}
          onChange={(e) => setTeamsText(e.target.value)}
          rows={6}
          className={`${inputCls} font-mono`}
          placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_Team_names_example")}
        />
      </label>

      {error && <div className="text-sm text-red-300">{error}</div>}
      <button type="submit" disabled={saving} className={btnPrimary}>
        {saving ? __dlnsSiteText("frontend_pages.BracketAdmin_Creating") : __dlnsSiteText("frontend_pages.BracketAdmin_Create_bracket")}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Bracket board
// ---------------------------------------------------------------------------

function SeriesCard({ series, selected, onSelect }) {
  const dq = series.status === 'dq' ? series.outcome?.team : null;
  const row = (slot) => {
    const name = series[slot];
    const won = series.winner === slot;
    const fed = slot === 'team_a' ? series.fed_a : series.fed_b;
    const score = slot === 'team_a' ? series.score_a : series.score_b;
    return (
      <div className={`flex justify-between gap-2 px-2 py-1 ${won ? 'font-semibold text-white' : 'text-gray-300'}`}>
        <span className={`truncate ${!name ? 'italic text-gray-500' : ''} ${fed ? 'text-emerald-300' : ''} ${dq === slot ? 'line-through' : ''}`}>
          {name || __dlnsSiteText("frontend_pages.BracketAdmin_TBD_3")}
        </span>
        <span className="font-mono tabular-nums">{dq === slot ? __dlnsSiteText("frontend_pages.BracketAdmin_DQ") : dq ? __dlnsSiteText("frontend_pages.BracketAdmin_W") : series.status === 'pending' ? '' : score}</span>
      </div>
    );
  };
  return (
    <button
      type="button"
      onClick={() => onSelect(series.id)}
      className={`w-52 text-left text-sm rounded-lg border bg-gray-900/60 hover:border-emerald-400/70 ${
        selected ? 'border-emerald-400 ring-2 ring-emerald-500/30' : 'border-gray-700'
      }`}
    >
      {row('team_a')}
      <div className="border-t border-gray-700/70" />
      {row('team_b')}
      <div className="border-t border-dashed border-gray-700/70 px-2 py-0.5 text-[11px] text-gray-500 font-mono flex justify-between">
        <span>{series.id}</span>
        <span>{__dlnsSiteText("frontend_pages.BracketAdmin_Bo_6")}{series.best_of} · {series.status}
        </span>
      </div>
    </button>
  );
}

export function Board({ event, selectedId, onSelect }) {
  const byRound = useMemo(() => {
    const map = new Map();
    for (const r of event.rounds || []) map.set(r.round, []);
    for (const s of event.series || []) {
      if (!map.has(s.round)) map.set(s.round, []);
      map.get(s.round).push(s);
    }
    return map;
  }, [event]);

  return (
    <div className="scroll-thin overflow-x-auto pb-2">
      <div className="flex gap-8 items-center min-w-max">
        {(event.rounds || []).map((r) => (
          <div key={r.round} className="space-y-3">
            <div className="text-xs uppercase tracking-wider text-gray-400 text-center">
              {r.name} <span className="text-gray-600">{__dlnsSiteText("frontend_pages.BracketAdmin_Bo")}{r.best_of}</span>
            </div>
            <div className="flex flex-col gap-3 justify-around">
              {(byRound.get(r.round) || []).map((s) => (
                <SeriesCard key={s.id} series={s} selected={s.id === selectedId} onSelect={onSelect} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Series editor
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Ban draft
// ---------------------------------------------------------------------------

// Bans are made outside the game. The event sets how many each team gets and the
// order they come in, or uses one ban per team in each round.
export const BANS_PER_TEAM = {
  2: 'Two per team (4 bans)',
  3: 'Three per team (6 bans)',
};
export const DEFAULT_BANS_PER_TEAM = 2;
export const BAN_PATTERNS = {
  ABBA: 'A, B, B, A',
  ABAB: 'A, B, A, B',
  AABB: 'A, A, B, B',
  ROUND: 'Round-based (each team bans once per round)',
};
export const DEFAULT_BAN_PATTERN = 'ABBA';
const otherTeam = (slot) => (slot === 'team_a' ? 'team_b' : 'team_a');
const patternOf = (pattern) => (BAN_PATTERNS[pattern] ? pattern : DEFAULT_BAN_PATTERN);
export const perTeamOf = (value) => (BANS_PER_TEAM[Number(value)] ? Number(value) : DEFAULT_BANS_PER_TEAM);
export const banSlots = (perTeam) => 2 * perTeamOf(perTeam);
/**
 * Which side ('A' = the team that bans first) takes each slot, for `perTeam` bans
 * each. Mirrors `ban_order()` in backend/app/utils/brackets.py: ABBA mirrors every
 * round, ABAB gives the first-ban team the opener, AABB is one team then the other.
 */
export const banOrderSlots = (pattern, perTeam) => {
  const rounds = perTeamOf(perTeam);
  const current = patternOf(pattern);
  if (current === 'AABB') {
    return [...Array(rounds).fill('A'), ...Array(rounds).fill('B')];
  }
  const slots = [];
  for (let round = 0; round < rounds; round += 1) {
    const mirrored = current === 'ABBA' && round % 2 === 1;
    slots.push(...(mirrored ? ['B', 'A'] : ['A', 'B']));
  }
  return slots;
};
export const banTeam = (first, i, pattern, perTeam) => {
  if (patternOf(pattern) === 'ROUND') return i % 2 === 0 ? 'team_a' : 'team_b';
  return banOrderSlots(pattern, perTeam)[i] === 'A' ? first : otherTeam(first);
};

export const toBanForm = (bans, pattern, perTeam) => {
  const saved = bans || [];
  const slots = banSlots(perTeam);
  // The first-ban team follows from any saved ban and the slot it sits in.
  const any = saved[0];
  const currentPattern = patternOf(pattern);
  const slotTeams = banOrderSlots(currentPattern, perTeam);
  const first = !any || currentPattern === 'ROUND'
    ? 'team_a'
    : slotTeams[any.order - 1] === 'A'
      ? any.team
      : otherTeam(any.team);
  return {
    first,
    heroes: Array.from({ length: slots }, (_, i) => {
      const b = saved.find((x) => x.order === i + 1);
      return b?.hero_id != null ? String(b.hero_id) : '';
    }),
    teams: Array.from({ length: slots }, (_, i) => {
      const b = saved.find((x) => x.order === i + 1);
      return b?.team || '';
    }),
  };
};

export const banPayload = (draft, pattern, perTeam) =>
  draft.heroes
    .map((hero_id, i) => {
      const team =
        patternOf(pattern) === 'ROUND' && draft.teams?.[i]
          ? draft.teams[i]
          : banTeam(draft.first, i, pattern, perTeam);
      return { order: i + 1, team, hero_id };
    })
    .filter((b) => b.hero_id)
    .map((b) => ({ ...b, hero_id: Number(b.hero_id) }));

// {id: name} from /db/heroes, sorted by name for the pickers.
export function useHeroes() {
  const [heroes, setHeroes] = useState({});
  useEffect(() => {
    fetch('/db/heroes', { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : {}))
      .then((data) => setHeroes(data && typeof data === 'object' ? data : {}))
      .catch(() => setHeroes({}));
  }, []);
  const sorted = useMemo(
    () => Object.entries(heroes).sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    [heroes],
  );
  return { heroes, sorted };
}

function BanDraft({ gameIndex, draft, pattern, perTeam, onChange, heroes, sortedHeroes, teamA, teamB }) {
  const [open, setOpen] = useState(() => draft.heroes.some(Boolean));
  const filled = draft.heroes.filter(Boolean).length;
  const taken = new Set(draft.heroes.filter(Boolean));
  const names = { team_a: teamA || 'Team A', team_b: teamB || 'Team B' };
  const slots = banSlots(perTeam);
  const rounds = perTeamOf(perTeam);
  const setHero = (i, hero) => onChange({ ...draft, heroes: draft.heroes.map((h, idx) => (idx === i ? hero : h)) });

  return (
    <div className="rounded border border-gray-700/60 bg-gray-900/30">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex justify-between px-2 py-1 text-xs text-gray-300"
        aria-expanded={open}
      >
        <span>{__dlnsSiteText("frontend_pages.BracketAdmin_Bans")}{filled}/{slots})
          {patternOf(pattern) === 'ROUND' ? __dlnsSiteText("frontend_pages.BracketAdmin_Round_based") : filled > 0 && __dlnsSiteText("frontend_pages.BracketAdmin_value1_first", { value1: `${names[draft.first]}` })}
        </span>
        <span className="text-gray-500">{open ? __dlnsSiteText("frontend_pages.BracketAdmin_Hide") : __dlnsSiteText("frontend_pages.BracketAdmin_Edit")}</span>
      </button>
      {open && (
        <div className="px-2 pb-2 space-y-1.5">
          {patternOf(pattern) === 'ROUND' ? (
            <div className="text-xs text-gray-400">{__dlnsSiteText("frontend_pages.BracketAdmin_Each_team_bans_once_in_each_round_neither_team_")}</div>
          ) : (
            <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={`Game ${gameIndex + 1} first ban`}>
              <span className="text-xs text-gray-400" title={__dlnsSiteText("frontend_pages.BracketAdmin_The_ban_order_is_set_per_event_in_Edit_event")}>{__dlnsSiteText("frontend_pages.BracketAdmin_Order")}{BAN_PATTERNS[patternOf(pattern)]}{__dlnsSiteText("frontend_pages.BracketAdmin_First_ban")}</span>
              {['team_a', 'team_b'].map((slot) => (
                <button
                  key={slot}
                  id={`game-${gameIndex}-first-ban-${slot}`}
                  type="button"
                  role="radio"
                  aria-checked={draft.first === slot}
                  onClick={() => onChange({ ...draft, first: slot })}
                  className={`text-xs px-2.5 py-1 rounded border ${
                    draft.first === slot
                      ? 'border-sky-400 bg-sky-900/40 text-sky-100'
                      : 'border-gray-700 bg-gray-900 text-gray-300 hover:border-gray-500'
                  }`}
                >
                  {names[slot]}
                </button>
              ))}
            </div>
          )}
          {draft.heroes.map((hero, i) => (
            <React.Fragment key={i}>
              {patternOf(pattern) === 'ROUND' && i % 2 === 0 && (
                <div className="pt-1 text-xs font-semibold uppercase tracking-wide text-gray-400">
                  {rounds === 2
                    ? (i === 0 ? __dlnsSiteText("frontend_pages.BracketAdmin_First_round_of_bans") : __dlnsSiteText("frontend_pages.BracketAdmin_Second_round_of_bans"))
                    : __dlnsSiteText("frontend_pages.BracketAdmin_Round_value1_of_value2", { value1: `${i / 2 + 1}`, value2: `${rounds}` })}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-mono text-gray-400 w-12">
                {patternOf(pattern) === 'ROUND' ? __dlnsSiteText("frontend_pages.BracketAdmin_Ban_value1", { value1: `${(i % 2) + 1}` }) : __dlnsSiteText("frontend_pages.BracketAdmin_Ban_value1_2", { value1: `${i + 1}` })}
              </span>
              <span className="text-xs text-gray-300 w-32 truncate">
                {names[patternOf(pattern) === 'ROUND' && draft.teams?.[i] ? draft.teams[i] : banTeam(draft.first, i, pattern, perTeam)]}
              </span>
              <HeroIcon name={heroes[hero]} size="h-6 w-6" />
              <select
                id={`game-${gameIndex}-ban-${i}-hero`}
                value={hero}
                onChange={(e) => setHero(i, e.target.value)}
                className="bg-gray-900 border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 min-w-[9rem]"
              >
                <option value="">{__dlnsSiteText("frontend_pages.BracketAdmin_No_ban")}</option>
                {sortedHeroes.map(([id, name]) => (
                  <option key={id} value={id} disabled={taken.has(id) && id !== hero}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

const toForm = (series, pattern, perTeam) => ({
  team_a: series.team_a || '',
  team_b: series.team_b || '',
  vod: series.vod || '',
  ban_pattern: series.ban_pattern || '',
  games: (series.games?.length ? series.games : [{}]).map((g) => ({
    match_id: g.match_id != null && g.match_id > 0 ? String(g.match_id) : '',
    forfeit: Boolean(g.forfeit),
    unavailable: Boolean(g.unavailable),
    placeholder_id: g.placeholder_id ?? null,
    // Older games were saved without a pick; fall back to the result already in stats.
    winner: g.winner || g.result || '',
    vod: g.vod || '',
    bans: toBanForm(g.bans, pattern, perTeam),
    ingested: Boolean(g.ingested),
  })),
  dq: series.outcome?.type === 'dq'
    ? { ...series.outcome }
    : null,
});

function CheckLine({ check, teamA, teamB }) {
  if (!check) return null;
  if (check.error) return <div className="text-xs rounded border-l-2 border-amber-400 bg-amber-900/20 px-2 py-1 text-amber-200">{check.error}</div>;
  const c = check.data;
  const winnerName = c.winner === 'team_a' ? teamA : c.winner === 'team_b' ? teamB : null;
  const sideText =
    c.team_a_side == null ? `Couldn't guess the winner from known players.` : `${teamA || 'Team A'} on ${c.team_a_side === 0 ? 'Amber' : 'Sapphire'}`;
  const weak = c.known.team_a + c.known.team_b < 4;
  return (
    <div
      className={`text-xs rounded border-l-2 px-2 py-1 ${
        weak ? 'border-amber-400 bg-amber-900/20 text-amber-100' : 'border-emerald-400 bg-emerald-900/20 text-emerald-100'
      }`}
    >{__dlnsSiteText("frontend_pages.BracketAdmin_Known_players")}{teamA || __dlnsSiteText("frontend_pages.BracketAdmin_Team_A_2")} {c.known.team_a}, {teamB || __dlnsSiteText("frontend_pages.BracketAdmin_Team_B_2")} {c.known.team_b}{__dlnsSiteText("frontend_pages.BracketAdmin_of")}{c.player_count} · {sideText}
      {winnerName && (
        <>
          {' '}{__dlnsSiteText("frontend_pages.BracketAdmin_Looks_like")}<b>{winnerName}{__dlnsSiteText("frontend_pages.BracketAdmin_won")}</b>
        </>
      )}
      {formatDuration(c.duration_s) && ` · ${formatDuration(c.duration_s)}`}
      {formatStart(c.start_time) && ` · ${formatStart(c.start_time)}`}
    </div>
  );
}

function SeriesEditor({ event, series, onSaved, onDemosParsed = () => {} }) {
  const perTeam = perTeamOf(event.bans_per_team);
  const [form, setForm] = useState(() => toForm(series, event.ban_pattern, perTeam));
  const [checks, setChecks] = useState({});
  const { heroes, sorted: sortedHeroes } = useHeroes();
  const [saving, setSaving] = useState(false);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [weekWarning, setWeekWarning] = useState('');

  // Which series a demo follow-up belongs to: switching series (or closing the editor)
  // ends it, so a late answer never lands on another series' job box.
  const demoFollow = useRef(0);
  useEffect(() => () => { demoFollow.current += 1; }, []);

  useEffect(() => {
    demoFollow.current += 1;
    setForm(toForm(series, event.ban_pattern, perTeam));
    setChecks({});
    setJob(null);
    setError('');
    setWeekWarning('');
  }, [series.id, event.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The latest demo parse per saved game, from the event as last loaded.
  const demoByMatch = useMemo(() => {
    const out = {};
    for (const sg of series.games || []) {
      if (sg.ingested && sg.match_id != null && sg.match_id > 0) out[String(sg.match_id)] = sg.demo || null;
    }
    return out;
  }, [series.games]);

  const teamA = form.team_a || series.team_a;
  const teamB = form.team_b || series.team_b;
  const banPattern = form.ban_pattern || event.ban_pattern;

  const setGame = (i, patch) =>
    setForm((f) => ({ ...f, games: f.games.map((g, idx) => (idx === i ? { ...g, ...patch } : g)) }));

  const runCheck = useCallback(
    async (i, matchId) => {
      if (!/^\d+$/.test(matchId)) {
        setChecks((c) => ({ ...c, [i]: matchId ? { error: 'Match ID must be a number.' } : null }));
        return;
      }
      setChecks((c) => ({ ...c, [i]: { loading: true } }));
      try {
        const data = await api('/check', { method: 'POST', body: JSON.stringify({ match_id: matchId, team_a: teamA, team_b: teamB }) }, 'Check failed');
        setChecks((c) => ({ ...c, [i]: { data: data.check } }));
        if (data.check.winner) {
          setForm((f) => ({
            ...f,
            games: f.games.map((g, idx) => (idx === i && !g.winner ? { ...g, winner: data.check.winner } : g)),
          }));
        }
      } catch (err) {
        setChecks((c) => ({ ...c, [i]: { error: err.message } }));
      }
    },
    [teamA, teamB],
  );

  const save = async (confirmed = false) => {
    setError('');
    setWeekWarning('');
    setJob(null);
    setSaving(true);
    try {
      const body = {
        vod: form.vod,
        ban_pattern: form.ban_pattern,
        games: form.games.map((g) => ({
          match_id: g.forfeit ? null : g.match_id,
          forfeit: g.forfeit,
          unavailable: g.unavailable,
          placeholder_id: g.placeholder_id,
          winner: g.winner,
          vod: g.vod,
          bans: banPayload(g.bans, banPattern, perTeam),
        })),
        outcome: form.dq ? { type: 'dq', ...form.dq } : null,
        confirm_week: confirmed,
      };
      if (!series.fed_a) body.team_a = form.team_a;
      if (!series.fed_b) body.team_b = form.team_b;
      const data = await api(
        `/events/${encodeURIComponent(event.id)}/series/${encodeURIComponent(series.id)}`,
        { method: 'PUT', body: JSON.stringify(body) },
        'Failed to save series',
      );
      const final = await pollJob(data.job_id, setJob);
      if (final.status === 'error') setError(final.message);
      await onSaved();
      if (final.demo?.status === 'running') {
        // Not awaited: the editor is usable again while the demos parse.
        followDemoInto(data.job_id, demoFollow, setJob, () => onDemosParsed(event.id));
      }
    } catch (err) {
      if (err.payload?.needs_confirm) setWeekWarning(err.message);
      else setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const roundName = event.rounds?.find((r) => r.round === series.round)?.name || `Round ${series.round}`;
  const dq = form.dq;

  return (
    <section className={sectionCls}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-white">
          {roundName} · <span className="font-mono text-gray-400">{series.id}</span>
        </h2>
        <span className="text-xs px-2 py-0.5 rounded bg-gray-700/60 text-gray-200">{__dlnsSiteText("frontend_pages.BracketAdmin_Bo_2")}{series.best_of}</span>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {[
          ['team_a', 'Team A', series.fed_a],
          ['team_b', 'Team B', series.fed_b],
        ].map(([slot, label, fed]) => (
          <label key={slot} className={labelCls}>
            <span className="text-gray-300">
              {label} {fed && <span className="text-emerald-400 text-xs">{__dlnsSiteText("frontend_pages.BracketAdmin_advanced_automatically")}</span>}
            </span>
            <input
              id={`series-${slot}`}
              value={fed ? series[slot] || '' : form[slot]}
              onChange={(e) => setForm((f) => ({ ...f, [slot]: e.target.value }))}
              disabled={fed}
              className={`${inputCls} disabled:opacity-70`}
              placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_TBD")}
            />
          </label>
        ))}
      </div>

      <label className={`${labelCls} block`}>
        <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Series_VOD")}</span>
        <input id="series-vod" value={form.vod} onChange={(e) => setForm((f) => ({ ...f, vod: e.target.value }))} className={inputCls} placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_https_youtube_com")} />
      </label>

      <div className="max-w-xs space-y-1">
        <label className={labelCls}>
          <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Ban_order_for_this_series")}</span>
          <select
            id="series-ban-pattern"
            value={form.ban_pattern}
            onChange={(e) => setForm((f) => ({ ...f, ban_pattern: e.target.value }))}
            className={inputCls}
          >
            <option value="">{__dlnsSiteText("frontend_pages.BracketAdmin_Event_default")}{BAN_PATTERNS[patternOf(event.ban_pattern)]})</option>
            {Object.entries(BAN_PATTERNS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </label>
        <p className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_Use_round_based_bans_here_when_first_pick_is_un")}</p>
      </div>

      <div className="space-y-3">
        {form.games.map((g, i) => {
          const afterDq = dq && i + 1 > Number(dq.after_game || 0);
          return (
            <div key={i} className={`grid grid-cols-[4.5rem_1fr] gap-2 items-start ${afterDq ? 'opacity-50' : ''}`}>
              <div className="text-sm text-gray-300 font-mono pt-2">{__dlnsSiteText("frontend_pages.BracketAdmin_Game")}{i + 1}</div>
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap gap-2 items-center">
                  <input
                    id={`game-${i}-id`}
                    value={g.match_id}
                    onChange={(e) => setGame(i, { match_id: e.target.value.trim() })}
                    onBlur={(e) => e.target.value && !g.unavailable && runCheck(i, e.target.value.trim())}
                    disabled={g.forfeit}
                    className={`${inputCls} font-mono flex-1 min-w-[9rem] w-auto`}
                    placeholder={g.forfeit ? __dlnsSiteText("frontend_pages.BracketAdmin_Forfeit_no_ID") : g.unavailable ? __dlnsSiteText("frontend_pages.BracketAdmin_Match_ID_if_known_optional") : __dlnsSiteText("frontend_pages.BracketAdmin_Match_ID")}
                    inputMode="numeric"
                  />
                  <label className="text-xs text-gray-300 flex items-center gap-1" title={__dlnsSiteText("frontend_pages.BracketAdmin_Played_but_the_API_can_t_fetch_it_e_g_a_private")}>
                    <input
                      type="checkbox"
                      checked={g.unavailable}
                      onChange={(e) => {
                        setGame(i, { unavailable: e.target.checked, forfeit: false });
                        if (e.target.checked) setChecks((c) => ({ ...c, [i]: null }));
                      }}
                    />{__dlnsSiteText("frontend_pages.BracketAdmin_N_A_private")}</label>
                  <label className="text-xs text-gray-300 flex items-center gap-1">
                    <input type="checkbox" checked={g.forfeit} onChange={(e) => setGame(i, { forfeit: e.target.checked, unavailable: false })} />{__dlnsSiteText("frontend_pages.BracketAdmin_Forfeit")}</label>
                  {form.games.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, games: f.games.filter((_, idx) => idx !== i) }))}
                      className="text-xs text-red-300 hover:text-red-200"
                    >{__dlnsSiteText("frontend_pages.BracketAdmin_Remove")}</button>
                  )}
                </div>
                {checks[i]?.loading && <div className="text-xs text-gray-400">{__dlnsSiteText("frontend_pages.BracketAdmin_Checking")}</div>}
                <CheckLine check={checks[i]?.loading ? null : checks[i]} teamA={teamA} teamB={teamB} />
                {g.unavailable && (
                  <div className="text-xs rounded border-l-2 border-yellow-500 bg-yellow-900/20 px-2 py-1 text-yellow-100">{__dlnsSiteText("frontend_pages.BracketAdmin_Not_fetched_from_the_API_Saved_with_your_winner")}</div>
                )}
                {g.ingested && !checks[i] && !g.unavailable && !g.forfeit && (
                  <div className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_In_stats_Change_the_ID_to_replace_it_the_old_ma")}</div>
                )}
                {g.match_id && g.match_id in demoByMatch && !g.unavailable && !g.forfeit && (
                  <DemoLine demo={demoByMatch[g.match_id]} matchId={g.match_id} />
                )}
                <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={`Game ${i + 1} winner`}>
                  <span className="text-xs text-gray-400">{g.forfeit ? __dlnsSiteText("frontend_pages.BracketAdmin_Who_won_the_forfeit") : g.unavailable ? __dlnsSiteText("frontend_pages.BracketAdmin_Who_won_required_for_N_A") : __dlnsSiteText("frontend_pages.BracketAdmin_Who_won")}</span>
                  {[
                    ['team_a', teamA || 'Team A'],
                    ['team_b', teamB || 'Team B'],
                  ].map(([slot, name]) => (
                    <button
                      key={slot}
                      id={`game-${i}-winner-${slot}`}
                      type="button"
                      role="radio"
                      aria-checked={g.winner === slot}
                      onClick={() => setGame(i, { winner: slot })}
                      className={`text-xs px-2.5 py-1 rounded border ${
                        g.winner === slot
                          ? 'border-emerald-400 bg-emerald-900/40 text-emerald-100'
                          : 'border-gray-700 bg-gray-900 text-gray-300 hover:border-gray-500'
                      }`}
                    >
                      {name}
                    </button>
                  ))}
                </div>
                <BanDraft
                  key={`${series.id}-${i}`}
                  gameIndex={i}
                  draft={g.bans}
                  pattern={banPattern}
                  perTeam={perTeam}
                  onChange={(bans) => setGame(i, { bans })}
                  heroes={heroes}
                  sortedHeroes={sortedHeroes}
                  teamA={teamA}
                  teamB={teamB}
                />
              </div>
            </div>
          );
        })}
        {form.games.length < series.best_of && (
          <button type="button" onClick={() => setForm((f) => ({ ...f, games: [...f.games, { match_id: '', forfeit: false, unavailable: false, placeholder_id: null, winner: '', vod: '', bans: toBanForm(undefined, banPattern, perTeam) }] }))} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_Add_game")}</button>
        )}
      </div>

      {dq ? (
        <div className="rounded-lg border border-orange-500/60 bg-orange-900/15 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-orange-200">{__dlnsSiteText("frontend_pages.BracketAdmin_Disqualification")}</h3>
            <span className="text-xs text-orange-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Overrides_game_results")}</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className={labelCls}>
              <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Team_disqualified")}</span>
              <select id="dq-team" value={dq.team} onChange={(e) => setForm((f) => ({ ...f, dq: { ...f.dq, team: e.target.value } }))} className={inputCls}>
                <option value="team_a">{teamA || __dlnsSiteText("frontend_pages.BracketAdmin_Team_A_3")}</option>
                <option value="team_b">{teamB || __dlnsSiteText("frontend_pages.BracketAdmin_Team_B_3")}</option>
              </select>
            </label>
            <label className={labelCls}>
              <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_After_game")}</span>
              <select id="dq-after" value={dq.after_game} onChange={(e) => setForm((f) => ({ ...f, dq: { ...f.dq, after_game: Number(e.target.value) } }))} className={inputCls}>
                <option value={0}>{__dlnsSiteText("frontend_pages.BracketAdmin_Before_any_game")}</option>
                {form.games.map((_, i) => (
                  <option key={i} value={i + 1}>{__dlnsSiteText("frontend_pages.BracketAdmin_Game_2")}{i + 1}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className={`${labelCls} block`}>
            <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Reason_shown_on_the_site")}</span>
            <input id="dq-reason" value={dq.reason || ''} onChange={(e) => setForm((f) => ({ ...f, dq: { ...f.dq, reason: e.target.value } }))} className={inputCls} placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_Ineligible_player_in_Game_1")} />
          </label>
          <fieldset className="space-y-1 text-sm text-gray-200">
            <legend className="text-gray-300 mb-1">{__dlnsSiteText("frontend_pages.BracketAdmin_Played_games")}</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="dq-played" checked={dq.played_games !== 'void'} onChange={() => setForm((f) => ({ ...f, dq: { ...f.dq, played_games: 'keep' } }))} />{__dlnsSiteText("frontend_pages.BracketAdmin_Keep_stats_games_count_as_played")}</label>
            <label className="flex items-center gap-2">
              <input type="radio" name="dq-played" checked={dq.played_games === 'void'} onChange={() => setForm((f) => ({ ...f, dq: { ...f.dq, played_games: 'void' } }))} />{__dlnsSiteText("frontend_pages.BracketAdmin_Void_games_are_left_out_of_stats")}</label>
          </fieldset>
          <p className="text-xs text-gray-400">
            {(dq.team === 'team_a' ? teamB : teamA) || __dlnsSiteText("frontend_pages.BracketAdmin_The_other_team")}{__dlnsSiteText("frontend_pages.BracketAdmin_advances_Games_after_the_DQ_stay_listed_but_are")}</p>
        </div>
      ) : null}

      {weekWarning && (
        <WeekWarning
          message={weekWarning}
          busy={saving}
          onConfirm={() => save(true)}
          onDismiss={() => setWeekWarning('')}
        />
      )}
      {error && <div className="text-sm text-red-300 whitespace-pre-wrap">{error}</div>}
      <JobStatus job={job} />

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => save()} disabled={saving} className={btnPrimary}>
          {saving ? __dlnsSiteText("frontend_pages.BracketAdmin_Saving") : __dlnsSiteText("frontend_pages.BracketAdmin_Save_series")}
        </button>
        <button
          type="button"
          onClick={() =>
            setForm((f) => ({
              ...f,
              dq: f.dq ? null : { team: 'team_b', after_game: Math.min(1, f.games.length), reason: '', played_games: 'keep' },
            }))
          }
          className="text-xs px-3 py-2 rounded border border-orange-500/60 text-orange-200 hover:bg-orange-700/20"
        >
          {dq ? __dlnsSiteText("frontend_pages.BracketAdmin_Undo_disqualification") : __dlnsSiteText("frontend_pages.BracketAdmin_Disqualify_a_team")}
        </button>
      </div>
      <p className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_On_save_games_are_fetched_from_the_API_written_")}</p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Edit event
// ---------------------------------------------------------------------------

const BEST_OF_CHOICES = [1, 3, 5, 7];

const toEventForm = (event) => ({
  title: event.title || '',
  ban_pattern: event.ban_pattern || DEFAULT_BAN_PATTERN,
  bans_per_team: perTeamOf(event.bans_per_team),
  week: event.week ?? '',
  region: event.region || '',
  rounds: (event.rounds || []).map((r) => ({ round: r.round, name: r.name || '', best_of: r.best_of || 1 })),
  // Only stored team slots are editable; fed ones come from an earlier round's winner.
  teams: Object.fromEntries(
    (event.series || []).map((s) => [s.id, { team_a: s.fed_a ? null : s.team_a || '', team_b: s.fed_b ? null : s.team_b || '' }]),
  ),
});

function EventEditor({ event, onChanged, onClose, onDemosParsed = () => {} }) {
  const [form, setForm] = useState(() => toEventForm(event));
  const [newRound, setNewRound] = useState(() => ({
    name: 'Qualifiers',
    best_of: 3,
    team_a: event.series?.find((s) => s.round === 1)?.team_b || '',
    team_b: '',
  }));
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [weekWarning, setWeekWarning] = useState('');

  useEffect(() => {
    setForm(toEventForm(event));
    setWeekWarning('');
  }, [event]);

  // Ends a demo follow-up when the editor closes.
  const demoFollow = useRef(0);
  useEffect(() => () => { demoFollow.current += 1; }, []);

  const roundName = (n) => form.rounds.find((r) => r.round === n)?.name || `Round ${n}`;
  const firstSeries = event.series?.find((s) => s.round === 1);
  const firstPlayed = Boolean(firstSeries?.games?.length);
  const played = (event.series || []).filter((s) => (s.games || []).length);
  const gameCount = played.reduce((n, s) => n + s.games.length, 0);
  const series = [...(event.series || [])].sort(
    (a, b) => a.round - b.round || a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
  const setTeam = (id, slot, value) =>
    setForm((f) => ({ ...f, teams: { ...f.teams, [id]: { ...f.teams[id], [slot]: value } } }));
  const setRound = (n, patch) =>
    setForm((f) => ({ ...f, rounds: f.rounds.map((r) => (r.round === n ? { ...r, ...patch } : r)) }));

  const run = async (fn) => {
    setError('');
    setWeekWarning('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      if (err.payload?.needs_confirm) setWeekWarning(err.message);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const save = (confirmed = false) =>
    run(async () => {
      setJob(null);
      // Fed slots are null in the form and left out, so they keep advancing automatically.
      const teams = Object.fromEntries(
        Object.entries(form.teams).map(([id, t]) => [id, Object.fromEntries(Object.entries(t).filter(([, v]) => v !== null))]),
      );
      const data = await api(
        `/events/${encodeURIComponent(event.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            title: form.title,
            week: form.week,
            region: form.region,
            ban_pattern: form.ban_pattern,
            bans_per_team: form.bans_per_team,
            rounds: form.rounds,
            teams,
            confirm_week: confirmed,
          }),
        },
        'Failed to save event',
      );
      if (data.job_id) {
        const final = await pollJob(data.job_id, setJob);
        if (final.status === 'error') setError(final.message);
        if (final.demo?.status === 'running') {
          followDemoInto(data.job_id, demoFollow, setJob, () => onDemosParsed(event.id));
        }
      } else {
        setJob({ status: 'done', message: __dlnsSiteText("frontend_pages.BracketAdmin_Saved_No_games_to_re_import") });
      }
      await onChanged();
    });

  const addRound = () =>
    run(async () => {
      await api(
        `/events/${encodeURIComponent(event.id)}/rounds`,
        { method: 'POST', body: JSON.stringify(newRound) },
        'Failed to add round',
      );
      await onChanged();
    });

  const removeRound = () =>
    run(async () => {
      await api(`/events/${encodeURIComponent(event.id)}/rounds/first`, { method: 'DELETE' }, 'Failed to remove round');
      await onChanged();
    });

  return (
    <section className={sectionCls}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-white uppercase tracking-wider">{__dlnsSiteText("frontend_pages.BracketAdmin_Edit_event")}</h2>
        <button type="button" onClick={onClose} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_Close")}</button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className={labelCls}>
          <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Title")}</span>
          <input id="edit-title" value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} className={inputCls} />
        </label>
        <label className={labelCls}>
          <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Week_2")}</span>
          <input
            id="edit-week"
            type="number"
            value={form.week}
            onChange={(e) => setForm((f) => ({ ...f, week: e.target.value }))}
            className={inputCls}
          />
        </label>
        <label className={labelCls}>
          <span className="text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Region_2")}</span>
          <input id="edit-region" value={form.region} onChange={(e) => setForm((f) => ({ ...f, region: e.target.value }))} className={inputCls} />
        </label>
      </div>
      <div className="grid md:grid-cols-2 gap-3 max-w-xl">
        <div className="space-y-1">
          <BanPatternSelect id="edit-ban-pattern" value={form.ban_pattern} onChange={(v) => setForm((f) => ({ ...f, ban_pattern: v }))} />
          <p className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_Default_for_the_event_individual_series_can_ove")}</p>
        </div>
        <div className="space-y-1">
          <BansPerTeamSelect
            id="edit-bans-per-team"
            value={form.bans_per_team}
            onChange={(v) => setForm((f) => ({ ...f, bans_per_team: v }))}
          />
          <p className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_Changing_this_only_affects_ban_drafts_you_edit_")}</p>
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-xs uppercase tracking-wider text-gray-400">{__dlnsSiteText("frontend_pages.BracketAdmin_Rounds")}</h3>
        {form.rounds.map((r) => (
          <div key={r.round} className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono text-gray-500 w-6">{r.round}</span>
            <input
              id={`edit-round-${r.round}-name`}
              value={r.name}
              onChange={(e) => setRound(r.round, { name: e.target.value })}
              className={`${inputCls} w-48`}
            />
            <select
              id={`edit-round-${r.round}-bo`}
              value={r.best_of}
              onChange={(e) => setRound(r.round, { best_of: Number(e.target.value) })}
              className={`${inputCls} w-auto`}
            >
              {BEST_OF_CHOICES.map((n) => (
                <option key={n} value={n}>{__dlnsSiteText("frontend_pages.BracketAdmin_Bo_7")}{n}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <h3 className="text-xs uppercase tracking-wider text-gray-400">{__dlnsSiteText("frontend_pages.BracketAdmin_Teams")}</h3>
        {series.map((s) => (
          <div key={s.id} className="grid grid-cols-[7rem_1fr_1fr] gap-2 items-center">
            <span className="text-xs text-gray-400 truncate">
              {roundName(s.round)} <span className="font-mono text-gray-600">{s.id}</span>
            </span>
            {['team_a', 'team_b'].map((slot) =>
              form.teams[s.id]?.[slot] === null ? (
                <span key={slot} className="text-xs text-emerald-300 truncate px-1" title={__dlnsSiteText("frontend_pages.BracketAdmin_Filled_by_the_winner_of_the_round_before")}>
                  {s[slot] || __dlnsSiteText("frontend_pages.BracketAdmin_TBD_4")}{__dlnsSiteText("frontend_pages.BracketAdmin_advanced")}</span>
              ) : (
                <input
                  key={slot}
                  id={`edit-${s.id}-${slot}`}
                  value={form.teams[s.id]?.[slot] ?? ''}
                  onChange={(e) => setTeam(s.id, slot, e.target.value)}
                  className={inputCls}
                  placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_TBD_2")}
                />
              ),
            )}
          </div>
        ))}
      </div>

      {weekWarning && (
        <WeekWarning
          message={weekWarning}
          busy={busy}
          onConfirm={() => save(true)}
          onDismiss={() => setWeekWarning('')}
        />
      )}
      {error && <div className="text-sm text-red-300 whitespace-pre-wrap">{error}</div>}
      <JobStatus job={job} />
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => save()} disabled={busy} className={btnPrimary}>
          {busy ? __dlnsSiteText("frontend_pages.BracketAdmin_Saving_2") : __dlnsSiteText("frontend_pages.BracketAdmin_Save_and_re_import")}
        </button>
        <span className="text-xs text-gray-500">
          {played.length
            ? __dlnsSiteText("frontend_pages.BracketAdmin_Re_imports_value1_series_value2_games_so_stats_", { value1: `${played.length}`, value2: `${gameCount}` })
            : __dlnsSiteText("frontend_pages.BracketAdmin_No_games_yet_so_nothing_is_re_imported")}
        </span>
      </div>

      {event.format === 'gauntlet' && (
        <div className="rounded-lg border border-gray-700/60 p-3 space-y-3">
          <h3 className="text-xs uppercase tracking-wider text-gray-400">{__dlnsSiteText("frontend_pages.BracketAdmin_Add_an_opening_round")}</h3>
          <p className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketAdmin_Goes_before")}{roundName(1)}{__dlnsSiteText("frontend_pages.BracketAdmin_Its_winner_takes_the_second_slot_of")}{roundName(1)}
            {firstPlayed ? __dlnsSiteText("frontend_pages.BracketAdmin_unless_value1_is_already_played_then_its_teams_", { value1: `${roundName(1)}` }) : ''}.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              id="new-round-name"
              value={newRound.name}
              onChange={(e) => setNewRound((r) => ({ ...r, name: e.target.value }))}
              className={inputCls}
              placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_Qualifiers")}
            />
            <select
              id="new-round-bo"
              value={newRound.best_of}
              onChange={(e) => setNewRound((r) => ({ ...r, best_of: Number(e.target.value) }))}
              className={inputCls}
            >
              {BEST_OF_CHOICES.map((n) => (
                <option key={n} value={n}>{__dlnsSiteText("frontend_pages.BracketAdmin_Bo_8")}{n}
                </option>
              ))}
            </select>
            <input
              id="new-round-team-a"
              value={newRound.team_a}
              onChange={(e) => setNewRound((r) => ({ ...r, team_a: e.target.value }))}
              className={inputCls}
              placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_Team_A")}
            />
            <input
              id="new-round-team-b"
              value={newRound.team_b}
              onChange={(e) => setNewRound((r) => ({ ...r, team_b: e.target.value }))}
              className={inputCls}
              placeholder={__dlnsSiteText("frontend_pages.BracketAdmin_Team_B")}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={addRound} disabled={busy} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_Add_round")}</button>
            {form.rounds.length > 1 && (
              <button
                type="button"
                onClick={removeRound}
                disabled={busy || firstPlayed}
                title={firstPlayed ? __dlnsSiteText("frontend_pages.BracketAdmin_The_first_round_has_games") : ''}
                className="text-xs px-3 py-2 rounded border border-red-500/40 text-red-300 hover:bg-red-700/20 disabled:opacity-50"
              >{__dlnsSiteText("frontend_pages.BracketAdmin_Remove_2")}{roundName(1)}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function BracketAdmin() {
  const [events, setEvents] = useState([]);
  const [eventId, setEventId] = useState('');
  const [event, setEvent] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadEvents = useCallback(async () => {
    try {
      const data = await api('/events', {}, 'Failed to load events');
      setEvents(data.events);
      return data.events;
    } catch (err) {
      setError(err.message);
      return [];
    }
  }, []);

  const loadEvent = useCallback(async (id) => {
    if (!id) {
      setEvent(null);
      return;
    }
    try {
      const data = await api(`/events/${encodeURIComponent(id)}`, {}, 'Failed to load event');
      setEvent(data.event);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadEvents().then((list) => {
      if (list.length) setEventId(list[0].id);
      else setCreating(true);
    });
  }, [loadEvents]);

  useEffect(() => {
    loadEvent(eventId);
    setSelectedId('');
    setEditing(false);
  }, [eventId, loadEvent]);

  // Demos parse after a save is reported done, so the per-game demo lines (read from
  // the loaded event) need the event again once they finish. Only for the event still
  // shown -- another one loads fresh when picked -- and never under an open event form,
  // which a reload would reset: then it waits until the form closes.
  const shownEventId = useRef(eventId);
  shownEventId.current = eventId;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const staleEventId = useRef(null);
  const demosParsed = useCallback((id) => {
    const action = demoRefreshAction({
      parsedEventId: id,
      shownEventId: shownEventId.current,
      eventFormOpen: editingRef.current,
    });
    if (action === 'defer') staleEventId.current = id;
    else if (action === 'load') loadEvent(id);
  }, [loadEvent]);
  useEffect(() => {
    if (editing || !staleEventId.current) return;
    const id = staleEventId.current;
    staleEventId.current = null;
    if (id === eventId) loadEvent(id);
  }, [editing, eventId, loadEvent]);

  const selected = event?.series?.find((s) => s.id === selectedId) || null;

  const deleteEvent = async () => {
    if (!event) return;
    try {
      await api(`/events/${encodeURIComponent(event.id)}`, { method: 'DELETE' }, 'Failed to delete');
      const list = await loadEvents();
      setEventId(list[0]?.id || '');
      if (!list.length) setCreating(true);
    } catch (err) {
      setError(err.message);
    }
  };
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">{__dlnsSiteText("frontend_pages.BracketAdmin_Brackets")}</h1>
          <p className="text-sm text-gray-400 mt-1">{__dlnsSiteText("frontend_pages.BracketAdmin_Create_an_event_from_a_format_then_add_match_ID")}</p>
        </div>
        <div className="flex gap-2">
          <a href="/admin/brackets/view" className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_View_submitted_data")}</a>
          <a href="/admin/matches" className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_Bulk_submit_edit_matches")}</a>
        </div>
      </div>

      {error && (
        <div className="text-sm text-red-300 rounded border border-red-500/40 px-3 py-2 flex justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs">{__dlnsSiteText("frontend_pages.BracketAdmin_Dismiss")}</button>
        </div>
      )}

      {notice && (
        <div className="text-sm text-amber-100 rounded border border-amber-500/60 bg-amber-500/10 px-3 py-2 flex justify-between gap-3">
          <span className="whitespace-pre-wrap">{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="text-xs shrink-0">{__dlnsSiteText("frontend_pages.BracketAdmin_Dismiss_2")}</button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <select id="event-pick" value={eventId} onChange={(e) => { setEventId(e.target.value); setCreating(false); }} className={`${inputCls} w-auto`}>
          {!events.length && <option value="">{__dlnsSiteText("frontend_pages.BracketAdmin_No_events_yet")}</option>}
          {events.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
              {e.week != null ? __dlnsSiteText("frontend_pages.BracketAdmin_Week_value1", { value1: `${e.week}` }) : ''}
              {e.region ? ` · ${e.region}` : ''} ({e.format === 'single_elim' ? __dlnsSiteText("frontend_pages.BracketAdmin_single_elim") : e.format})
            </option>
          ))}
        </select>
        <button type="button" onClick={() => setCreating(true)} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_New_event")}</button>
        {event && !creating && !editing && (
          <button type="button" onClick={() => { setEditing(true); setSelectedId(''); }} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketAdmin_Edit_event_2")}</button>
        )}
        {event && !creating && (
          confirmDelete ? (
            <span className="flex items-center gap-2 text-xs text-gray-300">{__dlnsSiteText("frontend_pages.BracketAdmin_Delete_this_bracket_Games_already_in_stats_stay")}<button type="button" onClick={() => { setConfirmDelete(false); deleteEvent(); }} className="px-2 py-1 rounded border border-red-500/60 text-red-200">{__dlnsSiteText("frontend_pages.BracketAdmin_Delete")}</button>
              <button type="button" onClick={() => setConfirmDelete(false)} className="px-2 py-1 rounded border border-gray-600">{__dlnsSiteText("frontend_pages.BracketAdmin_Keep")}</button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="text-xs px-3 py-2 rounded border border-red-500/40 text-red-300 hover:bg-red-700/20">{__dlnsSiteText("frontend_pages.BracketAdmin_Delete_bracket")}</button>
          )
        )}
      </div>

      {creating ? (
        <CreateEvent
          defaultBanPattern={events[0]?.ban_pattern}
          defaultBansPerTeam={events[0]?.bans_per_team}
          onCancel={events.length ? () => setCreating(false) : null}
          onCreated={async (ev, warning) => {
            setCreating(false);
            setNotice(warning || '');
            await loadEvents();
            setEventId(ev.id);
            setEvent(ev);
          }}
        />
      ) : event ? (
        <div className="space-y-6">
          <section className={sectionCls}>
            <h2 className="text-sm font-semibold text-white uppercase tracking-wider">
              {event.title}
              {event.week != null ? __dlnsSiteText("frontend_pages.BracketAdmin_Week_value1_2", { value1: `${event.week}` }) : ''}
              {event.region ? ` · ${event.region}` : ''}
            </h2>
            <p className="text-xs text-gray-400">{__dlnsSiteText("frontend_pages.BracketAdmin_Click_a_series_to_enter_its_games")}</p>
            <Board event={event} selectedId={selectedId} onSelect={(id) => { setSelectedId(id); setEditing(false); }} />
          </section>
          {editing ? (
            <div className="max-w-3xl">
              <EventEditor
                event={event}
                onClose={() => setEditing(false)}
                onDemosParsed={demosParsed}
                onChanged={async () => {
                  await loadEvent(event.id);
                  await loadEvents();
                }}
              />
            </div>
          ) : selected ? (
            <div className="max-w-3xl"><SeriesEditor event={event} series={selected} onSaved={() => loadEvent(event.id)} onDemosParsed={demosParsed} /></div>
          ) : (
            <section className={`${sectionCls} text-sm text-gray-400`}>{__dlnsSiteText("frontend_pages.BracketAdmin_Pick_a_series_above_to_add_match_IDs_VODs_or_a_")}</section>
          )}
        </div>
      ) : null}
    </div>
  );
}
