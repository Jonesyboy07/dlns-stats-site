import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, Board, followDemo, formatDuration, formatStart, useHeroes } from './BracketAdmin.jsx';
import HeroIcon from '../components/HeroIcon.jsx';
import {
  MAX_PARSE_NOW,
  demoCell,
  eventLabel,
  indexAge,
  overviewSummary,
  parseAllIds,
  splitWaiting,
} from '../utils/demoTracking.js';

const sectionCls = 'rounded-xl border border-gray-700/60 bg-gray-800/20 p-4 md:p-5 space-y-4';
const btnGhost = 'text-xs px-3 py-2 rounded border border-gray-600 text-gray-200 hover:bg-gray-700/40 disabled:opacity-50';
const btnPrimary = 'text-xs px-3 py-2 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50';
const btnSmall = 'text-[11px] px-2 py-0.5 rounded border border-sky-500/60 text-sky-200 hover:bg-sky-900/40 disabled:opacity-50';

const DEMO_TONES = {
  ok: 'text-emerald-300',
  arrived: 'text-sky-300 font-semibold',
  warn: 'text-amber-300',
  error: 'text-red-300',
  muted: 'text-gray-500',
};

// The rest of the waiting list (no replay anywhere yet) can run to hundreds of old games.
const REST_PREVIEW = 20;

const STATUS_STYLES = {
  done: 'bg-emerald-900/50 text-emerald-200',
  live: 'bg-sky-900/50 text-sky-200',
  dq: 'bg-orange-900/50 text-orange-200',
  bye: 'bg-gray-700/60 text-gray-300',
  pending: 'bg-gray-700/60 text-gray-400',
};

const FORMAT_NAMES = { gauntlet: 'Gauntlet', single_elim: 'Single elimination' };

const eventFromUrl = () => {
  try {
    return new URLSearchParams(window.location.search).get('event') || '';
  } catch {
    return '';
  }
};

const teamName = (series, slot) => series[slot] || (slot === 'team_a' ? 'Team A' : 'Team B');

// Games after a DQ (or every game, when played games are voided) don't count.
const isVoided = (outcome, gameNo) =>
  outcome?.type === 'dq' && (outcome.played_games === 'void' || gameNo > Number(outcome.after_game || 0));

function BanLine({ bans, series, heroes, roundBased }) {
  const perRound = 2;
  const groups = roundBased
    ? Array.from({ length: Math.max(1, Math.ceil(bans.length / perRound)) }, (_, i) => ({
        label: `Round ${i + 1}`,
        bans: bans.filter((b) => b.order > i * perRound && b.order <= (i + 1) * perRound),
      })).filter((group) => group.bans.length)
    : [{ label: __dlnsSiteText("frontend_pages.BracketView_Bans"), bans }];
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-300">
      {groups.map((group) => (
        <div key={group.label} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-gray-500 uppercase tracking-wider">{group.label}</span>
          {group.bans.map((b) => {
            const name = heroes[b.hero_id] || `Hero ${b.hero_id}`;
            return (
              <span key={b.order} className="flex items-center gap-1" title={`Ban ${b.order}: ${teamName(series, b.team)} banned ${name}`}>
                <span className="font-mono text-gray-500">{b.order}.</span>
                <HeroIcon name={heroes[b.hero_id]} size="h-5 w-5" />
                <span>{name}</span>
                <span className={b.team === 'team_a' ? 'text-sky-300' : 'text-rose-300'}>({teamName(series, b.team)})</span>
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// One game's demo state, with Parse now when its replay is on the share.
function DemoCell({ game, parsing, onParse }) {
  const cell = demoCell(game);
  if (!cell) return <span className="text-gray-500">-</span>;
  const busy = parsing?.has(game.match_id);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={DEMO_TONES[cell.tone]} title={cell.detail || undefined}>
        {cell.label}
      </span>
      {cell.canParse && onParse && (
        <button type="button" disabled={busy} onClick={() => onParse([game.match_id])} className={btnSmall}>
          {busy ? __dlnsSiteText("frontend_pages.BracketView_Parsing") : cell.tone === 'error' ? __dlnsSiteText("frontend_pages.BracketView_Retry") : __dlnsSiteText("frontend_pages.BracketView_Parse_now")}
        </button>
      )}
    </div>
  );
}

function GamesTable({ series, heroes, roundBased, parsing, onParse }) {
  const games = series.games || [];
  if (!games.length) return <p className="text-xs text-gray-500">{__dlnsSiteText("frontend_pages.BracketView_No_games_entered_yet")}</p>;
  return (
    <div className="scroll-thin overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-gray-500">
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Game")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Match_ID")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Winner")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_In_stats")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Length")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Played")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Demo")}</th>
            <th className="py-1 font-normal">{__dlnsSiteText("frontend_pages.BracketView_VOD")}</th>
          </tr>
        </thead>
        <tbody>
          {games.map((g, i) => {
            const voided = isVoided(series.outcome, i + 1);
            // The stored pick and the stats DB should agree; flag it if they don't.
            const mismatch = g.winner && g.result && g.winner !== g.result;
            return (
              <React.Fragment key={i}>
              <tr className={`border-t border-gray-700/50 ${voided ? 'opacity-50' : ''}`}>
                <td className="py-1.5 pr-3 font-mono text-gray-300">
                  {i + 1}
                  {voided && <span className="ml-1 text-[11px] text-orange-300">{__dlnsSiteText("frontend_pages.BracketView_void")}</span>}
                </td>
                <td className="py-1.5 pr-3 font-mono">
                  {g.forfeit ? (
                    <span className="text-gray-400">{__dlnsSiteText("frontend_pages.BracketView_Forfeit")}</span>
                  ) : g.unavailable ? (
                    <span className="text-yellow-300" title={__dlnsSiteText("frontend_pages.BracketView_Private_or_unfetchable_counted_from_the_winner_p")}>{__dlnsSiteText("frontend_pages.BracketView_N_A")}{g.match_id ? ` · ${g.match_id}` : ''}
                    </span>
                  ) : g.match_id ? (
                    <a href={`/match/${g.match_id}`} className="text-emerald-300 hover:underline">
                      {g.match_id}
                    </a>
                  ) : (
                    <span className="text-gray-500">{__dlnsSiteText("frontend_pages.BracketView_none")}</span>
                  )}
                </td>
                <td className="py-1.5 pr-3 text-gray-100">
                  {g.winner ? teamName(series, g.winner) : <span className="text-gray-500">{__dlnsSiteText("frontend_pages.BracketView_not_picked")}</span>}
                  {mismatch && (
                    <div className="text-[11px] text-amber-300">{__dlnsSiteText("frontend_pages.BracketView_Stats_say")}{teamName(series, g.result)}{__dlnsSiteText("frontend_pages.BracketView_won")}</div>
                  )}
                </td>
                <td className="py-1.5 pr-3">
                  {g.ingested ? (
                    <span className="text-emerald-300">{g.forfeit || g.unavailable ? __dlnsSiteText("frontend_pages.BracketView_Result_only") : __dlnsSiteText("frontend_pages.BracketView_Yes")}</span>
                  ) : (
                    <span className="text-amber-300">{__dlnsSiteText("frontend_pages.BracketView_Not_yet")}</span>
                  )}
                </td>
                <td className="py-1.5 pr-3 font-mono text-gray-300">{formatDuration(g.duration_s) || '-'}</td>
                <td className="py-1.5 pr-3 text-gray-300 whitespace-nowrap">{(!g.forfeit && !g.unavailable && formatStart(g.start_time)) || '-'}</td>
                <td className="py-1.5 pr-3 whitespace-nowrap">
                  <DemoCell game={g} parsing={parsing} onParse={onParse} />
                </td>
                <td className="py-1.5">
                  {g.vod ? (
                    <a href={g.vod} target="_blank" rel="noreferrer" className="text-emerald-300 hover:underline">{__dlnsSiteText("frontend_pages.BracketView_Link")}</a>
                  ) : (
                    <span className="text-gray-500">-</span>
                  )}
                </td>
              </tr>
              {g.bans?.length > 0 && (
                <tr className={voided ? 'opacity-50' : ''}>
                  <td />
                  <td colSpan={7} className="pb-1.5">
                    <BanLine bans={g.bans} series={series} heroes={heroes} roundBased={roundBased} />
                  </td>
                </tr>
              )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SeriesDetail({ series, roundName, heroes, roundBased, parsing, onParse }) {
  const dq = series.outcome?.type === 'dq' ? series.outcome : null;
  const scoreless = series.status === 'pending' || series.status === 'bye';
  return (
    <section id={`series-${series.id}`} className={`${sectionCls} scroll-mt-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">
          {roundName} · <span className="font-mono text-gray-400">{series.id}</span>
        </h3>
        <div className="flex items-center gap-2 text-xs">
          <span className="px-2 py-0.5 rounded bg-gray-700/60 text-gray-200">{__dlnsSiteText("frontend_pages.BracketView_Bo")}{series.best_of}</span>
          <span className={`px-2 py-0.5 rounded ${STATUS_STYLES[series.status] || STATUS_STYLES.pending}`}>{series.status}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-baseline gap-3 text-lg">
        <span className={series.winner === 'team_a' ? 'font-bold text-white' : 'text-gray-300'}>{series.team_a || __dlnsSiteText("frontend_pages.BracketView_TBD")}</span>
        <span className="font-mono text-gray-400">
          {scoreless ? __dlnsSiteText("frontend_pages.BracketView_vs") : `${series.score_a} - ${series.score_b}`}
        </span>
        <span className={series.winner === 'team_b' ? 'font-bold text-white' : 'text-gray-300'}>{series.team_b || __dlnsSiteText("frontend_pages.BracketView_TBD_2")}</span>
        {series.winner_name && <span className="text-sm text-emerald-300">{series.winner_name}{__dlnsSiteText("frontend_pages.BracketView_advance")}</span>}
      </div>

      {dq && (
        <div className="text-sm rounded border-l-2 border-orange-400 bg-orange-900/20 px-3 py-2 text-orange-100">
          {teamName(series, dq.team)}{__dlnsSiteText("frontend_pages.BracketView_disqualified_after_game")}{dq.after_game}
          {dq.reason ? `: ${dq.reason}` : ''}{__dlnsSiteText("frontend_pages.BracketView_Played_games")}{dq.played_games === 'void' ? __dlnsSiteText("frontend_pages.BracketView_voided") : __dlnsSiteText("frontend_pages.BracketView_kept_in_stats")}.
        </div>
      )}

      {series.vod && (
        <div className="text-sm">
          <span className="text-gray-400">{__dlnsSiteText("frontend_pages.BracketView_Series_VOD")}</span>
          <a href={series.vod} target="_blank" rel="noreferrer" className="text-emerald-300 hover:underline break-all">
            {series.vod}
          </a>
        </div>
      )}

      <GamesTable series={series} heroes={heroes} roundBased={roundBased} parsing={parsing} onParse={onParse} />
    </section>
  );
}

function WaitingTable({ games, parsing, onParse, onPickEvent }) {
  return (
    <div className="scroll-thin overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-gray-500">
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Match_ID_2")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Event")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Series")}</th>
            <th className="py-1 pr-3 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Played_2")}</th>
            <th className="py-1 font-normal">{__dlnsSiteText("frontend_pages.BracketView_Demo_2")}</th>
          </tr>
        </thead>
        <tbody>
          {games.map((g) => (
            <tr key={g.match_id} className="border-t border-gray-700/50">
              <td className="py-1.5 pr-3 font-mono">
                <a href={`/match/${g.match_id}`} className="text-emerald-300 hover:underline">
                  {g.match_id}
                </a>
              </td>
              <td className="py-1.5 pr-3">
                <button type="button" onClick={() => onPickEvent(g.event_id)} className="text-left text-gray-200 hover:underline">
                  {eventLabel(g)}
                </button>
              </td>
              <td className="py-1.5 pr-3 text-gray-300">
                {g.team_a || __dlnsSiteText("frontend_pages.BracketView_TBD_3")}{__dlnsSiteText("frontend_pages.BracketView_vs_2")}{g.team_b || __dlnsSiteText("frontend_pages.BracketView_TBD_4")}
                <span className="text-xs text-gray-500">
                  {' · '}
                  {g.round_name ? `${g.round_name}, ` : ''}{__dlnsSiteText("frontend_pages.BracketView_game")}{g.game}
                </span>
              </td>
              <td className="py-1.5 pr-3 text-gray-300 whitespace-nowrap">{formatStart(g.start_time) || '-'}</td>
              <td className="py-1.5 whitespace-nowrap">
                <DemoCell game={{ ...g, ingested: true }} parsing={parsing} onParse={onParse} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// The Parse now job: what the server said it is doing, then how it went.
function ParseJobLine({ job }) {
  if (!job) return null;
  const demo = job.demo;
  if (job.status === 'error' || demo?.status === 'error') {
    return <div className="text-xs rounded border border-red-500/50 px-3 py-2 text-red-200">{demo?.message || job.message}</div>;
  }
  if (!demo || demo.status === 'running') {
    return (
      <div className="text-xs rounded border border-gray-700/60 px-3 py-2 text-gray-300">
        {demo?.message || job.message || __dlnsSiteText("frontend_pages.BracketView_Starting")}{__dlnsSiteText("frontend_pages.BracketView_About_25_seconds_a_game_you_can_leave_this_page")}</div>
    );
  }
  return <div className="text-xs rounded border border-emerald-500/40 px-3 py-2 text-emerald-200">{demo.message}</div>;
}

function WaitingDemos({ overview, error, job, parsing, onParse, onCheckShare, checkNote, onPickEvent }) {
  const [showAll, setShowAll] = useState(false);
  if (error) {
    return <section className={`${sectionCls} text-sm text-red-300`}>{__dlnsSiteText("frontend_pages.BracketView_Could_not_load_demo_status")}{error}</section>;
  }
  if (!overview) return <section className={`${sectionCls} text-sm text-gray-400`}>{__dlnsSiteText("frontend_pages.BracketView_Loading_demo_status")}</section>;

  const { arrived, rest } = splitWaiting(overview.waiting);
  const restShown = showAll ? rest : rest.slice(0, REST_PREVIEW);
  const index = overview.index || {};
  const busy = parsing.size > 0;
  return (
    <section className={sectionCls} aria-labelledby="demos-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="demos-heading" className="text-lg font-semibold text-white">{__dlnsSiteText("frontend_pages.BracketView_Waiting_for_demos")}</h2>
          <p className="text-xs text-gray-400 mt-1">{overviewSummary(overview)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-400">{__dlnsSiteText("frontend_pages.BracketView_Share_checked")}{indexAge(index.built_at)}
            {index.refreshing ? __dlnsSiteText("frontend_pages.BracketView_checking_now") : ''}
          </span>
          <button type="button" onClick={onCheckShare} disabled={index.refreshing} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketView_Check_the_share_now")}</button>
        </div>
      </div>
      {checkNote && <p className="text-xs text-gray-300">{checkNote}</p>}
      <ParseJobLine job={job} />

      {arrived.length > 0 ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-sky-200">{__dlnsSiteText("frontend_pages.BracketView_Replay_on_the_share")}{arrived.length})</h3>
            <button type="button" disabled={busy} onClick={() => onParse(parseAllIds(overview.waiting))} className={btnPrimary}>
              {busy ? __dlnsSiteText("frontend_pages.BracketView_Parsing_2") : __dlnsSiteText("frontend_pages.BracketView_Parse_all_value1", { value1: `${arrived.length > MAX_PARSE_NOW ? ` (first ${MAX_PARSE_NOW})` : ` ${arrived.length}`}` })}
            </button>
          </div>
          <WaitingTable games={arrived} parsing={parsing} onParse={onParse} onPickEvent={onPickEvent} />
        </div>
      ) : (
        <p className="text-sm text-gray-400">{__dlnsSiteText("frontend_pages.BracketView_No_new_replays_on_the_share_When_one_is_uploaded")}</p>
      )}

      {rest.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer text-sm text-gray-300">{__dlnsSiteText("frontend_pages.BracketView_Still_without_a_demo")}{rest.length})</summary>
          <p className="text-xs text-gray-400">{__dlnsSiteText("frontend_pages.BracketView_Not_on_the_replay_share_yet_Valve_deletes_its_co")}</p>
          <WaitingTable games={restShown} parsing={parsing} onParse={onParse} onPickEvent={onPickEvent} />
          {rest.length > restShown.length && (
            <button type="button" onClick={() => setShowAll(true)} className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketView_Show_all")}{rest.length}
            </button>
          )}
        </details>
      )}
    </section>
  );
}

export function BracketView() {
  const { heroes } = useHeroes();
  const [events, setEvents] = useState([]);
  const [eventId, setEventId] = useState(eventFromUrl);
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [overview, setOverview] = useState(null);
  const [overviewError, setOverviewError] = useState('');
  const [job, setJob] = useState(null);
  const [parsing, setParsing] = useState(() => new Set());
  const [checkNote, setCheckNote] = useState('');
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const eventIdRef = useRef(eventId);
  eventIdRef.current = eventId;

  const loadOverview = useCallback(() => {
    api('/demos', {}, 'Failed to load demo status')
      .then((data) => {
        if (!mounted.current) return;
        setOverview(data);
        setOverviewError('');
      })
      .catch((err) => mounted.current && setOverviewError(err.message));
  }, []);
  useEffect(() => { loadOverview(); }, [loadOverview]);
  // While the share is being re-read, look again every 15 s so new arrivals show up.
  useEffect(() => {
    if (!overview?.index?.refreshing) return undefined;
    const timer = setTimeout(loadOverview, 15000);
    return () => clearTimeout(timer);
  }, [overview, loadOverview]);

  const reloadEvent = useCallback(() => {
    const id = eventIdRef.current;
    if (!id) return;
    api(`/events/${encodeURIComponent(id)}`, {}, 'Failed to load event')
      .then((data) => mounted.current && id === eventIdRef.current && setEvent(data.event))
      .catch(() => {});
  }, []);

  const parseNow = useCallback(async (ids) => {
    if (!ids?.length) return;
    setParsing((prev) => new Set([...prev, ...ids]));
    setJob({ status: 'running', message: `Starting ${ids.length} game${ids.length === 1 ? '' : 's'}.` });
    try {
      const data = await api('/demos/parse', { method: 'POST', body: JSON.stringify({ match_ids: ids }) }, 'Could not start parsing');
      await followDemo(data.job_id, (update) => mounted.current && setJob(update), () => mounted.current);
    } catch (err) {
      if (mounted.current) setJob({ status: 'error', message: err.message });
    } finally {
      if (mounted.current) {
        setParsing((prev) => {
          const next = new Set(prev);
          ids.forEach((id) => next.delete(id));
          return next;
        });
        loadOverview();
        reloadEvent();
      }
    }
  }, [loadOverview, reloadEvent]);

  const checkShare = useCallback(async () => {
    try {
      const data = await api('/demos/check-share', { method: 'POST' }, 'Could not check the share');
      setCheckNote(data.message);
      loadOverview();
    } catch (err) {
      setCheckNote(err.message);
    }
  }, [loadOverview]);

  const pickEvent = (id) => {
    setEventId(id);
    document.getElementById('event-view')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  useEffect(() => {
    api('/events', {}, 'Failed to load events')
      .then((data) => {
        setEvents(data.events);
        setEventId((cur) => (data.events.some((e) => e.id === cur) ? cur : data.events[0]?.id || ''));
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!eventId) {
      setEvent(null);
      return;
    }
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('event', eventId);
      window.history.replaceState(null, '', url);
    } catch {
      // URL sync is a convenience only
    }
    api(`/events/${encodeURIComponent(eventId)}`, {}, 'Failed to load event')
      .then((data) => setEvent(data.event))
      .catch((err) => setError(err.message));
  }, [eventId]);

  const roundNames = useMemo(
    () => Object.fromEntries((event?.rounds || []).map((r) => [r.round, r.name])),
    [event],
  );
  // The series nothing feeds out of is the final; its winner is the champion.
  const final = event?.series?.find((s) => !s.winner_to);
  const seriesByRound = useMemo(
    () => [...(event?.series || [])].sort((a, b) => b.round - a.round || a.id.localeCompare(b.id, undefined, { numeric: true })),
    [event],
  );

  const jumpTo = (id) => document.getElementById(`series-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">{__dlnsSiteText("frontend_pages.BracketView_Submitted_brackets")}</h1>
          <p className="text-sm text-gray-400 mt-1">{__dlnsSiteText("frontend_pages.BracketView_Each_event_its_series_and_the_games_saved_to_the")}</p>
        </div>
        <a href="/admin/brackets/" className={btnGhost}>{__dlnsSiteText("frontend_pages.BracketView_Edit_brackets")}</a>
      </div>

      {error && <div className="text-sm text-red-300 rounded border border-red-500/40 px-3 py-2">{error}</div>}

      <WaitingDemos
        overview={overview}
        error={overviewError}
        job={job}
        parsing={parsing}
        onParse={parseNow}
        onCheckShare={checkShare}
        checkNote={checkNote}
        onPickEvent={pickEvent}
      />

      {loading ? (
        <p className="text-sm text-gray-400">{__dlnsSiteText("frontend_pages.BracketView_Loading")}</p>
      ) : !events.length ? (
        <section className={`${sectionCls} text-sm text-gray-400`}>{__dlnsSiteText("frontend_pages.BracketView_No_events_yet")}<a href="/admin/brackets/" className="text-emerald-300 hover:underline">{__dlnsSiteText("frontend_pages.BracketView_Create_one")}</a>.
        </section>
      ) : (
        <select
          id="view-event-pick"
          value={eventId}
          onChange={(e) => setEventId(e.target.value)}
          className="bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm"
        >
          {events.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
              {e.week != null ? __dlnsSiteText("frontend_pages.BracketView_Week_value1", { value1: `${e.week}` }) : ''}
              {e.region ? ` · ${e.region}` : ''}
            </option>
          ))}
        </select>
      )}

      {event && (
        <>
          <section id="event-view" className={`${sectionCls} scroll-mt-4`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold text-white">
                {event.title}
                {event.week != null ? __dlnsSiteText("frontend_pages.BracketView_Week_value1_2", { value1: `${event.week}` }) : ''}
                {event.region ? ` · ${event.region}` : ''}
              </h2>
              <span className="text-xs text-gray-400">{FORMAT_NAMES[event.format] || event.format}</span>
            </div>
            {final?.winner_name && (
              <p className="text-sm text-emerald-300">{__dlnsSiteText("frontend_pages.BracketView_Champion")}<b>{final.winner_name}</b>
              </p>
            )}
            <p className="text-xs text-gray-400">{__dlnsSiteText("frontend_pages.BracketView_Click_a_series_to_jump_to_its_games")}</p>
            <Board event={event} selectedId="" onSelect={jumpTo} />
          </section>

          <div className="space-y-4">
            {seriesByRound.map((s) => (
              <SeriesDetail
                key={s.id}
                series={s}
                heroes={heroes}
                roundBased={(s.ban_pattern || event.ban_pattern) === 'ROUND'}
                roundName={roundNames[s.round] || `Round ${s.round}`}
                parsing={parsing}
                onParse={parseNow}
              />
            ))}
          </div>

          <details className={sectionCls}>
            <summary className="cursor-pointer text-sm text-gray-300">{__dlnsSiteText("frontend_pages.BracketView_Raw_data_as_computed_from_brackets_json_and_the_")}</summary>
            <pre className="scroll-thin text-xs text-gray-300 overflow-x-auto max-h-[32rem]">{JSON.stringify(event, null, 2)}</pre>
          </details>
        </>
      )}
    </div>
  );
}
