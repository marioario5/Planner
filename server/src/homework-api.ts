// The assignments screen (phone app and website) talks to these plain REST endpoints; the MCP tools are for the chats.
//
//   GET    /api/homework         { today, open, flagged, recently_done, note_for_planner }
//   PUT    /api/homework/:id     {title?, subject?, due?, minutes?, split?, note?, done?}  creates (needs a title) or updates one
//   DELETE /api/homework/:id
//   PUT    /api/homework-note    {text}  his free-text note for the planner ("" clears it)

import { plannerToday } from './dates';
import { HOMEWORK_KEY, HOMEWORK_NOTE_KEY, applyHomework, applyHomeworkNote, parseHomework, parseHomeworkNote, viewHomework } from './homework';
import type { McpContext } from './mcp';
import { ValidationError } from './tasks';

export const isHomeworkPath = (path: string) => path === '/api/homework' || path.startsWith('/api/homework/') || path === '/api/homework-note';

export async function handleHomeworkApi(request: Request, path: string, ctx: McpContext): Promise<{ status: number; body: unknown }> {
  const { store, timeZone, now } = ctx;
  const nowMs = (now ?? new Date()).getTime();
  const today = plannerToday(timeZone, now);
  const view = async () => viewHomework(parseHomework(await store.getMeta(HOMEWORK_KEY)), parseHomeworkNote(await store.getMeta(HOMEWORK_NOTE_KEY)), today, nowMs);
  const body = async (): Promise<Record<string, unknown>> => {
    const b = await request.json().catch(() => {
      throw new ValidationError('body must be JSON');
    });
    if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new ValidationError('body must be a JSON object');
    return b as Record<string, unknown>;
  };

  if (path === '/api/homework') {
    if (request.method !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    return { status: 200, body: await view() };
  }
  if (path === '/api/homework-note') {
    if (request.method !== 'PUT') return { status: 405, body: { error: 'method not allowed' } };
    const note = applyHomeworkNote((await body()).text, nowMs);
    await store.setMeta(HOMEWORK_NOTE_KEY, note ? JSON.stringify(note) : '');
    return { status: 200, body: await view() };
  }
  const id = decodeURIComponent(path.slice('/api/homework/'.length));
  const items = parseHomework(await store.getMeta(HOMEWORK_KEY));
  if (request.method === 'DELETE') {
    if (!items.some((i) => i.id === id)) return { status: 404, body: { error: 'no such assignment' } };
    await store.setMeta(HOMEWORK_KEY, JSON.stringify(applyHomework(items, { remove: [id] }, nowMs)));
    return { status: 200, body: await view() };
  }
  if (request.method !== 'PUT') return { status: 405, body: { error: 'method not allowed' } };
  const fields = await body();
  const entry: Record<string, unknown> = { id };
  for (const k of ['title', 'subject', 'due', 'minutes', 'split', 'note', 'done']) if (fields[k] !== undefined) entry[k] = fields[k];
  await store.setMeta(HOMEWORK_KEY, JSON.stringify(applyHomework(items, { items: [entry] }, nowMs)));
  return { status: 200, body: await view() };
}
