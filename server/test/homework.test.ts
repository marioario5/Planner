import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { MemoryTaskStore } from './memory-store';

const env = { API_TOKEN: 'a'.repeat(40), PLANNER_TZ: 'America/Los_Angeles' } as any;
const auth = { Authorization: `Bearer ${env.API_TOKEN}`, 'Content-Type': 'application/json' };
const now = new Date(Date.UTC(2026, 11, 10, 20, 0)); // Thu Dec 10 2026, noon PST

function rpc(store: MemoryTaskStore) {
  return async (name: string, args: any) => {
    const res = await handleRequest(
      new Request('https://x/mcp', { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }),
      env, store, now,
    );
    const body: any = await res.json();
    const text = body.result.content[0].text;
    return { isError: !!body.result.isError, data: body.result.isError ? text : JSON.parse(text) };
  };
}

const api = (store: MemoryTaskStore) => async (method: string, path: string, body?: unknown) => {
  const res = await handleRequest(new Request('https://x' + path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) }), env, store, now);
  return { status: res.status, body: (await res.json()) as any };
};

const item = (id: string, title: string, due: string | null, extra: object = {}) => ({ id, title, subject: 'Class A', due, minutes: 80, split: 5, ...extra });

describe('the assignments list', () => {
  it('starts empty; a new item needs a title; bad dates and numbers are refused', async () => {
    const tool = rpc(new MemoryTaskStore());
    expect((await tool('get_homework', {})).data).toMatchObject({ open: [], flagged: [], recently_done: [], note_for_planner: null });
    expect((await tool('set_homework', { items: [{ id: 'a' }] })).isError).toBe(true);
    expect((await tool('set_homework', { items: [item('a', 'Packet', 'Dec 11')] })).isError).toBe(true);
    expect((await tool('set_homework', { items: [item('a', 'Packet', '2026-12-11', { split: 9 })] })).isError).toBe(true);
    expect((await tool('set_homework', { items: [item('a', 'Packet', '2026-12-11', { minutes: 0 })] })).isError).toBe(true);
  });

  it('lists open items soonest first with days left, and flags those due tomorrow or sooner', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_homework', { items: [item('later', 'Lab report', '2026-12-18'), item('tmrw', 'Packet', '2026-12-11'), item('late', 'Reading', '2026-12-09'), item('none', 'Someday', null)] });
    const v = (await tool('get_homework', {})).data;
    expect(v.open.map((i: any) => i.id)).toEqual(['late', 'tmrw', 'later', 'none']);
    expect(v.open[0].days_left).toBe(-1);
    expect(v.flagged.map((f: any) => f.id)).toEqual(['late', 'tmrw']);
  });

  it('ticking an item stamps done_at, moves it to recently_done, and unticking brings it back; remove deletes', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_homework', { items: [item('a', 'Packet', '2026-12-11')] });
    await tool('set_homework', { items: [{ id: 'a', done: true }] });
    let v = (await tool('get_homework', {})).data;
    expect(v.open).toEqual([]);
    expect(v.recently_done[0]).toMatchObject({ id: 'a', done: true, done_at: now.getTime() });
    await tool('set_homework', { items: [{ id: 'a', done: false }] });
    v = (await tool('get_homework', {})).data;
    expect(v.open.map((i: any) => i.id)).toEqual(['a']);
    await tool('set_homework', { remove: ['a'] });
    expect((await tool('get_homework', {})).data.open).toEqual([]);
  });

  it('REST: create, update, tick, note and delete, as the screens use it', async () => {
    const call = api(new MemoryTaskStore());
    expect((await call('PUT', '/api/homework/hw-1', { title: 'Packet', subject: 'Class A', due: '2026-12-14', minutes: 80, split: 5 })).body.open).toHaveLength(1);
    expect((await call('PUT', '/api/homework/hw-1', { minutes: 60, note: 'ch 5' })).body.open[0]).toMatchObject({ minutes: 60, note: 'ch 5', title: 'Packet' });
    expect((await call('PUT', '/api/homework/hw-1', { done: true })).body.recently_done).toHaveLength(1);
    expect((await call('PUT', '/api/homework-note', { text: 'tired this week' })).body.note_for_planner).toBe('tired this week');
    expect((await call('PUT', '/api/homework-note', { text: '' })).body.note_for_planner).toBeNull();
    expect((await call('PUT', '/api/homework/hw-2', { minutes: 5 })).status).toBe(400); // new item with no title
    expect((await call('DELETE', '/api/homework/hw-1')).body.recently_done).toEqual([]);
    expect((await call('DELETE', '/api/homework/hw-1')).status).toBe(404);
    expect((await call('GET', '/api/homework')).status).toBe(200);
  });

  it('set_daily_plan names an assignment due tomorrow that no block mentions, by title or class, until one does', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_homework', { items: [item('a', 'Packet', '2026-12-11'), item('b', 'Essay', '2026-12-20', { subject: 'English' })] });
    const task = (title: string) => ({ title, start: '17:00', duration_minutes: 30, tag: 'school' });
    const bare = (await tool('set_daily_plan', { tasks: [task('Dinner')] })).data;
    expect(bare.homework_check.missing.map((m: any) => m.id)).toEqual(['a']); // the essay is nine days away
    expect((await tool('set_daily_plan', { tasks: [task('Class A packet')] })).data.homework_check).toBeUndefined(); // class name matches
    expect((await tool('set_daily_plan', { tasks: [task('Finish the packet')] })).data.homework_check).toBeUndefined(); // title matches
  });

  it('keeps ticked items for two weeks, then drops them', async () => {
    const store = new MemoryTaskStore();
    const tool = rpc(store);
    await tool('set_homework', { items: [item('old', 'Old thing', '2026-11-01')] });
    await tool('set_homework', { items: [{ id: 'old', done: true }] });
    const later = new Date(now.getTime() + 15 * 86_400_000);
    const res = await handleRequest(new Request('https://x/mcp', { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_homework', arguments: { items: [item('new', 'New thing', '2027-01-04')] } } }) }), env, store, later);
    expect(res.status).toBe(200);
    const ids = JSON.parse(((await (await handleRequest(new Request('https://x/api/homework', { headers: auth }), env, store, later)).json()) as any) && JSON.stringify(await (await handleRequest(new Request('https://x/api/homework', { headers: auth }), env, store, later)).json())).open.map((i: any) => i.id);
    expect(ids).toEqual(['new']);
  });
});

describe('ticking an assignment when its finished blocks cover the estimate', () => {
  const setup = async () => {
    const store = new MemoryTaskStore();
    return { store, tool: rpc(store), call: api(store) };
  };
  const ids = async (tool: ReturnType<typeof rpc>, date = '2026-12-10', plan = 'A') => Object.fromEntries(((await tool('list_tasks', { date, plan })).data.tasks as any[]).map((t) => [t.title, t.id]));
  const homeworkDone = async (tool: ReturnType<typeof rpc>, id: string) => {
    const hw = (await tool('get_homework', {})).data;
    return [...hw.open, ...hw.recently_done].find((i: any) => i.id === id)?.done as boolean;
  };

  it('two 60-minute blocks on a 120-minute assignment: not after the first, yes after the second', async () => {
    const { tool, call } = await setup();
    await tool('set_homework', { items: [item('gov', 'Study for the final', '2026-12-12', { subject: 'AP Gov', minutes: 120 })] });
    await tool('set_daily_plan', { date: '2026-12-10', tasks: [{ title: 'Study AP Gov: part 1', start: '18:00', minutes: 60 }, { title: 'Study AP Gov: part 2', start: '19:30', minutes: 60 }] });
    const t = await ids(tool);
    await call('PATCH', `/api/tasks/${t['Study AP Gov: part 1']}`, { done: true });
    expect(await homeworkDone(tool, 'gov')).toBe(false);
    await call('PATCH', `/api/tasks/${t['Study AP Gov: part 2']}`, { done: true });
    expect(await homeworkDone(tool, 'gov')).toBe(true);
  });

  it('counts blocks across days, and one block on one day does not tick a split assignment', async () => {
    const { tool, call } = await setup();
    await tool('set_homework', { items: [item('gov', 'Study for the final', '2026-12-12', { subject: 'AP Gov', minutes: 120 })] });
    await tool('set_daily_plan', { date: '2026-12-10', tasks: [{ title: 'Study AP Gov', start: '18:00', minutes: 60 }] });
    await tool('set_daily_plan', { date: '2026-12-11', tasks: [{ title: 'Study AP Gov', start: '18:00', minutes: 60 }] });
    await call('PATCH', `/api/tasks/${(await ids(tool, '2026-12-10'))['Study AP Gov']}`, { done: true });
    expect(await homeworkDone(tool, 'gov')).toBe(false);
    await call('PATCH', `/api/tasks/${(await ids(tool, '2026-12-11'))['Study AP Gov']}`, { done: true });
    expect(await homeworkDone(tool, 'gov')).toBe(true);
  });

  it('does not guess when two open assignments share a class, but does when a block names the assignment', async () => {
    const { tool, call } = await setup();
    await tool('set_homework', { items: [item('a', 'Essay draft', '2026-12-12', { subject: 'AP Gov', minutes: 30 }), item('b', 'Unit quiz', '2026-12-12', { subject: 'AP Gov', minutes: 30 })] });
    await tool('set_daily_plan', { date: '2026-12-10', tasks: [{ title: 'Study AP Gov', start: '18:00', minutes: 30 }, { title: 'Essay draft', start: '19:00', minutes: 30 }] });
    const t = await ids(tool);
    await call('PATCH', `/api/tasks/${t['Study AP Gov']}`, { done: true });
    expect(await homeworkDone(tool, 'a')).toBe(false);
    expect(await homeworkDone(tool, 'b')).toBe(false);
    await call('PATCH', `/api/tasks/${t['Essay draft']}`, { done: true });
    expect(await homeworkDone(tool, 'a')).toBe(true);
    expect(await homeworkDone(tool, 'b')).toBe(false);
  });

  it('counts a day once even when Plan A and Plan B both have the block, and skips assignments with no estimate', async () => {
    const { tool, call } = await setup();
    await tool('set_homework', { items: [item('gov', 'Study for the final', '2026-12-12', { subject: 'AP Gov', minutes: 120 }), item('lit', 'Read chapter', '2026-12-12', { subject: 'AP Lit', minutes: null })] });
    await tool('set_daily_plan', { date: '2026-12-10', plan: 'A', tasks: [{ title: 'Study AP Gov', start: '18:00', minutes: 60 }, { title: 'Read AP Lit', start: '19:30', minutes: 30 }] });
    await tool('set_daily_plan', { date: '2026-12-10', plan: 'B', tasks: [{ title: 'Study AP Gov', start: '19:00', minutes: 60 }] });
    const a = await ids(tool, '2026-12-10', 'A');
    const b = await ids(tool, '2026-12-10', 'B');
    await call('PATCH', `/api/tasks/${a['Study AP Gov']}`, { done: true });
    await call('PATCH', `/api/tasks/${b['Study AP Gov']}`, { done: true });
    await call('PATCH', `/api/tasks/${a['Read AP Lit']}`, { done: true });
    expect(await homeworkDone(tool, 'gov')).toBe(false); // 60 minutes done that day, not 120
    expect(await homeworkDone(tool, 'lit')).toBe(false);
  });
});
