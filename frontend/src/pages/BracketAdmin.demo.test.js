import { afterEach, describe, expect, it, vi } from 'vitest';
import { demoRefreshAction, demoStatusLine, followDemo, followDemoInto } from './BracketAdmin.jsx';

const jobResponse = (body) => ({
  status: 200,
  ok: true,
  headers: { get: () => 'application/json' },
  json: async () => ({ ok: true, ...body }),
});

describe('demoStatusLine', () => {
  it('says nothing before the first attempt', () => {
    expect(demoStatusLine(null)).toBeNull();
    expect(demoStatusLine({})).toBeNull();
  });

  it('names where a parsed demo came from', () => {
    expect(demoStatusLine({ status: 'ok', source: 'valve' })).toMatchObject({ tone: 'ok', text: expect.stringContaining('from Valve') });
    expect(demoStatusLine({ status: 'ok', source: 'cdn' }).text).toContain('from the replay share');
  });

  it('points a missing demo to where a later upload shows up', () => {
    expect(demoStatusLine({ status: 'no_demo' })).toMatchObject({ tone: 'warn', text: expect.stringContaining('Waiting for demos') });
  });

  it('says Valve has none only when Valve was asked', () => {
    expect(demoStatusLine({ status: 'no_demo', source: 'valve' }).text).toContain('Valve has none');

    const shareOnly = demoStatusLine({ status: 'no_demo', source: 'cdn' }).text;
    expect(shareOnly).toContain("Valve wasn't asked");
    expect(shareOnly).not.toContain('Valve has none');

    // Rows recorded before the search was: no claim about Valve either way.
    expect(demoStatusLine({ status: 'no_demo', source: null }).text).not.toMatch(/Valve/);
  });

  it('gives the error and the command to retry a failure', () => {
    const line = demoStatusLine({ status: 'failed', error: 'DemoParseError: timed out' }, '140001');
    expect(line.tone).toBe('error');
    expect(line.text).toContain('DemoParseError: timed out');
    expect(line.text).toContain('-demoparse 140001 -demoreparse true');
  });
});

describe('followDemo', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps reading the job until its demos are finished', async () => {
    const answers = [
      { status: 'done', demo: { status: 'running', message: 'Checking 2 games' } },
      { status: 'done', demo: { status: 'done', message: 'Demos: 2 parsed.' } },
    ];
    const fetchMock = vi.fn(async () => jobResponse(answers.shift()));
    vi.stubGlobal('fetch', fetchMock);
    const updates = [];

    const last = await followDemo('job-1', (d) => updates.push(d.demo.status), () => true, 0);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('/admin/match/job/job-1');
    expect(updates).toEqual(['running', 'done']);
    expect(last.demo.message).toBe('Demos: 2 parsed.');
  });

  it('stops without updating once the editor has closed', async () => {
    let alive = true;
    const fetchMock = vi.fn(async () => {
      alive = false;
      return jobResponse({ status: 'done', demo: { status: 'running' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onUpdate = vi.fn();

    await followDemo('job-2', onUpdate, () => alive, 0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('gives up quietly when the job can no longer be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await expect(followDemo('job-3', vi.fn(), () => true, 0)).resolves.toBeNull();
  });
});

describe('followDemoInto', () => {
  afterEach(() => vi.unstubAllGlobals());

  const stubJob = (answers) => vi.stubGlobal('fetch', vi.fn(async () => jobResponse(answers.shift())));

  it('updates the job box and tells the page when parsing ends', async () => {
    stubJob([
      { status: 'done', demo: { status: 'running' } },
      { status: 'done', demo: { status: 'done', message: 'Demos: 1 parsed.' } },
    ]);
    const followRef = { current: 0 };
    const setJob = vi.fn();
    const onDone = vi.fn();
    await followDemoInto('job-4', followRef, setJob, onDone, 0);
    expect(setJob).toHaveBeenCalledTimes(2);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0][0].demo.message).toBe('Demos: 1 parsed.');
  });

  it('still tells the page after the editor closed, without touching its job box', async () => {
    const followRef = { current: 0 };
    const answers = [
      { status: 'done', demo: { status: 'running' } },
      { status: 'done', demo: { status: 'done', message: 'Demos: 2 parsed.' } },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => {
      const answer = answers.shift();
      if (answer.demo.status === 'done') followRef.current += 1; // closed before the end
      return jobResponse(answer);
    }));
    const setJob = vi.fn();
    const onDone = vi.fn();
    await followDemoInto('job-5', followRef, setJob, onDone, 0);
    expect(setJob).toHaveBeenCalledTimes(1); // only while it was open
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('does not report an end it never saw', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const onDone = vi.fn();
    await followDemoInto('job-6', { current: 0 }, vi.fn(), onDone, 0);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('demoRefreshAction', () => {
  it('reloads the event still shown', () => {
    expect(demoRefreshAction({ parsedEventId: 'w60', shownEventId: 'w60', eventFormOpen: false })).toBe('load');
  });

  it('waits for an open event form rather than resetting it', () => {
    expect(demoRefreshAction({ parsedEventId: 'w60', shownEventId: 'w60', eventFormOpen: true })).toBe('defer');
  });

  it('leaves alone an event no longer shown', () => {
    expect(demoRefreshAction({ parsedEventId: 'w60', shownEventId: 'w61', eventFormOpen: false })).toBe('ignore');
    expect(demoRefreshAction({ parsedEventId: null, shownEventId: '', eventFormOpen: false })).toBe('ignore');
  });
});
