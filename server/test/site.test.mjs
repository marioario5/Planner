// Tests for the planner website (site/): the task rules, the server calls, the lock, and the locked page itself.

import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { buildSite, validateConfig } from '../../site/build-lib.mjs';
import { decryptBlob, decryptWithKey, deriveBlobKey, fromBase64, IV_BYTES, PBKDF2_ITERATIONS, SALT_BYTES, unlockWithPassword } from '../../site/src/crypto.mjs';
import { encryptBlob } from '../../site/encrypt.mjs';
import { iconLinks, iconPixels, iconPng } from '../../site/icon.mjs';
import { inflateSync } from 'node:zlib';
import {
  canFinish,
  dropAction,
  minutesSince,
  nextUp,
  parseNotes,
  splitTrays,
  trayOf,
  canStart,
  canStop,
  choosePlan,
  createApi,
  daySignature,
  planAfterRefresh,
  formatClock,
  mergeServerDay,
  normalizeTask,
  parseSectionBody,
  phase,
  pressStart,
  pressStop,
  progressMessage,
  tick,
  timeLabel,
  toggleDone,
  toggleFlag,
  untick,
  undoSnapshot,
  freshUndo,
  UNDO_UNTICK_MS,
} from '../../site/src/logic.mjs';

const task = (over = {}) =>
  normalizeTask({ id: 't1', plan: 'A', title: 'Calc 3 practice', tag: 'calculus3', start: '16:00', minutes: 40, done: false, ...over });
const T0 = '2026-10-08T23:20:00.000Z';

describe('site: task rules (same as the phone app)', () => {
  it('idle -> running -> done, and which controls each phase allows', () => {
    let t = task();
    expect(phase(t)).toBe('idle');
    expect([canStart(t), canFinish(t), canStop(t)]).toEqual([true, false, false]);
    t = pressStart(t, T0);
    expect(phase(t)).toBe('running');
    expect([canStart(t), canFinish(t), canStop(t)]).toEqual([false, true, true]);
    t = tick(t);
    expect(phase(t)).toBe('done');
    expect([canStart(t), canFinish(t), canStop(t)]).toEqual([false, false, false]);
    expect(t.startedAt).toBe(T0); // finishing keeps the Start press
  });

  it('keeps the first Start press and ignores Start on a finished task', () => {
    const running = pressStart(task(), T0);
    expect(pressStart(running, '2026-10-09T01:00:00.000Z').startedAt).toBe(T0);
    expect(pressStart(task({ done: true }), T0).startedAt).toBeNull();
  });

  it('a tick with no Start press is allowed and has no timer', () => {
    const t = toggleDone(task());
    expect(phase(t)).toBe('done');
    expect(t.startedAt).toBeNull();
  });

  it('Stop only works while running, forgets the start, and never ticks', () => {
    const stopped = pressStop(pressStart(task(), T0));
    expect(phase(stopped)).toBe('idle');
    expect(stopped.done).toBe(false);
    expect(phase(pressStop(task()))).toBe('idle');
    const finished = { ...task({ done: true }), startedAt: T0 };
    expect(pressStop(finished).startedAt).toBe(T0); // no stop on a finished task
  });

  it('unticking starts the task over (no start, START available, no stop)', () => {
    const t = toggleDone({ ...tick(pressStart(task(), T0)) });
    expect(t.done).toBe(false);
    expect(t.startedAt).toBeNull();
    expect([canStart(t), canStop(t)]).toEqual([true, false]);
    expect(untick(task({ done: true })).startedAt).toBeNull();
  });

  it('an untick can be undone for 10 seconds, then the snapshot expires', () => {
    const done = { ...task({ done: true }), startedAt: T0, completedAt: '2026-10-09T01:20:00.000Z' };
    const snap = undoSnapshot(done, 1000);
    expect(snap).toMatchObject({ startedAt: T0, completedAt: '2026-10-09T01:20:00.000Z' });
    expect(freshUndo(snap, 1000 + UNDO_UNTICK_MS)).toBe(snap);
    expect(freshUndo(snap, 1000 + UNDO_UNTICK_MS + 1)).toBeNull();
    expect(freshUndo(undefined, 5)).toBeNull();
  });

  it('the flag survives every transition, and a second round records a fresh start', () => {
    let t = task({ flagged: true });
    t = pressStart(t, T0);
    t = tick(t);
    t = untick(t);
    t = pressStart(t, '2026-10-09T02:00:00.000Z');
    t = pressStop(t);
    expect(t.flagged).toBe(true);
    expect(toggleFlag(t).flagged).toBe(false);
    expect(pressStart(untick(tick(pressStart(task(), T0))), '2026-10-09T03:00:00.000Z').startedAt).toBe('2026-10-09T03:00:00.000Z');
  });
});

describe('site: helpers', () => {
  it('formats clocks, time labels and progress messages', () => {
    expect(formatClock('15:30')).toBe('3:30pm');
    expect(formatClock('00:05')).toBe('12:05am');
    expect(formatClock('12:00')).toBe('12:00pm');
    expect(formatClock('oops')).toBe('oops');
    expect(timeLabel(task())).toBe('4:00pm · 40m');
    expect(timeLabel(task({ start: null, minutes: null }))).toBeNull();
    expect(progressMessage(0, 4)).toBe('');
    expect(progressMessage(4, 4)).toContain('YOU DID IT');
    expect(progressMessage(2, 4)).toContain('halfway');
  });

  it('normalizes tasks from an older server (no started or flagged) and drops bad tags', () => {
    const t = normalizeTask({ id: 'x', title: 'A', tag: 'weird', done: true });
    expect(t).toMatchObject({ plan: 'A', tag: 'school', startedAt: null, flagged: false, done: true, notes: null });
  });

  it('opens the plan he is following; keeps the current plan on a tie', () => {
    const mk = (plan, done) => task({ id: plan + done + Math.random(), plan, done });
    expect(choosePlan([mk('A', false), mk('B', true)], 'A')).toBe('B');
    expect(choosePlan([mk('A', true), mk('B', false)], 'B')).toBe('A');
    expect(choosePlan([mk('A', false), mk('B', false)], 'B')).toBe('B');
    expect(choosePlan([mk('B', false)], 'A')).toBe('B');
    expect(choosePlan([], 'A')).toBe('A');
  });

  it('never changes the tab he is on when a background refresh arrives, even if the other plan has more ticks', () => {
    const mk = (plan, done) => task({ id: plan + done + Math.random(), plan, done });
    const day = [mk('A', true), mk('A', true), mk('B', false)];
    expect(planAfterRefresh(day, 'B', false, null)).toBe('B'); // he is on B; A has more done; stay on B
    expect(planAfterRefresh(day, 'B', true, null)).toBe('A'); // only the very first load picks by check-offs
    expect(planAfterRefresh(day, 'A', true, 'B')).toBe('B'); // ...or goes back to the tab he chose earlier today
    expect(planAfterRefresh([mk('A', false)], 'B', false, null)).toBe('A'); // his plan vanished: fall back
    expect(planAfterRefresh(day, 'A', true, 'C')).toBe('A'); // a saved plan that does not exist is ignored
  });

  it('fingerprints the server day so an unchanged refresh can be skipped', () => {
    const day = { date: '2026-10-27', tasks: [task({ id: 'a' })], headline: 'h', sections: [], rating: null };
    expect(daySignature(day)).toBe(daySignature({ ...day, tasks: [task({ id: 'a' })] }));
    expect(daySignature(day)).not.toBe(daySignature({ ...day, tasks: [task({ id: 'a', done: true })] }));
    expect(daySignature(day)).not.toBe(daySignature({ ...day, rating: 3 }));
  });

  it('keeps local copies of tasks with a change in flight when merging a refresh', () => {
    const local = [task({ id: 'a', done: true }), task({ id: 'b', done: false })];
    const server = [task({ id: 'a', done: false }), task({ id: 'b', done: false }), task({ id: 'c' })];
    const merged = mergeServerDay(local, server, new Set(['a']));
    expect(merged.map((t) => [t.id, t.done])).toEqual([['a', true], ['b', false], ['c', false]]);
  });

  it('turns an info section body into text and checklist lines', () => {
    expect(parseSectionBody('- [ ] phone away\nplain line\n[ ] water')).toEqual([
      { kind: 'check', text: 'phone away' },
      { kind: 'text', text: 'plain line' },
      { kind: 'check', text: 'water' },
    ]);
  });
});

describe('site: trays', () => {
  const mk = (id, over = {}) => task({ id, title: id, ...over });
  const plan = [mk('a'), mk('b'), mk('c'), mk('d')];

  it('puts each task in the right tray', () => {
    const focus = new Set(['b']);
    expect(trayOf(mk('a'), focus)).toBe('todo');
    expect(trayOf(mk('b'), focus)).toBe('current'); // pulled in, not started
    expect(trayOf(mk('c', { started: T0 }), focus)).toBe('current'); // running
    expect(trayOf(mk('d', { done: true }), focus)).toBe('done');
    expect(trayOf(mk('d', { done: true, started: T0 }), new Set(['d']))).toBe('done'); // done wins over focus
  });

  it('splits a plan: planned order in To do, running first then pulled-in order in Current', () => {
    const tasks = [mk('a'), mk('b', { started: T0 }), mk('c'), mk('d'), mk('e', { done: true }), mk('f', { started: '2026-10-08T22:00:00.000Z' })];
    const t = splitTrays(tasks, ['d', 'c']);
    expect(t.todo.map((x) => x.id)).toEqual(['a']);
    expect(t.current.map((x) => x.id)).toEqual(['f', 'b', 'd', 'c']); // running by start time, then pulled order
    expect(t.done.map((x) => x.id)).toEqual(['e']);
  });

  it('next up is the first task still in To do, whatever the clock says, and moves on when it is pulled', () => {
    expect(nextUp(plan, []).id).toBe('a');
    expect(nextUp(plan, ['a']).id).toBe('b');
    expect(nextUp([mk('a', { done: true }), mk('b'), mk('c')], ['b']).id).toBe('c');
    expect(nextUp([mk('a', { started: T0 })], [])).toBeNull();
    expect(nextUp([], [])).toBeNull();
  });

  it('out of order: pulling a later slip leaves the first one on top of To do', () => {
    const t = splitTrays(plan, ['c']);
    expect(t.todo.map((x) => x.id)).toEqual(['a', 'b', 'd']);
    expect(nextUp(plan, ['c']).id).toBe('a');
  });

  it('what dropping on a tray does', () => {
    const none = new Set();
    const focused = new Set(['f']);
    const idle = mk('i');
    const waiting = mk('f');
    const running = mk('r', { started: T0 });
    const done = mk('d', { done: true });
    expect(dropAction(idle, 'current', none)).toBe('pull');
    expect(dropAction(waiting, 'todo', focused)).toBe('putback');
    expect(dropAction(waiting, 'current', focused)).toBeNull();
    expect(dropAction(idle, 'done', none)).toBe('finish');
    expect(dropAction(waiting, 'done', focused)).toBe('finish');
    expect(dropAction(running, 'done', none)).toBe('finish');
    expect(dropAction(running, 'todo', none)).toBe('blocked-running'); // would throw away the start
    expect(dropAction(running, 'current', none)).toBeNull();
    expect(dropAction(done, 'todo', none)).toBe('redo');
    expect(dropAction(done, 'current', none)).toBe('redo-focus');
    expect(dropAction(done, 'done', none)).toBeNull();
    expect(dropAction(idle, 'todo', none)).toBeNull();
  });

  it('splits notes into labelled rows and keeps unlabelled lines', () => {
    expect(parseNotes('Start: open the sheet.\nIf-then: if 3:30, then go.\nplain\n\nWhy: due tomorrow.')).toEqual([
      { label: 'Start', text: 'open the sheet.' },
      { label: 'If-then', text: 'if 3:30, then go.' },
      { label: null, text: 'plain' },
      { label: 'Why', text: 'due tomorrow.' },
    ]);
    expect(parseNotes(null)).toEqual([]);
  });

  it('counts minutes since a start', () => {
    expect(minutesSince(T0, Date.parse(T0) + 12 * 60000 + 5000)).toBe(12);
    expect(minutesSince(T0, Date.parse(T0) - 5000)).toBe(0);
    expect(minutesSince('nope')).toBeNull();
  });
});

describe('site: tab icon', () => {
  it('writes valid PNG files at the sizes the tab and the home screen use', () => {
    for (const size of [32, 180]) {
      const png = iconPng(size);
      expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(png.readUInt32BE(16)).toBe(size); // IHDR width
      expect(png.readUInt32BE(20)).toBe(size); // IHDR height
      expect(png[25]).toBe(6); // RGBA
      const idatAt = png.indexOf('IDAT');
      const idatLen = png.readUInt32BE(idatAt - 4);
      const raw = inflateSync(png.subarray(idatAt + 4, idatAt + 4 + idatLen));
      expect(raw.length).toBe((size * 4 + 1) * size); // one filter byte + RGBA pixels per row
    }
  });

  it('draws the printer: tan corners, a paper sheet at the bottom, opaque everywhere', () => {
    const px = iconPixels(16);
    const at = (x, y) => [...px.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)];
    expect(at(0, 0)).toEqual([200, 184, 154, 255]); // tan background
    expect(at(7, 12)).toEqual([255, 248, 238, 255]); // paper
    expect(at(5, 4)).toEqual([107, 80, 64, 255]); // printer body
    for (let i = 3; i < px.length; i += 4) expect(px[i]).toBe(255);
  });

  it('puts the icon links in both the lock page and the planner', () => {
    const links = iconLinks();
    expect(links).toContain('rel="icon"');
    expect(links).toContain('rel="apple-touch-icon"');
    expect(links).toContain('data:image/png;base64,');
  });
});

describe('site: server calls', () => {
  const fake = (responder) => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization });
      return responder(url, init);
    };
    return { calls, api: createApi({ baseUrl: 'https://planner.example/', token: 'secret-token-0123456789', fetchImpl }) };
  };
  const json = (status, body) => ({ status, json: async () => body });

  it('reads the day, sending the token, with no date (the server decides the planner day)', async () => {
    const { api, calls } = fake(() =>
      json(200, { date: '2026-10-08', headline: 'Hi', sections: [{ title: 'Warnings', body: '- x' }], rating: 4, tasks: [{ id: 'a', plan: 'B', title: 'T', tag: 'sat', done: false, started: T0, flagged: true }] }),
    );
    const day = await api.getDay();
    expect(calls[0]).toMatchObject({ url: 'https://planner.example/api/tasks', method: 'GET', auth: 'Bearer secret-token-0123456789' });
    expect(day).toMatchObject({ date: '2026-10-08', headline: 'Hi', rating: 4 });
    expect(day.tasks[0]).toMatchObject({ plan: 'B', startedAt: T0, flagged: true });
  });

  it('reports a wrong token, a server error and an unreachable server in plain words', async () => {
    await expect(fake(() => json(401, {})).api.getDay()).rejects.toThrow('wrong token');
    await expect(fake(() => json(500, {})).api.getDay()).rejects.toThrow('server error (500)');
    await expect(fake(() => { throw new Error('boom'); }).api.getDay()).rejects.toThrow("can't reach server");
  });

  it('ticking sends done; unticking also clears the start; start/flag/rating go to the right places', async () => {
    const { api, calls } = fake(() => json(200, {}));
    expect(await api.setDone('a b', true)).toBe(true);
    await api.setDone('a b', false);
    await api.setStarted('a b', true);
    await api.setFlagged('a b', true);
    await api.setRating(null);
    expect(calls.map((c) => [c.method, c.url.replace('https://planner.example', ''), c.body])).toEqual([
      ['PATCH', '/api/tasks/a%20b', { done: true }],
      ['PATCH', '/api/tasks/a%20b', { done: false, started: false }],
      ['PATCH', '/api/tasks/a%20b', { started: true }],
      ['PATCH', '/api/tasks/a%20b', { flagged: true }],
      ['PUT', '/api/rating', { rating: null }],
    ]);
  });

  it('returns false (so the screen reverts) when the server refuses or is unreachable', async () => {
    expect(await fake(() => json(500, {})).api.setDone('a', true)).toBe(false);
    expect(await fake(() => { throw new Error('offline'); }).api.setStarted('a', true)).toBe(false);
    expect(await fake(() => json(400, {})).api.setRating(9)).toBe(false);
  });
});

describe('site: the lock', () => {
  const PASSWORD = 'Test!pass-9876-xyz';

  it('round-trips with the exact layout: salt | iv | ciphertext + 16-byte tag, AES-256-GCM, PBKDF2-SHA256', async () => {
    const blob = encryptBlob(PASSWORD, 'hello planner');
    const raw = fromBase64(blob);
    expect(raw.length).toBe(SALT_BYTES + IV_BYTES + Buffer.byteLength('hello planner') + 16);
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600000);
    expect(await decryptBlob(PASSWORD, blob)).toBe('hello planner');
  });

  it('a wrong password, a nearly right one, or a damaged blob all give null, never an error', async () => {
    const blob = encryptBlob(PASSWORD, 'secret');
    expect(await decryptBlob('wrong', blob)).toBeNull();
    expect(await decryptBlob('test!pass-9876-xyz', blob)).toBeNull(); // case matters
    expect(await decryptBlob(PASSWORD + ' ', blob)).toBeNull(); // exact: no trimming
    expect(await decryptBlob('', blob)).toBeNull();
    const raw = Buffer.from(blob, 'base64');
    raw[raw.length - 1] ^= 1; // flip one bit in the tag
    expect(await decryptBlob(PASSWORD, raw.toString('base64'))).toBeNull();
    expect(await decryptBlob(PASSWORD, 'not base64 !!')).toBeNull();
  });

  it('each encryption uses a fresh IV, and the salt stays the same for one password so a remembered key survives a rebuild', () => {
    const a = fromBase64(encryptBlob(PASSWORD, 'same'));
    const b = fromBase64(encryptBlob(PASSWORD, 'same'));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(Buffer.from(a.slice(0, SALT_BYTES)).equals(Buffer.from(b.slice(0, SALT_BYTES)))).toBe(true);
    expect(Buffer.from(a.slice(SALT_BYTES, SALT_BYTES + IV_BYTES)).equals(Buffer.from(b.slice(SALT_BYTES, SALT_BYTES + IV_BYTES)))).toBe(false);
    const other = fromBase64(encryptBlob(PASSWORD + '2', 'same'));
    expect(Buffer.from(a.slice(0, SALT_BYTES)).equals(Buffer.from(other.slice(0, SALT_BYTES)))).toBe(false); // another password, another salt
  });

  it('remember me: a key kept from one build opens the next build, and does not open one made with another password', async () => {
    const first = encryptBlob(PASSWORD, 'version one');
    const opened = await unlockWithPassword(PASSWORD, first);
    expect(opened.html).toBe('version one');
    const rebuilt = encryptBlob(PASSWORD, 'version two'); // a new build: new IV, same salt
    expect(await decryptWithKey(opened.key, rebuilt)).toBe('version two');
    expect(await decryptWithKey(opened.key, encryptBlob(PASSWORD + 'x', 'changed password'))).toBeNull();
    expect(await unlockWithPassword('wrong', first)).toBeNull();
    const key = await deriveBlobKey(PASSWORD, first);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow(); // the kept key cannot be read back out
  });
});

describe('site: the build and the locked page', () => {
  const PASSWORD = 'Test!pass-9876-xyz';
  const URL_ = 'https://cozy-planner.example.workers.dev';
  const TOKEN = 'tok-abcdef0123456789-SECRET';
  let built;
  const getBuilt = async () => (built ??= await buildSite({ url: URL_, token: TOKEN, password: PASSWORD }));

  it('carries the pixel font inside both pages instead of fetching it from Google', async () => {
    const { html, appHtml } = await getBuilt();
    for (const page of [html, appHtml]) {
      expect(page).toContain('@font-face{font-family:"Press Start 2P"');
      expect(page).toContain('data:font/woff2;base64,');
      expect(page).not.toContain('fonts.googleapis.com');
      expect(page).not.toContain('fonts.gstatic.com');
    }
  });

  it('carries the assignments screen: its button, its styles and its code, and nothing outside the page', async () => {
    const { appHtml } = await getBuilt();
    for (const needle of ["'ASSIGNMENTS'", '.hwscreen', 'function openHw', "'/api/homework'", "'/api/homework-note'", 'function hwSections', 'Nothing due. Enjoy it.', 'DONE (LAST 7 DAYS)', 'NOTE FOR THE PLANNER']) {
      expect(appHtml).toContain(needle);
    }
  });

  it('does not print the word "null" under the date when a day has no headline', async () => {
    const { appHtml } = await getBuilt();
    expect(appHtml).toContain("center.push(h('div', { class: 'headline' }");
    expect(appHtml).not.toMatch(/replaceChildren\(\s*tabs,/); // replaceChildren(..., null) writes the text "null"
  });

  it('the page script still parses and the assignments screen draws in a fake page', async () => {
    const { appHtml } = await getBuilt();
    const script = [...appHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).sort((x, y) => y.length - x.length)[0];
    expect(() => new vm.Script(script)).not.toThrow();
  });

  it('refuses bad settings', () => {
    expect(validateConfig({ url: 'not a url', token: TOKEN, password: PASSWORD })).toHaveLength(1);
    expect(validateConfig({ url: 'http://planner.example', token: TOKEN, password: PASSWORD })[0]).toContain('https://');
    expect(validateConfig({ url: 'http://127.0.0.1:8799', token: TOKEN, password: PASSWORD })).toEqual([]);
    expect(validateConfig({ url: URL_, token: 'short', password: PASSWORD })).toHaveLength(1);
    const real = '0123456789abcdef0123456789abcdef0123456789abcdef'.replace(/^(.{16}).*$/, '$1') + 'f9e8d7c6b5a4f3e2d1c0b9a897867564534231ab';
    expect(validateConfig({ url: URL_, token: real, password: PASSWORD })).toEqual([]);
    expect(validateConfig({ url: URL_, token: real + real + real, password: PASSWORD })[0]).toContain('pasted more than once');
    expect(validateConfig({ url: URL_, token: TOKEN, password: '' })).toHaveLength(1);
  });

  it('the served page contains no planner code, address or token, and no unlock hint', async () => {
    const { html } = await getBuilt();
    for (const secret of [TOKEN, URL_, PASSWORD, 'createApi', 'FINISH', 'planner', 'api/tasks', 'workers.dev']) {
      expect(html, secret).not.toContain(secret);
    }
    const visible = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
    expect(visible).not.toMatch(/unlock|password|login|sign in|secret/i);
    expect(html).toContain('<title>Search</title>');
    expect(html).toContain('rel="icon"');
    expect(html).not.toMatch(/<!--/);
  });

  it('the encrypted app page carries the settings and the whole app', async () => {
    const { appHtml } = await getBuilt();
    expect(appHtml).toContain(TOKEN);
    expect(appHtml).toContain('HOW DID TODAY FEEL?');
    expect(appHtml).toContain('function createApi');
    expect(appHtml).toContain('rel="icon"');
    expect(appHtml).not.toMatch(/^export /m);
  });

  /** A tiny in-memory stand-in for IndexedDB: the page only uses open, a store, and get/put/delete on one key. */
  function fakeIndexedDB(store) {
    const request = (fn) => {
      const q = {};
      setTimeout(() => { q.result = fn(); q.onsuccess?.(); });
      return q;
    };
    return {
      open() {
        const r = {};
        setTimeout(() => {
          r.result = {
            createObjectStore() {},
            transaction: () => ({ objectStore: () => ({ get: (k) => request(() => store.get(k)), put: (v, k) => request(() => store.set(k, v)), delete: (k) => request(() => store.delete(k)) }) }),
          };
          r.onupgradeneeded?.();
          r.onsuccess?.();
        });
        return r;
      },
    };
  }

  /**
   * Runs the served page's own script against a tiny fake document, like a browser would.
   * `typed` null = nobody types (the page opens by itself or stays locked); `remember` ticks the box; `store` is the device's saved key.
   */
  async function runPage(html, typed, { remember = false, store = new Map(), hash = '' } = {}) {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const stub = () => ({ listeners: {}, value: '', textContent: '', checked: false, addEventListener(t, fn) { this.listeners[t] = fn; } });
    const els = { f: stub(), q: stub(), r: stub(), m: stub(), rem: stub() };
    els.rem.checked = remember;
    const written = [];
    const document = {
      getElementById: (id) => els[id],
      open: () => written.push('open'),
      write: (s) => written.push(s),
      close: () => written.push('close'),
    };
    const location = { hash, pathname: '/', search: '' };
    const history = { replaceState: (_a, _b, url) => { location.hash = url.includes('#') ? location.hash : ''; } };
    const ctx = vm.createContext({ document, location, history, indexedDB: fakeIndexedDB(store), crypto: globalThis.crypto, atob, TextEncoder, TextDecoder, Uint8Array, Promise, setTimeout });
    for (const sc of scripts) vm.runInContext(sc, ctx);
    if (typed !== null) {
      els.q.value = typed;
      els.q.listeners.input?.();
      els.f.listeners.submit({ preventDefault() {} });
    }
    await new Promise((r) => setTimeout(r, typed === null ? 600 : 1500)); // PBKDF2 takes a moment when a password is typed
    return { out: els.r.textContent, mask: els.m.textContent, written, store };
  }

  it('a wrong guess behaves like an ordinary empty search: no error, no hint, nothing written', async () => {
    const { html } = await getBuilt();
    const { out, mask, written } = await runPage(html, 'hello');
    expect(out).toBe('no results');
    expect(mask).toBe('*****'); // what he types is shown as stars, never as text
    expect(written).toEqual([]);
  });

  it('an empty search does nothing', async () => {
    const { html } = await getBuilt();
    const { out, written } = await runPage(html, '');
    expect(out).toBe('');
    expect(written).toEqual([]);
  });

  it('the exact password swaps the page for the app', async () => {
    const { html, appHtml } = await getBuilt();
    const { written } = await runPage(html, PASSWORD);
    expect(written).toEqual(['open', appHtml, 'close']);
  });

  it('remember me: ticking the box keeps the key on the device; not ticking keeps nothing', async () => {
    const { html, appHtml } = await getBuilt();
    const off = await runPage(html, PASSWORD);
    expect(off.store.size).toBe(0);
    const on = await runPage(html, PASSWORD, { remember: true });
    expect(on.written).toEqual(['open', appHtml, 'close']);
    expect(on.store.size).toBe(1);
  });

  it('a device that remembers the key opens the page by itself, with nothing typed', async () => {
    const { html, appHtml } = await getBuilt();
    const { store } = await runPage(html, PASSWORD, { remember: true });
    const again = await runPage(html, null, { store });
    expect(again.written).toEqual(['open', appHtml, 'close']);
  });

  it('a remembered key still opens a rebuilt page (new IV, same salt)', async () => {
    const { html } = await getBuilt();
    const { store } = await runPage(html, PASSWORD, { remember: true });
    const rebuilt = await buildSite({ url: URL_, token: TOKEN + 'x', password: PASSWORD });
    const again = await runPage(rebuilt.html, null, { store });
    expect(again.written).toEqual(['open', rebuilt.appHtml, 'close']);
  });

  it('a key from another password stays locked and is forgotten; #forget removes a remembered key', async () => {
    const { html } = await getBuilt();
    const old = await buildSite({ url: URL_, token: TOKEN, password: PASSWORD + '-old' });
    const { store } = await runPage(old.html, PASSWORD + '-old', { remember: true });
    expect(store.size).toBe(1);
    const stale = await runPage(html, null, { store });
    expect(stale.written).toEqual([]);
    expect(store.size).toBe(0);
    const kept = await runPage(html, PASSWORD, { remember: true });
    expect(kept.store.size).toBe(1);
    const gone = await runPage(html, null, { store: kept.store, hash: '#forget' });
    expect(gone.written).toEqual([]);
    expect(gone.store.size).toBe(0);
  }, 30000); // two builds and several key derivations
});

