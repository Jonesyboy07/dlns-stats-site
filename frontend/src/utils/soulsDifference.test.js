import { describe, expect, it } from 'vitest';
import {
  DEMO_DIFF_STEP_S,
  diffCaption,
  diffPoints,
  diffSourceNote,
  formatClock,
  resample,
  withZeroCrossings,
} from './soulsDifference.js';

const perSecond = (lengthS, leadAt) =>
  Array.from({ length: lengthS + 1 }, (_, t) => ({ timeS: t, lead: leadAt(t), souls: [0, 0] }));

describe('formatClock', () => {
  it('reads minutes and seconds', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(2391)).toBe('39:51');
  });
});

describe('diffPoints', () => {
  it('thins a demo to one point every step, keeping the end', () => {
    const points = diffPoints(perSecond(95, (t) => t * 10), 'demo');
    expect(points.map((p) => p.timeS)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95]);
    expect(points[3]).toEqual({ timeS: 30, lead: 300 });
    expect(DEMO_DIFF_STEP_S).toBe(10);
  });

  it('keeps every snapshot', () => {
    const snaps = [{ timeS: 180, lead: -1000 }, { timeS: 480, lead: 2000 }];
    expect(diffPoints(snaps, 'snapshot')).toEqual(snaps);
  });

  it('draws nothing without a series', () => {
    expect(diffPoints([], 'demo')).toEqual([]);
    expect(diffPoints(null, 'snapshot')).toEqual([]);
  });
});

describe('withZeroCrossings', () => {
  it('adds the moment the line crosses zero between two readings', () => {
    const out = withZeroCrossings([{ timeS: 1500, lead: 12000 }, { timeS: 2100, lead: -24000 }]);
    expect(out).toHaveLength(3);
    expect(out[1]).toEqual({ timeS: 1700, lead: 0, crossing: true });
  });

  it('leaves a lead that only touches zero alone', () => {
    const points = [{ timeS: 0, lead: 0 }, { timeS: 60, lead: 500 }, { timeS: 120, lead: 0 }];
    expect(withZeroCrossings(points)).toEqual(points);
  });
});

describe('resample', () => {
  it('reads the last value at or before each step, plus the end', () => {
    const points = [{ timeS: 0, lead: 1 }, { timeS: 90, lead: 2 }, { timeS: 150, lead: 3 }];
    expect(resample(points, 60)).toEqual([
      { timeS: 0, lead: 1 },
      { timeS: 60, lead: 1 },
      { timeS: 120, lead: 2 },
      { timeS: 150, lead: 3 },
    ]);
  });
});

describe('diffCaption', () => {
  it('names the last change of lead and the largest swing', () => {
    const snaps = [
      { timeS: 300, lead: -2000 },
      { timeS: 600, lead: -1000 },
      { timeS: 900, lead: 4000 },
      { timeS: 1200, lead: 9000 },
      { timeS: 1500, lead: -6000 },
    ];
    expect(diffCaption(snaps, 'Amber Team', 'Sapphire Team', 'snapshot')).toBe(
      'Amber Team led until 25:00; largest swing 20:00–25:00',
    );
  });

  it('does not let seconds of noise split a demo swing', () => {
    // A steady climb with a 100-soul wobble every 7 seconds.
    const series = perSecond(1200, (t) => 1000 + t * 20 - (t % 7 === 0 ? 100 : 0));
    expect(diffCaption(diffPoints(series, 'demo'), 'A', 'B', 'demo')).toBe('largest swing 0:00–20:00');
  });

  it('says nothing about a single reading', () => {
    expect(diffCaption([{ timeS: 0, lead: 5 }], 'A', 'B', 'snapshot')).toBeNull();
  });
});

describe('diffSourceNote', () => {
  it('says the chart is from the replay', () => {
    expect(diffSourceNote([], 'demo')).toContain('parsed replay');
  });

  it('says snapshots are snapshots, with their spacing', () => {
    const snaps = [0, 300, 600, 900].map((timeS) => ({ timeS, lead: 0 }));
    const note = diffSourceNote(snaps, 'snapshot');
    expect(note).toContain('Snapshots 5 min apart');
    expect(note).toContain('no replay parsed');
  });

  it('gives the range when the spacing changes during the match', () => {
    const snaps = [180, 360, 540, 840, 1140].map((timeS) => ({ timeS, lead: 0 }));
    expect(diffSourceNote(snaps, 'snapshot')).toContain('Snapshots 3–5 min apart');
  });

  it('has nothing to say without souls', () => {
    expect(diffSourceNote([], null)).toBeNull();
  });
});
