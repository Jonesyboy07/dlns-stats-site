import { describe, expect, it } from 'vitest';
import {
  MAX_PARSE_NOW,
  demoCell,
  eventLabel,
  indexAge,
  overviewSummary,
  parseAllIds,
  splitWaiting,
} from './demoTracking.js';

const saved = (extra) => ({ match_id: 1, ingested: true, ...extra });

describe('demoCell', () => {
  it('has nothing to say about games that can have no demo', () => {
    expect(demoCell(saved({ forfeit: true }))).toBeNull();
    expect(demoCell(saved({ unavailable: true }))).toBeNull();
    expect(demoCell({ match_id: 1, ingested: false })).toBeNull();
  });

  it('names where a parsed demo came from', () => {
    expect(demoCell(saved({ demo: { status: 'ok', source: 'cdn' } }))).toMatchObject({
      label: 'Parsed',
      tone: 'ok',
      detail: 'from the replay share',
      canParse: false,
    });
  });

  it('offers Parse now once the replay is on the share', () => {
    const cell = demoCell(saved({ demo: { status: 'no_demo', source: 'cdn' }, on_share: true }));
    expect(cell).toMatchObject({ label: 'Replay on share', tone: 'arrived', canParse: true });
  });

  it('treats a never-checked game on the share as arrived too', () => {
    expect(demoCell(saved({ demo: null, on_share: true })).canParse).toBe(true);
  });

  it('keeps a missing demo without a button until the replay arrives', () => {
    expect(demoCell(saved({ demo: { status: 'no_demo' }, on_share: false }))).toMatchObject({
      label: 'No demo yet',
      canParse: false,
    });
    expect(demoCell(saved({ demo: null }))).toMatchObject({ label: 'Not checked', canParse: false });
  });

  it('shows a failure, retryable only when the share has a copy', () => {
    const failed = { status: 'failed', error: 'DemoParseError: timed out' };
    expect(demoCell(saved({ demo: failed }))).toMatchObject({ label: 'Failed', detail: failed.error, canParse: false });
    expect(demoCell(saved({ demo: failed, on_share: true })).canParse).toBe(true);
  });
});

describe('eventLabel', () => {
  it('joins title, week and region', () => {
    expect(eventLabel({ event_title: 'Night Shift APAC', week: 3, region: 'APAC' })).toBe('Night Shift APAC · Week 3 · APAC');
    expect(eventLabel({ title: 'Fight Night', week: 0, region: '' })).toBe('Fight Night · Week 0');
  });
});

describe('indexAge', () => {
  const now = 1_800_000_000 * 1000;
  it('reads in the largest sensible unit', () => {
    expect(indexAge(null, now)).toBe('never');
    expect(indexAge(1_800_000_000 - 20, now)).toBe('just now');
    expect(indexAge(1_800_000_000 - 12 * 60, now)).toBe('12 min ago');
    expect(indexAge(1_800_000_000 - 3 * 3600, now)).toBe('3 h ago');
    expect(indexAge(1_800_000_000 - 3 * 86400, now)).toBe('3 days ago');
  });
});

describe('the waiting list', () => {
  const waiting = [
    { match_id: 10, on_share: true },
    { match_id: 11, on_share: false },
    { match_id: 12, on_share: true },
  ];

  it('splits arrivals from the rest, keeping order', () => {
    const { arrived, rest } = splitWaiting(waiting);
    expect(arrived.map((g) => g.match_id)).toEqual([10, 12]);
    expect(rest.map((g) => g.match_id)).toEqual([11]);
  });

  it('Parse all sends the arrivals only, capped', () => {
    expect(parseAllIds(waiting)).toEqual([10, 12]);
    const many = Array.from({ length: MAX_PARSE_NOW + 5 }, (_, i) => ({ match_id: i + 1, on_share: true }));
    expect(parseAllIds(many)).toHaveLength(MAX_PARSE_NOW);
  });

  it('summarises the counts', () => {
    expect(overviewSummary({ parsed: 29, waiting, arrived: 2 })).toBe('29 parsed · 3 without a demo · 2 with a replay on the share now');
    expect(overviewSummary({ parsed: 5, waiting: [], arrived: 0 })).toBe('5 parsed · 0 without a demo');
  });
});
