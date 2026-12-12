// The college tracker: every school he is applying to, with its deadlines and what has to be done for each.
//
// It exists on its own so a college deadline never depends on a note, the framework or a Word doc staying up to date.
// The daily planner reads it on every run (get_colleges) and set_daily_plan checks the plan against it (colleges_check).

import { ValidationError, hasWords } from './tasks';

export const COLLEGES_KEY = 'colleges';
export const MAX_SCHOOLS = 30;
export const MAX_STEPS = 20;
/** A step that is due within this many days must have a block in today's plan (or a stated reason it does not). */
export const FLAG_DAYS = 7;
/** get_colleges lists steps due within this many days as coming up. */
export const UPCOMING_DAYS = 21;

export const SCHOOL_STATUSES = ['applying', 'submitted', 'admitted', 'declined', 'dropped'] as const;
export type SchoolStatus = (typeof SCHOOL_STATUSES)[number];

export interface Step {
  id: string;
  text: string;
  due: string | null; // YYYY-MM-DD
  done: boolean;
  /** true = a date he should know (decisions, reply deadlines), not something he has to do; it is never flagged. */
  info: boolean;
  /** How many days before the due date it starts being flagged (a big step needs more warning than the usual week). */
  lead?: number;
}

export interface School {
  id: string;
  name: string;
  status: SchoolStatus;
  note: string | null;
  steps: Step[];
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseSchools(raw: string | null): School[] {
  if (!raw) return [];
  try {
    const j = JSON.parse(raw);
    return Array.isArray(j) ? (j as School[]) : [];
  } catch {
    return [];
  }
}

const str = (v: unknown, what: string, max: number): string => {
  if (typeof v !== 'string' || v.trim() === '') throw new ValidationError(`${what} must be a non-empty string`);
  if (v.trim().length > max) throw new ValidationError(`${what} must be at most ${max} characters`);
  return v.trim();
};

function parseDue(v: unknown, what: string): string | null {
  if (v === null) return null;
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z'))) throw new ValidationError(`${what} must be YYYY-MM-DD or null`);
  return v;
}

/**
 * Applies a set_colleges call to what is stored. A school that already exists takes partial updates (only the fields sent);
 * its steps are added or updated by id, and `remove_steps` deletes some. Returns the new list.
 */
export function applySchools(existing: School[], input: unknown): School[] {
  if (!Array.isArray(input)) throw new ValidationError('schools must be an array');
  const byId = new Map(existing.map((s) => [s.id, { ...s, steps: s.steps.map((x) => ({ ...x })) }]));
  for (const raw of input) {
    if (typeof raw !== 'object' || raw === null) throw new ValidationError('each school must be an object with an id');
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !SLUG.test(r.id)) throw new ValidationError('school id must be a short slug like "school-b"');
    const old = byId.get(r.id);
    if (!old && (typeof r.name !== 'string' || r.name.trim() === '')) throw new ValidationError(`new school "${r.id}" needs a name`);
    const school: School = old ?? { id: r.id, name: '', status: 'applying', note: null, steps: [] };
    if (r.name !== undefined) school.name = str(r.name, 'name', 60);
    if (r.status !== undefined) {
      if (typeof r.status !== 'string' || !(SCHOOL_STATUSES as readonly string[]).includes(r.status)) throw new ValidationError(`status must be one of ${SCHOOL_STATUSES.join(', ')}`);
      school.status = r.status as SchoolStatus;
    }
    if (r.note !== undefined) school.note = r.note === null ? null : str(r.note, 'note', 300);
    if (r.steps !== undefined) {
      if (!Array.isArray(r.steps)) throw new ValidationError('steps must be an array');
      for (const rs of r.steps) {
        if (typeof rs !== 'object' || rs === null) throw new ValidationError('each step must be an object with an id');
        const sr = rs as Record<string, unknown>;
        if (typeof sr.id !== 'string' || !SLUG.test(sr.id)) throw new ValidationError('step id must be a short slug like "application"');
        const prev = school.steps.find((x) => x.id === sr.id);
        if (!prev && (typeof sr.text !== 'string' || sr.text.trim() === '')) throw new ValidationError(`new step "${sr.id}" needs text`);
        const step: Step = prev ?? { id: sr.id, text: '', due: null, done: false, info: false };
        if (sr.text !== undefined) step.text = str(sr.text, 'text', 160);
        if (sr.due !== undefined) step.due = parseDue(sr.due, 'due');
        if (sr.done !== undefined) {
          if (typeof sr.done !== 'boolean') throw new ValidationError('done must be true or false');
          step.done = sr.done;
        }
        if (sr.info !== undefined) {
          if (typeof sr.info !== 'boolean') throw new ValidationError('info must be true or false');
          step.info = sr.info;
        }
        if (sr.lead !== undefined) {
          if (sr.lead === null) delete step.lead;
          else if (!Number.isInteger(sr.lead) || (sr.lead as number) < 1 || (sr.lead as number) > 90) throw new ValidationError('lead must be a whole number of days from 1 to 90, or null');
          else step.lead = sr.lead as number;
        }
        if (!prev) school.steps.push(step);
      }
    }
    if (r.remove_steps !== undefined) {
      if (!Array.isArray(r.remove_steps) || r.remove_steps.some((x) => typeof x !== 'string')) throw new ValidationError('remove_steps must be an array of step ids');
      school.steps = school.steps.filter((x) => !(r.remove_steps as string[]).includes(x.id));
    }
    if (school.steps.length > MAX_STEPS) throw new ValidationError(`${school.name} would have ${school.steps.length} steps; keep at most ${MAX_STEPS}`);
    byId.set(school.id, school);
  }
  if (byId.size > MAX_SCHOOLS) throw new ValidationError(`that would be ${byId.size} schools; keep at most ${MAX_SCHOOLS}`);
  return [...byId.values()];
}

const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000);

/** A school he is still working on (applying or submitted and waiting); admitted, declined and dropped ones need nothing until he says so. */
const live = (s: School) => s.status === 'applying' || s.status === 'submitted';

export interface Flagged {
  school: string;
  school_id: string;
  step: string;
  step_id: string;
  due: string;
  days_left: number;
}

/** Steps he has to do (not info dates), not done, that are overdue or due within FLAG_DAYS. */
export function flaggedSteps(schools: School[], today: string): Flagged[] {
  const out: Flagged[] = [];
  for (const s of schools) {
    if (!live(s)) continue;
    for (const st of s.steps) {
      if (st.done || st.info || !st.due) continue;
      const left = daysBetween(today, st.due);
      if (left <= (st.lead ?? FLAG_DAYS)) out.push({ school: s.name, school_id: s.id, step: st.text, step_id: st.id, due: st.due, days_left: left });
    }
  }
  return out.sort((a, b) => a.days_left - b.days_left || a.school.localeCompare(b.school));
}

export const COLLEGES_NOTE =
  'THE COLLEGE TRACKER. These are the schools he is applying to and the deadline of every step. Deadlines here are hard facts he gave (not suggestions) and they live ' +
  'outside the notes and the framework so nothing can slip out of sight. Every plan must put real work on any step in `flagged` (give the block a title that names the school) ' +
  'or say in a Warnings line why not today. Overdue steps come first. A step he finished is only marked done when he says so (set_colleges with done: true); ' +
  '`info` dates (decisions, reply deadlines) are not tasks but plan around them.';

/** What get_colleges returns: the flagged steps first, then what is coming, then each school. */
export function viewColleges(schools: School[], today: string, all: boolean) {
  const flagged = flaggedSteps(schools, today);
  const upcoming: Flagged[] = [];
  for (const s of schools) {
    if (!live(s)) continue;
    for (const st of s.steps) {
      if (st.done || st.info || !st.due) continue;
      const left = daysBetween(today, st.due);
      if (left > (st.lead ?? FLAG_DAYS) && left <= UPCOMING_DAYS) upcoming.push({ school: s.name, school_id: s.id, step: st.text, step_id: st.id, due: st.due, days_left: left });
    }
  }
  upcoming.sort((a, b) => a.days_left - b.days_left);
  const view = (s: School) => ({
    id: s.id,
    name: s.name,
    status: s.status,
    ...(s.note ? { note: s.note } : {}),
    open_steps: s.steps
      .filter((st) => !st.done)
      .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'))
      .map((st) => ({ id: st.id, text: st.text, due: st.due, ...(st.due ? { days_left: daysBetween(today, st.due) } : {}), ...(st.info ? { info: true } : {}), ...(st.lead ? { lead: st.lead } : {}) })),
    done_steps: s.steps.filter((st) => st.done).length,
  });
  const shown = schools.filter((s) => all || live(s));
  return {
    note_to_you: COLLEGES_NOTE,
    today,
    counts: { schools: schools.length, live: schools.filter(live).length, flagged: flagged.length },
    flagged,
    upcoming,
    schools: shown.sort((a, b) => nextDue(a).localeCompare(nextDue(b))).map(view),
    ...(all ? {} : { others: schools.filter((s) => !live(s)).map((s) => `${s.name}: ${s.status}`) }),
  };
}

const nextDue = (s: School): string => s.steps.filter((x) => !x.done && !x.info && x.due).map((x) => x.due!).sort()[0] ?? '9999-12-31';

/** For set_daily_plan: flagged steps whose school is not named in any block of the plan. */
export function collegesCheck(schools: School[], today: string, planTitles: string[]) {
  const titles = planTitles.map((t) => t.toLowerCase());
  const missing = flaggedSteps(schools, today).filter((f) => {
    const school = schools.find((s) => s.id === f.school_id)!;
    const names = [school.name.toLowerCase(), school.id];
    return !titles.some((t) => names.some((n) => hasWords(t, n)));
  });
  if (missing.length === 0) return null;
  return {
    colleges_missing: missing,
    colleges_rule:
      'These college steps are due within a week (or overdue) and no block in this plan names the school. Add a block for each (put the school\'s name in the title), ' +
      'even on a normal weekday: a college deadline within 3 days is a real demand and beats the weekday cap, so say "Over cap by N min because <school> is due" in Warnings. ' +
      'If a step really cannot be done today, say why in Warnings. Never push it later without saying so.',
  };
}
