// The planner website's screen: three trays (To do, Current, Done) of paper slips. It runs inside the unlocked page, after
// logic.mjs and printer.js (inlined above it by build.mjs), so everything they define is a plain global here.
// All the rules (which tray a task is in, what a drop does, what is next) live in logic.mjs; this file only draws and wires.

(function () {
  var cfg = window.__CFG;
  var api = createApi({ baseUrl: cfg.url, token: cfg.token, fetchImpl: function (u, i) { return fetch(u, i); } });

  var music = createMusicTracker({
    storage: (function () { try { return window.localStorage; } catch (e) { return { getItem: function () { return null; }, setItem: function () {} }; } })(),
    send: api.putMusic,
    fetchCurrent: api.getMusicCurrent,
  });

  var state = {
    date: null,
    tasks: [],
    headline: null,
    sections: [],
    rating: null,
    plan: 'A',
    error: null,
    loaded: false,
    loading: false,
    expanded: {}, // slips opened by tapping (To do and Done); Current slips are always open
    focus: [], // ids pulled into Current but not started, in the order they were pulled (kept on this device)
    sheet: null,
    ticks: {},
  };
  var pending = {}; // task id -> number of changes still on their way to the server
  var queues = {}; // task id -> promise chain, so rapid taps reach the server in order
  var holding = false; // a flag is being held: don't redraw under the finger
  var drag = null; // a slip is being dragged
  var scale = 1.3;
  var errTimer = null;
  var popId = null; // the slip that was just pulled into Current (gets a little pop)
  var printing = false; // animate the slips out of the printer on the next render
  var lastSig = null; // fingerprint of the last day the server sent
  var lastTouch = 0; // when he last touched, scrolled or typed: a background refresh never redraws under his hand

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var NS = 'http://www.w3.org/2000/svg';
  var TRAY_NAME = { todo: 'TO DO', current: 'CURRENT', done: 'DONE' };

  var $ = function (id) { return document.getElementById(id); };

  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    function add(c) {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    for (var i = 2; i < arguments.length; i++) add(arguments[i]);
    return el;
  }

  function svg(tag, attrs) {
    var el = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    for (var i = 2; i < arguments.length; i++) el.appendChild(arguments[i]);
    return el;
  }

  function dateLabel() {
    if (!state.date) return '';
    var p = state.date.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return DAYS[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate();
  }

  // ---- the scenery: scale, drifting grid, decorations ----
  function setScale() {
    // wide windows get the three trays side by side; narrower ones stack them in one column
    var wide = window.innerWidth >= 960;
    scale = wide ? Math.max(1.2, Math.min(1.6, window.innerWidth / 820)) : Math.max(1.2, Math.min(1.7, window.innerWidth / 360));
    $('desk').style.setProperty('--z', String(scale));
    document.documentElement.style.setProperty('--z', String(scale));
    $('desk').classList.toggle('narrow', !wide);
  }

  function startGrid() {
    var canvas = $('grid');
    var ctx = canvas.getContext('2d');
    var ox = 0, oy = 0, angle = 12, vx = 0, vy = 0, va = 0, tvx = 0, tvy = 0, tva = 0, frame = 0, last = 0;
    function resize() {
      var r = window.devicePixelRatio || 1;
      canvas.width = Math.floor(window.innerWidth * r);
      canvas.height = Math.floor(window.innerHeight * r);
      ctx.setTransform(r, 0, 0, r, 0, 0);
    }
    function loop(t) {
      requestAnimationFrame(loop);
      if (t - last < 32) return;
      last = t;
      frame++;
      if (frame % 350 === 0) {
        tvx = (Math.random() - 0.5) * 0.5;
        tvy = (Math.random() - 0.5) * 0.5;
        tva = (Math.random() - 0.5) * 0.006;
      }
      vx += (tvx - vx) * 0.002; vy += (tvy - vy) * 0.002; va += (tva - va) * 0.002;
      ox += vx; oy += vy;
      angle = Math.max(8, Math.min(16, angle + va));
      var w = window.innerWidth, hgt = window.innerHeight;
      ctx.fillStyle = '#C8B89A';
      ctx.fillRect(0, 0, w, hgt);
      ctx.save();
      ctx.strokeStyle = 'rgba(0,0,0,0.055)';
      ctx.lineWidth = 1;
      ctx.translate(w / 2 + ox, hgt / 2 + oy);
      ctx.rotate(angle * Math.PI / 180);
      ctx.translate(-w, -hgt);
      ctx.beginPath();
      for (var x = 0; x < w * 4; x += 32) { ctx.moveTo(x, 0); ctx.lineTo(x, hgt * 4); }
      for (var y = 0; y < hgt * 4; y += 32) { ctx.moveTo(0, y); ctx.lineTo(w * 4, y); }
      ctx.stroke();
      ctx.restore();
    }
    resize();
    window.addEventListener('resize', resize);
    requestAnimationFrame(loop);
  }

  function addDecorations() {
    var decos = [
      ['☕', 0.02, 0.38, -14, 1.1], ['🌵', 0.04, 0.7, 8, 0.95],
      ['🕯️', 0.9, 0.34, 12, 1.0], ['🍪', 0.93, 0.66, -9, 1.05],
      ['📓', 0.03, 0.9, -18, 0.9], ['🌿', 0.91, 0.9, 22, 1.1],
      ['⭐', 0.95, 0.1, -5, 0.8],
    ];
    var box = $('deco');
    decos.forEach(function (d) {
      box.appendChild(h('span', { style: 'left:' + d[1] * 100 + '%;top:' + d[2] * 100 + '%;font-size:' + 22 * d[4] + 'px;transform:rotate(' + d[3] + 'deg)' }, d[0]));
    });
  }

  // ---- checklist ticks inside info sheets, and the pulled-in slips (both kept on this device, per day) ----
  function dayKey(name) { return 'planner-' + name + '-' + state.date; }
  function loadLocal() {
    try { state.ticks = JSON.parse(localStorage.getItem(dayKey('ticks')) || '{}') || {}; } catch (e) { state.ticks = {}; }
    try { state.focus = JSON.parse(localStorage.getItem(dayKey('focus')) || '[]') || []; } catch (e) { state.focus = []; }
  }
  function saveTicks() { try { localStorage.setItem(dayKey('ticks'), JSON.stringify(state.ticks)); } catch (e) { /* storage may be blocked */ } }
  function saveFocus() { try { localStorage.setItem(dayKey('focus'), JSON.stringify(state.focus)); } catch (e) { /* storage may be blocked */ } }
  function savePlan() { try { localStorage.setItem(dayKey('plan'), state.plan); } catch (e) { /* storage may be blocked */ } }
  function savedPlan() { try { return localStorage.getItem(dayKey('plan')); } catch (e) { return null; } }
  function addFocus(id) { if (state.focus.indexOf(id) < 0) { state.focus.push(id); saveFocus(); } }
  function removeFocus(id) { var i = state.focus.indexOf(id); if (i >= 0) { state.focus.splice(i, 1); saveFocus(); } }


  // ---- talking to the server ----
  function touch(id, delta) {
    pending[id] = (pending[id] || 0) + delta;
    if (pending[id] <= 0) delete pending[id];
  }
  function pendingIds() { return new Set(Object.keys(pending)); }
  function byId(id) { return state.tasks.find(function (t) { return t.id === id; }); }

  function showError(msg) {
    state.error = msg;
    clearTimeout(errTimer);
    if (msg) errTimer = setTimeout(function () { state.error = null; render(); }, 5000);
  }

  /** Applies a change on screen at once, sends it, and puts the old value back if the server refused it. */
  function act(id, mutate, send) {
    var idx = state.tasks.findIndex(function (t) { return t.id === id; });
    if (idx < 0) return;
    var before = state.tasks[idx];
    var next = mutate(before);
    if (next === before) return;
    state.tasks[idx] = next;
    touch(id, 1);
    render();
    queues[id] = (queues[id] || Promise.resolve()).then(function () {
      return send(next).then(function (ok) {
        touch(id, -1);
        if (!ok) {
          var i = state.tasks.findIndex(function (t) { return t.id === id; });
          if (i >= 0 && state.tasks[i] === next) state.tasks[i] = before;
          showError("Couldn't sync that change");
        }
        render();
      });
    });
  }

  /** Fetches today's plan. `print` feeds the slips out of the printer (the first load and the REPRINT button). */
  function refresh(print) {
    if (holding || drag) return Promise.resolve();
    // a background refresh waits while he is scrolling or touching: redrawing the lists would throw him back to the top
    if (!print && Date.now() - lastTouch < 4000) return Promise.resolve();
    if (print) { state.loading = true; state.error = null; render(); }
    return api.getDay().then(function (day) {
      var sig = daySignature(day);
      // nothing new from the server and nothing of his still on its way: leave the screen exactly as it is
      if (!print && state.loaded && sig === lastSig && Object.keys(pending).length === 0) return;
      lastSig = sig;
      var dateChanged = state.date !== day.date;
      state.date = day.date;
      if (dateChanged) loadLocal();
      state.tasks = mergeServerDay(state.tasks, day.tasks, pendingIds());
      state.headline = day.headline;
      state.sections = day.sections;
      if (!pending.rating) state.rating = day.rating;
      state.plan = planAfterRefresh(state.tasks, state.plan, !state.loaded, savedPlan());
      // forget pulled-in slips that are gone or already done
      state.focus = state.focus.filter(function (id) { var t = byId(id); return t && !t.done; });
      saveFocus();
      var first = !state.loaded;
      state.error = null;
      state.loaded = true;
      state.loading = false;
      printing = print || first;
      render();
    }).catch(function (e) {
      state.loading = false;
      showError(e && e.message ? e.message : "can't reach server");
      render();
    });
  }

  function setRating(n) {
    var before = state.rating;
    var next = before === n ? null : n;
    state.rating = next;
    pending.rating = (pending.rating || 0) + 1;
    render();
    api.setRating(next).then(function (ok) {
      pending.rating -= 1;
      if (pending.rating <= 0) delete pending.rating;
      if (!ok) { state.rating = before; showError("Couldn't sync that change"); }
      render();
    });
  }

  // ---- what each button does ----
  function pull(id) { addFocus(id); popId = id; render(); }
  function putBack(id) { removeFocus(id); render(); }
  function startTask(id) { act(id, function (t) { return pressStart(t, new Date().toISOString()); }, function () { return api.setStarted(id, true); }); }
  var undos = {};
  function finishTask(id) {
    removeFocus(id);
    var undo = freshUndo(undos[id], Date.now());
    delete undos[id];
    if (undo) {
      // ticked again right after an accidental untick: keep the original Start press and finish time
      act(id, function (t) { return Object.assign({}, tick(t), { startedAt: undo.startedAt, completedAt: undo.completedAt, pausedAt: null, pausedMs: undo.pausedMs || 0 }); },
        function () { return api.setDone(id, true, undo); });
      return;
    }
    act(id, tick, function () { return api.setDone(id, true); });
  }
  function pauseTask(id) { act(id, function (t) { return pressPause(t, new Date().toISOString()); }, function () { return api.setPaused(id, true); }); }
  function resumeTask(id) { act(id, function (t) { return pressResume(t, new Date().toISOString()); }, function () { return api.setPaused(id, false); }); }
  function stopTask(id) { addFocus(id); act(id, pressStop, function () { return api.setStarted(id, false); }); }
  function redoTask(id, focus) {
    removeFocus(id);
    if (focus) addFocus(id);
    var was = byId(id);
    if (was && was.done) undos[id] = undoSnapshot(was, Date.now());
    act(id, untick, function () { return api.setDone(id, false); });
  }

  /** A slip was dropped on a tray: dropAction (logic.mjs) says what that means. */
  function drop(id, toTray) {
    var task = byId(id);
    if (!task) return;
    var action = dropAction(task, toTray, new Set(state.focus));
    if (action === 'pull') pull(id);
    else if (action === 'putback') putBack(id);
    else if (action === 'finish') finishTask(id);
    else if (action === 'redo') redoTask(id, false);
    else if (action === 'redo-focus') { popId = id; redoTask(id, true); }
    else if (action === 'blocked-running') { showError('Use the stop button to reset a running task first'); render(); }
  }

  // ---- drawing ----
  function planTasks() { return state.tasks.filter(function (t) { return t.plan === state.plan; }); }
  function hasPlanB() { return state.tasks.some(function (t) { return t.plan === 'B'; }); }

  function flagButton(task) {
    var timer = null;
    var flagIcon = svg('svg', { viewBox: '0 0 24 24' }, svg('path', { d: 'M14.4 6 14 4H5v17h2v-7h5.6l.4 2h7V6z' }));
    var btn = h('button', { class: 'flagbtn' + (task.flagged ? ' on' : ''), 'aria-label': task.flagged ? 'Hold to clear flag' : 'Hold 2 seconds to flag' },
      svg('svg', { viewBox: '0 0 28 28' }, svg('circle', { class: 'ring', cx: '14', cy: '14', r: '11' })),
      h('span', { class: 'f' }, flagIcon));
    function begin(e) {
      e.preventDefault();
      e.stopPropagation();
      if (timer) return;
      holding = true;
      btn.classList.add('holding');
      timer = setTimeout(function () {
        timer = null;
        holding = false;
        if (navigator.vibrate) navigator.vibrate(60);
        act(task.id, toggleFlag, function (t) { return api.setFlagged(t.id, t.flagged); });
      }, HOLD_FLAG_MS);
    }
    function end() {
      if (timer) { clearTimeout(timer); timer = null; }
      holding = false;
      btn.classList.remove('holding');
    }
    btn.addEventListener('pointerdown', begin);
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointerleave', end);
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('click', function (e) { e.stopPropagation(); });
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    return btn;
  }

  function elapsedText(task) {
    var m = workedMinutes(task);
    var worked = m === null ? '' : ' · ' + m + 'm';
    if (task.pausedAt) return 'paused ' + (clockOf(task.pausedAt) || '') + worked;
    return 'since ' + startedLabel(task) + worked;
  }

  function slip(task, tray, next) {
    var color = TAG_COLOR[task.tag];
    var ph = phase(task);
    var open = tray === 'current' || !!state.expanded[task.id];
    var label = timeLabel(task);
    var notes = parseNotes(task.notes);

    var controls = [];
    if (tray === 'todo') {
      controls.push(h('button', { class: 'mini pull', onclick: function (e) { e.stopPropagation(); pull(task.id); } }, 'PULL >'));
    } else if (tray === 'current' && ph === 'idle') {
      controls.push(
        h('button', { class: 'go', style: 'border-color:' + color + ';color:' + color, onclick: function (e) { e.stopPropagation(); startTask(task.id); } }, 'START'),
        h('button', { class: 'mini', onclick: function (e) { e.stopPropagation(); putBack(task.id); } }, '< BACK'));
    } else if (tray === 'current' && (ph === 'running' || ph === 'paused')) {
      controls.push(
        h('button', { class: 'go fin', style: 'border-color:' + color + ';background:' + color, onclick: function (e) { e.stopPropagation(); finishTask(task.id); } }, 'FINISH'),
        ph === 'running'
          ? h('button', { class: 'go pausebtn', style: 'border-color:' + color + ';color:' + color, onclick: function (e) { e.stopPropagation(); pauseTask(task.id); } }, 'PAUSE')
          : h('button', { class: 'go pausebtn resume', style: 'border-color:' + color + ';color:' + color, onclick: function (e) { e.stopPropagation(); resumeTask(task.id); } }, 'RESUME'),
        h('span', { class: 'elapsed', 'data-timer': task.id }, elapsedText(task)));
    } else if (tray === 'done' && open) {
      controls.push(h('button', { class: 'mini', onclick: function (e) { e.stopPropagation(); redoTask(task.id, false); } }, 'REDO'));
    }

    var stopBtn = tray === 'current' && canStop(task)
      ? h('button', { class: 'stop', 'aria-label': 'Reset start', onclick: function (e) { e.stopPropagation(); stopTask(task.id); } }, h('i'))
      : null;
    var showFlag = true; // every slip carries its flag

    var el = h('div', {
      class: 'slip' + (tray === 'done' ? ' done' : '') + (task.flagged ? ' flagged' : '') + (popId === task.id ? ' pop' : ''),
      'data-id': task.id,
      'data-tray': tray,
      style: 'border-left-color:' + color,
    },
      h('div', { class: 'grip', 'aria-hidden': 'true' }),
      h('div', { class: 'box', onclick: function (e) { e.stopPropagation(); if (task.done) redoTask(task.id, false); else finishTask(task.id); } }, task.done ? '✓' : ''),
      h('div', {
        class: 'main',
        onclick: function () { if (tray !== 'current') { state.expanded[task.id] = !state.expanded[task.id]; render(); } },
      },
        h('div', { class: 'toprow' },
          label ? h('span', { class: 'time', style: 'color:' + (task.done ? 'rgba(92,61,30,.6)' : color) }, label) : null,
          next ? h('span', { class: 'nextbadge' }, 'NEXT') : null),
        h('div', { class: 'title' }, task.title),
        task.flagged ? h('div', { class: 'flaglabel' }, 'FLAGGED: times ignored') : null,
        tray === 'done' && task.startedAt ? h('div', { class: 'startedtxt' }, 'started ' + startedLabel(task)) : null,
        open && notes.length
          ? h('div', { class: 'notes' }, notes.map(function (n) {
              return h('div', { class: 'nr' }, n.label ? h('span', { class: 'lab', style: 'color:' + color + ';border-color:' + color }, n.label) : null, h('span', { class: 'txt' }, n.text));
            }))
          : null,
        controls.length ? h('div', { class: 'controls' }, controls) : null),
      h('div', { class: 'side' },
        h('span', { class: 'tag', style: 'color:' + color + ';border-color:' + color }, TAG_LABEL[task.tag]),
        showFlag ? h('div', { class: 'flagcol' }, flagButton(task), stopBtn) : null));
    el.addEventListener('pointerdown', function (e) { onSlipDown(e, el, task.id); });
    return el;
  }

  function drawTray(tray, tasks, nextTask) {
    var el = $('tray-' + tray);
    var plate = h('div', { class: 'plate' }, h('span', {}, TRAY_NAME[tray]), h('b', {}, String(tasks.length)));
    var inner = h('div', { class: 'inner' });
    if (!state.loaded) {
      if (tray === 'todo') inner.appendChild(h('div', { class: 'hole' }, state.error ? '' : 'fetching your tasks...'));
    } else if (tasks.length === 0) {
      var msg = tray === 'todo' ? (state.tasks.length === 0 ? 'no tasks found!\nenjoy the free time ✦' : 'all clear')
        : tray === 'current' ? 'drag a slip here,\nor tap the ticket' : 'finished slips\nland here';
      inner.appendChild(h('div', { class: 'hole' }, msg));
    } else {
      tasks.forEach(function (t) { inner.appendChild(slip(t, tray, nextTask && nextTask.id === t.id)); });
    }
    el.replaceChildren(plate, inner);
  }

  function drawCenter() {
    var tabs = h('div', { class: 'tabs' });
    ['A', 'B'].forEach(function (p) {
      if (p === 'B' && !hasPlanB()) return;
      var starts = state.tasks.filter(function (t) { return t.plan === p && t.start; }).map(function (t) { return t.start; }).sort();
      tabs.appendChild(h('button', { class: 'tab' + (state.plan === p ? ' on' : ''), onclick: function () { state.plan = p; savePlan(); render(); } },
        'PLAN ' + p + (starts.length ? '\n' + formatClock(starts[0]) : '')));
    });
    // (replaceChildren turns a null argument into the text "null", so only real elements are passed)
    var center = [tabs, h('div', { class: 'dateline' }, dateLabel(), h('span', { class: 'verse' }, state.date ? '  ·  ' + verseFor(state.date, window.__VERSES || []) : ''))];
    if (state.headline) center.push(h('div', { class: 'headline' }, state.headline));
    $('center').replaceChildren.apply($('center'), center);
  }

  function drawTicket(nextTask) {
    var rack = $('rack');
    if (!state.loaded) { rack.replaceChildren(); return; }
    if (!nextTask) {
      rack.replaceChildren(h('div', { class: 'ticket none' }, h('div', { class: 'lbl' }, 'NEXT UP'), h('div', { class: 'tt' }, state.tasks.length ? 'nothing waiting' : 'no orders')));
      return;
    }
    rack.replaceChildren(h('button', { class: 'ticket', 'aria-label': 'Pull the next task into Current', onclick: function () { pull(nextTask.id); } },
      h('div', { class: 'lbl' }, 'NEXT UP'),
      timeLabel(nextTask) ? h('div', { class: 'tm' }, timeLabel(nextTask)) : null,
      h('div', { class: 'tt' }, nextTask.title),
      h('div', { class: 'go2' }, 'tap to pull >')));
  }

  function drawFoot(tasks) {
    var done = tasks.filter(function (t) { return t.done; }).length;
    var total = tasks.length;
    var bars = h('div', { class: 'bars' });
    for (var i = 0; i < total; i++) bars.appendChild(h('i', { class: i < done ? 'on' : '' }));
    var nums = h('div', { class: 'nums' });
    [1, 2, 3, 4, 5].forEach(function (n) {
      nums.appendChild(h('button', { class: state.rating === n ? 'on' : '', onclick: function () { setRating(n); } }, String(n)));
    });
    var kids = [];
    if (state.error) kids.push(h('div', { class: 'err' }, state.error));
    kids.push(h('div', { class: 'secs' }, state.sections.map(function (s) {
      return h('button', { class: 'sec', onclick: function () { state.sheet = s; render(); } }, checkProgress(s) + s.title);
    })));
    if (state.loaded && total > 0) {
      kids.push(h('div', { class: 'prog' },
        h('div', { class: 'ph' }, h('span', {}, 'PROGRESS'), h('span', {}, done + ' / ' + total)),
        bars,
        h('div', { class: 'msg' }, progressMessage(done, total))));
      kids.push(h('div', { class: 'rate' },
        h('h3', {}, 'HOW DID TODAY FEEL?'),
        nums,
        h('div', { class: 'ends' }, h('span', {}, 'drained'), h('span', {}, 'good'))));
    } else {
      kids.push(h('div'), h('div'));
    }
    kids.push(h('div', { class: 'hint' }, 'drag a slip between trays, or use its buttons · hold a flag 2 seconds if its times are wrong'));
    kids.push(h('div', { class: 'acts' },
      h('button', { onclick: openHw }, 'ASSIGNMENTS', h('span', { class: 'hwbadge', id: 'hwbadge', style: hw.flagged ? '' : 'display:none' }, String(hw.flagged))),
      h('button', { onclick: openNotes }, 'NOTES'),
      h('button', { onclick: function () { refresh(true); } }, state.loading ? 'FETCHING...' : '[ REPRINT ]'),
      h('button', { class: 'quiet', onclick: lockAndForget }, 'LOCK')));
    $('foot').replaceChildren.apply($('foot'), kids);
  }

  /** LOCK: forget the key "remember me" kept on this device (if any), then reload, so the page asks for the password again. */
  function lockAndForget() {
    function done() { location.reload(); }
    try {
      var r = indexedDB.open('lock', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('k'); };
      r.onsuccess = function () {
        try {
          var q = r.result.transaction('k', 'readwrite').objectStore('k').delete('key');
          q.onsuccess = done;
          q.onerror = done;
        } catch (e) { done(); }
      };
      r.onerror = done;
    } catch (e) { done(); }
  }

  /** "2/4" for a sheet that has checklist items, else ''. */
  function checkProgress(sec) {
    var items = parseSectionBody(sec.body).filter(function (l) { return l.kind === 'check'; });
    if (!items.length) return '';
    var n = items.filter(function (l) { return state.ticks[sec.title + '|' + l.text]; }).length;
    return n + '/' + items.length + ' ';
  }

  function dialog() {
    var sec = state.sheet;
    if (!sec) return null;
    function close() { state.sheet = null; render(); }
    var lines = parseSectionBody(sec.body).map(function (l) {
      if (l.kind === 'text') return l.text.trim() === '' ? null : h('p', {}, l.text);
      var key = sec.title + '|' + l.text;
      var on = !!state.ticks[key];
      return h('div', { class: 'check' + (on ? ' on' : ''), onclick: function () { if (on) delete state.ticks[key]; else state.ticks[key] = 1; saveTicks(); render(); } },
        h('span', { class: 'box', style: on ? 'background:var(--sage);border-color:var(--sage)' : '' }, on ? '✓' : ''),
        h('span', {}, l.text));
    });
    return h('div', { class: 'modal', onclick: function (e) { if (e.target === e.currentTarget) close(); } },
      h('div', { class: 'dialog' }, h('h2', {}, sec.title), lines, h('div', { class: 'actions' }, h('button', { class: 'close', onclick: close }, 'CLOSE'))));
  }

  function render() {
    // redrawing replaces the lists, which would send each one back to the top: remember where they were scrolled
    var scrolls = {};
    ['todo', 'current', 'done'].forEach(function (t) {
      var box = document.querySelector('#tray-' + t + ' .inner');
      if (box) scrolls[t] = box.scrollTop;
    });
    var deskBox = $('desk');
    var deskTop = deskBox ? deskBox.scrollTop : 0;
    // remember where every slip is, so each one can glide to its new place
    var before = {};
    document.querySelectorAll('.slip[data-id]').forEach(function (el) { before[el.getAttribute('data-id')] = el.getBoundingClientRect(); });

    var tasks = planTasks();
    var trays = splitTrays(tasks, state.focus);
    var next = nextUp(tasks, state.focus);
    drawCenter();
    drawTicket(next);
    drawTray('todo', trays.todo, next);
    drawTray('current', trays.current, null);
    drawTray('done', trays.done, null);
    drawFoot(tasks);

    var old = document.querySelector('.modal');
    if (old) old.remove();
    var d = dialog();
    if (d) document.body.appendChild(d);
    ['todo', 'current', 'done'].forEach(function (t) {
      var box = document.querySelector('#tray-' + t + ' .inner');
      if (box && scrolls[t]) box.scrollTop = scrolls[t];
    });
    if (deskBox && deskTop) deskBox.scrollTop = deskTop;

    var wasPrinting = printing;
    printing = false;
    var pr = $('printer').getBoundingClientRect();
    var i = 0;
    document.querySelectorAll('.slip[data-id]').forEach(function (el) {
      var id = el.getAttribute('data-id');
      var now = el.getBoundingClientRect();
      if (drag && drag.id === id && drag.started) el.classList.add('lifted');
      if (wasPrinting && el.getAttribute('data-tray') === 'todo') {
        var dx = (pr.left + pr.width / 2 - now.left - now.width / 2) / scale;
        var dy = (pr.top + pr.height - now.top) / scale;
        el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(0.3)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, delay: i * 90, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
        i++;
      } else if (before[id]) {
        var mx = (before[id].left - now.left) / scale;
        var my = (before[id].top - now.top) / scale;
        if (Math.abs(mx) + Math.abs(my) > 1) {
          el.animate([{ transform: 'translate(' + mx + 'px,' + my + 'px)' }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
        }
      }
    });
    popId = null;
  }

  // ---- dragging a slip between trays ----
  function trayAt(x, y) {
    var found = null;
    document.querySelectorAll('.tray').forEach(function (t) {
      var r = t.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) found = t.getAttribute('data-tray');
    });
    return found;
  }

  function onSlipDown(e, el, id) {
    if (drag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest && e.target.closest('button, .box, .flagbtn')) return;
    // on touch screens only the grip drags, so the rest of the slip still scrolls the tray
    if (e.pointerType !== 'mouse' && !(e.target.closest && e.target.closest('.grip'))) return;
    drag = { id: id, el: el, pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, started: false, ghost: null, over: null, grabX: 0, grabY: 0, moved: false };
  }

  function onMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
      drag.started = true;
      var r = drag.el.getBoundingClientRect();
      drag.grabX = drag.sx - r.left;
      drag.grabY = drag.sy - r.top;
      var ghost = drag.el.cloneNode(true);
      ghost.classList.add('ghost');
      ghost.style.width = r.width / scale + 'px';
      $('desk').appendChild(ghost);
      drag.ghost = ghost;
      drag.el.classList.add('lifted');
    }
    e.preventDefault();
    var desk = $('desk').getBoundingClientRect();
    drag.ghost.style.transform = 'translate(' + (e.clientX - drag.grabX - desk.left) / scale + 'px,' + (e.clientY - drag.grabY - desk.top) / scale + 'px) rotate(2deg)';
    var over = trayAt(e.clientX, e.clientY);
    if (over !== drag.over) {
      document.querySelectorAll('.tray.drop').forEach(function (t) { t.classList.remove('drop'); });
      if (over) $('tray-' + over).classList.add('drop');
      drag.over = over;
    }
  }

  function endDrag(e, cancelled) {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    var d = drag;
    drag = null;
    document.querySelectorAll('.tray.drop').forEach(function (t) { t.classList.remove('drop'); });
    if (d.ghost) d.ghost.remove();
    if (d.started) {
      d.el.classList.remove('lifted');
      // the click that follows a drag must not open or close the slip
      var swallow = function (ev) { ev.stopPropagation(); ev.preventDefault(); };
      document.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(function () { document.removeEventListener('click', swallow, true); }, 60);
      if (!cancelled && d.over) drop(d.id, d.over);
      else render();
    }
  }

  // ---- notes: write and manage the planner's notes and the music notes ----
  // The planner notes are read by the planner (the weekly review picks up to 20 of them for the daily scheduler and looks after the
  // rest); the music notes are read only by the YouTube experiment. What is typed here is his own words. The screen is its own layer
  // (not redrawn with the desk), and what is half typed is kept in `draft` across redraws of the screen itself.
  var NOTE_KINDS = [
    ['fact', 'FACT', 'something true right now'],
    ['preference', 'PREFERENCE', 'how I like things'],
    ['pattern', 'PATTERN', 'something I notice about myself'],
    ['idea', 'IDEA', 'something I want to try'],
  ];
  var notes = { open: false, tab: 'planner', planner: null, music: null, error: '', busy: false, editing: null, showResolved: false };
  var draft = { kind: 'fact', text: '', date: '' };

  function noteId() { return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function noteDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? MONTHS[+m[2] - 1] + ' ' + +m[3] : '';
  }
  function localToday() {
    if (state.date) return state.date;
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function closeNotes() {
    notes.open = false;
    var p = $('npanel');
    if (p) p.remove();
    document.removeEventListener('keydown', onNotesKey);
  }
  function onNotesKey(e) { if (e.key === 'Escape') closeNotes(); }

  function loadNotes() {
    var tab = notes.tab;
    var req = tab === 'planner' ? api.notes('GET', '/api/notes') : api.notes('GET', '/api/music-notes');
    return req.then(function (r) {
      if (!r.ok) { notes.error = (r.body && r.body.error) || 'could not load the notes'; drawNotes(); return; }
      if (tab === 'planner') notes.planner = r.body; else notes.music = r.body.notes || [];
      notes.error = '';
      drawNotes();
    });
  }

  /** Sends one change, then reloads the list. `done` runs on success (clear the box, leave edit mode). */
  function saveNote(method, path, body, done) {
    if (notes.busy) return;
    notes.busy = true;
    notes.error = '';
    api.notes(method, path, body).then(function (r) {
      notes.busy = false;
      if (!r.ok) { notes.error = (r.body && r.body.error) || 'could not save'; drawNotes(); return; }
      if (done) done();
      return loadNotes();
    });
  }

  function openNotes() {
    if (notes.open) return;
    notes.open = true;
    draft.date = localToday();
    document.addEventListener('keydown', onNotesKey);
    var p = h('div', { class: 'npanel', id: 'npanel', onclick: function (e) { if (e.target === e.currentTarget) closeNotes(); } });
    document.body.appendChild(p);
    drawNotes();
    loadNotes();
  }

  function noteCard(n, music) {
    var editing = notes.editing === n.id;
    var metaKids = [];
    if (!music) {
      metaKids.push(h('span', { class: 'kind' }, (n.kind || '').toUpperCase()));
      metaKids.push(h('span', {}, 'noted ' + noteDate(n.noted_on)));
      if (n.featured) metaKids.push(h('span', { class: 'star' }, '★ THE SCHEDULER SEES THIS'));
      else if (n.new) metaKids.push(h('span', { class: 'star' }, '★ THE SCHEDULER SEES THIS (NEW)'));
      if (n.stale) metaKids.push(h('span', { class: 'stale' }, 'may be out of date'));
    } else {
      metaKids.push(h('span', { class: 'kind' }, noteDate(n.date)));
    }
    var body;
    if (editing) {
      var ta = h('textarea', { maxlength: '300', rows: '3' });
      ta.value = n.text;
      var count = h('span', { class: 'ncount' }, n.text.length + '/300');
      ta.addEventListener('input', function () { count.textContent = ta.value.length + '/300'; });
      body = h('div', { class: 'nedit' }, ta,
        h('div', { class: 'nrow' }, count,
          h('span', { class: 'nacts' },
            h('button', { class: 'nbtn quiet', onclick: function () { notes.editing = null; drawNotes(); } }, 'CANCEL'),
            h('button', { class: 'nbtn', onclick: function () {
              var text = ta.value.trim();
              if (!text) { notes.error = 'a note needs some text'; drawNotes(); return; }
              saveNote('PUT', (music ? '/api/music-notes/' : '/api/notes/') + encodeURIComponent(n.id), { text: text }, function () { notes.editing = null; });
            } }, 'SAVE'))));
      setTimeout(function () { ta.focus(); }, 0);
    } else {
      var acts = [h('button', { class: 'nbtn quiet', onclick: function () { notes.editing = n.id; drawNotes(); } }, 'EDIT')];
      if (!music && n.__resolved) {
        acts.push(h('button', { class: 'nbtn quiet', onclick: function () { saveNote('PUT', '/api/notes/' + encodeURIComponent(n.id), { status: 'active' }); } }, 'REOPEN'));
      } else if (!music) {
        acts.push(h('button', { class: 'nbtn quiet', onclick: function () { saveNote('PUT', '/api/notes/' + encodeURIComponent(n.id), { status: 'resolved' }); } }, 'NO LONGER TRUE'));
      }
      acts.push(h('button', { class: 'nbtn danger', onclick: function () {
        if (window.confirm('Delete this note for good?')) saveNote('DELETE', (music ? '/api/music-notes/' : '/api/notes/') + encodeURIComponent(n.id));
      } }, 'DELETE'));
      body = h('div', {}, h('p', {}, n.text), h('div', { class: 'nacts' }, acts));
    }
    return h('div', { class: 'note' + (n.__resolved ? ' resolved' : '') }, h('div', { class: 'meta' }, metaKids), body);
  }

  function drawNotes() {
    var panel = $('npanel');
    if (!panel) return;
    var scroller = panel.querySelector('.nbody');
    var scrollTop = scroller ? scroller.scrollTop : 0;
    var music = notes.tab === 'music';

    // the box for a new note
    var ta = h('textarea', { maxlength: '300', rows: '3', placeholder: music ? 'e.g. Eagles are on tonight, so YouTube will be on' : 'write it the way you would say it' });
    ta.value = draft.text;
    var count = h('span', { class: 'ncount' }, draft.text.length + '/300');
    ta.addEventListener('input', function () { draft.text = ta.value; count.textContent = ta.value.length + '/300'; });
    var top = [];
    if (music) {
      var date = h('input', { type: 'date' });
      date.value = draft.date;
      date.addEventListener('change', function () { draft.date = date.value; });
      top.push(date);
    } else {
      var hint = h('p', { class: 'nkindhint' });
      var chips = h('div', { class: 'nkinds' }, NOTE_KINDS.map(function (k) {
        return h('button', { class: draft.kind === k[0] ? 'on' : '', onclick: function () { draft.kind = k[0]; drawNotes(); } }, k[1]);
      }));
      NOTE_KINDS.forEach(function (k) { if (k[0] === draft.kind) hint.textContent = k[2]; });
      top.push(chips, hint);
    }
    var form = h('div', { class: 'nform' }, top, ta,
      h('div', { class: 'nrow' }, count,
        h('button', { class: 'nbtn', onclick: function () {
          var text = ta.value.trim();
          if (!text) { notes.error = 'write something first'; drawNotes(); return; }
          if (music) saveNote('PUT', '/api/music-notes/' + noteId(), { text: text, date: draft.date || localToday() }, function () { draft.text = ''; });
          else saveNote('PUT', '/api/notes/' + noteId(), { kind: draft.kind, text: text }, function () { draft.text = ''; });
        } }, notes.busy ? 'SAVING...' : 'ADD NOTE')));

    // the list
    var list = [];
    if (music) {
      if (notes.music === null) list.push(h('div', { class: 'nempty' }, 'loading...'));
      else if (!notes.music.length) list.push(h('div', { class: 'nempty' }, 'no music notes yet'));
      else notes.music.forEach(function (n) { list.push(noteCard(n, true)); });
    } else if (notes.planner === null) {
      list.push(h('div', { class: 'nempty' }, 'loading...'));
    } else {
      var active = notes.planner.notes || [];
      var resolved = (notes.planner.resolved || []).map(function (n) { return Object.assign({ __resolved: true }, n); });
      if (!active.length) list.push(h('div', { class: 'nempty' }, 'no notes yet'));
      var picked = active.filter(function (n) { return n.featured || n.new; });
      var rest = active.filter(function (n) { return !n.featured && !n.new; });
      if (picked.length) { list.push(h('div', { class: 'nlead' }, 'THE SCHEDULER SEES THESE (' + picked.length + ')')); picked.forEach(function (n) { list.push(noteCard(n, false)); }); }
      if (rest.length) { list.push(h('div', { class: 'nlead' }, picked.length ? 'KEPT, READ BY THE WEEKLY REVIEW (' + rest.length + ')' : 'YOUR NOTES (' + rest.length + ')')); rest.forEach(function (n) { list.push(noteCard(n, false)); }); }
      if (resolved.length) {
        list.push(h('button', { class: 'nbtn quiet', style: 'margin:4px 0 8px', onclick: function () { notes.showResolved = !notes.showResolved; drawNotes(); } }, (notes.showResolved ? 'HIDE' : 'SHOW') + ' NO LONGER TRUE (' + resolved.length + ')'));
        if (notes.showResolved) resolved.forEach(function (n) { list.push(noteCard(n, false)); });
      }
    }

    var intro = music
      ? 'Music notes are only for the YouTube experiment: why YouTube was on or off on a day. The planner does not read them.'
      : 'These notes steer your plan. The planner reads the ones the weekly review picks (up to 20), plus anything you add, and takes them seriously. Write anything it should know about you.';
    var tabs = h('div', { class: 'ntabs' },
      h('button', { class: !music ? 'on' : '', onclick: function () { if (notes.tab !== 'planner') { notes.tab = 'planner'; notes.editing = null; notes.error = ''; drawNotes(); loadNotes(); } } }, 'PLANNER NOTES'),
      h('button', { class: music ? 'on' : '', onclick: function () { if (notes.tab !== 'music') { notes.tab = 'music'; notes.editing = null; notes.error = ''; drawNotes(); loadNotes(); } } }, 'MUSIC NOTES'));
    var dlg = h('div', { class: 'ndlg' },
      h('div', { class: 'nhead' }, h('h2', {}, 'NOTES'), h('button', { onclick: closeNotes }, 'CLOSE')),
      tabs,
      h('div', { class: 'nbody' }, h('p', { class: 'nintro' }, intro), form, h('div', { class: 'nerr' }, notes.error), list));
    panel.replaceChildren(dlg);
    var s2 = panel.querySelector('.nbody');
    if (s2) s2.scrollTop = scrollTop;
  }

  // ---- assignments: the school homework list (a full second screen; the daily planner reads the same list) ----
  // Everything about what is due, grouped and labelled lives in logic.mjs (hw* functions); this part draws it and talks to the server.
  // The screen is its own layer, so a redraw of the desk never wipes a half-typed form; the form lives in `hw.form` across redraws.
  var hw = { open: false, data: null, error: '', info: '', loading: false, pending: 0, form: null, formError: '', saving: false, showDone: false, noteDraft: null, noteSaving: false, flagged: 0 };
  var HW_HINT = ['', 'one sitting', 'mostly one sitting', 'either way', 'splits fairly well', 'splits easily'];

  function hwToday() { return (hw.data && hw.data.today) || localToday(); }
  function hwErr(r, fallback) { return (r && r.body && r.body.error) || (r && r.status === 0 ? "can't reach server" : fallback); }

  function updateHwBadge() {
    hw.flagged = hw.data ? hwFlaggedCount(hw.data.open, hwToday()) : 0;
    var b = $('hwbadge');
    if (b) { b.textContent = String(hw.flagged); b.style.display = hw.flagged ? '' : 'none'; }
  }

  /** Reads the list. `quiet` = the background check for the button's badge (no loading text, and it never overwrites a change still on its way). */
  function loadHw(quiet) {
    if (hw.pending > 0) return Promise.resolve();
    if (!quiet) { hw.loading = true; hw.error = ''; drawHw(); }
    return api.notes('GET', '/api/homework').then(function (r) {
      hw.loading = false;
      if (hw.pending > 0) return;
      if (r.ok && r.body && Array.isArray(r.body.open)) {
        hw.data = { today: r.body.today, open: r.body.open, flagged: r.body.flagged || [], recently_done: r.body.recently_done || [], note_for_planner: r.body.note_for_planner || '' };
        if (!quiet || !hw.error) hw.error = '';
      } else if (!quiet) {
        hw.error = hwErr(r, 'could not load the assignments');
      }
      updateHwBadge();
      if (hw.open && !(quiet && (hw.form || hw.noteDraft !== null))) drawHw();
    });
  }

  /** One change to the server. Resolves true on success (and shows the list the server sends back unless another change is still on its way). */
  function hwSend(method, path, body) {
    hw.pending++;
    return api.notes(method, path, body).then(function (r) {
      hw.pending--;
      if (r.ok) {
        if (hw.pending === 0 && r.body && Array.isArray(r.body.open)) {
          hw.data = { today: r.body.today, open: r.body.open, flagged: r.body.flagged || [], recently_done: r.body.recently_done || [], note_for_planner: r.body.note_for_planner || '' };
          updateHwBadge();
        }
        return { ok: true };
      }
      return { ok: false, error: hwErr(r, 'could not save') };
    });
  }

  function onHwKey(e) { if (e.key === 'Escape' && !hw.form) closeHw(); }
  function onHwHash() {
    if (location.hash !== '#assignments' && hw.open) closeHw(true);
    else if (location.hash === '#assignments' && !hw.open) openHw();
  }

  function openHw() {
    if (hw.open) return;
    hw.open = true;
    hw.form = null; hw.formError = ''; hw.noteDraft = null; hw.info = '';
    if (location.hash !== '#assignments') location.hash = 'assignments';
    document.addEventListener('keydown', onHwKey);
    var s = h('div', { class: 'hwscreen', id: 'hwscreen' });
    document.body.appendChild(s);
    drawHw();
    loadHw(false);
  }

  function closeHw(fromHash) {
    hw.open = false;
    var s = $('hwscreen');
    if (s) s.remove();
    document.removeEventListener('keydown', onHwKey);
    if (!fromHash && location.hash === '#assignments' && window.history && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
  }

  function hwTick(item, done) {
    var before = hw.data;
    hw.data = hwApplyTick(hw.data, item.id, done, Date.now(), hwToday());
    hw.error = '';
    updateHwBadge();
    drawHw();
    hwSend('PUT', '/api/homework/' + encodeURIComponent(item.id), { done: done }).then(function (r) {
      if (!r.ok) {
        hw.data = before;
        hw.error = 'could not ' + (done ? 'tick' : 'untick') + ' "' + item.title + '": ' + r.error + ' (put back)';
        updateHwBadge();
        drawHw();
        loadHw(true);
      } else drawHw();
    });
  }

  function hwDelete(item) {
    if (!window.confirm('Delete "' + item.title + '" for good?')) return false;
    hw.error = '';
    hw.form = null;
    hwSend('DELETE', '/api/homework/' + encodeURIComponent(item.id)).then(function (r) {
      if (!r.ok) hw.error = 'could not delete: ' + r.error;
      drawHw();
    });
    drawHw();
    return true;
  }

  function hwSave() {
    var f = hw.form;
    if (!f || hw.saving) return;
    var v = hwValidate(f);
    if (v.error) { hw.formError = v.error; drawHw(); return; }
    var id = f.id || hwNewId(Date.now(), Math.random());
    hw.saving = true;
    hw.formError = '';
    drawHw();
    hwSend('PUT', '/api/homework/' + encodeURIComponent(id), v.value).then(function (r) {
      hw.saving = false;
      if (!r.ok) { hw.formError = r.error; drawHw(); return; } // the form stays exactly as typed
      hw.form = null;
      drawHw();
    });
  }

  function hwSaveNote() {
    if (hw.noteDraft === null || hw.noteSaving) return;
    var text = hw.noteDraft;
    hw.noteSaving = true;
    hw.error = '';
    drawHw();
    hwSend('PUT', '/api/homework-note', { text: text }).then(function (r) {
      hw.noteSaving = false;
      if (r.ok) { hw.noteDraft = null; hw.info = 'note saved'; setTimeout(function () { hw.info = ''; if (hw.open) drawHw(); }, 2500); }
      else hw.error = 'could not save the note: ' + r.error; // the text stays in the box
      drawHw();
    });
  }

  function hwChip(label, on, onclick, extra) {
    return h('button', { class: 'hwchip' + (on ? ' on' : '') + (extra ? ' ' + extra : ''), type: 'button', onclick: onclick }, label);
  }

  function hwDots(n) {
    var kids = [];
    for (var i = 1; i <= 5; i++) kids.push(h('i', { class: i <= n ? 'on' : '' }));
    return h('span', { class: 'hwdots', title: 'splittable ' + n + ' of 5: ' + HW_HINT[n] }, kids);
  }

  function hwFormEl(all) {
    var f = hw.form;
    var today = hwToday();
    function field(label, kid, hint) { return h('div', { class: 'hwfield' }, h('label', {}, label), kid, hint ? h('div', { class: 'hwhint' }, hint) : null); }
    function text(key, ph, max, extra) {
      var el = h('input', Object.assign({ type: 'text', maxlength: String(max), placeholder: ph }, extra || {}));
      el.value = f[key];
      el.addEventListener('input', function () { f[key] = el.value; });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') hwSave(); });
      return el;
    }
    var title = text('title', 'e.g. Chapter 5 packet', 120, { id: 'hwtitle' });
    var subject = text('subject', 'class', 40);
    var subjects = hwSubjects(all).slice(0, 8);
    var subjectChips = subjects.length ? h('div', { class: 'hwchips' }, subjects.map(function (s) {
      return hwChip(s, f.subject === s, function () { f.subject = f.subject === s ? '' : s; drawHw(); }, '');
    })) : null;
    var date = h('input', { type: 'date' });
    date.value = f.due;
    date.addEventListener('change', function () { f.due = date.value; drawHw(); });
    var quick = h('div', { class: 'hwchips' }, hwQuickDates(today).map(function (q) {
      return hwChip(q.label, f.due === q.iso, function () { f.due = q.iso; drawHw(); });
    }).concat([hwChip('NO DATE', !f.due, function () { f.due = ''; drawHw(); })]));
    var mins = text('minutesText', 'minutes, or 1h 20m', 12);
    var parsed = hwParseMinutes(f.minutesText);
    var minChips = h('div', { class: 'hwchips' }, [15, 30, 45, 60, 90].map(function (m) {
      return hwChip(hwMinutesLabel(m), parsed.ok && parsed.value === m, function () { f.minutesText = String(m); drawHw(); });
    }));
    var splitRow = h('div', { class: 'hwchips' }, [1, 2, 3, 4, 5].map(function (n) {
      return hwChip(String(n), f.split === n, function () { f.split = f.split === n ? null : n; drawHw(); });
    }));
    var note = text('note', 'anything the planner should know (optional)', 300);
    var err = h('div', { class: 'hwerr' }, hw.formError);
    var form = h('div', { class: 'hwform' },
      h('div', { class: 'hwformtitle' }, f.id ? 'EDIT ASSIGNMENT' : 'NEW ASSIGNMENT'),
      field('WHAT', title),
      field('CLASS', subject), subjectChips,
      field('DUE', quick), h('div', { class: 'hwdate' }, date, h('span', { class: 'hwhint' }, f.due ? hwDueLabel(f.due, today) : 'no due date')),
      field('HOW LONG', mins, parsed.ok ? '' : parsed.error), minChips,
      field('SPLITTABLE (OPTIONAL)', splitRow, f.split ? f.split + ': ' + HW_HINT[f.split] : '1 = one sitting, 5 = splits easily'),
      field('NOTE', note),
      err,
      h('div', { class: 'hwformacts' },
        f.id ? h('button', { class: 'nbtn danger', type: 'button', onclick: function () { var it = all.filter(function (i) { return i.id === f.id; })[0]; if (it) hwDelete(it); } }, 'DELETE') : h('span'),
        h('span', { class: 'nacts' },
          h('button', { class: 'nbtn quiet', type: 'button', onclick: function () { hw.form = null; hw.formError = ''; drawHw(); } }, 'CANCEL'),
          h('button', { class: 'nbtn', type: 'button', onclick: hwSave }, hw.saving ? 'SAVING...' : 'SAVE'))));
    return form;
  }

  function hwRow(it, today, done) {
    if (hw.form && hw.form.id === it.id) return hwFormEl(hwAll());
    var d = hwDaysLeft(it.due, today);
    var color = hwSubjectColor(it.subject);
    var meta = [];
    if (it.subject) meta.push(h('span', { class: 'hwsubj', style: 'background:' + color }, it.subject));
    if (!done) meta.push(h('span', { class: 'hwdue' + (d !== null && d < 0 ? ' late' : d !== null && d <= 1 ? ' soon' : '') }, hwDueLabel(it.due, today)));
    var est = hwMinutesLabel(it.minutes);
    if (est) meta.push(h('span', { class: 'hwest' }, est));
    if (it.split) meta.push(hwDots(it.split));
    var box = h('button', { class: 'hwbox' + (done ? ' on' : ''), type: 'button', 'aria-label': (done ? 'untick ' : 'tick ') + it.title, onclick: function (e) { e.stopPropagation(); hwTick(it, !done); } });
    var body = h('div', { class: 'hwmain' }, h('div', { class: 'hwname' }, it.title), h('div', { class: 'hwmeta' }, meta), it.note ? h('div', { class: 'hwnote' }, it.note) : null);
    var row = h('div', { class: 'hwrow' + (done ? ' done' : ''), style: 'border-left-color:' + color, onclick: function () { hw.form = hwFormFor(it); hw.formError = ''; drawHw(); } }, box, body);
    return row;
  }

  function hwAll() { return hw.data ? hw.data.open.concat(hw.data.recently_done) : []; }

  function drawHw() {
    var screen = $('hwscreen');
    if (!screen) return;
    var today = hwToday();
    var data = hw.data;
    var kids = [];

    kids.push(h('div', { class: 'hwbar' },
      h('button', { class: 'hwback', type: 'button', onclick: function () { closeHw(false); } }, '< BACK'),
      h('h1', {}, 'ASSIGNMENTS'),
      h('button', { class: 'hwadd', type: 'button', onclick: function () { hw.form = hwFormFor(null); hw.formError = ''; drawHw(); setTimeout(function () { var t = $('hwtitle'); if (t) t.focus(); }, 0); } }, '+ ADD')));

    if (hw.error) kids.push(h('div', { class: 'hwbanner' }, hw.error, hw.data ? null : h('button', { class: 'nbtn', type: 'button', onclick: function () { loadHw(false); } }, 'TRY AGAIN')));
    if (hw.info) kids.push(h('div', { class: 'hwbanner ok' }, hw.info));

    if (!data) {
      kids.push(h('div', { class: 'hwempty' }, hw.error ? 'the list did not load' : 'loading...'));
    } else {
      var sum = hwSummary(data.open, today);
      kids.push(h('div', { class: 'hwsum' },
        h('div', {}, h('span', {}, 'OPEN'), h('b', {}, String(sum.count))),
        h('div', {}, h('span', {}, 'NEXT DUE'), h('b', {}, sum.next ? sum.next.label : '-'), sum.next ? h('em', {}, sum.next.title) : null),
        h('div', {}, h('span', {}, 'TIME'), h('b', {}, hwMinutesLabel(sum.minutes) || '0m'), sum.unestimated ? h('em', {}, sum.unestimated + ' w/o estimate') : null)));

      if (hw.form && !hw.form.id) kids.push(hwFormEl(hwAll()));

      if (!data.open.length && !(hw.form && !hw.form.id)) {
        kids.push(h('div', { class: 'hwempty big' }, 'Nothing due. Enjoy it.', h('div', {}, h('button', { class: 'nbtn', type: 'button', onclick: function () { hw.form = hwFormFor(null); drawHw(); } }, '+ ADD ONE'))));
      }
      hwSections(data.open, today).forEach(function (sec) {
        kids.push(h('div', { class: 'hwsec ' + sec.key }, h('span', {}, sec.label), h('em', {}, String(sec.items.length))));
        sec.items.forEach(function (it) { kids.push(hwRow(it, today, false)); });
      });

      var recent = data.recently_done;
      if (recent.length) {
        kids.push(h('button', { class: 'hwsec toggle', type: 'button', onclick: function () { hw.showDone = !hw.showDone; drawHw(); } },
          h('span', {}, (hw.showDone ? 'v ' : '> ') + 'DONE (LAST 7 DAYS)'), h('em', {}, String(recent.length))));
        if (hw.showDone) recent.forEach(function (it) { kids.push(hwRow(it, today, true)); });
      }

      var noteText = hw.noteDraft === null ? data.note_for_planner : hw.noteDraft;
      var ta = h('textarea', { maxlength: '1000', rows: '3', placeholder: 'anything the planner should know this week: tired, a test coming, a day you are away' });
      ta.value = noteText;
      var count = h('span', { class: 'ncount' }, noteText.length + '/1000');
      ta.addEventListener('input', function () { hw.noteDraft = ta.value; count.textContent = ta.value.length + '/1000'; });
      kids.push(h('div', { class: 'hwsec' }, h('span', {}, 'NOTE FOR THE PLANNER')));
      kids.push(h('div', { class: 'hwnotebox' }, ta,
        h('div', { class: 'nrow' }, count, h('button', { class: 'nbtn', type: 'button', onclick: hwSaveNote }, hw.noteSaving ? 'SAVING...' : 'SAVE NOTE'))));
    }
    screen.replaceChildren(h('div', { class: 'hwcol' }, kids));
  }

  window.addEventListener('hashchange', onHwHash);

  // ---- go ----
  setScale();
  window.addEventListener('resize', setScale);
  startGrid();
  addDecorations();
  startPrinter($('printer'), function () { return music.mode(); });
  // the printer's button is a status light only: pink (nothing), blue (YouTube browsing), green (YouTube lecture).
  // The Firefox extension decides which, through the server; it cannot be tapped.
  music.sync();
  document.addEventListener('pointermove', onMove, { passive: false });
  document.addEventListener('pointerup', function (e) { endDrag(e, false); });
  document.addEventListener('pointercancel', function (e) { endDrag(e, true); });
  render();
  refresh(true);
  loadHw(true); // the number on the ASSIGNMENTS button
  if (location.hash === '#assignments') openHw();

  // the running timers count up by themselves
  setInterval(function () {
    document.querySelectorAll('.elapsed[data-timer]').forEach(function (el) {
      var task = byId(el.getAttribute('data-timer'));
      if (task && task.startedAt) el.textContent = elapsedText(task);
    });
  }, 15000);

  // any touch, wheel, scroll or key press holds back the next background refresh for a few seconds
  ['pointerdown', 'touchstart', 'touchmove', 'wheel', 'keydown'].forEach(function (ev) {
    document.addEventListener(ev, function () { lastTouch = Date.now(); }, { capture: true, passive: true });
  });
  document.addEventListener('scroll', function () { lastTouch = Date.now(); }, { capture: true, passive: true }); // scroll does not bubble
  // keep it in sync all the time: every 20 seconds, and whenever you come back to the tab
  setInterval(function () { if (document.visibilityState === 'visible') { refresh(false); music.sync(); } }, 20000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { refresh(false); music.sync(); } });
  window.addEventListener('focus', function () { refresh(false); music.sync(); });
  setInterval(function () { if (document.visibilityState === 'visible') music.sync(); }, 10000); // the light follows playback within about 40 seconds
  window.addEventListener('online', function () { refresh(false); music.sync(); });
  setInterval(function () { if (document.visibilityState === 'visible') loadHw(true); }, 60000);
})();
