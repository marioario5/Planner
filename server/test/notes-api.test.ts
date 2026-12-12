import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { MemoryTaskStore } from './memory-store';

const env = { API_TOKEN: 'a'.repeat(40), PLANNER_TZ: 'America/Los_Angeles' } as any;
const auth = { Authorization: `Bearer ${env.API_TOKEN}`, 'Content-Type': 'application/json' };
const now = new Date(Date.UTC(2026, 11, 5, 4, 0)); // Fri Dec 4, 8pm PST

function setup() {
  const store = new MemoryTaskStore();
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = auth) => {
    const res = await handleRequest(new Request(`https://x${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, store, now);
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  return { store, call };
}

describe('the website notes API: planner notes', () => {
  it('creates a note in his own words, reads it back, edits it, resolves it and deletes it', async () => {
    const { call } = setup();
    expect((await call('GET', '/api/notes')).body.notes).toEqual([]);
    const made = await call('PUT', '/api/notes/wabc123', { kind: 'preference', text: 'I like to start with the hardest thing.' });
    expect(made).toMatchObject({ status: 200, body: { saved: 'wabc123' } });
    const list = (await call('GET', '/api/notes')).body;
    expect(list.notes).toHaveLength(1);
    expect(list.notes[0]).toMatchObject({ id: 'wabc123', kind: 'preference', text: 'I like to start with the hardest thing.', quote: 'I like to start with the hardest thing.', noted_on: '2026-12-04' });

    await call('PUT', '/api/notes/wabc123', { text: 'I like to start with the hardest thing, early.' });
    expect((await call('GET', '/api/notes')).body.notes[0]).toMatchObject({ text: 'I like to start with the hardest thing, early.', quote: 'I like to start with the hardest thing, early.' });

    await call('PUT', '/api/notes/wabc123', { status: 'resolved' });
    const resolved = (await call('GET', '/api/notes')).body;
    expect(resolved.notes).toHaveLength(0);
    expect(resolved.resolved.map((n: any) => n.id)).toEqual(['wabc123']);

    expect(await call('DELETE', '/api/notes/wabc123')).toMatchObject({ status: 200, body: { deleted: 'wabc123' } });
    expect((await call('DELETE', '/api/notes/wabc123')).status).toBe(404);
  });

  it('shows which notes the weekly review picked for the scheduler', async () => {
    const { call, store } = setup();
    await call('PUT', '/api/notes/one', { kind: 'fact', text: 'a' });
    await call('PUT', '/api/notes/two', { kind: 'fact', text: 'b' });
    await store.setMeta('featured_notes', JSON.stringify({ ids: ['two'], set_on: '2026-12-03', note: null }));
    const notes = (await call('GET', '/api/notes')).body.notes;
    expect(notes.find((n: any) => n.id === 'two').featured).toBe(true);
    expect(notes.find((n: any) => n.id === 'one').featured).toBe(false);
  });

  it('marks a note written after the weekly pick as new, so the website can say the scheduler sees it', async () => {
    const { call, store } = setup();
    await call('PUT', '/api/notes/old', { kind: 'fact', text: 'before the pick' });
    await store.setMeta('featured_notes', JSON.stringify({ ids: [], set_on: '2026-12-04', set_at: new Date(now.getTime() + 60_000).toISOString(), note: null }));
    await call('PUT', '/api/notes/fresh', { kind: 'preference', text: 'after the pick' }); // handled "now", i.e. before the pick moment
    expect((await call('GET', '/api/notes')).body.notes.map((n: any) => [n.id, n.featured, n.new === true])).toEqual(expect.arrayContaining([['old', false, false], ['fresh', false, false]]));
    await store.setMeta('featured_notes', JSON.stringify({ ids: [], set_on: '2026-12-04', set_at: new Date(now.getTime() - 60_000).toISOString(), note: null }));
    expect((await call('GET', '/api/notes')).body.notes.find((n: any) => n.id === 'fresh').new).toBe(true);
  });

  it('refuses bad input with a 400 and needs the token', async () => {
    const { call } = setup();
    expect((await call('PUT', '/api/notes/x1', { kind: 'opinion', text: 'x' })).status).toBe(400);
    expect((await call('PUT', '/api/notes/x1', { text: 'no kind for a new note' })).status).toBe(400);
    expect((await call('PUT', '/api/notes/x1', { kind: 'fact', text: 'x'.repeat(301) })).status).toBe(400);
    expect((await call('PUT', '/api/notes/Bad Id', { kind: 'fact', text: 'x' })).status).toBe(400);
    expect((await call('PUT', '/api/notes/x1', 'nope' as any)).status).toBe(400);
    expect((await call('POST', '/api/notes')).status).toBe(405);
    expect((await call('GET', '/api/notes', undefined, { 'Content-Type': 'application/json' })).status).toBe(401);
  });
});

describe('the website notes API: music notes', () => {
  it('creates, lists newest first, edits and deletes', async () => {
    const { call } = setup();
    expect((await call('GET', '/api/music-notes')).body.notes).toEqual([]);
    await call('PUT', '/api/music-notes/wa1', { text: 'Eagles game, YouTube on all evening', date: '2026-12-01' });
    await call('PUT', '/api/music-notes/wb2', { text: 'Quiet day, no videos' });
    const list = (await call('GET', '/api/music-notes')).body.notes;
    expect(list.map((n: any) => [n.id, n.date])).toEqual([['wb2', '2026-12-04'], ['wa1', '2026-12-01']]);
    await call('PUT', '/api/music-notes/wa1', { text: 'Eagles game on MNF' });
    expect((await call('GET', '/api/music-notes')).body.notes.find((n: any) => n.id === 'wa1')).toMatchObject({ text: 'Eagles game on MNF', date: '2026-12-01' });
    expect(await call('DELETE', '/api/music-notes/wa1')).toMatchObject({ status: 200 });
    expect((await call('GET', '/api/music-notes')).body.notes.map((n: any) => n.id)).toEqual(['wb2']);
    expect((await call('DELETE', '/api/music-notes/wa1')).status).toBe(400); // already gone
  });

  it('refuses empty or too long text and a bad date', async () => {
    const { call } = setup();
    expect((await call('PUT', '/api/music-notes/wa1', { text: '' })).status).toBe(400);
    expect((await call('PUT', '/api/music-notes/wa1', { text: 'x'.repeat(301) })).status).toBe(400);
    expect((await call('PUT', '/api/music-notes/wa1', { text: 'ok', date: 'yesterday' })).status).toBe(400);
  });
});
