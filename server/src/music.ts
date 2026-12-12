// The music experiment: is he more (or less) productive with YouTube on than in silence?
//
// Kept completely apart from the planner: its own MCP endpoint (/music/mcp), its own tables, its own experiments. The planner's
// tools never return any of this, and the planning run never calls this endpoint.
//
// The phone app's pink printer button toggles "YouTube mode"; each stretch is recorded as a session (same offline-safe sync as the
// gym switch). Here the sessions are laid over his finished tasks to see which blocks ran with YouTube and which in silence.

import { AUTO_PREFIX, expandAutoSessions, sessionMakeup, settleAutoSessions, summarizeWatch } from './watch';
import { plannerToday, shiftDate, plannerTimeToEpoch } from './dates';
import { updateMeta } from './meta';
import { evaluateExperiments, finishedDays } from './habits';
import { setExperiments, type ExperimentIO, type McpContext } from './mcp';
import { actualMinutes, isFlagged, startDelayMinutes, completedMinutes } from './timing';
import { EXPERIMENT_MEASURES, ValidationError, type GymSession, type Task } from './tasks';

type Json = Record<string, unknown>;

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'cozy-planner-music', version: '1.0.0' };
const MIN_PER_GROUP = 3; // blocks needed before a figure is shown
const OPEN_SESSION_CAP_MS = 6 * 3_600_000; // an open session older than this was probably forgotten
const SHARE_ON = 0.6; // a block counts as browsing/lecture when at least this much of it ran under that mode
const SILENCE_SHARE = 0.1; // ...and as silence when no more than this ran under either
const NOTES_KEY = 'music_notes'; // kept in the same small key/value store the framework uses, so no migration is needed
const MAX_NOTES = 100;
/** How far back the music tools can look: effectively unlimited (everything is kept; nothing is deleted after a while). */
const MAX_DAYS = 36500;
const NOTE_MAX_CHARS = 300;

export const MUSIC_INSTRUCTIONS =
  'This is a separate experiment from the daily planner. A button on the printer in his phone app cycles through three states: pink = nothing (silence), blue = YouTube browsing (just watching videos), ' +
  'green = YouTube lecture (following along with something, like a lecture). Each stretch it was on is recorded as a session with its mode. Everything else is silence. The planner never uses this data; you do. ' +
  'Use get_music_stats to see how his work blocks went in silence, with YouTube browsing, and with a YouTube lecture on, and set_music_experiments to run experiments on it, ' +
  'the same way the planner runs experiments: change ONE thing for several days (for example "silence during lectures"), and read the before/after in get_music_experiments. ' +
  'The comparison is an association, not proof: he may put browsing on for easy work and keep silence for hard work, and a lecture is usually the study material itself, so always say what else differs between the groups before drawing a conclusion. ' +
  'He can also leave short notes about a day (set_music_notes), for example "YouTube on because the Eagles play on MNF": read them with get_music_notes before you interpret a day that looks odd, ' +
  'because a note often explains a stretch better than the numbers do. ' +
  'Times are in the planner time zone (America/Los_Angeles); a planner day runs 04:00 to 04:00.';

const dateOf = (ms: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const timeOf = (ms: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 100) / 100;
};
const round = (x: number | null, digits = 2): number | null => (x === null ? null : Math.round(x * 10 ** digits) / 10 ** digits);

interface Span {
  start: number;
  end: number;
}

/** The sessions as time spans; an open one runs until `nowMs` but never more than the cap. */
export function sessionSpans(sessions: GymSession[], nowMs: number): { spans: Span[]; open: boolean } {
  let open = false;
  const spans = sessions.map((s) => {
    const start = Date.parse(s.startedAt);
    if (s.endedAt) return { start, end: Date.parse(s.endedAt) };
    open = true;
    return { start, end: Math.min(nowMs, start + OPEN_SESSION_CAP_MS) };
  });
  return { spans, open };
}

function overlapMs(a: Span, spans: Span[]): number {
  let total = 0;
  for (const s of spans) total += Math.max(0, Math.min(a.end, s.end) - Math.max(a.start, s.start));
  return total;
}

export type Mode = 'browsing' | 'lecture' | 'silence' | 'mixed';

interface Block {
  date: string;
  tag: string;
  mode: Mode;
  ratio: number | null; // real minutes / planned minutes
  actual: number;
  late: number | null;
  delay: number | null;
}

const summarize = (blocks: Block[]) => ({
  n: blocks.length,
  median_ratio_of_planned: round(median(blocks.map((b) => b.ratio).filter((x): x is number => x !== null))),
  median_actual_min: round(median(blocks.map((b) => b.actual)), 0),
  median_late_min: round(median(blocks.map((b) => b.late).filter((x): x is number => x !== null)), 0),
  median_start_delay_min: round(median(blocks.map((b) => b.delay).filter((x): x is number => x !== null)), 0),
});

const MODES: Mode[] = ['silence', 'browsing', 'lecture'];

/**
 * How each finished work block went, split by what was on while it ran: silence, YouTube browsing (just watching videos) or a YouTube lecture
 * (following along). Only blocks with a trustworthy Start press and finish are used (the same rule as the habit stats: flagged, backfilled
 * and batch-ticked blocks are left out).
 */
export function computeMusicStats(all: Task[], sessions: GymSession[], timeZone: string, today: string, days: number, nowMs: number) {
  const from = shiftDate(today, -days);
  const through = shiftDate(today, -1);
  const browsing = sessionSpans(sessions.filter((x) => x.mode !== 'lecture'), nowMs);
  const lecture = sessionSpans(sessions.filter((x) => x.mode === 'lecture'), nowMs);
  const anySpans = [...browsing.spans, ...lecture.spans];

  const blocks: Block[] = [];
  const perDay: { date: string; youtube_min: number; browsing_min: number; lecture_min: number; planned: number; done: number }[] = [];
  for (const d of finishedDays(all, timeZone, from, through)) {
    const work = d.tasks.filter((t) => t.tag !== 'other');
    const day = { start: plannerTimeToEpoch(d.date, '04:00', timeZone), end: plannerTimeToEpoch(shiftDate(d.date, 1), '04:00', timeZone) };
    const bMin = Math.round(overlapMs(day, browsing.spans) / 60_000);
    const lMin = Math.round(overlapMs(day, lecture.spans) / 60_000);
    perDay.push({ date: d.date, youtube_min: bMin + lMin, browsing_min: bMin, lecture_min: lMin, planned: work.length, done: work.filter((t) => t.done).length });
    for (const t of work) {
      if (!t.done || !t.startedAt || !t.completedAt || isFlagged(t)) continue;
      const actual = actualMinutes(t, timeZone, d.bulkIds);
      if (actual === null || completedMinutes(t, timeZone, d.bulkIds) === null) continue;
      const window = { start: Date.parse(t.startedAt), end: Date.parse(t.completedAt) };
      if (window.end <= window.start) continue;
      const len = window.end - window.start;
      const bShare = overlapMs(window, browsing.spans) / len;
      const lShare = overlapMs(window, lecture.spans) / len;
      const mode: Mode = lShare >= SHARE_ON ? 'lecture' : bShare >= SHARE_ON ? 'browsing' : bShare + lShare <= SILENCE_SHARE ? 'silence' : 'mixed';
      blocks.push({ date: d.date, tag: t.tag, mode, ratio: t.minutes ? actual / t.minutes : null, actual, late: d.slotLate.get(t.id) ?? null, delay: startDelayMinutes(t, timeZone) });
    }
  }

  const of = (mode: Mode, tag?: string) => blocks.filter((b) => b.mode === mode && (tag === undefined || b.tag === tag));
  const by_mode = { silence: summarize(of('silence')), browsing: summarize(of('browsing')), lecture: summarize(of('lecture')), mixed: summarize(of('mixed')) };

  const by_tag: Record<string, Record<string, ReturnType<typeof summarize>>> = {};
  const too_few: string[] = [];
  for (const tag of [...new Set(blocks.map((b) => b.tag))].sort()) {
    const enough = MODES.filter((m) => of(m, tag).length >= MIN_PER_GROUP);
    if (enough.length >= 2) by_tag[tag] = Object.fromEntries(enough.map((m) => [m, summarize(of(m, tag))]));
    else too_few.push(`${tag} (${MODES.map((m) => `${m} ${of(m, tag).length}`).join(', ')})`);
  }

  // whole days: with YouTube on for a good part of the day, or not
  const heavy = perDay.filter((d) => d.youtube_min >= 60 && d.planned > 0);
  const quiet = perDay.filter((d) => d.youtube_min < 15 && d.planned > 0);
  const pct = (xs: typeof perDay) => (xs.length ? Math.round((100 * xs.reduce((n, d) => n + d.done, 0)) / xs.reduce((n, d) => n + d.planned, 0)) : null);

  const closed = sessions.filter((x) => x.endedAt);
  const minutes = closed.map((x) => Math.round((Date.parse(x.endedAt!) - Date.parse(x.startedAt)) / 60_000));
  return {
    window: { from, through, days },
    note:
      'Blocks are grouped by what overlapped their running time (Start press to check-off): "lecture" = at least 60% under YouTube lecture mode, "browsing" = at least 60% under YouTube browsing mode, ' +
      '"silence" = at most 10% under either, "mixed" = anything between. A lecture is usually the study material itself (following along with a video), so a lecture block is not a distraction the way browsing can be: ' +
      'compare lecture with silence on the same subject. It is an association: check which kinds of work land in each group (see by_tag) before reading a difference as an effect, and prefer an experiment.',
    sessions: {
      count: sessions.length,
      browsing: sessions.filter((x) => x.mode !== 'lecture').length,
      lecture: sessions.filter((x) => x.mode === 'lecture').length,
      open_now: browsing.open || lecture.open,
      median_minutes: median(minutes),
    },
    blocks_used: blocks.length,
    by_mode,
    by_tag,
    too_few_to_split: too_few,
    whole_days: {
      youtube_days: { days: heavy.length, done_pct: pct(heavy) },
      quiet_days: { days: quiet.length, done_pct: pct(quiet) },
      note: 'youtube day = 60+ minutes of either YouTube mode that planner day; quiet day = under 15 minutes. done_pct = planned work blocks checked off.',
    },
    recent_days: perDay.slice(-14).map((d) => ({ date: d.date, browsing_min: d.browsing_min, lecture_min: d.lecture_min, done: d.done, planned: d.planned })),
  };
}

// ---------------------------------------------------------------- tools

const TOOLS = [
  {
    name: 'get_music_sessions',
    description:
      'The stretches of YouTube mode he switched on with the printer button (date, start, end, minutes, `mode`: browsing or lecture). `open: true` means it is on now or he forgot to switch it off. ' +
      'Optional `days` (default 14; there is no practical upper limit, so ask for as many days as you need, even years) looks back from today.',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: MAX_DAYS } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_watch_log',
    description:
      'The YouTube videos he actually watched, reported by the Firefox extension: total minutes, minutes per mode (lecture or browsing, a guess from the title and channel), his top channels, the hours he starts watching, and the 40 most recent videos (every video of the day if that day has more) with title and channel. ' +
      'It only counts a video once 15 seconds have played. Use it to see what he likes to watch and when; it says nothing about why. Optional `days` (default 14; there is no practical upper limit, so ask for as many days as you need, even years).',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: MAX_DAYS } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_music_stats',
    description:
      'How his work blocks went in silence, with YouTube browsing on, and with a YouTube lecture on: per mode (and per subject where there are enough blocks) the median real time as a share of planned, ' +
      'median lateness, median start delay, plus whole days with lots of YouTube versus quiet days. It is an association, not proof. Optional `days` (default 28; there is no practical upper limit, so ask for as many days as you need, even years).',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 7, maximum: MAX_DAYS } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_music_notes',
    description:
      'Short notes he left about particular days, mostly why YouTube was on or off (for example "Eagles game on MNF, so YouTube was on all evening"). Each has a date, text and id. Optional `days` (default 28; there is no practical upper limit, so ask for as many days as you need, even years) looks back from today. ' +
      'get_music_sessions and get_music_stats also carry the notes for the days they cover.',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: MAX_DAYS } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'set_music_notes',
    description:
      'Save, update or delete short notes about a day: why YouTube was on or off, or anything that explains the numbers. Each note needs `text` (max 300 characters) and a `date` (YYYY-MM-DD, default today). ' +
      'Give an existing `id` to update or (with delete: true) remove it; a new note gets an id. Record what he said, in his words where you can, not your guess. At most 100 notes are kept (the oldest go first).',
    inputSchema: {
      type: 'object',
      properties: {
        notes: {
          type: 'array',
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,39}$' },
              date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
              text: { type: 'string', maxLength: NOTE_MAX_CHARS },
              delete: { type: 'boolean' },
            },
          },
        },
      },
      required: ['notes'],
    },
    annotations: { destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_music_experiments',
    description:
      'The music experiments with the live before/after comparison for each running one (same measures as the planner experiments: done_pct, lateness, blocks_done, rating), ' +
      'measured from the day it started against the 14 days before.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'set_music_experiments',
    description:
      'Start, update or close music experiments, the same way the planner does. A new one needs an id (short slug), a title, a `change` (the ONE thing that differs, e.g. "no YouTube during study blocks") and a `measure` ' +
      `(${EXPERIMENT_MEASURES.join(', ')}). Optional tag (limit it to one subject), started_on. At most 3 running at once. Closing one (status kept or dropped) needs a short result.`,
    inputSchema: {
      type: 'object',
      properties: {
        experiments: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,39}$' },
              title: { type: 'string', maxLength: 100 },
              change: { type: 'string', maxLength: 300 },
              measure: { type: 'string', enum: [...EXPERIMENT_MEASURES] },
              tag: { type: ['string', 'null'] },
              started_on: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
              status: { type: 'string', enum: ['running', 'kept', 'dropped'] },
              result: { type: ['string', 'null'], maxLength: 400 },
            },
            required: ['id'],
          },
        },
      },
      required: ['experiments'],
    },
    annotations: { destructiveHint: false, idempotentHint: true },
  },
];

interface MusicNote {
  id: string;
  date: string;
  text: string;
}

function parseNotes(raw: string | null): MusicNote[] {
  try {
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((n): n is MusicNote => !!n && typeof n.id === 'string' && typeof n.date === 'string' && typeof n.text === 'string') : [];
  } catch {
    return []; // only a corrupt blob is treated as empty; a database failure in getMeta below propagates
  }
}

export async function loadNotes(store: McpContext['store']): Promise<MusicNote[]> {
  return parseNotes(await store.getMeta(NOTES_KEY));
}

const notesIn = (notes: MusicNote[], from: string, through: string) =>
  notes.filter((n) => n.date >= from && n.date <= through).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id.localeCompare(b.id)));

export async function setNotes(args: Json, ctx: McpContext, today: string): Promise<Json> {
  if (!Array.isArray(args.notes) || args.notes.length === 0) throw new ValidationError('notes must be a non-empty array');
  if (args.notes.length > 20) throw new ValidationError('at most 20 notes per call');
  const input: unknown[] = args.notes;
  return updateMeta(ctx.store, NOTES_KEY, (raw) => {
  let notes = parseNotes(raw);
  const saved: string[] = [];
  const deleted: string[] = [];
  for (const item of input) {
    if (typeof item !== 'object' || item === null) throw new ValidationError('each note must be an object');
    const r = item as Json;
    const id = r.id === undefined || r.id === null ? null : String(r.id);
    if (id !== null && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new ValidationError('id must be a short slug (lowercase letters, digits, dashes)');
    if (r.delete === true) {
      if (id === null) throw new ValidationError('delete needs the id of the note');
      if (!notes.some((n) => n.id === id)) throw new ValidationError(`no note "${id}"`);
      notes = notes.filter((n) => n.id !== id);
      deleted.push(id);
      continue;
    }
    const existing = id !== null ? notes.find((n) => n.id === id) : undefined;
    const date = r.date === undefined || r.date === null ? (existing?.date ?? today) : String(r.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError('date must look like YYYY-MM-DD');
    const text = r.text === undefined || r.text === null ? existing?.text : String(r.text).trim();
    if (!text) throw new ValidationError('a note needs text');
    if (text.length > NOTE_MAX_CHARS) throw new ValidationError(`a note is at most ${NOTE_MAX_CHARS} characters (this one is ${text.length})`);
    const newId = id ?? `${date}-${notes.filter((n) => n.date === date).length + 1}`;
    notes = [...notes.filter((n) => n.id !== newId), { id: newId, date, text }];
    saved.push(newId);
  }
  if (notes.length > MAX_NOTES) notes = [...notes].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, MAX_NOTES);
  return { next: JSON.stringify(notes), result: { saved, deleted, notes: notes.length } };
  });
}

function parseDays(value: unknown, fallback: number, min: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_DAYS) {
    throw new ValidationError(`days must be a whole number from ${min} to ${MAX_DAYS}`);
  }
  return value;
}

async function callMusicTool(name: string, args: Json, ctx: McpContext): Promise<Json> {
  const { store, timeZone } = ctx;
  const nowDate = ctx.now ?? new Date();
  const today = plannerToday(timeZone, nowDate);
  const musicIO: ExperimentIO = {
    list: () => store.listMusicExperiments(),
    save: (e) => store.saveMusicExperiment(e),
    remove: (id) => store.deleteMusicExperiment(id),
  };

  switch (name) {
    case 'get_watch_log': {
      const days = parseDays(args.days, 14, 1);
      const from = new Date(plannerTimeToEpoch(shiftDate(today, -days), '04:00', timeZone)).toISOString();
      return summarizeWatch(await store.listWatch(from), timeZone, today, days);
    }
    case 'get_music_sessions': {
      await settleAutoSessions(store, nowDate.getTime());
      const days = parseDays(args.days, 14, 1);
      const sessions = await store.listMusic(new Date(plannerTimeToEpoch(shiftDate(today, -days), '04:00', timeZone)).toISOString());
      // Tapping through the colors leaves stretches shorter than a minute (pink to green passes blue); they say nothing, so they are left out.
      const real = sessions.filter((s) => s.endedAt === null || Date.parse(s.endedAt) - Date.parse(s.startedAt) >= 30_000);
      const dayNotes = notesIn(await loadNotes(store), shiftDate(today, -days), today);
      const watches = await store.listWatch(new Date(plannerTimeToEpoch(shiftDate(today, -days), '04:00', timeZone)).toISOString());
      return {
        window_days: days,
        note_sessions: 'A session is one sitting: videos with pauses of up to 15 minutes between them. For sessions the Firefox extension recorded, `playing_minutes` is the time a video really played and `pauses` counts the pauses of 30 seconds or more inside it (`paused_minutes` in total); `minutes` is the whole span.',
        left_out_blips: sessions.length - real.length,
        ...(dayNotes.length ? { notes: dayNotes } : {}),
        sessions: real.map((s) => {
          const start = Date.parse(s.startedAt);
          return {
            date: dateOf(start, timeZone),
            start: timeOf(start, timeZone),
            mode: s.mode ?? 'browsing',
            end: s.endedAt ? timeOf(Date.parse(s.endedAt), timeZone) : null,
            minutes: s.endedAt ? Math.round((Date.parse(s.endedAt) - start) / 60_000) : null,
            open: s.endedAt === null,
            ...(s.id.startsWith(AUTO_PREFIX) ? sessionMakeup(s.id, watches) : {}),
          };
        }),
      };
    }
    case 'get_music_stats': {
      await settleAutoSessions(store, nowDate.getTime());
      const days = parseDays(args.days, 28, 7);
      const from = shiftDate(today, -days);
      const [all, sessions] = await Promise.all([
        store.listRange(from, today),
        store.listMusic(new Date(plannerTimeToEpoch(shiftDate(from, -1), '00:00', timeZone)).toISOString()),
      ]);
      const dayNotes = notesIn(await loadNotes(store), from, today);
      const watches = await store.listWatch(new Date(plannerTimeToEpoch(shiftDate(from, -1), '00:00', timeZone)).toISOString());
      // YouTube counts as on only while a video was really playing (pauses of 30 seconds or more are off), not for the whole session
      return { ...computeMusicStats(all, expandAutoSessions(sessions, watches), timeZone, today, days, nowDate.getTime()), ...(dayNotes.length ? { day_notes: dayNotes } : {}) };
    }
    case 'get_music_notes': {
      const days = parseDays(args.days, 28, 1);
      return { window_days: days, notes: notesIn(await loadNotes(store), shiftDate(today, -days), today) };
    }
    case 'set_music_notes':
      return setNotes(args, ctx, today);
    case 'get_music_experiments': {
      const experiments = await store.listMusicExperiments();
      const earliest = experiments.filter((e) => e.status === 'running').map((e) => shiftDate(e.startedOn, -14));
      const from = [shiftDate(today, -14), ...earliest].sort()[0];
      const [all, ratings] = await Promise.all([store.listRange(from, today), store.listRatings(from, today)]);
      return { experiments: evaluateExperiments(all, ratings, experiments, timeZone, today) };
    }
    case 'set_music_experiments':
      return setExperiments(args, ctx, musicIO);
    default:
      throw new RpcError(-32602, `Unknown tool: ${name}`);
  }
}

// ---------------------------------------------------------------- JSON-RPC over HTTP (the same shape as the planner's endpoint)

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

async function handleMethod(m: Json, ctx: McpContext): Promise<unknown> {
  const params = (m.params ?? {}) as Json;
  switch (m.method) {
    case 'initialize': {
      const wanted = params.protocolVersion;
      return {
        protocolVersion: SUPPORTED_VERSIONS.includes(wanted as string) ? (wanted as string) : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: MUSIC_INSTRUCTIONS,
      };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: TOOLS };
    case 'tools/call': {
      if (typeof params.name !== 'string') throw new RpcError(-32602, 'tools/call needs a name');
      try {
        const result = await callMusicTool(params.name, (params.arguments ?? {}) as Json, ctx);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        if (err instanceof ValidationError) return { content: [{ type: 'text', text: err.message }], isError: true };
        throw err;
      }
    }
    default:
      throw new RpcError(-32601, `Method not found: ${String(m.method)}`);
  }
}

async function handleOne(msg: unknown, ctx: McpContext): Promise<Json | null> {
  if (typeof msg !== 'object' || msg === null || (msg as Json).jsonrpc !== '2.0') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const m = msg as Json;
  if (!(typeof m.method === 'string' && m.id !== undefined && m.id !== null)) return null;
  try {
    return { jsonrpc: '2.0', id: m.id, result: await handleMethod(m, ctx) };
  } catch (err) {
    if (err instanceof RpcError) return { jsonrpc: '2.0', id: m.id, error: { code: err.code, message: err.message } };
    console.error('music MCP failure', err);
    return { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'Internal error' } };
  }
}

export async function handleMusicMcpPost(request: Request, ctx: McpContext): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });
  }
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map((m) => handleOne(m, ctx)))).filter((r): r is Json => r !== null);
    return replies.length ? Response.json(replies) : new Response(null, { status: 202 });
  }
  const reply = await handleOne(body, ctx);
  return reply ? Response.json(reply) : new Response(null, { status: 202 });
}
