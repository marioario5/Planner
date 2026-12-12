// The capacity plan: how many minutes a day of his can hold, in three numbers per day type, plus the notes on how to stretch them.
//
// The numbers are MEASURED by get_habits (stats.capacity) and DECIDED here: the weekly review (the only writer) refreshes them from the
// newest data every week and keeps the notes; Make Framework and any planner that sizes days reads them with get_capacity instead of
// carrying numbers in a prompt. Stored as JSON in the key/value store (no migration).

import { ValidationError } from './tasks';

export const CAPACITY_KEY = 'capacity_plan';
const NOTE_MAX = 240;
const MAX_NOTES = 8;
const EVIDENCE_MAX = 300;
/** A plan this old is flagged as stale: the weekly review should have refreshed it. */
export const STALE_AFTER_DAYS = 9;

export interface DayCapacity {
  /** A typical day, quiet days included: the figure for a stretch with nothing due. */
  typical: number;
  /** What he finishes on days when a lot was planned: the base for any day that carries deadline work. */
  under_load: number;
  /** His best proven day: a ceiling for a real crunch, never the base. */
  peak: number;
}

export interface CapacityPlan {
  version: number;
  updated_at: string | null;
  weekday: DayCapacity | null;
  weekend: DayCapacity | null;
  /** How to use the numbers: when and how far to stretch, how many heavy days in a row, what a day must still keep. */
  notes: string[];
  evidence: string | null;
}

export const EMPTY_PLAN: CapacityPlan = { version: 0, updated_at: null, weekday: null, weekend: null, notes: [], evidence: null };

function parseDay(raw: unknown, which: string): DayCapacity | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object') throw new ValidationError(`${which} must be an object with typical, under_load and peak`);
  const r = raw as Record<string, unknown>;
  const num = (k: string): number => {
    const v = r[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1440) {
      throw new ValidationError(`${which}.${k} must be a whole number of minutes from 0 to 1440`);
    }
    return v;
  };
  const day = { typical: num('typical'), under_load: num('under_load'), peak: num('peak') };
  if (day.peak < day.under_load) throw new ValidationError(`${which}: peak (${day.peak}) cannot be below under_load (${day.under_load})`);
  return day;
}

/** `notes` / `evidence` are undefined when the call left them out (keep the stored ones), a value (even [] or null) when it gave them. */
export function parseCapacityInput(args: Record<string, unknown>): Omit<CapacityPlan, 'version' | 'updated_at' | 'notes' | 'evidence'> & { notes?: string[]; evidence?: string | null } {
  const weekday = parseDay(args.weekday, 'weekday');
  const weekend = parseDay(args.weekend, 'weekend');
  if (!weekday && !weekend) throw new ValidationError('give at least one of weekday or weekend');
  let notes: string[] | undefined;
  if (args.notes !== undefined && args.notes !== null) {
    if (!Array.isArray(args.notes) || args.notes.length > MAX_NOTES) throw new ValidationError(`notes must be a list of at most ${MAX_NOTES} short strings`);
    notes = args.notes.map((n) => {
      if (typeof n !== 'string' || !n.trim()) throw new ValidationError('each note must be a non-empty string');
      return n.trim().slice(0, NOTE_MAX);
    });
  }
  const evidence = args.evidence === undefined ? undefined : typeof args.evidence === 'string' && args.evidence.trim() ? args.evidence.trim().slice(0, EVIDENCE_MAX) : null;
  return { weekday, weekend, notes, evidence };
}

export function parseStoredPlan(raw: string | null): CapacityPlan {
  if (!raw) return EMPTY_PLAN;
  try {
    const p = JSON.parse(raw) as Partial<CapacityPlan>;
    return {
      version: typeof p.version === 'number' ? p.version : 0,
      updated_at: typeof p.updated_at === 'string' ? p.updated_at : null,
      weekday: p.weekday ?? null,
      weekend: p.weekend ?? null,
      notes: Array.isArray(p.notes) ? p.notes.filter((n): n is string => typeof n === 'string') : [],
      evidence: typeof p.evidence === 'string' ? p.evidence : null,
    };
  } catch {
    return EMPTY_PLAN;
  }
}

export function nextPlan(current: CapacityPlan, input: ReturnType<typeof parseCapacityInput>, nowIso: string): CapacityPlan {
  // A day type left out keeps its previous numbers, so the weekly review can refresh one without wiping the other.
  return {
    version: current.version + 1,
    updated_at: nowIso,
    weekday: input.weekday ?? current.weekday,
    weekend: input.weekend ?? current.weekend,
    // Omitted notes / evidence keep what was stored; only an explicit value (even an empty list) replaces it.
    notes: input.notes ?? current.notes,
    evidence: input.evidence === undefined ? current.evidence : input.evidence,
  };
}

/** Days since the plan was last written (null when it never was). */
export function ageDays(plan: CapacityPlan, nowIso: string): number | null {
  if (!plan.updated_at) return null;
  return Math.floor((Date.parse(nowIso) - Date.parse(plan.updated_at)) / 86_400_000);
}
