/* Ultron app logic: state, views and actions.
   Data shape (saved as one JSON object):
   { version, meta, areas[], objectives[], weeks{ "2026-W49": {tasks[]} }, days{ "2026-12-02": {items[]} }, improvements[] }
   A day item is { taskId, period, done, doneAt? }. A task may have completedAt (the weekly "Complete" button). The done items of all days ARE the history log:
   nothing is copied, Settings → History just reads them. */
{
const Store = window.UltronStore;
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const lines = t => String(t || '').split('\n').map(s => s.trim()).filter(Boolean);

/* ---------- dates (always local time) ---------- */
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monday = d => addDays(d, -((d.getDay() + 6) % 7));
function weekKey(d) {
  const thu = addDays(monday(d), 3);
  const jan4 = new Date(thu.getFullYear(), 0, 4);
  const w = 1 + Math.round(((thu - monday(jan4)) / 864e5 - 3) / 7);
  return `${thu.getFullYear()}-W${pad(w)}`;
}
const fmt = (d, o) => d.toLocaleDateString('en-US', o);
const fmtDay = d => fmt(d, { weekday: 'long', month: 'short', day: 'numeric' });
const weekLabel = d => {
  const m = monday(d), s = addDays(m, 6);
  return `Week ${weekKey(d).slice(-2).replace(/^0/, '')}: ${fmt(m, { month: 'short', day: 'numeric' })} – ${fmt(s, { month: 'short', day: 'numeric' })}`;
};

const PERIODS = [
  { k: 'morning', label: 'Morning', short: 'Morning' },
  { k: 'afternoon', label: 'Afternoon', short: 'Afternoon' },
  { k: 'night', label: 'Night', short: 'Night' }
];
const periodOf = d => { const h = d.getHours(); return h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 18 ? 'afternoon' : 'night'; };
const PRIO = { high: 'High', medium: 'Medium', low: 'Low' };
const VIEWS = ['dashboard', 'objectives', 'week', 'today', 'ideas', 'settings'];

const IC = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
  done: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>',
  reopen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4"/></svg>'
};
const iconBtn = (act, icon, label, data = '') => `<button class="icon" data-act="${act}" ${data} aria-label="${esc(label)}" title="${esc(label)}">${IC[icon]}</button>`;

/* ---------- state ---------- */
let state = null;
const ui = { view: 'dashboard', openBacklog: new Set(), weekDate: new Date(), dayDate: new Date(), undo: null, focusIdea: false, today: dayKey(new Date()), historyAll: false, storeLabel: '' };

function emptyState() {
  return { version: 1, meta: { starterNote: true }, areas: [], objectives: [], weeks: {}, days: {}, improvements: [] };
}
function normalize(s) {
  const e = emptyState();
  if (!s || typeof s !== 'object') return e;
  const meta = { ...e.meta, ...(s.meta || {}) };
  const objectives = Array.isArray(s.objectives) ? s.objectives : [];
  // One-time change asked by Enzo: shorter title + description for the code-reading objective.
  if (!(meta.done || []).includes('code-objective-v1')) {
    const o = objectives.find(x => x.title === 'Mid-high level in reading code and understanding its structure');
    if (o) { o.title = 'Amplify skill of understanding code'; if (!o.description) o.description = CODE_DESC; ui.migrated = true; }
    meta.done = [...(meta.done || []), 'code-objective-v1'];
  }
  const weeks = s.weeks && typeof s.weeks === 'object' ? s.weeks : {};
  // Subtopics used to be plain text. Now each one is { text, done } so it can be checked off.
  Object.values(weeks).forEach(w => ((w && w.tasks) || []).forEach(t => {
    if (!Array.isArray(t.subtopics)) { t.subtopics = []; return; }
    t.subtopics = t.subtopics.map(sub => {
      if (typeof sub === 'string') { ui.migrated = true; return { text: sub, done: false }; }
      return { text: String((sub && sub.text) || ''), done: !!(sub && sub.done) };
    }).filter(sub => sub.text);
  }));
  return {
    version: 1,
    meta,
    areas: Array.isArray(s.areas) ? s.areas : [],
    objectives,
    weeks,
    days: s.days && typeof s.days === 'object' ? s.days : {},
    improvements: Array.isArray(s.improvements) ? s.improvements : []
  };
}
// Starter content comes from the examples in Enzo's own project brief.
const CODE_DESC = 'Reach a mid-high level in reading code: understand how a project is structured, how its files and parts connect, and what each part does.';
function starter() {
  const s = emptyState();
  const mind = { id: uid(), name: 'Mind & exercise' };
  const tech = { id: uid(), name: 'Technology' };
  const edu = { id: uid(), name: 'Education' };
  s.areas.push(mind, tech, edu);
  s.objectives.push(
    { id: uid(), areaId: mind.id, parentId: null, level: 'main', title: 'Practice Muay Thai', backlog: [] },
    { id: uid(), areaId: tech.id, parentId: null, level: 'main', title: 'Amplify skill of understanding code', description: CODE_DESC, backlog: [] },
    { id: uid(), areaId: tech.id, parentId: null, level: 'main', title: 'Consolidate webhooks, LLM API keys and FastAPI', backlog: [] },
    { id: uid(), areaId: edu.id, parentId: null, level: 'big', title: 'Study at a university abroad', backlog: [] }
  );
  return s;
}

const objById = id => state.objectives.find(o => o.id === id);
const weekTasks = wk => (state.weeks[wk] && state.weeks[wk].tasks) || [];
const findTask = (wk, id) => weekTasks(wk).find(t => t.id === id);
const weekOfDay = dk => { const [y, m, d] = dk.split('-').map(Number); return weekKey(new Date(y, m - 1, d)); };
function dayItems(dk) {
  const wk = weekOfDay(dk);
  return ((state.days[dk] && state.days[dk].items) || []).filter(i => findTask(wk, i.taskId));
}
// Archived tasks of week `wk`, as seen on day `ref` (a "YYYY-MM-DD" key):
// the LAST day the task was planned on is before `ref`, and it was checked as done that day.
// So a task done today stays visible until tomorrow, and a task planned again later stays active.
function archivedIds(wk, ref) {
  const last = {};
  Object.keys(state.days).filter(dk => weekOfDay(dk) === wk).sort()
    .forEach(dk => (state.days[dk].items || []).forEach(i => { last[i.taskId] = { dk, done: i.done }; }));
  const ids = new Set(Object.keys(last).filter(id => last[id].done && last[id].dk < ref));
  // Marked as completed with the button in the weekly sprint: archived at once, from that day on.
  weekTasks(wk).forEach(t => { if (t.completedAt && dayKey(new Date(t.completedAt)) <= ref) ids.add(t.id); });
  return ids;
}
const archivedNote = n => n ? `<p class="small muted archived-note">${n} completed ${n === 1 ? 'task is' : 'tasks are'} archived in <a href="#settings">History</a>.</p>` : '';
// History = every done item of every day, plus tasks marked as completed in the
// weekly sprint (on the day they were marked, unless already done that day). Newest day first.
function historyGroups() {
  const byDay = {};
  Object.keys(state.days).forEach(dk => {
    const wk = weekOfDay(dk);
    const items = dayItems(dk).filter(i => i.done).map(i => ({ ...i, task: findTask(wk, i.taskId) }));
    if (items.length) byDay[dk] = items;
  });
  Object.values(state.weeks).forEach(w => ((w && w.tasks) || []).forEach(t => {
    if (!t.completedAt) return;
    const dk = dayKey(new Date(t.completedAt));
    const list = byDay[dk] || (byDay[dk] = []);
    if (!list.some(i => i.taskId === t.id)) list.push({ taskId: t.id, period: null, done: true, doneAt: t.completedAt, task: t });
  }));
  return Object.keys(byDay).sort().reverse().map(dk => ({ dk, items: byDay[dk] }));
}
function ensureDay(dk) { if (!state.days[dk]) state.days[dk] = { items: [] }; return state.days[dk]; }
function ensureWeek(wk) { if (!state.weeks[wk]) state.weeks[wk] = { tasks: [] }; return state.weeks[wk]; }

function commit(fn, undoMsg) {
  if (undoMsg) ui.undo = JSON.stringify(state);
  fn();
  Store.save(state);
  render();
  if (undoMsg) toast(undoMsg, true);
}

/* ---------- small pieces ---------- */
// wk = the week the task belongs to (needed to save a subtopic check).
// readOnly = show the checks without buttons (used in History).
function taskDetail(t, wk, readOnly) {
  const list = t.subtopics || [];
  const doneCount = list.filter(s => s.done).length;
  const box = (s, i) => readOnly
    ? `<span class="check sm ro" aria-hidden="true">${s.done ? '✓' : ''}</span>`
    : `<button class="check sm" data-act="toggle-sub" data-wk="${esc(wk)}" data-id="${esc(t.id)}" data-i="${i}" aria-pressed="${!!s.done}" aria-label="Done: ${esc(s.text)}">${s.done ? '✓' : ''}</button>`;
  const subs = list.length ? `<p class="subs-count">Subtopics ${doneCount}/${list.length}</p><ul class="subs">${list.map((s, i) => `<li class="${s.done ? 'done' : ''}">
      ${box(s, i)}<span>${esc(s.text)}</span></li>`).join('')}</ul>` : '';
  const desc = t.description ? `<p class="desc">${esc(t.description)}</p>` : '';
  const notes = t.notes ? `<div class="notes">${esc(t.notes)}</div>` : '';
  return subs + desc + notes;
}
function objTag(t) {
  const o = t.objectiveId && objById(t.objectiveId);
  return o ? `<span class="tag" title="${esc(o.title)}">${esc(o.title.length > 26 ? o.title.slice(0, 25) + '…' : o.title)}</span>` : '';
}
function checkItem(it, t, dk, wk, detailed) {
  return `<li class="item ${it.done ? 'done' : ''}">
    <button class="check" data-act="toggle-item" data-day="${dk}" data-id="${esc(it.taskId)}" aria-pressed="${!!it.done}" aria-label="Done: ${esc(t.title)}">${it.done ? '✓' : ''}</button>
    <div class="item-body"><strong>${esc(t.title)}</strong>${detailed ? taskDetail(t, wk) : ''}</div>
    ${detailed ? '' : iconBtn('unpick', 'del', 'Remove from this day', `data-day="${dk}" data-id="${esc(it.taskId)}"`)}
  </li>`;
}
function periodBlocks(dk, wk, items, detailed, highlight) {
  const cur = periodOf(new Date());
  const order = PERIODS.map(p => p.k);
  return PERIODS.map(p => {
    const list = items.filter(i => i.period === p.k);
    const now = highlight && p.k === cur;
    const past = highlight && order.indexOf(p.k) < order.indexOf(cur);
    return `<div class="period ${now ? 'now' : ''} ${past ? 'past' : ''}">
      <div class="period-head"><h3>${p.label}</h3>${now ? '<span class="tag red">Now</span>' : ''}</div>
      ${list.length ? `<ul class="items">${list.map(i => checkItem(i, findTask(wk, i.taskId), dk, wk, detailed)).join('')}</ul>` : '<p class="small muted">Nothing planned.</p>'}
    </div>`;
  }).join('');
}

/* ---------- views ---------- */
function vDashboard() {
  const now = new Date(), dk = dayKey(now), wk = weekKey(now);
  const items = dayItems(dk), allTasks = weekTasks(wk);
  const archived = archivedIds(wk, dk);
  const tasks = allTasks.filter(t => !archived.has(t.id));
  const done = items.filter(i => i.done).length;
  const pct = items.length ? Math.round(done / items.length * 100) : 0;
  const starterBar = state.meta.starterNote ? `<div class="note-bar"><span>Your starter objectives come from the examples in your brief. Edit or delete them in Objectives.</span><button class="link" data-act="hide-starter">Got it</button></div>` : '';
  const today = items.length ? periodBlocks(dk, wk, items, true, true)
    : `<div class="empty"><p>No tasks picked for today yet.</p><a class="btn red" href="#today">Pick today's tasks</a></div>`;
  const week = tasks.length ? `<div class="week-list">${tasks.map(t => {
      const days = daysPlanned(wk, t.id, now);
      return `<details><summary>${esc(t.title)}${days ? `<span class="tag">${days}</span>` : ''}</summary><div class="task-more">${taskDetail(t, wk) || '<p class="small muted">No details.</p>'}</div></details>`;
    }).join('')}</div>${archivedNote(allTasks.length - tasks.length)}`
    : allTasks.length
      ? `<div class="empty"><p>Every task of this week is done. Nice work.</p><a class="btn ghost" href="#settings">See history</a></div>`
      : `<div class="empty"><p>No weekly sprint yet. Sunday is a good day to plan it.</p><a class="btn red" href="#week">Plan this week</a></div>`;
  return `${starterBar}
  <div class="page-head"><div><h1>${esc(fmtDay(now))}</h1><p class="muted">${esc(weekLabel(now))}</p></div>
    ${items.length ? `<div class="progress"><span>${done} of ${items.length} done</span><span class="bar"><i style="width:${pct}%"></i></span></div>` : ''}</div>
  <div class="dash">
    <section class="panel"><div class="panel-head"><h2>Today's sprint</h2><a class="btn ghost" href="#today">Edit today</a></div>${today}</section>
    <div class="side">
      <section class="panel triad" aria-labelledby="triad-h">
        <h2 id="triad-h">The Evolve Triad</h2>
        <svg viewBox="0 0 300 276" role="img" aria-label="Triangle with Discipline, Consistency and Commitment on its sides, and The Evolve Triad in the centre">
          <defs>
            <filter id="tglow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3"/></filter>
            <path id="t-left" d="M21 222 141 14"/>
            <path id="t-right" d="M159 14 279 222"/>
          </defs>
          <path d="M150 22 270 230H30Z" fill="none" stroke="#E10600" stroke-width="5" opacity=".45" filter="url(#tglow)"/>
          <path d="M150 22 270 230H30Z" fill="rgba(225,6,0,.06)" stroke="#E10600" stroke-width="2" stroke-linejoin="round"/>
          <g class="tri-side"><text><textPath href="#t-left" startOffset="50%" text-anchor="middle">DISCIPLINE</textPath></text>
          <text><textPath href="#t-right" startOffset="50%" text-anchor="middle">CONSISTENCY</textPath></text>
          <text x="150" y="262" text-anchor="middle">COMMITMENT</text></g>
          <g class="tri-core" text-anchor="middle"><text x="150" y="126">THE</text><text x="150" y="160">EVOLVE</text><text x="150" y="194">TRIAD</text></g>
        </svg>
        <blockquote>Ignore the mind. Listen to the body. Do what you already decided.</blockquote>
      </section>
      <section class="panel"><div class="panel-head"><h2>This week</h2><a class="btn ghost" href="#week">Open</a></div>${week}</section>
    </div>
  </div>`;
}
function daysPlanned(wk, taskId, base) {
  const m = monday(base);
  const names = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(m, i);
    if (weekKey(d) !== wk) continue;
    if (dayItems(dayKey(d)).some(it => it.taskId === taskId)) names.push(fmt(d, { weekday: 'short' }));
  }
  return names.join(', ');
}

function vObjectives() {
  const node = o => {
    const kids = state.objectives.filter(c => c.parentId === o.id);
    const open = ui.openBacklog.has(o.id);
    const n = (o.backlog || []).length;
    return `<li class="${o.level}">
      <div class="node">
        <button class="node-title" data-act="toggle-backlog" data-id="${esc(o.id)}" aria-expanded="${open}">
          <span class="tag ${o.level === 'big' ? 'red' : ''}">${o.level === 'big' ? 'Big' : 'Main'}</span><span class="t">${esc(o.title)}</span><span class="count" title="Backlog items">${n || ''}</span>
        </button>
        <span class="acts">${o.level === 'big' ? iconBtn('add-obj', 'plus', 'Add a main objective under this', `data-parent="${esc(o.id)}" data-area="${esc(o.areaId)}" data-level="main"`) : ''}${iconBtn('edit-obj', 'edit', 'Edit', `data-id="${esc(o.id)}"`)}${iconBtn('del-obj', 'del', 'Delete', `data-id="${esc(o.id)}"`)}</span>
      </div>
      ${open ? objPanel(o) : ''}
      ${kids.length ? `<ul>${kids.map(node).join('')}</ul>` : ''}
    </li>`;
  };
  const areas = state.areas.map(a => {
    const roots = state.objectives.filter(o => o.areaId === a.id && !o.parentId)
      .sort((x, y) => (x.level === 'big' ? 0 : 1) - (y.level === 'big' ? 0 : 1));
    return `<section class="area">
      <div class="area-head"><h2>${esc(a.name)}</h2>${iconBtn('edit-area', 'edit', 'Rename area', `data-id="${esc(a.id)}"`)}${iconBtn('del-area', 'del', 'Delete area', `data-id="${esc(a.id)}"`)}</div>
      ${roots.length ? `<ul class="tree">${roots.map(node).join('')}</ul>` : '<p class="small muted">No objectives here yet.</p>'}
      <div class="area-add"><button class="btn" data-act="add-obj" data-area="${esc(a.id)}" data-level="big">+ Big</button><button class="btn" data-act="add-obj" data-area="${esc(a.id)}" data-level="main">+ Main</button></div>
    </section>`;
  }).join('');
  return `<div class="page-head"><div><h1>Objectives</h1><p class="muted">Area of life → Big objectives (long term) → Main objectives (yearly). Click an objective to open its backlog.</p></div>
    <button class="btn red" data-act="add-area">+ Area</button></div>
    ${state.areas.length ? `<div class="areas">${areas}</div>` : `<div class="empty"><p>Start with an area of your life, like Technology or Mind &amp; exercise.</p><button class="btn red" data-act="add-area">+ Area</button></div>`}`;
}
function objPanel(o) {
  const items = o.backlog || [];
  return `<div class="backlog">
    <p class="small muted">Description</p>
    ${o.description ? `<p class="obj-desc">${esc(o.description)}</p>` : `<p class="small muted">No description yet. <button class="link" data-act="edit-obj" data-id="${esc(o.id)}">Add one</button></p>`}
    <p class="small muted" style="margin-top:12px">Backlog</p>
    ${items.length ? `<ul>${items.map((b, i) => `<li><span>${esc(b)}</span>${iconBtn('del-backlog', 'del', 'Remove item', `data-id="${esc(o.id)}" data-i="${i}"`)}</li>`).join('')}</ul>` : '<p class="small muted">Empty for now. Fill it over time.</p>'}
    <form class="inline" data-form="backlog" data-id="${esc(o.id)}"><input id="bl-${esc(o.id)}" name="text" maxlength="240" placeholder="Add a backlog item" autocomplete="off"><button class="btn">Add</button></form>
  </div>`;
}

function vWeek() {
  const d = ui.weekDate, wk = weekKey(d), allTasks = weekTasks(wk);
  const isNow = wk === weekKey(new Date());
  const archived = archivedIds(wk, dayKey(new Date()));
  const tasks = allTasks.filter(t => !archived.has(t.id)), doneTasks = allTasks.filter(t => archived.has(t.id));
  const card = t => {
    const days = daysPlanned(wk, t.id, d);
    const isDone = archived.has(t.id);
    // Active card: "Complete" button. Completed card: "Reopen" only if it was completed with
    // that button (a task checked in the daily sprint is reopened by unchecking it there).
    const action = !isDone
      ? `<button class="btn ghost sm" data-act="complete-task" data-id="${esc(t.id)}">${IC.done}Complete</button>`
      : t.completedAt ? `<button class="btn ghost sm" data-act="reopen-task" data-id="${esc(t.id)}">${IC.reopen}Reopen</button>` : '';
    const when = isDone && t.completedAt ? `Completed ${esc(fmt(new Date(t.completedAt), { weekday: 'short', month: 'short', day: 'numeric' }))}`
      : isDone ? 'Done in the daily sprint' : days ? 'Planned for ' + esc(days) : 'Not planned on any day yet';
    return `<article class="panel card ${isDone ? 'is-done' : ''}">
        <div class="card-head"><h3>${esc(t.title)}</h3>${iconBtn('edit-task', 'edit', 'Edit task', `data-id="${esc(t.id)}"`)}${iconBtn('del-task', 'del', 'Delete task', `data-id="${esc(t.id)}"`)}</div>
        ${objTag(t) ? `<div>${objTag(t)}</div>` : ''}${taskDetail(t, wk)}
        <div class="card-foot"><span>${when}</span>${action}</div>
      </article>`;
  };
  const doneList = doneTasks.length ? `<details class="done-list"><summary>Completed (${doneTasks.length})</summary><div class="cards">${doneTasks.map(card).join('')}</div></details>` : '';
  return `<div class="page-head"><div><h1>Weekly sprint</h1><p class="muted">Best planned on Sunday. Keep it short: a title, a few subtopics, a brief description.</p></div>
    <button class="btn red" data-act="add-task">+ Add task</button></div>
  <div class="week-nav" style="margin-bottom:18px">${iconBtn('week-prev', 'prev', 'Previous week')}<strong>${esc(weekLabel(d))}</strong>${iconBtn('week-next', 'next', 'Next week')}${isNow ? '' : '<button class="btn ghost" data-act="week-now">This week</button>'}</div>
  ${tasks.length ? `<div class="cards">${tasks.map(card).join('')}</div>`
    : doneTasks.length ? `<div class="empty"><p>Every task of this week is done.</p><button class="btn red" data-act="add-task">+ Add task</button></div>`
    : `<div class="empty"><p>No tasks for this week yet.</p><button class="btn red" data-act="add-task">+ Add the first task</button></div>`}
  ${doneList}`;
}

function vToday() {
  const d = ui.dayDate, dk = dayKey(d), wk = weekKey(d), allTasks = weekTasks(wk), items = dayItems(dk);
  const isToday = dk === dayKey(new Date());
  // Hide tasks that were already finished before the day on screen.
  const archived = archivedIds(wk, dk);
  const tasks = allTasks.filter(t => !archived.has(t.id));
  const pick = tasks.length ? `<ul class="pick">${tasks.map(t => {
      const it = items.find(i => i.taskId === t.id);
      return `<li><span class="t">${esc(t.title)}</span><span class="seg">${PERIODS.map(p =>
        `<button data-act="pick" data-id="${esc(t.id)}" data-period="${p.k}" aria-pressed="${!!(it && it.period === p.k)}">${p.short}</button>`).join('')}</span></li>`;
    }).join('')}</ul>${archivedNote(allTasks.length - tasks.length)}`
    : allTasks.length ? `<div class="empty"><p>Every task of this week is already done.</p><button class="btn red" data-act="add-day-task">+ Add a task for this day</button></div>${archivedNote(allTasks.length)}`
    : `<div class="empty"><p>This week's sprint is empty.</p><div class="row" style="justify-content:center"><a class="btn" href="#week">Plan the week</a><button class="btn red" data-act="add-day-task">+ Add a task for this day</button></div></div>`;
  return `<div class="page-head"><div><h1>Daily sprint</h1><p class="muted">Tap a time of day next to a task. Tap it again to remove it. A new task here also joins this week's sprint.</p></div>
    <button class="btn red" data-act="add-day-task">+ Add task</button></div>
  <div class="week-nav" style="margin-bottom:18px">${iconBtn('day-prev', 'prev', 'Previous day')}<strong>${esc(fmtDay(d))}</strong>${iconBtn('day-next', 'next', 'Next day')}${isToday ? '' : '<button class="btn ghost" data-act="day-now">Today</button>'}</div>
  <div class="day">
    <section class="panel"><div class="panel-head"><h2>This week's tasks</h2></div>${pick}</section>
    <section class="panel plan"><div class="panel-head"><h2>Plan for ${esc(fmt(d, { weekday: 'long' }))}</h2></div>
      ${items.length ? periodBlocks(dk, wk, items, false, isToday) : '<p class="muted">Nothing picked yet. Choose from the list, or add a new task.</p>'}</section>
  </div>`;
}

function vIdeas() {
  const rank = { high: 0, medium: 1, low: 2 };
  const open = state.improvements.filter(i => !i.done).sort((a, b) => rank[a.priority] - rank[b.priority] || b.created.localeCompare(a.created));
  const closed = state.improvements.filter(i => i.done).sort((a, b) => b.created.localeCompare(a.created));
  const card = i => `<article class="idea ${i.done ? 'closed' : ''}">
    <div class="idea-head"><span class="tag ${esc(i.priority)}">${esc(PRIO[i.priority] || i.priority)}</span><h3>${esc(i.title)}</h3>
      ${iconBtn('edit-idea', 'edit', 'Edit', `data-id="${esc(i.id)}"`)}${iconBtn('del-idea', 'del', 'Delete', `data-id="${esc(i.id)}"`)}</div>
    <p>${esc(i.problem)}</p>${i.proposal ? `<p class="muted"><strong>Proposal:</strong> ${esc(i.proposal)}</p>` : ''}
    <div class="row" style="justify-content:space-between;margin-top:8px"><span class="when">Added ${esc(fmt(new Date(i.created), { month: 'short', day: 'numeric', year: 'numeric' }))}</span>
      <button class="btn ghost" data-act="toggle-idea" data-id="${esc(i.id)}">${i.done ? 'Reopen' : 'Mark as done'}</button></div>
  </article>`;
  return `<div class="page-head"><div><h1>Improvements</h1><p class="muted">Had an idea for the system? Write it here before you lose it.</p></div></div>
  <div class="ideas">
    <form class="panel" data-form="idea" novalidate>
      <h2 style="margin-bottom:14px">New idea</h2>
      <div class="field"><label for="idea-title">Title <span class="req">*</span></label><input id="idea-title" name="title" maxlength="120" autocomplete="off"></div>
      <div class="field"><label for="idea-problem">Problem or improvement idea <span class="req">*</span></label><textarea id="idea-problem" name="problem" rows="3"></textarea></div>
      <div class="field"><span style="font-weight:600;font-size:15px">Priority</span><div class="seg" role="radiogroup" aria-label="Priority">
        ${Object.entries(PRIO).map(([k, v]) => `<label><input type="radio" name="priority" id="idea-p-${k}" value="${k}" ${k === 'medium' ? 'checked' : ''}><span>${v}</span></label>`).join('')}</div></div>
      <div class="field"><label for="idea-proposal">Proposed solution <span class="muted small">optional</span></label><textarea id="idea-proposal" name="proposal" rows="2"></textarea></div>
      <p class="err small" id="idea-err" hidden></p>
      <button class="btn red">Save idea</button>
    </form>
    <section class="panel"><div class="panel-head"><h2>Open ideas</h2><span class="muted small">${open.length}</span></div>
      ${open.length ? open.map(card).join('') : '<p class="muted">No open ideas. Nice.</p>'}
      ${closed.length ? `<details class="done-list"><summary>Done (${closed.length})</summary>${closed.map(card).join('')}</details>` : ''}
    </section>
  </div>`;
}

const HISTORY_DAYS = 14; // days shown before "Show all"
function vSettings() {
  const groups = historyGroups();
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const shown = ui.historyAll ? groups : groups.slice(0, HISTORY_DAYS);
  const today = dayKey(new Date());
  const period = k => k ? (PERIODS.find(p => p.k === k) || {}).label || '' : 'Weekly sprint'; // no period = completed with the weekly button
  const time = iso => iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
  const day = g => {
    const [y, m, dd] = g.dk.split('-').map(Number), date = new Date(y, m - 1, dd);
    return `<section class="log-day">
      <h3>${g.dk === today ? 'Today' : esc(fmtDay(date))} <span class="muted small">${g.items.length} done</span></h3>
      <div class="week-list">${g.items.map(i => `<details><summary>${esc(i.task.title)}<span class="log-meta">${objTag(i.task)}<span class="tag">${esc(period(i.period))}${i.doneAt ? ' · ' + esc(time(i.doneAt)) : ''}</span></span></summary>
        <div class="task-more">${taskDetail(i.task, weekOfDay(g.dk), true) || '<p class="small muted">No details.</p>'}</div></details>`).join('')}</div>
    </section>`;
  };
  const history = groups.length
    ? `${shown.map(day).join('')}${groups.length > shown.length ? `<button class="btn ghost" data-act="history-all">Show all ${groups.length} days</button>` : ''}`
    : '<div class="empty"><p>Nothing here yet. When you check a task as done in your daily sprint, it shows up here.</p></div>';
  const where = ui.storeLabel === 'Saved on this PC'
    ? 'Your data is the file <strong>data/ultron.json</strong> in the Ultron folder. The first version of each day is copied to <strong>data/backups</strong>.'
    : esc(ui.storeLabel || 'Unknown') + '.';
  return `<div class="page-head"><div><h1>Settings</h1><p class="muted">Things you need now and then, kept away from your daily screens.</p></div></div>
  <div class="settings">
    <section class="panel" aria-labelledby="hist-h">
      <div class="panel-head"><h2 id="hist-h">History</h2><span class="muted small">${total} completed ${total === 1 ? 'task' : 'tasks'}</span></div>
      <p class="small muted" style="margin-bottom:6px">Every task you finished. Checked in the daily sprint: it leaves the dashboard and the sprints the day after.
        Marked with <strong>Complete</strong> in the weekly sprint: it leaves at once.
        Finished one by mistake? Uncheck it in the <a href="#today">Daily sprint</a>, or use <strong>Reopen</strong> in the <a href="#week">Weekly sprint</a>.</p>
      ${history}
    </section>
    <section class="panel"><h2 style="margin-bottom:10px">Your data</h2><p class="small">${where}</p></section>
  </div>`;
}

/* ---------- render ---------- */
function render(viewChanged) {
  const v = $('#view');
  const keep = {};
  if (!viewChanged) v.querySelectorAll('input[id]:not([type=radio]),textarea[id]').forEach(el => { if (el.value) keep[el.id] = el.value; });
  const focusId = !viewChanged && document.activeElement && document.activeElement.id;
  v.innerHTML = { dashboard: vDashboard, objectives: vObjectives, week: vWeek, today: vToday, ideas: vIdeas, settings: vSettings }[ui.view]();
  Object.entries(keep).forEach(([id, val]) => { const el = document.getElementById(id); if (el) el.value = val; });
  if (focusId) { const el = document.getElementById(focusId); if (el) el.focus(); }
  document.querySelectorAll('.nav a, a.gear').forEach(a => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + ui.view));
  document.querySelectorAll('.nav a[aria-current], a.gear[aria-current]').forEach(a => a.setAttribute('aria-current', 'page'));
  if (ui.focusIdea && ui.view === 'ideas') { ui.focusIdea = false; const t = $('#idea-title'); if (t) t.focus(); }
}
function route() {
  const h = location.hash.slice(1);
  ui.view = VIEWS.includes(h) ? h : 'dashboard';
  if (state) { render(true); window.scrollTo(0, 0); }
}

/* ---------- modal form & toast ---------- */
let modalSave = null;
function field(f, v) {
  const id = 'f-' + f.key;
  const lab = `<label for="${id}">${esc(f.label)}${f.required ? ' <span class="req">*</span>' : ''}${f.hint ? ` <span class="muted small">${esc(f.hint)}</span>` : ''}</label>`;
  if (f.type === 'textarea') return `<div class="field">${lab}<textarea id="${id}" name="${f.key}" rows="${f.rows || 3}">${esc(v)}</textarea></div>`;
  if (f.type === 'select') return `<div class="field">${lab}<select id="${id}" name="${f.key}">${f.options.map(([val, txt]) => `<option value="${esc(val)}" ${val === (v || '') ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select></div>`;
  return `<div class="field">${lab}<input id="${id}" name="${f.key}" value="${esc(v)}" maxlength="${f.max || 200}" autocomplete="off"></div>`;
}
function openForm({ title, fields, values = {}, submit = 'Save', onSave }) {
  const m = $('#modal');
  m.innerHTML = `<form class="sheet" id="mform" data-form="modal" novalidate role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <h2>${esc(title)}</h2>${fields.map(f => field(f, values[f.key] ?? '')).join('')}
    <p class="err small" id="merr" hidden></p>
    <div class="row end"><button type="button" class="btn" data-act="close-modal">Cancel</button><button class="btn red">${esc(submit)}</button></div></form>`;
  m.hidden = false;
  modalSave = { fields, onSave };
  const first = m.querySelector('input,textarea,select');
  if (first) first.focus();
}
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; modalSave = null; }

let toastTimer = null;
function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button class="link" data-act="undo">Undo</button>' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 7000);
}

/* ---------- forms for each thing ---------- */
function objectiveForm(o, preset) {
  const level = o ? o.level : preset.level;
  const areaOpts = state.areas.map(a => [a.id, a.name]);
  const bigs = state.objectives.filter(b => b.level === 'big');
  const fields = [{ key: 'title', label: level === 'big' ? 'Big objective' : 'Main objective', hint: 'keep it short', required: true, max: 160 },
    { key: 'description', label: 'Description', hint: 'optional, shown when you click the objective', type: 'textarea', rows: 3 },
    { key: 'areaId', label: 'Area of life', type: 'select', options: areaOpts }];
  if (level === 'main') fields.push({ key: 'parentId', label: 'Under a big objective', hint: 'optional', type: 'select',
    options: [['', 'None (directly under the area)'], ...bigs.map(b => [b.id, `${(state.areas.find(a => a.id === b.areaId) || {}).name || '?'}: ${b.title}`])] });
  openForm({
    title: o ? 'Edit objective' : (level === 'big' ? 'New big objective' : 'New main objective'),
    fields,
    values: o ? { title: o.title, description: o.description || '', areaId: o.areaId, parentId: o.parentId || '' } : { areaId: preset.area, parentId: preset.parent || '' },
    onSave: v => commit(() => {
      const parent = v.parentId ? objById(v.parentId) : null;
      const data = { title: v.title, description: (v.description || '').trim(), areaId: parent ? parent.areaId : v.areaId, parentId: parent ? parent.id : null };
      if (o) {
        Object.assign(objById(o.id), data);
        state.objectives.filter(c => c.parentId === o.id).forEach(c => { c.areaId = data.areaId; });
      } else state.objectives.push({ id: uid(), level, backlog: [], ...data });
    })
  });
}
// Same form for both sprints. With a `day`, the new task goes into that day's
// week AND straight onto that day, at the chosen time of day.
function taskForm(t, day) {
  const wk = weekKey(day || ui.weekDate);
  const objs = state.objectives.map(o => [o.id, `${o.level === 'big' ? 'Big' : 'Main'}: ${o.title}`]);
  const fields = [
    { key: 'title', label: 'Task title', required: true, max: 140 },
    { key: 'subtopics', label: 'Subtopics', hint: 'one per line', type: 'textarea', rows: 3 },
    { key: 'description', label: 'Brief description', type: 'textarea', rows: 2 },
    { key: 'notes', label: 'Important notes', hint: 'optional', type: 'textarea', rows: 2 },
    { key: 'objectiveId', label: 'Objective', hint: 'optional', type: 'select', options: [['', 'None'], ...objs] }
  ];
  const isToday = day && dayKey(day) === dayKey(new Date());
  if (day) fields.push({ key: 'period', label: 'Time of day', type: 'select', options: PERIODS.map(p => [p.k, p.label]) });
  openForm({
    title: t ? 'Edit task' : day ? `New task for ${fmt(day, { weekday: 'long', month: 'short', day: 'numeric' })}` : `New task for ${weekLabel(ui.weekDate).split(':')[0]}`,
    fields,
    values: t ? { ...t, subtopics: (t.subtopics || []).map(s => s.text).join('\n') } : day ? { period: isToday ? periodOf(new Date()) : 'morning' } : {},
    submit: t ? 'Save' : 'Add task',
    onSave: v => commit(() => {
      // Keep the check on subtopics whose text did not change.
      const wasDone = new Set(((t && t.subtopics) || []).filter(s => s.done).map(s => s.text));
      const subtopics = lines(v.subtopics).map(text => ({ text, done: wasDone.has(text) }));
      const data = { title: v.title, subtopics, description: v.description.trim(), notes: v.notes.trim(), objectiveId: v.objectiveId || null };
      if (t) { Object.assign(findTask(wk, t.id), data); return; }
      const id = uid();
      ensureWeek(wk).tasks.push({ id, ...data });
      if (day) ensureDay(dayKey(day)).items.push({ taskId: id, period: v.period || 'morning', done: false });
    })
  });
}

/* ---------- actions ---------- */
const actions = {
  'hide-starter': () => commit(() => { state.meta.starterNote = false; }),
  'quick-idea': () => { ui.focusIdea = true; if (ui.view === 'ideas') render(); },
  'close-modal': closeModal,
  undo: () => { if (!ui.undo) return; state = JSON.parse(ui.undo); ui.undo = null; Store.save(state); render(); $('#toast').hidden = true; },
  // objectives
  'add-area': () => openForm({ title: 'New area of life', fields: [{ key: 'name', label: 'Area name', required: true, max: 60 }],
    onSave: v => commit(() => state.areas.push({ id: uid(), name: v.name })) }),
  'edit-area': b => { const a = state.areas.find(x => x.id === b.dataset.id);
    openForm({ title: 'Rename area', fields: [{ key: 'name', label: 'Area name', required: true, max: 60 }], values: { name: a.name },
      onSave: v => commit(() => { a.name = v.name; }) }); },
  'del-area': b => { const a = state.areas.find(x => x.id === b.dataset.id);
    commit(() => { state.areas = state.areas.filter(x => x !== a); state.objectives = state.objectives.filter(o => o.areaId !== a.id); }, `Deleted area "${a.name}" and its objectives.`); },
  'add-obj': b => objectiveForm(null, { level: b.dataset.level, area: b.dataset.area, parent: b.dataset.parent }),
  'edit-obj': b => objectiveForm(objById(b.dataset.id)),
  'del-obj': b => { const o = objById(b.dataset.id);
    commit(() => { state.objectives = state.objectives.filter(x => x.id !== o.id && x.parentId !== o.id); }, `Deleted "${o.title}".`); },
  'toggle-backlog': b => { const id = b.dataset.id; ui.openBacklog.has(id) ? ui.openBacklog.delete(id) : ui.openBacklog.add(id); render(); },
  'del-backlog': b => commit(() => { objById(b.dataset.id).backlog.splice(+b.dataset.i, 1); }),
  // weekly sprint
  'add-task': () => taskForm(null),
  'edit-task': b => taskForm(findTask(weekKey(ui.weekDate), b.dataset.id)),
  'del-task': b => { const wk = weekKey(ui.weekDate), t = findTask(wk, b.dataset.id);
    commit(() => { ensureWeek(wk).tasks = weekTasks(wk).filter(x => x.id !== t.id);
      Object.values(state.days).forEach(d => { d.items = d.items.filter(i => i.taskId !== t.id); }); }, `Deleted "${t.title}".`); },
  // "Complete" on a weekly card: archive the task right away (it moves to Completed and to History).
  'complete-task': b => { const t = findTask(weekKey(ui.weekDate), b.dataset.id);
    commit(() => { t.completedAt = new Date().toISOString(); (t.subtopics || []).forEach(s => { s.done = true; }); }, `Moved "${t.title}" to Completed.`); },
  'reopen-task': b => { const t = findTask(weekKey(ui.weekDate), b.dataset.id);
    commit(() => { delete t.completedAt; }, `Reopened "${t.title}".`); },
  'week-prev': () => { ui.weekDate = addDays(ui.weekDate, -7); render(); },
  'week-next': () => { ui.weekDate = addDays(ui.weekDate, 7); render(); },
  'week-now': () => { ui.weekDate = new Date(); render(); },
  // daily sprint
  'add-day-task': () => taskForm(null, ui.dayDate),
  pick: b => commit(() => {
    const day = ensureDay(dayKey(ui.dayDate));
    const it = day.items.find(i => i.taskId === b.dataset.id);
    if (it && it.period === b.dataset.period) day.items = day.items.filter(i => i !== it);
    else if (it) it.period = b.dataset.period;
    else day.items.push({ taskId: b.dataset.id, period: b.dataset.period, done: false });
  }),
  unpick: b => commit(() => { const day = ensureDay(b.dataset.day); day.items = day.items.filter(i => i.taskId !== b.dataset.id); }),
  'toggle-sub': b => commit(() => { const t = findTask(b.dataset.wk, b.dataset.id), s = t && t.subtopics[+b.dataset.i]; if (s) s.done = !s.done; }),
  // Checking the whole task also checks all its subtopics. Unchecking it leaves them as they are.
  'toggle-item': b => commit(() => {
    const it = ensureDay(b.dataset.day).items.find(i => i.taskId === b.dataset.id);
    if (!it) return;
    it.done = !it.done;
    if (it.done) it.doneAt = new Date().toISOString(); else delete it.doneAt; // the time shown in History
    const t = findTask(weekOfDay(b.dataset.day), it.taskId);
    if (it.done && t) (t.subtopics || []).forEach(s => { s.done = true; });
  }),
  'day-prev': () => { ui.dayDate = addDays(ui.dayDate, -1); ui.weekDate = ui.dayDate; render(); },
  'day-next': () => { ui.dayDate = addDays(ui.dayDate, 1); ui.weekDate = ui.dayDate; render(); },
  'day-now': () => { ui.dayDate = new Date(); render(); },
  // settings
  'history-all': () => { ui.historyAll = true; render(); },
  // improvements
  'toggle-idea': b => commit(() => { const i = state.improvements.find(x => x.id === b.dataset.id); i.done = !i.done; }),
  'edit-idea': b => { const i = state.improvements.find(x => x.id === b.dataset.id);
    openForm({ title: 'Edit idea', values: i, fields: [
      { key: 'title', label: 'Title', required: true, max: 120 },
      { key: 'problem', label: 'Problem or improvement idea', required: true, type: 'textarea' },
      { key: 'priority', label: 'Priority', type: 'select', options: Object.entries(PRIO) },
      { key: 'proposal', label: 'Proposed solution', hint: 'optional', type: 'textarea', rows: 2 }],
      onSave: v => commit(() => Object.assign(i, { title: v.title, problem: v.problem.trim(), priority: v.priority, proposal: v.proposal.trim() })) }); },
  'del-idea': b => { const i = state.improvements.find(x => x.id === b.dataset.id);
    commit(() => { state.improvements = state.improvements.filter(x => x !== i); }, `Deleted "${i.title}".`); }
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || !state) return;
  if (b.dataset.act === 'quick-idea') { actions['quick-idea'](); return; }
  e.preventDefault();
  actions[b.dataset.act] && actions[b.dataset.act](b);
});
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

document.addEventListener('submit', e => {
  const f = e.target;
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f).entries());
  Object.keys(v).forEach(k => { if (typeof v[k] === 'string' && !/subtopics|description|notes|problem|proposal/.test(k)) v[k] = v[k].trim(); });
  if (f.dataset.form === 'modal' && modalSave) {
    const missing = modalSave.fields.filter(x => x.required && !String(v[x.key] || '').trim());
    if (missing.length) { const er = $('#merr'); er.textContent = `Please fill in: ${missing.map(x => x.label).join(', ')}.`; er.hidden = false; return; }
    const { onSave } = modalSave;
    closeModal();
    onSave(v);
  } else if (f.dataset.form === 'backlog') {
    const text = (v.text || '').trim();
    if (!text) return;
    f.querySelector('input').value = '';
    commit(() => { objById(f.dataset.id).backlog.push(text); });
    const inp = document.getElementById('bl-' + f.dataset.id); if (inp) { inp.value = ''; inp.focus(); }
  } else if (f.dataset.form === 'idea') {
    if (!v.title || !(v.problem || '').trim()) { const er = $('#idea-err'); er.textContent = 'Please fill in the title and the problem or idea.'; er.hidden = false; return; }
    f.reset();
    commit(() => { state.improvements.push({ id: uid(), title: v.title, problem: v.problem.trim(), priority: v.priority || 'medium', proposal: (v.proposal || '').trim(), done: false, created: new Date().toISOString() }); });
    toast(`Saved "${v.title}".`);
  }
});

/* ---------- save status & boot ---------- */
function setStatus(kind, info) {
  const s = $('#save');
  s.classList.toggle('err', kind === 'error');
  s.textContent = kind === 'saving' ? 'Saving…' : kind === 'saved' ? info : kind === 'error' ? 'Not saved: is the server running?' : '';
  if (kind === 'error') toast('Could not save your last change. Check that the Ultron server is running.');
}

// Another window may have changed Ultron: show its latest version.
function onRemote(data, conflict) {
  state = normalize(data);
  closeModal();
  render();
  if (conflict) toast('Ultron was changed in another window. This is the latest version: please redo your last change.');
}
const refreshIfIdle = () => { if (state && document.visibilityState === 'visible' && $('#modal').hidden) Store.refresh(); };
window.addEventListener('focus', refreshIfIdle);
document.addEventListener('visibilitychange', refreshIfIdle);

window.addEventListener('hashchange', route);
setInterval(() => {
  const k = dayKey(new Date());
  if (k !== ui.today) { if (dayKey(ui.dayDate) === ui.today) ui.dayDate = new Date(); ui.today = k; }
  if (state && ui.view === 'dashboard' && $('#modal').hidden) render();
  Store.retry();
}, 60000);

(async () => {
  try {
    const { data, label } = await Store.init({ onStatus: setStatus, onRemote });
    if (data) { state = normalize(data); if (ui.migrated) Store.save(state); }
    else { state = starter(); Store.save(state); }
    $('#save').textContent = label;
    ui.storeLabel = label;
    if (label.includes('browser only')) toast('Careful: changes are saved in this browser only.');
    route();
  } catch (err) {
    $('#save').textContent = 'Not saving';
    $('#save').classList.add('err');
    $('#view').innerHTML = err.code === 'not-served'
      ? `<div class="empty"><h2>This copy of Ultron can't save</h2><p>${esc(err.message)} Anything you change here would be lost.</p><p>Double-click <strong>start-ultron.bat</strong> in the project folder, then use the page that opens at <strong>http://127.0.0.1:8765</strong>.</p></div>`
      : `<div class="empty"><h2>Could not load your data</h2><p>${esc(err.message)}</p><p>Start Ultron with <strong>start-ultron.bat</strong> and open <strong>http://127.0.0.1:8765</strong>.</p></div>`;
  }
})();
}
