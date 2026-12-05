// The website's notes screen talks to these plain REST endpoints (the MCP tools are for the chats). Same data and the same
// rules as the tools: planner notes go through setUserNotes, music notes through the music tools' own saver.
//
//   GET    /api/notes             every active note (flagged picked-by-the-weekly-review or not) and the resolved ones
//   PUT    /api/notes/:id         {kind?, text?, status?}  creates or updates one (the website makes the id); what he types is his own words
//   DELETE /api/notes/:id
//   GET    /api/music-notes?days=  the music notes, newest first (default the last 365 days)
//   PUT    /api/music-notes/:id   {text, date?}  creates or updates one
//   DELETE /api/music-notes/:id

import { plannerToday, shiftDate } from './dates';
import { setUserNotes, type McpContext } from './mcp';
import { loadNotes, setNotes } from './music';
import { ValidationError } from './tasks';
import { FEATURED_KEY, parseFeatured, viewUserNotes } from './user-notes';

export interface NotesApiResult {
  status: number;
  body: unknown;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => {
    throw new ValidationError('body must be JSON');
  });
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ValidationError('body must be a JSON object');
  return body as Record<string, unknown>;
}

export function isNotesPath(path: string): boolean {
  return path === '/api/notes' || path.startsWith('/api/notes/') || path === '/api/music-notes' || path.startsWith('/api/music-notes/');
}

export async function handleNotesApi(request: Request, path: string, ctx: McpContext): Promise<NotesApiResult> {
  const { store, timeZone, now } = ctx;
  const today = plannerToday(timeZone, now);
  const method = request.method;
  const idOf = (prefix: string) => decodeURIComponent(path.slice(prefix.length));

  if (path === '/api/notes') {
    if (method !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    return { status: 200, body: viewUserNotes(await store.listUserNotes(), today, true, parseFeatured(await store.getMeta(FEATURED_KEY))) };
  }

  if (path.startsWith('/api/notes/')) {
    const id = idOf('/api/notes/');
    if (method === 'DELETE') {
      if (!(await store.deleteUserNote(id))) return { status: 404, body: { error: 'no such note' } };
      return { status: 200, body: { deleted: id } };
    }
    if (method !== 'PUT') return { status: 405, body: { error: 'method not allowed' } };
    const body = await readBody(request);
    const entry: Record<string, unknown> = { id };
    for (const key of ['kind', 'text', 'status'] as const) if (body[key] !== undefined) entry[key] = body[key];
    // what he types in the website is his own words: keep them as the note's quote too, so the meaning cannot drift
    if (typeof entry.text === 'string') entry.quote = entry.text.trim().slice(0, 200);
    await setUserNotes({ notes: [entry] }, ctx);
    return { status: 200, body: { saved: id } };
  }

  if (path === '/api/music-notes') {
    if (method !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const raw = Number(new URL(request.url).searchParams.get('days') ?? 365);
    const days = Number.isInteger(raw) && raw >= 1 && raw <= 3650 ? raw : 365;
    const from = shiftDate(today, -days);
    const notes = (await loadNotes(store)).filter((n) => n.date >= from).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id.localeCompare(a.id)));
    return { status: 200, body: { notes } };
  }

  const id = idOf('/api/music-notes/');
  if (method === 'DELETE') {
    await setNotes({ notes: [{ id, delete: true }] }, ctx, today);
    return { status: 200, body: { deleted: id } };
  }
  if (method !== 'PUT') return { status: 405, body: { error: 'method not allowed' } };
  const body = await readBody(request);
  await setNotes({ notes: [{ id, text: body.text, date: body.date }] }, ctx, today);
  return { status: 200, body: { saved: id } };
}
