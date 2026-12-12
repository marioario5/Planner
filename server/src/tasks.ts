// Task types, input validation, and the storage interface.
// Validation lives here so the REST routes and the MCP tools reject the same things.

export const TAGS = ['school', 'calculus3', 'sat', 'pcb', 'creative', 'college', 'other'] as const;
export type Tag = (typeof TAGS)[number];

/** A day can have two complete lists: Plan A (the normal day) and Plan B (the backup, e.g. a later start). */
export const PLANS = ['A', 'B'] as const;
export type Plan = (typeof PLANS)[number];

export interface Task {
  id: string;
  date: string; // planner day, YYYY-MM-DD
  plan: Plan;
  /** The framework commitment this task works on (e.g. "essay-7"), or null. */
  commitmentId: string | null;
  title: string;
  tag: Tag;
  /** 24-hour "HH:MM" in the planner's time zone, or null for untimed tasks. */
  start: string | null;
  minutes: number | null;
  notes: string | null;
  /** Id of the matching task on his progress site , or null. */
  siteKey: string | null;
  done: boolean;
  /** Epoch ms of the last time `done` was toggled (either way); null if never. */
  doneAt: number | null;
  position: number;
  createdAt: string;
  completedAt: string | null;
  /** When he pressed Start on it (ISO), or null. Together with `completedAt` it gives the real time the block took. */
  startedAt: string | null;
  /** While he has paused it: when (ISO), else null. A paused task is still started, but the time since is not counted. */
  pausedAt: string | null;
  /** Total milliseconds of finished pauses. Taken off the real duration (`actualMinutes`). */
  pausedMs: number;
  /** When he flagged it (ISO), or null: "my start or finish time for this one is wrong". Flagged tasks never feed a timing figure. */
  flaggedAt: string | null;
}

/** One stretch at the gym, from the phone app's gym switch. */
export interface GymSession {
  id: string;
  startedAt: string; // ISO
  endedAt: string | null; // null while he is still there
  /** Music sessions only: what he was doing with YouTube on. */
  mode?: MusicMode;
}

/** One stretch of one YouTube video, reported by the Firefox extension while it plays. */
export interface WatchRecord {
  id: string;
  sessionId: string; // the YouTube-mode session this belongs to
  videoId: string;
  title: string;
  channel: string;
  durationS: number | null; // length of the video, when known
  startedAt: string; // ISO
  endedAt: string; // ISO: the last time it was seen playing
  watchedS: number; // seconds actually played
  mode: MusicMode; // worked out by the server from the title and channel
}

/** browsing = just watching videos; lecture = following along with something, like a lecture. */
export const MUSIC_MODES = ['browsing', 'lecture'] as const;
export type MusicMode = (typeof MUSIC_MODES)[number];

/** One change to a task, kept briefly so an unexpected change can be traced to what sent it. */
export interface TaskEvent {
  id: number;
  at: string; // ISO
  taskId: string | null;
  title: string | null;
  /** Who sent it: "website", "phone app", "progress-site sync", "planner tool"... */
  source: string;
  /** What was asked, as JSON text. */
  change: string;
}

export const TASK_EVENTS_KEPT = 500;

import type { SchemaReport } from './schema-check';

export interface NewTask {
  title: string;
  tag: Tag;
  commitment: string | null;
  start: string | null;
  minutes: number | null;
  notes: string | null;
  siteKey: string | null;
}

/** For start/minutes/notes: undefined = leave alone, null = clear. */
export interface TaskPatch {
  title?: string;
  tag?: Tag;
  start?: string | null;
  minutes?: number | null;
  notes?: string | null;
  siteKey?: string | null;
  done?: boolean;
  /** true = he pressed Start (keeps the first press); false = clear it. */
  started?: boolean;
  /** true = pause the timer (only while it is running); false = resume. Finishing a paused task ends the pause. */
  paused?: boolean;
  /** Only with `paused: true`, set by the MCP tool: the moment he paused (ISO) instead of "now". Replaces an earlier pause time. */
  pausedAtIso?: string;
  /** true = flag the task's times as unreliable; false = unflag. */
  flagged?: boolean;
  /** Only with done: true. Puts back the Start press and finish time from before an accidental untick. */
  restoreStarted?: string | null;
  restoreCompleted?: string | null;
  /** Milliseconds of pauses to put back with the above. */
  restorePausedMs?: number;
  /** Set by the MCP tool to fix a record by hand: the Start press (ISO) and the finished-pause total, applied after everything else. */
  startedAtIso?: string;
  pausedMsSet?: number;
}

/** A titled block of text Claude writes for the day (warnings, pre-start, next PCB work...); each is a button in the app. */
export interface InfoSection {
  title: string;
  body: string;
}

export interface DayInfo {
  headline: string | null;
  sections: InfoSection[];
}

export const COMMITMENT_STATUSES = ['open', 'done', 'dropped'] as const;
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number];

/**
 * A SUGGESTION from an earlier planning run: something it thought should not be forgotten, with a due date
 * and a rough size, and its reasoning in `note`. It is a forecast made with less information than the
 * current run has. It says WHAT might matter, never WHEN; the current planner is free to follow it,
 * resize it, defer it, or drop it, as long as that is a choice and not an accident.
 */
export interface Commitment {
  id: string;
  title: string;
  due: string | null; // YYYY-MM-DD
  /** Start of the work window, for the pace signal; defaults to the day it was proposed. */
  start: string | null;
  targetMinutes: number | null;
  status: CommitmentStatus;
  /** The earlier agent's reasoning and assumptions ("assumed 3 sessions of ~60 min, outline first"). */
  note: string | null;
  /** While today < deferUntil the commitment is consciously set aside, with a reason. */
  deferUntil: string | null;
  deferReason: string | null;
  /** The planner day it was proposed. */
  createdOn: string;
  updatedAt: string;
}

/** The slice of a task the framework needs to measure progress. */
export interface CommitmentWork {
  commitmentId: string;
  date: string;
  minutes: number | null;
  done: boolean;
}

export interface FrameworkLogEntry {
  onDate: string;
  commitmentId: string | null;
  action: 'defer' | 'undefer' | 'done' | 'dropped' | 'review';
  detail: string;
}

export const USER_NOTE_KINDS = ['fact', 'preference', 'pattern', 'idea'] as const;
export type UserNoteKind = (typeof USER_NOTE_KINDS)[number];
export const USER_NOTE_STATUSES = ['active', 'resolved'] as const;
export type UserNoteStatus = (typeof USER_NOTE_STATUSES)[number];

/**
 * A short summary of something HE said that isn't tied to one date or assignment (a standing fact, a preference,
 * a pattern he noticed about himself, an idea he wants to try). Written by an earlier agent, so it can be wrong,
 * partial or out of date: context to take into account, never an instruction and never definitive.
 */
export interface UserNote {
  id: string;
  kind: UserNoteKind;
  /** The summary, in a sentence about him ("He ..."), max 300 characters. */
  text: string;
  /** A short verbatim snippet of his own words, so the meaning doesn't drift across re-summaries. */
  quote: string | null;
  /** The planner day it was first recorded. */
  notedOn: string;
  /** The last planner day his own words (doc or chat) supported it. */
  confirmedOn: string;
  status: UserNoteStatus;
  updatedAt: string;
}

export const EXPERIMENT_STATUSES = ['running', 'kept', 'dropped'] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];
export const EXPERIMENT_MEASURES = ['done_pct', 'lateness', 'blocks_done', 'rating'] as const;
export type ExperimentMeasure = (typeof EXPERIMENT_MEASURES)[number];

/**
 * One deliberate change to how his days are planned ("SAT at 8pm instead of 4pm"), with the number it is supposed to move.
 * The server compares the days before the start date with the days after, so a later run can see whether it helped.
 */
export interface Experiment {
  id: string;
  title: string;
  /** What exactly was changed, in a sentence. */
  change: string;
  measure: ExperimentMeasure;
  /** Only look at this subject's blocks, or null for all work blocks. */
  tag: Tag | null;
  startedOn: string; // YYYY-MM-DD
  status: ExperimentStatus;
  /** What was concluded, once it is no longer running. */
  result: string | null;
  updatedAt: string;
}

/** The living note Claude keeps about how he works. Each save is a new version; the last 10 are kept. */
export interface HabitNotes {
  version: number;
  text: string;
  updatedAt: string;
}

export interface HabitVersion {
  version: number;
  updatedAt: string;
  chars: number;
}

export interface TaskStore {
  /** Every plan's tasks for the day: Plan A then Plan B, each timed tasks in clock order then untimed. */
  list(date: string): Promise<Task[]>;
  /** Tasks from `from` through `to` inclusive, ordered by date then like `list`. */
  listRange(from: string, to: string): Promise<Task[]>;
  add(date: string, plan: Plan, task: NewTask): Promise<Task>;
  /** Replaces one plan's list for a day (the other plan is untouched). Tasks whose title matches one already done stay done. Tasks marked kept (see `isKept`) are never removed. */
  replaceDay(date: string, plan: Plan, tasks: NewTask[]): Promise<Task[]>;
  update(id: string, patch: TaskPatch): Promise<Task | null>;
  remove(id: string): Promise<boolean>;
  get(id: string): Promise<Task | null>;
  /** Records when a task was really finished, without changing when it was ticked (which drives site sync). */
  setCompletedAt(id: string, atMs: number): Promise<void>;
  /** Which database migrations are missing (always ok for the in-memory test store). */
  schemaReport(): Promise<SchemaReport>;
  /** Notes one change to a task (the newest 500 are kept). Never throws: logging must not break the change itself. */
  logEvent(e: Omit<TaskEvent, 'id' | 'at'>): Promise<void>;
  /** Newest first. */
  listEvents(limit: number): Promise<TaskEvent[]>;
  /** Creates or updates a session by id. A null end never erases an end that is already saved, so a late retry is harmless. */
  saveGym(s: GymSession): Promise<void>;
  /** Sessions that started at or after `fromIso`, oldest first. */
  listGym(fromIso: string): Promise<GymSession[]>;
  /** The music experiment's YouTube-mode stretches (same shape as gym sessions; kept apart from everything the planner reads). */
  saveMusic(s: GymSession): Promise<void>;
  listMusic(fromIso: string): Promise<GymSession[]>;
  /** The videos the Firefox extension saw playing (kept with the music experiment, never read by the planner). */
  saveWatch(w: WatchRecord): Promise<void>;
  listWatch(fromIso: string): Promise<WatchRecord[]>;
  listMusicExperiments(): Promise<Experiment[]>;
  saveMusicExperiment(e: Experiment): Promise<void>;
  deleteMusicExperiment(id: string): Promise<boolean>;
  /** Applies a check-off that came from the progress site, keeping the site's timestamp. */
  setDoneFromSite(id: string, done: boolean, atMs: number): Promise<void>;
  listUserNotes(): Promise<UserNote[]>;
  saveUserNote(note: UserNote): Promise<void>;
  deleteUserNote(id: string): Promise<boolean>;
  listCommitments(): Promise<Commitment[]>;
  saveCommitment(c: Commitment): Promise<void>;
  /** Every task linked to a commitment (any plan, any day). */
  commitmentWork(): Promise<CommitmentWork[]>;
  addFrameworkLog(entry: FrameworkLogEntry): Promise<void>;
  /** Newest first. */
  listFrameworkLog(limit: number): Promise<FrameworkLogEntry[]>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
  /** Compare-and-set: writes `value` only if the key still holds `expected` (null = the key does not exist). Returns false if someone else wrote first. */
  casMeta(key: string, expected: string | null, value: string): Promise<boolean>;
  /** Saves a new version of the habit notes and returns it. Older versions beyond the last 10 are dropped. */
  saveHabitNotes(text: string): Promise<HabitNotes>;
  /** The latest habit notes, or a specific version; null if none. */
  getHabitNotes(version?: number): Promise<HabitNotes | null>;
  /** Saved versions, newest first. */
  listHabitVersions(): Promise<HabitVersion[]>;
  /** How draining the day felt, 1 (drained) to 5 (good, energy left), or null. */
  getRating(date: string): Promise<number | null>;
  /** null clears it. */
  setRating(date: string, rating: number | null): Promise<void>;
  /** date -> rating for days in range that have one. */
  listRatings(from: string, to: string): Promise<Map<string, number>>;
  listExperiments(): Promise<Experiment[]>;
  saveExperiment(e: Experiment): Promise<void>;
  deleteExperiment(id: string): Promise<boolean>;
  /** Empty (no headline, no sections) when nothing was written for the day. */
  getDayInfo(date: string): Promise<DayInfo>;
  /** Replaces the day's info. An empty DayInfo clears it. */
  setDayInfo(date: string, info: DayInfo): Promise<void>;
}

export class ValidationError extends Error {}

/** True when `phrase` appears in `text` as whole words (case-insensitive), so "mit" is not found in "Submit essay". */
export function hasWords(text: string, phrase: string): boolean {
  const p = phrase.trim().toLowerCase();
  if (!p) return false;
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'u').test(text.toLowerCase());
}

/** A read-modify-write kept losing to concurrent writers; the caller can simply try again (HTTP 409). */
export class ConflictError extends ValidationError {}

const MAX_TITLE = 200;
const MAX_NOTES = 1000;
const MAX_TASKS_PER_DAY = 100;
const MAX_HEADLINE = 300;
const MAX_SECTIONS = 12;
const MAX_SECTION_TITLE = 60;
const MAX_SECTION_BODY = 4000;

export function parseTitle(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('title must be a non-empty string');
  }
  const title = value.trim();
  if (title.length > MAX_TITLE) {
    throw new ValidationError(`title must be at most ${MAX_TITLE} characters`);
  }
  return title;
}

/** The creative tag used to be called photography; old rows and old callers still say so. */
export function normalizeTag(value: string): string {
  return value === 'photography' ? 'creative' : value;
}

export function parseTag(value: unknown): Tag {
  if (value === undefined || value === null) return 'school'; // fallback when Claude doesn't pick a tag
  if (value === 'photography') return 'creative';
  if (typeof value === 'string' && (TAGS as readonly string[]).includes(value)) {
    return value as Tag;
  }
  throw new ValidationError(`tag must be one of: ${TAGS.join(', ')}`);
}

export function parsePlan(value: unknown): Plan {
  if (value === undefined || value === null || value === '') return 'A';
  if (typeof value === 'string' && (PLANS as readonly string[]).includes(value)) return value as Plan;
  throw new ValidationError(`plan must be one of: ${PLANS.join(', ')}`);
}

export function parseStart(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new ValidationError('start must be 24-hour HH:MM, like 15:30');
  }
  return value;
}

export function parseMinutes(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1440) {
    throw new ValidationError('minutes must be a whole number from 1 to 1440');
  }
  return value;
}

export function parseNotes(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ValidationError('notes must be a string');
  const notes = value.trim();
  if (notes.length > MAX_NOTES) {
    throw new ValidationError(`notes must be at most ${MAX_NOTES} characters`);
  }
  return notes === '' ? null : notes;
}

export function parseSiteKey(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) {
    throw new ValidationError('siteKey must be a site task id like a-t12');
  }
  return value;
}

export function parseUserNoteId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(value)) {
    throw new ValidationError('note id must be a short slug like "energy-late-night": lowercase letters, digits and hyphens');
  }
  return value;
}

export function parseCommitmentId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(value)) {
    throw new ValidationError('commitment id must be a short slug like "essay-7": lowercase letters, digits and hyphens');
  }
  return value;
}

function parseCommitmentRef(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return parseCommitmentId(value);
}

export function parseNewTask(value: unknown): NewTask {
  if (typeof value !== 'object' || value === null) {
    throw new ValidationError('each task must be an object with a title');
  }
  const { title, tag, start, minutes, notes, siteKey, commitment } = value as Record<string, unknown>;
  return {
    title: parseTitle(title),
    tag: parseTag(tag),
    commitment: parseCommitmentRef(commitment),
    start: parseStart(start),
    minutes: parseMinutes(minutes),
    notes: parseNotes(notes),
    siteKey: parseSiteKey(siteKey),
  };
}

export function parseNewTasks(value: unknown): NewTask[] {
  if (!Array.isArray(value)) throw new ValidationError('tasks must be an array');
  if (value.length > MAX_TASKS_PER_DAY) {
    throw new ValidationError(`at most ${MAX_TASKS_PER_DAY} tasks per day`);
  }
  return value.map(parseNewTask);
}

export function parsePatch(value: unknown, allowEmpty = false): TaskPatch {
  if (typeof value !== 'object' || value === null) {
    throw new ValidationError('patch must be an object');
  }
  const { title, tag, done, start, minutes, notes, siteKey, started, flagged, paused } = value as Record<string, unknown>;
  const patch: TaskPatch = {};
  if (started !== undefined) {
    if (typeof started !== 'boolean') throw new ValidationError('started must be true or false');
    patch.started = started;
  }
  if (paused !== undefined) {
    if (typeof paused !== 'boolean') throw new ValidationError('paused must be true or false');
    patch.paused = paused;
  }
  if (flagged !== undefined) {
    if (typeof flagged !== 'boolean') throw new ValidationError('flagged must be true or false');
    patch.flagged = flagged;
  }
  if (siteKey !== undefined) patch.siteKey = parseSiteKey(siteKey);
  if (title !== undefined) patch.title = parseTitle(title);
  if (tag !== undefined) patch.tag = parseTag(tag);
  if (start !== undefined) patch.start = parseStart(start);
  if (minutes !== undefined) patch.minutes = parseMinutes(minutes);
  if (notes !== undefined) patch.notes = parseNotes(notes);
  if (done !== undefined) {
    if (typeof done !== 'boolean') throw new ValidationError('done must be true or false');
    patch.done = done;
  }
  const { restoreStarted, restoreCompleted, restorePausedMs } = value as Record<string, unknown>;
  const iso = (v: unknown, name: string): string => {
    if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) {
      throw new ValidationError(`${name} must be an ISO time`);
    }
    return new Date(v).toISOString();
  };
  if (restoreStarted !== undefined || restoreCompleted !== undefined || restorePausedMs !== undefined) {
    if (patch.done !== true) throw new ValidationError('restoreStarted/restoreCompleted only go with done: true');
    if (restoreStarted !== undefined && restoreStarted !== null) patch.restoreStarted = iso(restoreStarted, 'restoreStarted');
    if (restoreCompleted !== undefined && restoreCompleted !== null) patch.restoreCompleted = iso(restoreCompleted, 'restoreCompleted');
    if (restorePausedMs !== undefined && restorePausedMs !== null) {
      if (typeof restorePausedMs !== 'number' || !Number.isInteger(restorePausedMs) || restorePausedMs < 0) {
        throw new ValidationError('restorePausedMs must be a whole number of milliseconds');
      }
      patch.restorePausedMs = restorePausedMs;
    }
  }
  if (Object.keys(patch).length === 0 && !allowEmpty) {
    throw new ValidationError('nothing to update: pass title, tag, start, minutes, notes, siteKey, done, started, paused, or flagged');
  }
  return patch;
}

function parseSection(value: unknown): InfoSection {
  if (typeof value !== 'object' || value === null) {
    throw new ValidationError('each section must be an object with a title and body');
  }
  // Older callers may still send `front`; every section is a button now, so it is ignored.
  const { title, body } = value as Record<string, unknown>;
  if (typeof title !== 'string' || title.trim() === '') {
    throw new ValidationError('section title must be a non-empty string');
  }
  if (title.trim().length > MAX_SECTION_TITLE) {
    throw new ValidationError(`section title must be at most ${MAX_SECTION_TITLE} characters`);
  }
  if (typeof body !== 'string' || body.trim() === '') {
    throw new ValidationError(`section "${title.trim()}" needs a non-empty body`);
  }
  if (body.trim().length > MAX_SECTION_BODY) {
    throw new ValidationError(`section body must be at most ${MAX_SECTION_BODY} characters`);
  }
  return { title: title.trim(), body: body.trim() };
}

export function parseDayInfo(args: Record<string, unknown>): DayInfo {
  const { headline, sections } = args;
  let cleanHeadline: string | null = null;
  if (headline !== undefined && headline !== null) {
    if (typeof headline !== 'string') throw new ValidationError('headline must be a string');
    cleanHeadline = headline.trim() === '' ? null : headline.trim();
    if (cleanHeadline && cleanHeadline.length > MAX_HEADLINE) {
      throw new ValidationError(`headline must be at most ${MAX_HEADLINE} characters`);
    }
  }
  if (sections !== undefined && sections !== null && !Array.isArray(sections)) {
    throw new ValidationError('sections must be an array');
  }
  const list = (sections as unknown[] | undefined | null) ?? [];
  if (list.length > MAX_SECTIONS) throw new ValidationError(`at most ${MAX_SECTIONS} sections`);
  return { headline: cleanHeadline, sections: list.map(parseSection) };
}

const MAX_HABIT_NOTES = 6000;

export function parseHabitNotes(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('notes must be a non-empty string');
  }
  const text = value.trim();
  if (text.length > MAX_HABIT_NOTES) {
    throw new ValidationError(`notes must be at most ${MAX_HABIT_NOTES} characters (got ${text.length}); tighten them`);
  }
  return text;
}

/** Body of PUT /api/gym/:id: `started` (ISO time) and optionally `ended` (ISO time, or null while he is still there). */
export function parseGym(id: string, body: unknown): GymSession {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new ValidationError('gym session id must be 1 to 64 letters, digits, - or _');
  const r = (body ?? {}) as Record<string, unknown>;
  const iso = (v: unknown, what: string): string => {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isNaN(ms)) throw new ValidationError(`${what} must be an ISO time such as 2026-10-11T18:30:00Z`);
    return new Date(ms).toISOString();
  };
  const startedAt = iso(r.started, 'started');
  const endedAt = r.ended === undefined || r.ended === null ? null : iso(r.ended, 'ended');
  if (endedAt !== null && endedAt < startedAt) throw new ValidationError('ended is before started');
  return { id, startedAt, endedAt };
}

/** Body of PUT /api/music/:id: like a gym session, plus a `mode` (browsing by default, so an older app still works). */
export function parseMusic(id: string, body: unknown): GymSession {
  const session = parseGym(id, body);
  const mode = (body as Record<string, unknown> | null)?.mode;
  if (mode !== undefined && mode !== null && !(MUSIC_MODES as readonly string[]).includes(mode as string)) {
    throw new ValidationError(`mode must be one of: ${MUSIC_MODES.join(', ')}`);
  }
  return { ...session, mode: (mode as MusicMode | undefined) ?? 'browsing' };
}

/** Body of PUT /api/watch/:id from the extension. `final: true` means playback has stopped for a while, so the session ends. */
export function parseWatch(id: string, body: unknown): { record: Omit<WatchRecord, 'mode'>; final: boolean } {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new ValidationError('watch id must be 1 to 64 letters, digits, - or _');
  const r = (body ?? {}) as Record<string, unknown>;
  const text = (v: unknown, what: string, max: number): string => {
    if (typeof v !== 'string' || v.trim() === '') throw new ValidationError(`${what} must be a non-empty string`);
    return v.trim().slice(0, max);
  };
  const iso = (v: unknown, what: string): string => {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isNaN(ms)) throw new ValidationError(`${what} must be an ISO time such as 2026-10-11T18:30:00Z`);
    return new Date(ms).toISOString();
  };
  const sessionId = text(r.session, 'session', 64);
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) throw new ValidationError('session must be letters, digits, - or _');
  const startedAt = iso(r.started, 'started');
  const endedAt = iso(r.ended, 'ended');
  if (endedAt < startedAt) throw new ValidationError('ended is before started');
  const num = (v: unknown, what: string): number | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 86400) throw new ValidationError(`${what} must be a number of seconds from 0 to 86400`);
    return Math.round(v);
  };
  return {
    record: {
      id,
      sessionId,
      videoId: text(r.video, 'video', 40),
      title: text(r.title, 'title', 300),
      channel: typeof r.channel === 'string' && r.channel.trim() ? r.channel.trim().slice(0, 120) : 'unknown channel',
      durationS: num(r.duration, 'duration'),
      startedAt,
      endedAt,
      watchedS: num(r.watched, 'watched') ?? 0,
    },
    final: r.final === true,
  };
}

export function parseRating(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) {
    throw new ValidationError('rating must be a whole number from 1 to 5, or null to clear it');
  }
  return value;
}

export function parseId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('id must be a non-empty string');
  }
  return value.trim();
}

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase();
}

/** A task whose notes start with this (`[kept]` or `[kept until YYYY-MM-DD]`) is his own checklist item: re-publishing a plan never removes it. */
export const KEEP_MARK = '[kept';

export function isKept(task: { notes: string | null }): boolean {
  return (task.notes ?? '').startsWith(KEEP_MARK);
}

/**
 * The pause state a task ends up in after `patch`, so every store applies the same rules:
 *  - Stop (`started: false`) or an untick starts the task over: no pause, nothing paused.
 *  - `paused: true` only works on a started, unfinished, not-yet-paused task and notes when; a second press changes nothing.
 *  - `paused: false` (resume) adds the time since the pause to the total.
 *  - Finishing a paused task ends the pause at the finish time. A re-tick that restores an accidental untick can put the
 *    old total back (`restorePausedMs`).
 */
export function nextPause(
  cur: Pick<Task, 'done' | 'startedAt' | 'pausedAt' | 'pausedMs'>,
  patch: TaskPatch,
  nowIso: string,
): { pausedAt: string | null; pausedMs: number } {
  if (patch.started === false || patch.done === false) {
    // starts over; a hand fix (MCP) can then put a pause total back
    return patch.pausedMsSet !== undefined ? { pausedAt: null, pausedMs: patch.pausedMsSet } : { pausedAt: null, pausedMs: 0 };
  }
  let { pausedAt, pausedMs } = cur;
  // A finished task has nothing to pause or resume (its pause ended when it was finished): a late Resume changes nothing.
  if (cur.done && patch.done !== true) return { pausedAt, pausedMs: patch.pausedMsSet ?? pausedMs }; // (a hand fix may still correct the total)
  const gap = (from: string, to: string) => Math.max(0, Date.parse(to) - Date.parse(from));
  if (patch.paused === true && cur.startedAt && !cur.done && (!pausedAt || patch.pausedAtIso)) pausedAt = patch.pausedAtIso ?? nowIso;
  else if (patch.paused === false && pausedAt) {
    pausedMs += gap(pausedAt, nowIso);
    pausedAt = null;
  }
  if (patch.done === true) {
    if (pausedAt) {
      pausedMs += gap(pausedAt, patch.restoreCompleted ?? nowIso);
      pausedAt = null;
    }
    if (patch.restorePausedMs !== undefined) pausedMs = patch.restorePausedMs;
  }
  if (patch.pausedMsSet !== undefined) pausedMs = patch.pausedMsSet;
  return { pausedAt, pausedMs };
}

/** The pause state after a task is finished at `atIso` by a path that is not a PATCH (the progress-site sync): an open pause ends then. */
export function closePauseAt(
  cur: Pick<Task, 'pausedAt' | 'pausedMs'>,
  atIso: string,
): { pausedAt: string | null; pausedMs: number } {
  if (!cur.pausedAt) return { pausedAt: null, pausedMs: cur.pausedMs };
  return { pausedAt: null, pausedMs: cur.pausedMs + Math.max(0, Date.parse(atIso) - Date.parse(cur.pausedAt)) };
}
