import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { MemoryTaskStore } from './memory-store';

const env = { API_TOKEN: 'a'.repeat(40), PLANNER_TZ: 'America/Los_Angeles' } as any;
const auth = { Authorization: `Bearer ${env.API_TOKEN}`, 'Content-Type': 'application/json' };
const now = new Date(Date.UTC(2026, 9, 27, 19, 0)); // Tue Oct 27, noon PDT
const call = async (store: MemoryTaskStore, name: string, args: any = {}, at: Date = now) => {
  const res = await handleRequest(
    new Request('https://x/mcp', { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }),
    env, store, at,
  );
  const r = ((await res.json()) as any).result;
  return { isError: !!r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

describe('capacity plan through the MCP endpoint', () => {
  it('starts empty and stale, then saves versions and keeps the other day type when one is refreshed', async () => {
    const store = new MemoryTaskStore();
    const empty = (await call(store, 'get_capacity')).data;
    expect(empty).toMatchObject({ version: 0, stale: true, weekday: null, weekend: null, notes: [] });

    await call(store, 'set_capacity', {
      weekday: { typical: 85, under_load: 110, peak: 190 },
      weekend: { typical: 115, under_load: 175, peak: 380 },
      notes: ['Stretch toward the midpoint of under_load and peak only when a hard deadline needs it.'],
      evidence: 'n=12 weekend days',
    });
    await call(store, 'set_capacity', { weekend: { typical: 120, under_load: 180, peak: 380 }, notes: [] });
    const got = (await call(store, 'get_capacity')).data;
    expect(got.version).toBe(2);
    expect(got.stale).toBe(false);
    expect(got.weekday).toEqual({ typical: 85, under_load: 110, peak: 190 }); // untouched by the second save
    expect(got.weekend).toEqual({ typical: 120, under_load: 180, peak: 380 });
    expect(got.notes).toEqual([]);
    expect(got.measured).toMatchObject({ window_days: 60, weekday: null, weekend: null }); // no check-offs in this store
  });

  it('keeps the stored notes and evidence when a refresh omits them, and clears them only when given []', async () => {
    const store = new MemoryTaskStore();
    await call(store, 'set_capacity', { weekday: { typical: 80, under_load: 100, peak: 150 }, notes: ['keep me'], evidence: 'n=9' });
    await call(store, 'set_capacity', { weekday: { typical: 85, under_load: 105, peak: 150 } });
    let got = (await call(store, 'get_capacity')).data;
    expect(got.notes).toEqual(['keep me']);
    expect(got.evidence).toBe('n=9');
    await call(store, 'set_capacity', { weekday: { typical: 85, under_load: 105, peak: 150 }, notes: [] });
    got = (await call(store, 'get_capacity')).data;
    expect(got.notes).toEqual([]);
    expect(got.evidence).toBe('n=9');
  });

  it('flags a plan the weekly review has not refreshed in over a week', async () => {
    const store = new MemoryTaskStore();
    await call(store, 'set_capacity', { weekday: { typical: 80, under_load: 100, peak: 150 } });
    const later = new Date(now.getTime() + 10 * 86_400_000);
    expect((await call(store, 'get_capacity', {}, later)).data.stale).toBe(true);
  });

  it('refuses bad numbers', async () => {
    const store = new MemoryTaskStore();
    expect((await call(store, 'set_capacity', {})).isError).toBe(true);
    expect((await call(store, 'set_capacity', { weekend: { typical: 100, under_load: 200, peak: 150 } })).isError).toBe(true);
    expect((await call(store, 'set_capacity', { weekend: { typical: 100.5, under_load: 120, peak: 150 } })).isError).toBe(true);
    expect((await call(store, 'set_capacity', { weekend: { typical: 100, under_load: 120, peak: 150 }, notes: [''] })).isError).toBe(true);
  });
});
