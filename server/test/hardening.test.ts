import { beforeEach, describe, expect, it } from 'vitest';
import { dayMinute } from '../src/dates';
import { D1TaskStore, isMissingSchema } from '../src/d1-store';
import { handleRequest } from '../src/index';
import { HOMEWORK_KEY } from '../src/homework';
import { MemoryTaskStore } from './memory-store';

const TOKEN = 'test-token-0123456789abcdef';
const NOW = new Date('2026-10-02T05:30:00Z'); // the evening of 2026-10-01 in Los Angeles
const env = { API_TOKEN: TOKEN, PLANNER_TZ: 'America/Los_Angeles' };
let store: MemoryTaskStore;
beforeEach(() => {
  store = new MemoryTaskStore();
});

const call = (path: string, init: RequestInit = {}) =>
  handleRequest(new Request('https://planner.test' + path, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers as object) } }), env, store, NOW);
const send = (method: string, path: string, body?: unknown, raw?: string) =>
  call(path, { method, headers: { 'Content-Type': 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
async function tool(name: string, args: unknown) {
  const res = await send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return (await res.json()) as any;
}

describe('4am day boundary ordering', () => {
  it('dayMinute puts 00:00-03:59 after 23:59', () => {
    expect(dayMinute('03:59')).toBeGreaterThan(dayMinute('23:59'));
    expect(dayMinute('00:00')).toBeGreaterThan(dayMinute('23:59'));
    expect(dayMinute('04:00')).toBeLessThan(dayMinute('04:01'));
  });
  it('lists a day with after-midnight tasks at the end, untimed last of all', async () => {
    for (const [title, start] of [['late', '00:30'], ['evening', '23:00'], ['morning', '08:00'], ['pre-dawn', '03:59'], ['free', null]] as const) {
      await store.add('2026-10-01', 'A', { title, tag: 'school', start, minutes: 10, notes: null, siteKey: null, commitment: null });
    }
    const res = await call('/api/tasks?date=2026-10-01');
    const titles = ((await res.json()) as any).tasks.map((t: any) => t.title);
    expect(titles).toEqual(['morning', 'evening', 'late', 'pre-dawn', 'free']);
  });
});

describe('database errors are not swallowed', () => {
  const failing = (message: string) =>
    new D1TaskStore({ prepare: () => ({ bind() { return this; }, all: async () => { throw new Error(message); }, run: async () => { throw new Error(message); } }) } as unknown as D1Database);
  it('treats only "no such table" as an empty list', async () => {
    expect(isMissingSchema(new Error('D1_ERROR: no such table: gym_sessions: SQLITE_ERROR'))).toBe(true);
    expect(isMissingSchema(new Error('D1_ERROR: network connection lost'))).toBe(false);
    expect(await failing('D1_ERROR: no such table: gym_sessions').listGym('2026-01-01')).toEqual([]);
  });
  it('rethrows any other failure (gym, music, watch, events, experiments)', async () => {
    const s = failing('D1_ERROR: network connection lost');
    await expect(s.listGym('x')).rejects.toThrow('network');
    await expect(s.listMusic('x')).rejects.toThrow('network');
    await expect(s.listWatch('x')).rejects.toThrow('network');
    await expect(s.listEvents(5)).rejects.toThrow('network');
    await expect(s.listMusicExperiments()).rejects.toThrow('network');
  });
});

describe('optimistic concurrency on blobs', () => {
  it('an interleaved homework write is not lost (the first writer retries)', async () => {
    let interfered = false;
    const realGet = store.getMeta.bind(store);
    store.getMeta = async (key: string) => {
      const value = await realGet(key);
      if (key === HOMEWORK_KEY && !interfered) {
        interfered = true; // another writer lands between this read and this write
        await store.setMeta(HOMEWORK_KEY, JSON.stringify([{ id: 'other', title: 'Other', done: false, created_at: 1 }]));
      }
      return value;
    };
    const res = await send('PUT', '/api/homework/mine', { title: 'Mine' });
    expect(res.status).toBe(200);
    const ids = JSON.parse((await store.getMeta(HOMEWORK_KEY))!).map((i: any) => i.id).sort();
    expect(ids).toEqual(['mine', 'other']);
  });
  it('answers 409 when it keeps losing', async () => {
    store.casMeta = async () => false;
    const res = await send('PUT', '/api/homework/mine', { title: 'Mine' });
    expect(res.status).toBe(409);
  });
  it('an interleaved MCP note write keeps both notes', async () => {
    let interfered = false;
    const realGet = store.getMeta.bind(store);
    store.getMeta = async (key: string) => {
      const value = await realGet(key);
      if (key.includes('note') && !interfered && value === null) {
        interfered = true;
        await store.setMeta(key, JSON.stringify([{ id: 'x1', date: '2026-10-01', text: 'first' }]));
      }
      return value;
    };
    const res = await send('PUT', '/api/music-notes/x2', { text: 'second' });
    expect(res.status).toBe(200);
    const list = (await (await send('GET', '/api/music-notes')).json()) as any;
    expect(list.notes.map((n: any) => n.id).sort()).toEqual(['x1', 'x2']);
  });
});

describe('task deletes are logged', () => {
  it('REST delete', async () => {
    const t = await store.add('2026-10-01', 'A', { title: 'Gone', tag: 'school', start: null, minutes: null, notes: null, siteKey: null, commitment: null });
    expect((await send('DELETE', `/api/tasks/${t.id}`)).status).toBe(200);
    expect(store.events[0]).toMatchObject({ taskId: t.id, title: 'Gone', change: JSON.stringify({ deleted: true }) });
  });
  it('MCP delete shows up in get_task_log', async () => {
    const t = await store.add('2026-10-01', 'A', { title: 'Gone too', tag: 'school', start: null, minutes: null, notes: null, siteKey: null, commitment: null });
    await tool('delete_task', { id: t.id });
    const log = JSON.parse((await tool('get_task_log', {})).result.content[0].text);
    expect(log.events[0]).toMatchObject({ task: 'Gone too', task_id: t.id });
  });
});

describe('malformed requests are 400, not 500', () => {
  const cases: [string, string, string, unknown?, string?][] = [
    ['invalid JSON to gym', 'PUT', '/api/gym/abc', undefined, '{nope'],
    ['invalid JSON to patch', 'PATCH', '/api/tasks/abc', undefined, '{nope'],
    ['null patch body', 'PATCH', '/api/tasks/abc', undefined, 'null'],
    ['bad percent-escape in a task id', 'DELETE', '/api/tasks/%E0%A4%A', undefined],
    ['bad percent-escape in a gym id', 'PUT', '/api/gym/%zz', { started: '2026-10-01T10:00:00Z' }],
    ['bad percent-escape in a homework id', 'DELETE', '/api/homework/%E0%A4%A', undefined],
    ['rating body is a string', 'PUT', '/api/rating', 'hello'],
    ['rating body is null', 'PUT', '/api/rating', null],
    ['rating date is a number', 'PUT', '/api/rating', { date: 5, rating: 3 }],
    ['rating out of range', 'PUT', '/api/rating', { rating: 9 }],
    ['bad date in the query', 'GET', '/api/tasks?date=2026-13-45'],
    ['non-date in the query', 'GET', '/api/tasks?date=tomorrow'],
    ['homework body is an array', 'PUT', '/api/homework/abc', []],
    ['music body is a number', 'PUT', '/api/music/abc', 5],
  ];
  for (const [name, method, path, body, raw] of cases) {
    it(name, async () => {
      const res = await send(method, path, body, raw);
      expect(res.status).toBe(400);
      expect(typeof ((await res.json()) as any).error).toBe('string');
    });
  }
});

import { collegesCheck } from '../src/colleges';
import { homeworkCheck } from '../src/homework';
import { checkDirectives } from '../src/directives';

describe('plan checks match whole words', () => {
  const school: any = { id: 'mit', name: 'MIT', status: 'applying', steps: [{ id: 's1', title: 'Essay', due: '2026-10-05', done: false, info: false }], notes: null };
  it('a short school id is not found inside "Submit essay"', () => {
    expect(collegesCheck([school], '2026-10-01', ['Submit essay'])).not.toBeNull();
    expect(collegesCheck([school], '2026-10-01', ['Work on MIT supplement'])).toBeNull();
    expect(collegesCheck([school], '2026-10-01', ['mit: essay'])).toBeNull();
  });
  it('homework subject and title match as whole words', () => {
    const item: any = { id: 'h1', title: 'Lab', subject: 'art', due: '2026-10-01', minutes: 30, done: false, created_at: 1 };
    expect(JSON.stringify(homeworkCheck([item], '2026-10-01', ['Start the party'])) ?? '').toContain('Lab');
    expect(homeworkCheck([item], '2026-10-01', ['Art project'])).toBeNull();
  });
});

describe('standing orders respect the 04:00 day boundary', () => {
  it('a 00:30 block is not "before 06:00"', () => {
    const task: any = { title: 'Late work', tag: 'school', start: '00:30', minutes: 30 };
    const order: any = { id: 'no-early', text: 'no work before 06:00', check: { kind: 'start_not_before', time: '06:00' }, applies: {} };
    const r = checkDirectives('2026-10-01', [task], [order]);
    expect(r.broken).toEqual([]);
    const early: any = { ...task, start: '05:00' };
    expect(checkDirectives('2026-10-01', [early], [order]).broken).toHaveLength(1);
  });
});

describe('music and watch windows give N full planner days', () => {
  const run = async (name: string, days: number) => {
    const res = await handleRequest(
      new Request('https://x/music/mcp', { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { days } } }) }),
      env, store, new Date('2026-10-21T03:00:00Z'), // Oct 20, 8pm PDT; planner today is Oct 20
    );
    return JSON.parse(((await res.json()) as any).result.content[0].text);
  };
  it('get_music_sessions days=1 reaches back to 04:00 the day before', async () => {
    await store.saveMusic({ id: 'in', startedAt: '2026-10-19T12:00:00.000Z', endedAt: '2026-10-19T13:00:00.000Z', mode: 'browsing' }); // Oct 19 5am PDT
    await store.saveMusic({ id: 'out', startedAt: '2026-10-19T10:00:00.000Z', endedAt: '2026-10-19T10:30:00.000Z', mode: 'browsing' }); // Oct 19 3am PDT
    const data = await run('get_music_sessions', 1);
    expect(data.sessions.map((x: any) => x.start)).toEqual(['05:00']); // the 03:00 one is before the planner day began
  });
  it('get_watch_log days=1 counts a video from the start of the window', async () => {
    await store.saveWatch({ id: 'w1', sessionId: 's', videoId: 'v', title: 'T', channel: 'C', durationS: null, startedAt: '2026-10-19T12:00:00.000Z', endedAt: '2026-10-19T12:20:00.000Z', watchedS: 900, mode: 'browsing' });
    expect((await run('get_watch_log', 1)).videos_logged).toBe(1);
  });
});
