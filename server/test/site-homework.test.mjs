// The assignments screen's rules (site/src/logic.mjs, the hw* functions): sections, labels, the form's checks, optimistic ticks.

import { describe, expect, it } from 'vitest';
import {
  hwApplyTick, hwDaysLeft, hwDueLabel, hwFlaggedCount, hwFormFor, hwGroupKey, hwMinutesLabel, hwNewId, hwParseMinutes, hwQuickDates,
  hwSections, hwSubjectColor, hwSubjects, hwSummary, hwValidate,
} from '../../site/src/logic.mjs';

const TODAY = '2026-12-10'; // a Thursday
const item = (id, due, extra = {}) => ({ id, title: 'T ' + id, subject: null, due, minutes: null, split: null, note: null, done: false, ...extra });

describe('assignments: dates and labels', () => {
  it('counts days and words them', () => {
    expect(hwDaysLeft('2026-12-11', TODAY)).toBe(1);
    expect(hwDaysLeft('2026-12-08', TODAY)).toBe(-2);
    expect(hwDaysLeft(null, TODAY)).toBeNull();
    expect(hwDueLabel('2026-12-10', TODAY)).toBe('Today');
    expect(hwDueLabel('2026-12-11', TODAY)).toBe('Tomorrow');
    expect(hwDueLabel('2026-12-18', TODAY)).toBe('Fri Dec 18');
    expect(hwDueLabel('2026-12-08', TODAY)).toBe('2d late · Tue Dec 8');
    expect(hwDueLabel(null, TODAY)).toBe('No date');
  });

  it('writes estimates the way he would', () => {
    expect([null, 0, 25, 60, 80, 120].map(hwMinutesLabel)).toEqual(['', '', '25m', '1h', '1h 20m', '2h']);
  });

  it('reads estimates in the ways he types them', () => {
    expect(['80', '1h 20m', '1h', '45m', '1:20', ' 2 hr 5 '].map((t) => hwParseMinutes(t).value)).toEqual([80, 80, 60, 45, 80, 125]);
    expect(hwParseMinutes('').value).toBeNull();
    expect(hwParseMinutes('soon').ok).toBe(false);
    expect(hwParseMinutes('0').ok).toBe(false);
    expect(hwParseMinutes('999').ok).toBe(false);
  });
});

describe('assignments: sections and the strip', () => {
  it('puts each item in the right section, soonest first, and hides empty sections', () => {
    const open = [item('far', '2027-01-04'), item('none', null), item('wk', '2026-12-16'), item('late', '2026-12-08'), item('tmrw', '2026-12-11'), item('now', '2026-12-10'), item('wk2', '2026-12-12')];
    const secs = hwSections(open, TODAY);
    expect(secs.map((s) => s.key)).toEqual(['overdue', 'today', 'tomorrow', 'week', 'later', 'none']);
    expect(secs.find((s) => s.key === 'week').items.map((i) => i.id)).toEqual(['wk2', 'wk']);
    expect(hwSections([item('a', '2026-12-10')], TODAY).map((s) => s.key)).toEqual(['today']);
    expect(hwSections([], TODAY)).toEqual([]);
    expect(hwGroupKey('2026-12-17', TODAY)).toBe('week'); // exactly seven days out
    expect(hwGroupKey('2026-12-18', TODAY)).toBe('later');
  });

  it('summarises: how many, what is next, how much time, and what has no estimate', () => {
    const open = [item('a', '2026-12-14', { minutes: 80 }), item('b', '2026-12-11', { minutes: 25, title: 'Packet' }), item('c', null)];
    expect(hwSummary(open, TODAY)).toEqual({ count: 3, next: { label: 'Tomorrow', title: 'Packet' }, minutes: 105, unestimated: 1 });
    expect(hwSummary([], TODAY)).toEqual({ count: 0, next: null, minutes: 0, unestimated: 0 });
  });

  it('counts what is due tomorrow or sooner for the badge', () => {
    expect(hwFlaggedCount([item('a', '2026-12-08'), item('b', '2026-12-11'), item('c', '2026-12-12'), item('d', null)], TODAY)).toBe(2);
  });

  it('gives a class the same colour every time, and lists classes by use', () => {
    expect(hwSubjectColor('AP Chem')).toBe(hwSubjectColor(' ap chem '));
    expect(hwSubjectColor('')).toBe('#A39A8B');
    expect(hwSubjects([item('a', null, { subject: 'Stats' }), item('b', null, { subject: 'Chem' }), item('c', null, { subject: 'Stats' }), item('d', null)])).toEqual(['Stats', 'Chem']);
  });

  it('offers due-date shortcuts from today', () => {
    const q = hwQuickDates(TODAY);
    expect(q.slice(0, 4)).toEqual([{ label: 'TODAY', iso: '2026-12-10' }, { label: 'TOMORROW', iso: '2026-12-11' }, { label: 'SAT', iso: '2026-12-12' }, { label: 'SUN', iso: '2026-12-13' }]);
    expect(q.at(-1)).toEqual({ label: '+1 WEEK', iso: '2026-12-17' });
  });
});

describe('assignments: the form', () => {
  const good = { title: ' Packet ', subject: ' AP Chem ', due: '2026-12-14', minutesText: '1h 20m', split: 5, note: '' };

  it('turns a good form into what the server takes', () => {
    expect(hwValidate(good).value).toEqual({ title: 'Packet', subject: 'AP Chem', due: '2026-12-14', minutes: 80, split: 5, note: null });
    expect(hwValidate({ title: 'x' }).value).toEqual({ title: 'x', subject: null, due: null, minutes: null, split: null, note: null });
  });

  it('says what is wrong, in his words', () => {
    expect(hwValidate({ ...good, title: '  ' }).error).toContain('name');
    expect(hwValidate({ ...good, due: '12/14' }).error).toContain('due date');
    expect(hwValidate({ ...good, due: '2026-13-40' }).error).toContain('due date');
    expect(hwValidate({ ...good, minutesText: 'a while' }).error).toContain('time');
    expect(hwValidate({ ...good, split: 9 }).error).toContain('1 to 5');
    expect(hwValidate({ ...good, title: 'x'.repeat(121) }).error).toContain('too long');
  });

  it('starts blank for a new item and filled for an existing one', () => {
    expect(hwFormFor(null)).toMatchObject({ id: null, title: '', minutesText: '', split: null });
    expect(hwFormFor(item('a', '2026-12-11', { minutes: 45, split: 3, subject: 'Stats', note: 'n' }))).toEqual({ id: 'a', title: 'T a', subject: 'Stats', due: '2026-12-11', minutesText: '45', split: 3, note: 'n' });
  });

  it('makes ids the server accepts', () => {
    expect(hwNewId(Date.now(), 0.5)).toMatch(/^[a-z0-9][a-z0-9-]{0,47}$/);
    expect(hwNewId(1, 0)).not.toBe(hwNewId(1, 0.9));
  });
});

describe('assignments: ticking before the server answers', () => {
  const data = { today: TODAY, open: [item('a', '2026-12-11'), item('b', null)], recently_done: [] };

  it('moves an item to done, and back, without touching the original', () => {
    const ticked = hwApplyTick(data, 'a', true, 1000, TODAY);
    expect(ticked.open.map((i) => i.id)).toEqual(['b']);
    expect(ticked.recently_done[0]).toMatchObject({ id: 'a', done: true, done_at: 1000 });
    expect(data.open).toHaveLength(2); // rolling back is just keeping the old object
    const back = hwApplyTick(ticked, 'a', false, 2000, TODAY);
    expect(back.open.map((i) => i.id).sort()).toEqual(['a', 'b']);
    expect(back.open.find((i) => i.id === 'a')).toMatchObject({ done: false, done_at: null, days_left: 1 });
  });

  it('leaves the list alone for an id it does not have', () => {
    expect(hwApplyTick(data, 'zzz', true, 1, TODAY)).toBe(data);
  });
});
