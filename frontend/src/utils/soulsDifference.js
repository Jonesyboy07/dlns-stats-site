/**
 * The Graphs tab's Souls Difference chart: Amber-minus-Sapphire souls over the match.
 *
 * It draws the same series as the timeline (`timelineSoulLead` in MatchDetail): every
 * second from the parsed replay when there is one, else the stats snapshots, minutes
 * apart. The two are told apart on the chart, the same way the timeline labels them.
 */
import { pointAt } from './matchTimelineLanes.js';

/** A parsed replay is drawn one point per this many seconds: every swing, few points. */
export const DEMO_DIFF_STEP_S = 10;

/** Swings in the caption are read on this grid, so a few seconds of noise can't split one. */
export const SWING_GRID_S = 60;

/** "39:51" from seconds. */
export function formatClock(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The points to draw, `[{timeS, lead}]`. A demo's per-second series is thinned to one
 * point every DEMO_DIFF_STEP_S (keeping the last); snapshots are drawn as they are.
 */
export function diffPoints(series, source) {
  if (!series?.length) return [];
  if (source !== 'demo') return series.map((p) => ({ timeS: p.timeS, lead: p.lead }));
  const out = [];
  let next = -Infinity;
  for (const p of series) {
    if (p.timeS >= next) {
      out.push({ timeS: p.timeS, lead: p.lead });
      next = p.timeS + DEMO_DIFF_STEP_S;
    }
  }
  const last = series[series.length - 1];
  if (out[out.length - 1].timeS !== last.timeS) out.push({ timeS: last.timeS, lead: last.lead });
  return out;
}

/**
 * `points` with a zero-lead point added wherever the lead changes hands, at the moment
 * the straight line between the two readings crosses zero. The team fills are drawn
 * from the same points, so each one meets the line exactly where the lead flips
 * instead of running on to the next reading.
 */
export function withZeroCrossings(points) {
  const out = [];
  points.forEach((p, i) => {
    const prev = points[i - 1];
    if (prev && ((prev.lead > 0 && p.lead < 0) || (prev.lead < 0 && p.lead > 0))) {
      const f = prev.lead / (prev.lead - p.lead);
      out.push({ timeS: prev.timeS + f * (p.timeS - prev.timeS), lead: 0, crossing: true });
    }
    out.push(p);
  });
  return out;
}

/** `points` read every `stepS` seconds (the last reading at or before each), plus the end. */
export function resample(points, stepS) {
  if (!points?.length) return [];
  const end = points[points.length - 1].timeS;
  const out = [];
  for (let t = points[0].timeS; t < end; t += stepS) out.push({ timeS: t, lead: pointAt(points, t).lead });
  out.push({ timeS: end, lead: points[points.length - 1].lead });
  return out;
}

/**
 * E.g. "Buff Enjoyers led until 35:00; largest swing 30:00–39:51", or null.
 *
 * The last change of lead, and the biggest run of the lead moving one way. A demo is
 * read on a one-minute grid first: second by second, every brief dip would end a run.
 */
export function diffCaption(points, amberName, sapphireName, source) {
  const grid = source === 'demo' ? resample(points, SWING_GRID_S) : points || [];
  if (grid.length < 2) return null;
  const diff = grid.map((p) => p.lead);
  const at = (i) => formatClock(grid[i].timeS);

  let lastCross = -1;
  for (let i = 1; i < diff.length; i += 1) {
    const a = diff[i - 1];
    const b = diff[i];
    if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) lastCross = i;
  }
  const parts = [];
  if (lastCross > 0) {
    const before = diff[lastCross - 1];
    if (before < 0 && sapphireName) parts.push(`${sapphireName} led until ${at(lastCross)}`);
    else if (before >= 0 && amberName) parts.push(`${amberName} led until ${at(lastCross)}`);
  }

  const run = (sign) => {
    let best = { start: 0, end: 0, sum: 0 };
    let start = 0;
    let sum = 0;
    for (let i = 1; i < diff.length; i += 1) {
      const d = (diff[i] - diff[i - 1]) * sign;
      if (d > 0) {
        sum += d;
        if (sum > best.sum) best = { start, end: i, sum };
      } else {
        sum = 0;
        start = i;
      }
    }
    return best;
  };
  const rise = run(1);
  const fall = run(-1);
  const swing = rise.sum >= fall.sum ? rise : fall;
  if (swing.sum > 0 && swing.end > swing.start) parts.push(`largest swing ${at(swing.start)}–${at(swing.end)}`);
  return parts.length ? parts.join('; ') : null;
}

/** The line under the chart saying what it is drawn from. */
export function diffSourceNote(series, source) {
  if (source === 'demo') return `From the parsed replay, every ${DEMO_DIFF_STEP_S} seconds.`;
  if (source !== 'snapshot') return null;
  // Older matches mix spacings (every 3 min early, every 5 later), so give the range.
  const gaps = [];
  for (let i = 1; i < (series || []).length; i += 1) {
    const minutes = Math.round((series[i].timeS - series[i - 1].timeS) / 60);
    if (minutes > 0) gaps.push(minutes);
  }
  const low = Math.min(...gaps);
  const high = Math.max(...gaps);
  const spacing = !gaps.length ? 'minutes apart' : low === high ? `${low} min apart` : `${low}–${high} min apart`;
  return `Snapshots ${spacing} (no replay parsed for this match): the dots are the readings, and swings between them aren't shown.`;
}
