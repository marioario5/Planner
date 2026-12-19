// The assignments list: school homework with its class, due date and his time estimate. It replaces the "School Tasks for Tomorrow"
// Google Doc. He adds and ticks items on the phone app or the website (REST: see homework-api.ts); the daily planner reads it with
// get_homework, and set_daily_plan checks the plan against it (homework_check).

import { updateMeta } from './meta';
import { ValidationError, hasWords, type Plan, type TaskStore } from './tasks';

export const HOMEWORK_KEY = 'homework';
export const HOMEWORK_NOTE_KEY = 'homework_note';
export const MAX_ITEMS = 80;
/** Ticked-off items stay on the list this long (so he can untick a mistake), then drop off on the next save. */
export const KEEP_DONE_DAYS = 14;
/** An open item due within this many days (or overdue) must have a block in today's plan. */
export const FLAG_DAYS = 1;

export interface HomeworkItem {
  id: string;
  title: string;
  subject: string | null;
  due: string | null; // YYYY-MM-DD
  minutes: number | null; // his honest estimate
  split: number | null; // 1 (one sitting) to 5 (splits easily)
  note: string | null;
  done: boolean;
  done_at: number | null; // epoch ms
  created_at: number;
}

export interface HomeworkNote {
  text: string;
  updated_at: number;
}

const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000);

const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseHomework(raw: string | null): HomeworkItem[] {
  if (!raw) return [];
  try {
    const j = JSON.parse(raw);
    return Array.isArray(j) ? (j as HomeworkItem[]) : [];
  } catch {
    return [];
  }
}

export function parseHomeworkNote(raw: string | null): HomeworkNote | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    return j && typeof j.text === 'string' ? (j as HomeworkNote) : null;
  } catch {
    return null;
  }
}

const text = (v: unknown, what: string, max: number): string => {
  if (typeof v !== 'string' || v.trim() === '') throw new ValidationError(`${what} must be a non-empty string`);
  if (v.trim().length > max) throw new ValidationError(`${what} must be at most ${max} characters`);
  return v.trim();
};
const optText = (v: unknown, what: string, max: number): string | null => (v === null || (typeof v === 'string' && v.trim() === '') ? null : text(v, what, max));

/**
 * Applies a set_homework call: items are added or updated by id (an existing id takes partial updates; null clears subject, due,
 * minutes, split or note), `remove` deletes some. `done: true` stamps done_at. Done items older than KEEP_DONE_DAYS are dropped.
 */
export function applyHomework(existing: HomeworkItem[], input: { items?: unknown; remove?: unknown }, nowMs: number): HomeworkItem[] {
  const byId = new Map(existing.map((i) => [i.id, { ...i }]));
  if (input.items !== undefined) {
    if (!Array.isArray(input.items)) throw new ValidationError('items must be an array');
    for (const raw of input.items) {
      if (typeof raw !== 'object' || raw === null) throw new ValidationError('each item must be an object');
      const r = raw as Record<string, unknown>;
      if (typeof r.id !== 'string' || !SLUG.test(r.id)) throw new ValidationError('item id must be a slug (lowercase letters, digits, dashes)');
      const prev = byId.get(r.id);
      if (!prev && r.title === undefined) throw new ValidationError(`new item "${r.id}" needs a title`);
      const item: HomeworkItem = prev ?? { id: r.id, title: '', subject: null, due: null, minutes: null, split: null, note: null, done: false, done_at: null, created_at: nowMs };
      if (r.title !== undefined) item.title = text(r.title, 'title', 120);
      if (r.subject !== undefined) item.subject = optText(r.subject, 'subject', 40);
      if (r.note !== undefined) item.note = optText(r.note, 'note', 300);
      if (r.due !== undefined) {
        if (r.due === null || r.due === '') item.due = null;
        else if (typeof r.due !== 'string' || !DATE.test(r.due) || Number.isNaN(Date.parse(r.due + 'T00:00:00Z'))) throw new ValidationError('due must be YYYY-MM-DD or null');
        else item.due = r.due;
      }
      if (r.minutes !== undefined) {
        if (r.minutes === null) item.minutes = null;
        else if (!Number.isInteger(r.minutes) || (r.minutes as number) < 1 || (r.minutes as number) > 720) throw new ValidationError('minutes must be a whole number from 1 to 720, or null');
        else item.minutes = r.minutes as number;
      }
      if (r.split !== undefined) {
        if (r.split === null) item.split = null;
        else if (!Number.isInteger(r.split) || (r.split as number) < 1 || (r.split as number) > 5) throw new ValidationError('split must be 1 to 5, or null');
        else item.split = r.split as number;
      }
      if (r.done !== undefined) {
        if (typeof r.done !== 'boolean') throw new ValidationError('done must be true or false');
        if (r.done && !item.done) item.done_at = nowMs;
        if (!r.done) item.done_at = null;
        item.done = r.done;
      }
      byId.set(item.id, item);
    }
  }
  if (input.remove !== undefined) {
    if (!Array.isArray(input.remove) || input.remove.some((x) => typeof x !== 'string')) throw new ValidationError('remove must be an array of item ids');
    for (const id of input.remove as string[]) byId.delete(id);
  }
  const cutoff = nowMs - KEEP_DONE_DAYS * 86_400_000;
  const out = [...byId.values()].filter((i) => !(i.done && i.done_at !== null && i.done_at < cutoff));
  if (out.length > MAX_ITEMS) throw new ValidationError(`at most ${MAX_ITEMS} items (tick off or remove some first)`);
  return out;
}

export function applyHomeworkNote(textIn: unknown, nowMs: number): HomeworkNote | null {
  if (typeof textIn !== 'string') throw new ValidationError('text must be a string');
  const t = textIn.trim();
  if (t.length > 1000) throw new ValidationError('the note must be at most 1000 characters');
  return t === '' ? null : { text: t, updated_at: nowMs };
}

const byDue = (a: HomeworkItem, b: HomeworkItem) => (a.due ?? '9999') < (b.due ?? '9999') ? -1 : (a.due ?? '9999') > (b.due ?? '9999') ? 1 : a.created_at - b.created_at;

export function viewHomework(items: HomeworkItem[], note: HomeworkNote | null, today: string, nowMs: number) {
  const open = items.filter((i) => !i.done).sort(byDue).map((i) => ({ ...i, days_left: i.due ? daysBetween(today, i.due) : null }));
  const done = items.filter((i) => i.done).sort((a, b) => (b.done_at ?? 0) - (a.done_at ?? 0));
  return {
    today,
    open,
    flagged: open.filter((i) => i.days_left !== null && i.days_left <= FLAG_DAYS).map((i) => ({ id: i.id, title: i.title, subject: i.subject, due: i.due, days_left: i.days_left, minutes: i.minutes })),
    recently_done: done.filter((i) => i.done_at !== null && nowMs - i.done_at <= 7 * 86_400_000),
    note_for_planner: note?.text ?? null,
  };
}

/** Open assignments due tomorrow or sooner (overdue included) that no block in today's plan names. */
export function homeworkCheck(items: HomeworkItem[], today: string, planTitles: string[]) {
  const titles = planTitles.map((t) => t.toLowerCase());
  const named = (i: HomeworkItem) => titles.some((t) => hasWords(t, i.title) || (i.subject !== null && hasWords(t, i.subject)));
  const missing = items
    .filter((i) => !i.done && i.due !== null && daysBetween(today, i.due) <= FLAG_DAYS && !named(i))
    .map((i) => ({ id: i.id, title: i.title, subject: i.subject, due: i.due, days_left: daysBetween(today, i.due!), minutes: i.minutes }));
  if (missing.length === 0) return null;
  return {
    missing,
    rule: 'Every open assignment due tomorrow or sooner needs a block in today\'s plan (put the assignment title or its class in the block title), or a stated reason in Warnings. Fix the plan and publish again.',
  };
}

export interface DayBlock {
  date: string;
  plan: string;
  title: string;
  minutes: number | null;
  done: boolean;
}

/** Done blocks must cover this share of the estimate (small rounding in how he split it should not matter). */
export const COVER_SHARE = 0.9;

/**
 * Ticks an open assignment once the blocks he has finished for it add up to his time estimate, across all days: two 60-minute blocks
 * on a 120-minute assignment tick it after the second, even on different days, and one 60-minute block never does. A block belongs to
 * an assignment when its title names the assignment, or names its class and that class has only one open assignment (so "Study AP Gov"
 * cannot tick two Gov assignments by mistake). Plans A and B are alternatives for the same day, so per day only the plan with more
 * finished minutes for it counts. An assignment with no time estimate, or that no block names, is left alone.
 */
export function autoTickAssignments(items: HomeworkItem[], blocks: DayBlock[], nowMs: number): { items: HomeworkItem[]; ticked: string[] } {
  const open = items.filter((i) => !i.done);
  const ticked: string[] = [];
  const next = items.map((i) => {
    if (i.done || i.minutes === null) return i;
    let mine = blocks.filter((b) => hasWords(b.title, i.title));
    if (mine.length === 0 && i.subject !== null) {
      const subject = i.subject;
      const sameClass = open.filter((o) => o.subject !== null && o.subject.toLowerCase() === subject.toLowerCase());
      if (sameClass.length === 1) mine = blocks.filter((b) => hasWords(b.title, subject));
    }
    const perDay = new Map<string, number>();
    const perPlan = new Map<string, number>();
    for (const b of mine) {
      if (!b.done) continue;
      const k = `${b.date}|${b.plan}`;
      perPlan.set(k, (perPlan.get(k) ?? 0) + (b.minutes ?? 0));
    }
    for (const [k, m] of perPlan) {
      const date = k.split('|')[0];
      perDay.set(date, Math.max(perDay.get(date) ?? 0, m));
    }
    const doneMinutes = [...perDay.values()].reduce((x, y) => x + y, 0);
    if (doneMinutes < i.minutes * COVER_SHARE) return i;
    ticked.push(i.id);
    return { ...i, done: true, done_at: nowMs };
  });
  return { items: next, ticked };
}

const shiftDate = (date: string, days: number): string => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

/** Called after a block is ticked: ticks any assignment whose finished blocks now cover its estimate. Returns the ids it ticked. */
export async function autoTickHomework(store: TaskStore, date: string, _plan: Plan, nowMs: number): Promise<string[]> {
  const blocks = (await store.listRange(shiftDate(date, -45), shiftDate(date, 45))).map((t) => ({ date: t.date, plan: t.plan, title: t.title, minutes: t.minutes, done: t.done }));
  return updateMeta(store, HOMEWORK_KEY, (raw) => {
    const items = parseHomework(raw);
    const r = autoTickAssignments(items, blocks, nowMs);
    return r.ticked.length === 0 ? { next: raw ?? '', result: [] as string[] } : { next: JSON.stringify(r.items), result: r.ticked };
  });
}

export const HOMEWORK_NOTE_TEXT =
  'THE ASSIGNMENTS LIST: what he has to hand in, added by him on the app or the website (this replaces the School Tasks doc). ' +
  'Dates and estimates are his. `flagged` are open items due tomorrow or sooner (overdue included). `note_for_planner` is his free-text note for you. ' +
  'Mark an item done only when he says so.';
