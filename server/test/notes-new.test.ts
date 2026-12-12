import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { MemoryTaskStore } from './memory-store';

const env = { API_TOKEN: 'a'.repeat(40), PLANNER_TZ: 'America/Los_Angeles' } as any;
const auth = { Authorization: `Bearer ${env.API_TOKEN}`, 'Content-Type': 'application/json' };

// Mon Dec 7 2026 10:00 UTC = 02:00 PST: the weekly run's pick happens at this moment (still Monday's planner day, which ends at 04:00).
const PICK = new Date(Date.UTC(2026, 11, 7, 10, 0));
const at = (min: number) => new Date(PICK.getTime() + min * 60_000);

async function api(store: MemoryTaskStore, now: Date, method: string, path: string, body?: unknown) {
  const res = await handleRequest(new Request('https://x' + path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) }), env, store, now);
  return (await res.json()) as any;
}
const tool = async (store: MemoryTaskStore, now: Date, name: string, args: any) => {
  const body = await api(store, now, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return JSON.parse(body.result.content[0].text);
};

describe('notes he writes after the weekly pick', () => {
  it('reach the scheduler at once, even within the same planner day, and stay until the next pick', async () => {
    const store = new MemoryTaskStore();
    await api(store, at(-600), 'PUT', '/api/notes/old', { kind: 'fact', text: 'an older note nobody picked' });
    await api(store, at(-600), 'PUT', '/api/notes/kept', { kind: 'pattern', text: 'the one the review picked' });
    await tool(store, PICK, 'set_featured_notes', { ids: ['kept'] });

    let seen = (await tool(store, at(1), 'get_user_notes', {})).notes.map((n: any) => n.id);
    expect(seen).toEqual(['kept']); // the unpicked older note is hidden, as the review decided

    // 1 hour after the pick (03:00, still the same planner day) he writes a note on the website
    await api(store, at(60), 'PUT', '/api/notes/fresh', { kind: 'idea', text: 'written right after the pick' });
    const view = await tool(store, at(61), 'get_user_notes', {});
    expect(view.notes.map((n: any) => [n.id, n.new === true])).toEqual(expect.arrayContaining([['kept', false], ['fresh', true]]));
    expect(view.notes.map((n: any) => n.id)).not.toContain('old');

    // editing the older, unpicked note after the pick also brings it back for the scheduler to see
    await api(store, at(120), 'PUT', '/api/notes/old', { text: 'now rewritten by him' });
    expect((await tool(store, at(121), 'get_user_notes', {})).notes.map((n: any) => n.id)).toContain('old');

    // the next weekly run decides: it picks only 'kept', so the unpicked ones drop out again
    await tool(store, at(7 * 1440), 'set_featured_notes', { ids: ['kept'] });
    expect((await tool(store, at(7 * 1440 + 5), 'get_user_notes', {})).notes.map((n: any) => n.id)).toEqual(['kept']);
  });

  it('still understands a pick saved before the exact time was stored', async () => {
    const store = new MemoryTaskStore();
    await api(store, at(-600), 'PUT', '/api/notes/old', { kind: 'fact', text: 'old' });
    await store.setMeta('featured_notes', JSON.stringify({ ids: [], set_on: '2026-12-06', note: null }));
    await api(store, at(1500), 'PUT', '/api/notes/next-day', { kind: 'fact', text: 'the day after the pick' });
    expect((await tool(store, at(1501), 'get_user_notes', {})).notes.map((n: any) => n.id)).toEqual(['next-day']);
  });
});
