import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { MemoryTaskStore } from './memory-store';
import { computeSlipping, deferHistory, deferRefusal, describeItem, slippingLines } from '../src/framework';
import type { Commitment, FrameworkLogEntry } from '../src/tasks';

const env = { API_TOKEN: 'a'.repeat(40), PLANNER_TZ: 'America/Los_Angeles' } as any;
const auth = { Authorization: `Bearer ${env.API_TOKEN}`, 'Content-Type': 'application/json' };
const now = new Date(Date.UTC(2026, 9, 18, 18, 0)); // Sun Oct 18, 11am PDT

const c = (o: Partial<Commitment>): Commitment => ({
  id: 'x', title: 'X', due: '2026-11-01', start: null, targetMinutes: 90, status: 'open', note: null,
  deferUntil: null, deferReason: null, createdOn: '2026-10-01', updatedAt: '2026-10-01T00:00:00Z', ...o,
});
const refusal = (o: Partial<Commitment>, extra: Partial<Parameters<typeof deferRefusal>[0]> = {}) => {
  const com = c(o);
  return deferRefusal({
    c: com, item: describeItem(com, [], '2026-10-18'), history: { n: 0, lastReason: null },
    until: '2026-10-22', reason: 'a perfectly fine reason that is long enough', hisWords: null, ...extra,
  });
};

describe('when a deferral is refused', () => {
  it('allows an ordinary first deferral', () => {
    expect(refusal({})).toBeNull();
  });
  it('refuses overdue items, deferrals past the due date, and due-within-a-week items with nothing done', () => {
    expect(refusal({ due: '2026-10-16' })).toContain('overdue');
    expect(refusal({ due: '2026-10-21' }, { until: '2026-10-25' })).toContain('past its due date');
    expect(refusal({ due: '2026-10-24' })).toContain('nothing done');
    expect(refusal({ due: '2026-10-24' }, { hisWords: 'leave it for now' })).toBeNull();
    expect(refusal({ due: '2026-11-20' })).toBeNull(); // far off: fine
  });
  it('needs a new reason the second time, and his words the third', () => {
    expect(refusal({}, { history: { n: 1, lastReason: 'busy' }, reason: 'busy again' })).toContain('new reason');
    expect(refusal({}, { history: { n: 1, lastReason: 'a perfectly fine reason that is long enough' } })).toContain('new reason');
    expect(refusal({}, { history: { n: 1, lastReason: 'busy' } })).toBeNull();
    expect(refusal({}, { history: { n: 2, lastReason: 'busy' } })).toContain('third deferral');
    expect(refusal({}, { history: { n: 2, lastReason: 'busy' }, hisWords: 'wait another week' })).toBeNull();
  });
});

describe('the slipping list', () => {
  const log: FrameworkLogEntry[] = [
    { onDate: '2026-10-17', commitmentId: 'essays', action: 'defer', detail: 'until 2026-10-19: Sat is full (his words: "ok")' },
    { onDate: '2026-10-15', commitmentId: 'essays', action: 'defer', detail: 'until 2026-10-17: Oct 15 is busy' },
  ];
  it('counts deferrals and strips the date and his words from the reason', () => {
    expect(deferHistory(log).get('essays')).toEqual({ n: 2, lastReason: 'Sat is full' });
  });
  it("lists deferred, overdue and at-risk items, and shows what is not in today's plan", () => {
    const items = computeSlipping(
      [c({ id: 'essays', title: 'essays', due: '2026-10-21', targetMinutes: 180 }), c({ id: 'fine', title: 'Fine', due: '2026-12-01' }), c({ id: 'late', title: 'Late', due: '2026-10-16' })],
      [], log, '2026-10-18', new Set(['late']),
    );
    expect(items.map((i) => i.id)).toEqual(['late', 'essays']);
    expect(items[1]).toMatchObject({ times_deferred: 2, in_todays_plan: false });
    expect(slippingLines(items)[1]).toBe("- essays: due in 3 days, 0 of 180 min done, deferred 2 times, NOT in today's plan");
  });
});

describe('through the server', () => {
  async function setup() {
    const store = new MemoryTaskStore();
    const tool = async (name: string, args: any) => {
      const res = await handleRequest(
        new Request('https://x/mcp', { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }),
        env, store, now,
      );
      const body: any = await res.json();
      const text = body.result.content[0].text;
      return { isError: !!body.result.isError, data: body.result.isError ? text : JSON.parse(text) };
    };
    await tool('set_commitments', {
      reviewed: true,
      commitments: [
        { id: 'essay-3', title: 'essay 3', due: '2026-10-21', target_minutes: 90 },
        { id: 'later', title: 'Later thing', due: '2026-11-20', target_minutes: 60 },
      ],
    });
    return { store, tool };
  }
  const apiDay = async (store: MemoryTaskStore, date: string) =>
    (await (await handleRequest(new Request(`https://x/api/tasks?date=${date}`, { headers: auth }), env, store, now)).json()) as any;

  it('ignores protected and daily from older callers without an error', async () => {
    const { tool } = await setup();
    const r = await tool('set_commitments', { commitments: [{ id: 'essay-3', protected: true, daily: true, his_words: 'ignored entirely' }] });
    expect(r.isError).toBe(false);
    const f = (await tool('get_framework', {})).data;
    expect(f.protected).toBeUndefined();
    expect(f.daily).toBeUndefined();
    const ok = await tool('defer_commitment', { id: 'later', until: '2026-10-22', reason: 'first deferral is fine, far from due' });
    expect(ok.isError).toBe(false);
  });

  it('refuses a deferral of an item due within a week with nothing done, unless he said so', async () => {
    const { tool } = await setup();
    const r = await tool('defer_commitment', { id: 'essay-3', until: '2026-10-20', reason: 'too busy today' });
    expect(r.isError).toBe(true);
    expect(r.data).toContain('nothing done');
    expect(r.data).not.toContain('floor');
    const ok = await tool('defer_commitment', { id: 'essay-3', until: '2026-10-20', reason: 'he is sick', his_words: 'put the essays off, I am sick' });
    expect(ok.isError).toBe(false);
  });

  it('lists slipping items in get_framework and reports items missing from the plan', async () => {
    const { tool } = await setup();
    await tool('defer_commitment', { id: 'later', until: '2026-10-22', reason: 'first deferral is fine, far from due' });
    const f = (await tool('get_framework', {})).data;
    expect(f.slipping.map((s: any) => [s.id, s.times_deferred])).toEqual([['essay-3', 0], ['later', 1]]);
    expect(f.slipping_lines[0]).toContain('essay 3');
    const plan = (await tool('set_daily_plan', { date: '2026-10-18', tasks: [{ title: 'Reading', minutes: 30 }] })).data;
    expect(plan.framework_check?.floor_blocks_missing).toBeUndefined();
  });

  it("puts a Slipping section first on today's day in the app, and not on other days", async () => {
    const { store, tool } = await setup();
    await tool('set_day_info', { date: '2026-10-18', headline: 'Light day', sections: [{ title: 'Warnings', body: '- rest' }] });
    const today = await apiDay(store, '2026-10-18');
    expect(today.sections.map((s: any) => s.title)).toEqual(['Slipping', 'Warnings']);
    expect(today.sections[0].body).toContain("essay 3: due in 3 days, 0 of 90 min done, NOT in today's plan");
    const other = await apiDay(store, '2026-10-19');
    expect(other.sections).toEqual([]);
  });
});
