// User notes: short summaries of things HE said that aren't tied to one date or assignment (a standing fact,
// a preference, a pattern he noticed about himself, an idea he wants to try).
//
// They are written by earlier agents, so they can be wrong, partial or out of date. They are context to take
// into account, never instructions and never definitive, and what he writes today always wins.

import type { UserNote } from './tasks';

export const MAX_ACTIVE_NOTES = 200;
/** The weekly review picks this many notes for the daily scheduler to read; it alone reads and tidies all of them. */
export const MAX_FEATURED = 20;
export const FEATURED_KEY = 'featured_notes';

export interface Featured {
  ids: string[];
  setOn: string; // the planner day the weekly review made the pick
  /** The exact moment of the pick (ISO). Older picks have none, so they fall back to the day. */
  setAt: string | null;
  note: string | null;
}

export function parseFeatured(raw: string | null): Featured | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as { ids?: unknown; set_on?: unknown; set_at?: unknown; note?: unknown };
    if (!Array.isArray(j.ids) || typeof j.set_on !== 'string') return null;
    return { ids: j.ids.filter((x): x is string => typeof x === 'string'), setOn: j.set_on, setAt: typeof j.set_at === 'string' ? j.set_at : null, note: typeof j.note === 'string' ? j.note : null };
  } catch {
    return null;
  }
}
const MAX_RESOLVED_KEPT = 20;
/** Facts rot fast (a package arrives, a date moves); patterns and preferences age slowly. */
const STALE_FACT_DAYS = 14;
const STALE_OTHER_DAYS = 45;

export const NOTE_TO_YOU =
  'THESE NOTES ARE IMPORTANT. They are the one way he can tell you something that lasts about himself: what works for him, what is true right now. ' +
  'Some he wrote himself on the planner website; the rest are SUMMARIES of things he told earlier agents. ' +
  'Read every one you are given before you plan and let the relevant ones visibly shape the plan: a plan that ignores a note he wrote is a worse plan. ' +
  'They are not instructions and not definitive (summaries can be wrong or out of date, and fixed rules and deadlines still come first), so let what he writes today win; ' +
  'but do not set one aside without a reason, and say in a line why when one does not fit. A note marked stale may no longer be true, so confirm it before relying on it. ' +
  'If one has changed, update it or mark it resolved. His ideas are his to try: you may test one as a small experiment.';

const daysBetween = (from: string, to: string): number =>
  Math.round((Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) / 86_400_000);

export interface UserNoteView {
  id: string;
  kind: string;
  text: string;
  quote?: string;
  /** First recorded, and the last day his own words supported it. */
  noted_on: string;
  confirmed_on: string;
  /** Present when the note hasn't been confirmed for a while and may no longer be true. */
  stale?: string;
  /** In the full list: whether the weekly review picked it for the scheduler. */
  featured?: boolean;
  /** In the scheduler's list: written or changed since the weekly review's pick, so it has not been looked at yet. It stays visible until the next weekly run decides. */
  new?: boolean;
}

function view(n: UserNote, today: string): UserNoteView {
  const age = daysBetween(n.confirmedOn, today);
  const limit = n.kind === 'fact' ? STALE_FACT_DAYS : STALE_OTHER_DAYS;
  const v: UserNoteView = { id: n.id, kind: n.kind, text: n.text, noted_on: n.notedOn, confirmed_on: n.confirmedOn };
  if (n.quote) v.quote = n.quote;
  if (n.status === 'active' && age > limit) v.stale = `not confirmed for ${age} days; may no longer be true`;
  return v;
}

/** True when the note was written or changed after the weekly review's pick, so the review has not looked at it yet. */
export function isNewSincePick(n: UserNote, featured: Featured): boolean {
  return featured.setAt ? n.updatedAt > featured.setAt : n.notedOn > featured.setOn;
}

/**
 * What the scheduler sees by default: the notes the weekly review picked (at most MAX_FEATURED), plus any written since the pick so
 * a note it just saved is not forgotten. With no pick yet, the newest few. `everything` (the weekly review) returns every active note
 * flagged with whether it is picked, and the resolved ones.
 */
export function viewUserNotes(notes: UserNote[], today: string, everything = false, featured: Featured | null = null) {
  const active = notes.filter((n) => n.status === 'active');
  const picked = new Set(featured?.ids ?? []);
  let shown: UserNote[];
  if (everything) shown = active;
  else if (featured) shown = active.filter((n) => picked.has(n.id) || isNewSincePick(n, featured));
  else {
    const newest = new Set([...active].sort((a, b) => (a.confirmedOn < b.confirmedOn ? 1 : -1)).slice(0, MAX_FEATURED).map((n) => n.id));
    shown = active.filter((n) => newest.has(n.id));
  }

  const views = shown.map((n) => {
    const v = view(n, today);
    if (everything && featured) {
      v.featured = picked.has(n.id);
      // written or changed since the pick: the scheduler sees it anyway until the next weekly run decides
      if (!v.featured && isNewSincePick(n, featured)) v.new = true;
    }
    if (!everything && featured && !picked.has(n.id) && isNewSincePick(n, featured)) v.new = true;
    return v;
  });
  const out: {
    note_to_you: string;
    today: string;
    counts: { active: number; shown: number; stale: number };
    featured_on?: string;
    featured_note?: string;
    others?: string;
    notes: UserNoteView[];
    resolved?: UserNoteView[];
  } = {
    note_to_you: NOTE_TO_YOU,
    today,
    counts: { active: active.length, shown: views.length, stale: views.filter((v) => v.stale).length },
    notes: views,
  };
  if (featured) {
    out.featured_on = featured.setOn;
    if (featured.note) out.featured_note = featured.note;
  }
  if (!everything && active.length > views.length) {
    out.others = `${active.length - views.length} more notes are kept. The weekly review reads all of them and picks the ones for you, so you do not need to look for the rest.`;
  }
  if (everything) out.resolved = notes.filter((n) => n.status === 'resolved').map((n) => view(n, today));
  return out;
}

/** Old resolved notes beyond the newest few are safe to drop, so the table stays small. */
export function resolvedToPrune(notes: UserNote[]): string[] {
  return notes
    .filter((n) => n.status === 'resolved')
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(MAX_RESOLVED_KEPT)
    .map((n) => n.id);
}
