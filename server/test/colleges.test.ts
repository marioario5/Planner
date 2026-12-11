import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/index';
import { MemoryTaskStore } from './memory-store';

const env = { API_TOKEN: 'a'.repeat(40), PLANNER_TZ: 'America/Los_Angeles' } as any;
const auth = { Authorization: `Bearer ${env.API_TOKEN}`, 'Content-Type': 'application/json' };
const now = new Date(Date.UTC(2026, 11, 10, 20, 0)); // Thu Dec 10 2026, noon PST

function rpc(store: MemoryTaskStore) {
  return async (name: string, args: any) => {
    const res = await handleRequest(
      new Request('https://x/mcp', { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }),
      env, store, now,
    );
    const body: any = await res.json();
    const text = body.result.content[0].text;
    return { isError: !!body.result.isError, data: body.result.isError ? text : JSON.parse(text) };
  };
}

const seed = [
  {
    id: 'purdue', name: 'Purdue',
    steps: [
      { id: 'scholarship', text: 'Purdue Scholarship Application (priority date)', due: '2026-12-15' },
      { id: 'application', text: 'Regular Decision application', due: '2027-01-15' },
      { id: 'decision', text: 'Decisions by March 31', due: '2027-03-31', info: true },
    ],
  },
  { id: 'stanford', name: 'Stanford', steps: [{ id: 'application', text: 'Regular Decision application', due: '2027-01-05' }] },
  { id: 'rhit', name: 'Rose-Hulman', status: 'admitted', steps: [{ id: 'reply', text: 'Reply', due: '2026-12-11' }] },
];

describe('the college tracker', () => {
  it('starts empty, and a new school needs a name', async () => {
    const tool = rpc(new MemoryTaskStore());
    expect((await tool('get_colleges', {})).data).toMatchObject({ counts: { schools: 0, live: 0, flagged: 0 }, flagged: [], schools: [] });
    expect((await tool('set_colleges', { schools: [{ id: 'mit' }] })).isError).toBe(true);
    expect((await tool('set_colleges', { schools: [{ id: 'mit', name: 'MIT', steps: [{ id: 'a', text: 'x', due: 'Jan 4' }] }] })).isError).toBe(true);
  });

  it('flags steps due within a week, lists the next three weeks, and ignores info dates and admitted schools', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_colleges', { schools: seed });
    const v = (await tool('get_colleges', {})).data;
    expect(v.flagged).toEqual([{ school: 'Purdue', school_id: 'purdue', step: 'Purdue Scholarship Application (priority date)', step_id: 'scholarship', due: '2026-12-15', days_left: 5 }]);
    expect(v.upcoming).toEqual([]); // Stanford is 26 days away
    expect(v.note_to_you).toContain('hard facts');
    expect(v.schools.map((s: any) => s.id)).toEqual(['purdue', 'stanford']); // soonest deadline first, admitted left out
    expect(v.others).toEqual(['Rose-Hulman: admitted']);
    expect((await tool('get_colleges', { all: true })).data.schools.map((s: any) => s.id)).toContain('rhit');
  });

  it('updates a school in part: steps by id, done, removal, and status', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_colleges', { schools: seed });
    const saved = (await tool('set_colleges', { schools: [{ id: 'purdue', steps: [{ id: 'scholarship', done: true }], remove_steps: ['decision'] }] })).data;
    expect(saved.flagged).toEqual([]);
    const purdue = (await tool('get_colleges', {})).data.schools.find((s: any) => s.id === 'purdue');
    expect(purdue.done_steps).toBe(1);
    expect(purdue.open_steps.map((s: any) => s.id)).toEqual(['application']);
    await tool('set_colleges', { schools: [{ id: 'stanford', status: 'dropped' }] });
    expect((await tool('get_colleges', {})).data.schools.map((s: any) => s.id)).toEqual(['purdue']);
  });

  it('set_daily_plan names a flagged step whose school no block mentions, and stops once a block does', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_colleges', { schools: seed });
    const task = (title: string) => ({ title, start: '17:00', duration_minutes: 30, tag: 'college' });
    const bare = (await tool('set_daily_plan', { tasks: [task('Dinner')] })).data;
    expect(bare.colleges_check.colleges_missing).toHaveLength(1);
    expect(bare.colleges_check.colleges_missing[0]).toMatchObject({ school: 'Purdue', days_left: 5 });
    const planned = (await tool('set_daily_plan', { tasks: [task('Purdue scholarship application')] })).data;
    expect(planned.colleges_check).toBeUndefined();
  });

  it('an overdue step stays flagged with a negative days_left', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_colleges', { schools: [{ id: 'osu', name: 'Ohio State', steps: [{ id: 'scores', text: 'Order SAT scores sent', due: '2026-12-08' }] }] });
    expect((await tool('get_colleges', {})).data.flagged[0]).toMatchObject({ school_id: 'osu', days_left: -2 });
  });

  it('a step with a longer lead is flagged earlier than the usual week', async () => {
    const tool = rpc(new MemoryTaskStore());
    await tool('set_colleges', { schools: [{ id: 'mit', name: 'MIT', steps: [{ id: 'portfolio', text: 'Maker Portfolio', due: '2027-01-04', lead: 30 }, { id: 'app', text: 'Application', due: '2027-01-04' }] }] });
    const v = (await tool('get_colleges', {})).data;
    expect(v.flagged.map((f: any) => f.step_id)).toEqual(['portfolio']); // 25 days out, inside its 30-day lead; the plain application is not yet
    expect((await tool('set_colleges', { schools: [{ id: 'mit', steps: [{ id: 'portfolio', lead: 0 }] }] })).isError).toBe(true);
  });
});
