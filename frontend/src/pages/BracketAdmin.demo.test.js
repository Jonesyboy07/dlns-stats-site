import { afterEach, describe, expect, it, vi } from 'vitest';
import { demoStatusLine, followDemo } from './BracketAdmin.jsx';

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

  it('explains that a missing demo is checked again', () => {
    expect(demoStatusLine({ status: 'no_demo' })).toMatchObject({ tone: 'warn', text: expect.stringContaining('checks again') });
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
