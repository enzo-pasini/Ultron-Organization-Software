/* Ultron app logic: state, views and actions.
   Data shape (saved as one JSON object):
   { version, meta, areas[], objectives[], weeks{ "2026-W49": {tasks[]} }, days{ "2026-12-02": {items[]} }, improvements[], brainstorms[] }
   A brainstorm idea is { id, title, content, color, pinned, archived, created }.
   A day item is { taskId, periods: ['morning', 'night'], done, doneAt? }: one task can be planned for several
   times of day (it is done once, and then it is done in all of them). A task may have completedAt (the weekly "Complete" button). The done items of all days ARE the history log:
   nothing is copied, Settings → History just reads them.
   Scheduling (the clock button):
   - task.repeat = { days: [0-6], periods }: the task is added by itself to the daily sprint on those days
     (days[dk].skip lists tasks you removed from a day) and is copied into each new week (same task.series).
   - subtopic.repeat = { days }: only that topic repeats. When the task repeats, ALL its topics repeat.
   - A repeating topic is done for one day only: subtopic.doneOn = "YYYY-MM-DD".
   - A one-time topic that is checked gets doneAt and held = true: it stays in the list, crossed out,
     until you press "Move checked to completed". Then held is removed and it lives in "Topics completed" (the + button).
     Unchecked there, it comes back with reopened = true (highlighted) until it is checked again.
   Nested topics: subtopic.level = 0 (missing), 1, 2… Typed like Markdown: "# Topic", "## Sub-topic", "### deeper".
   The list stays flat: the topics right after a topic with a higher level are its children. */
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
// Times of day of a task, always in day order (morning, afternoon, night). Empty list → [fallback] when given.
const cleanPeriods = (list, fallback) => {
  const ps = PERIODS.map(p => p.k).filter(k => (list || []).includes(k));
  return ps.length || !fallback ? ps : [fallback];
};
const periodsLabel = ps => ps.map(k => (PERIODS.find(p => p.k === k) || {}).label).filter(Boolean).join(' / ');
// Chips to pick one or more times of day (checkboxes named `name`).
const periodPicker = (name, sel) => `<div class="field"><span class="field-label">Time of day <span class="muted small">one or more</span></span>
  <div class="seg" role="group" aria-label="Time of day">${PERIODS.map(p =>
    `<label><input type="checkbox" name="${name}" value="${p.k}" ${sel.includes(p.k) ? 'checked' : ''}><span>${p.label}</span></label>`).join('')}</div></div>`;
const NO_PERIOD = 'Pick at least one time of day.';

/* ---------- schedules ---------- */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]; // Monday first (numbers are JS getDay: 0 = Sunday)
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dateOf = dk => { const [y, m, d] = dk.split('-').map(Number); return new Date(y, m - 1, d); };
const onDay = (days, dk) => days.includes(dateOf(dk).getDay());
const repeatLabel = days => days.length === 7 ? 'Every day' : WEEKDAYS.filter(n => days.includes(n)).map(n => DAY_NAMES[n]).join(', ');
// The days a topic repeats on: the task's days when the whole task repeats, else its own (null = one-time topic).
const subDays = (t, s) => (t.repeat && t.repeat.days) || (s.repeat && s.repeat.days) || null;
const subDone = (t, s, dk) => subDays(t, s) ? s.doneOn === dk : !!s.done;

/* ---------- nested topics ---------- */
const MAX_LEVEL = 5; // "######" is the deepest, like Markdown headings
const lvl = s => s.level || 0;
// Each line of the Subtopics box becomes { text, level }. "# A" = level 0, "## B" = level 1…
// A line without "#" is a normal topic (level 0). A level can only go one step deeper than the line above.
function parseTopics(text) {
  let prev = -1;
  return lines(text).map(line => {
    const m = line.match(/^(#{1,6})\s+(.+)$/);
    const level = Math.min(m ? m[1].length - 1 : 0, prev + 1, MAX_LEVEL);
    prev = level;
    return { text: m ? m[2].trim() : line, level };
  });
}
// The opposite, to fill the Edit box. A task without nested topics keeps plain lines.
function topicsText(list) {
  const nested = list.some(s => lvl(s));
  return list.map(s => nested ? '#'.repeat(lvl(s) + 1) + ' ' + s.text : s.text).join('\n');
}
// All topics under topic i (children, grandchildren…), and only its direct children.
function descendants(list, i) {
  const out = [];
  for (let j = i + 1; j < list.length && lvl(list[j]) > lvl(list[i]); j++) out.push(j);
  return out;
}
const childrenOf = (list, i) => descendants(list, i).filter(j => lvl(list[j]) === lvl(list[i]) + 1);
function cleanDays(r) {
  const days = r && Array.isArray(r.days) ? [...new Set(r.days.map(Number).filter(n => n >= 0 && n <= 6))].sort() : [];
  return days.length ? days : null;
}
const VIEWS = ['dashboard', 'objectives', 'week', 'today', 'ideas', 'brainstorm', 'chat', 'settings'];
// Brainstorm card colors: [key, name, color]. The first one is the default.
const BCOLORS = [['gray', 'Gray', '#8A9099'], ['red', 'Red', '#E10600'], ['yellow', 'Yellow', '#F5B700'], ['green', 'Green', '#2FBF71'], ['blue', 'Blue', '#3B82F6'], ['purple', 'Purple', '#A855F7']];
const bcolor = k => (BCOLORS.find(c => c[0] === k) || BCOLORS[0]);

const IC = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
  done: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>',
  reopen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4"/></svg>',
  minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 12h14"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6l-1 6 4 4v2H6v-2l4-4zM12 15v6"/></svg>',
  archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  unlock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M5 11h14v9H5zM8 11V8a4 4 0 0 1 7.5-2"/></svg>',
  repeat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4"/></svg>'
};
const iconBtn = (act, icon, label, data = '') => `<button class="icon" data-act="${act}" ${data} aria-label="${esc(label)}" title="${esc(label)}">${IC[icon]}</button>`;

/* ---------- state ---------- */
let state = null;
const ui = { view: 'dashboard', openBacklog: new Set(), openDone: new Set(), openStop: new Set(), weekDate: new Date(), dayDate: new Date(), undo: null, focusIdea: false, today: dayKey(new Date()), historyAll: false, storeLabel: '', brainSearch: '', brainColor: 'gray',
  chat: [], chatBusy: false, chatInfo: null, chatPreview: null };

function emptyState() {
  return { version: 1, meta: { starterNote: true }, areas: [], objectives: [], weeks: {}, days: {}, improvements: [], brainstorms: [] };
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
    const days = cleanDays(t.repeat);
    // Old data had one `period`; now it is a list of `periods`.
    if (days) t.repeat = { days, periods: cleanPeriods(t.repeat.periods || [t.repeat.period], 'morning') }; else delete t.repeat;
    if (!Array.isArray(t.subtopics)) { t.subtopics = []; return; }
    t.subtopics = t.subtopics.map(sub => {
      if (typeof sub === 'string') { ui.migrated = true; return { text: sub, done: false }; }
      const o = { text: String((sub && sub.text) || ''), done: !!(sub && sub.done) };
      if (!sub) return o;
      if (sub.doneAt) o.doneAt = String(sub.doneAt);
      if (sub.doneOn) o.doneOn = String(sub.doneOn);
      if (sub.reopened) o.reopened = true;
      if (sub.held && o.done) o.held = true;
      const lv = Math.min(Math.max(Math.floor(Number(sub.level)) || 0, 0), MAX_LEVEL);
      if (lv) o.level = lv;
      const d = cleanDays(sub.repeat);
      if (d) o.repeat = { days: d };
      return o;
    }).filter(sub => sub.text);
  }));
  const days = s.days && typeof s.days === 'object' ? s.days : {};
  Object.values(days).forEach(d => ((d && d.items) || []).forEach(i => {
    i.periods = cleanPeriods(i.periods || [i.period], 'morning');
    delete i.period;
  }));
  return {
    version: 1,
    meta,
    areas: Array.isArray(s.areas) ? s.areas : [],
    objectives,
    weeks,
    days,
    improvements: Array.isArray(s.improvements) ? s.improvements : [],
    brainstorms: (Array.isArray(s.brainstorms) ? s.brainstorms : []).filter(b => b && b.id).map(b => ({
      id: String(b.id), title: String(b.title || ''), content: String(b.content || ''), color: bcolor(b.color)[0],
      pinned: !!b.pinned, archived: !!b.archived, created: String(b.created || new Date().toISOString())
    }))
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
  // A repeating task is never archived: it comes back on its next scheduled day.
  const repeating = new Set(weekTasks(wk).filter(t => t.repeat).map(t => t.id));
  Object.keys(state.days).filter(dk => weekOfDay(dk) === wk).sort()
    .forEach(dk => (state.days[dk].items || []).forEach(i => { if (!repeating.has(i.taskId)) last[i.taskId] = { dk, done: i.done }; }));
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
    if (!list.some(i => i.taskId === t.id)) list.push({ taskId: t.id, periods: null, done: true, doneAt: t.completedAt, task: t });
  }));
  return Object.keys(byDay).sort().reverse().map(dk => ({ dk, items: byDay[dk] }));
}
function ensureDay(dk) { if (!state.days[dk]) state.days[dk] = { items: [] }; return state.days[dk]; }
function ensureWeek(wk) { if (!state.weeks[wk]) state.weeks[wk] = { tasks: [] }; return state.weeks[wk]; }

// A new week (this one or later) gets a copy of every task that still repeats.
// The copy starts fresh: all its topics unchecked.
function syncWeek(wk) {
  if (wk < weekKey(new Date())) return false;
  const latest = {};
  Object.keys(state.weeks).filter(k => k < wk).sort()
    .forEach(k => weekTasks(k).forEach(t => { if (t.series) latest[t.series] = t; }));
  const have = new Set(weekTasks(wk).map(t => t.series).filter(Boolean));
  let changed = false;
  Object.values(latest).forEach(t => {
    if (!t.repeat || have.has(t.series)) return;
    ensureWeek(wk).tasks.push({ id: uid(), series: t.series, title: t.title,
      subtopics: (t.subtopics || []).map(s => s.level ? { text: s.text, done: false, level: s.level } : { text: s.text, done: false }),
      description: t.description || '', notes: t.notes || '', stoppedAt: t.stoppedAt || '', objectiveId: t.objectiveId || null,
      repeat: { days: [...t.repeat.days], periods: [...t.repeat.periods] }, ...(t.private ? { private: true } : {}) });
    changed = true;
  });
  return changed;
}
// On a scheduled day (today or later), a repeating task is added to that day by itself,
// unless you removed it from that day.
function syncDay(dk) {
  if (dk < dayKey(new Date())) return false;
  let changed = false;
  weekTasks(weekOfDay(dk)).forEach(t => {
    if (!t.repeat || t.completedAt || !onDay(t.repeat.days, dk)) return;
    const day = state.days[dk];
    if (day && ((day.skip || []).includes(t.id) || day.items.some(i => i.taskId === t.id))) return;
    ensureDay(dk).items.push({ taskId: t.id, periods: [...t.repeat.periods], done: false });
    changed = true;
  });
  return changed;
}
function syncSchedules() {
  const now = new Date();
  let changed = false;
  [...new Set([weekKey(now), weekKey(ui.weekDate), weekKey(ui.dayDate)])].forEach(wk => { changed = syncWeek(wk) || changed; });
  [...new Set([dayKey(now), dayKey(ui.dayDate)])].forEach(dk => { changed = syncDay(dk) || changed; });
  return changed;
}
// Checking a whole task also checks its topics: one-time topics are checked and wait for
// "Move checked to completed", repeating topics are done for that day only.
function checkTopic(t, s, dk, now) {
  const days = subDays(t, s);
  if (days) { if (onDay(days, dk)) s.doneOn = dk; }
  else if (!s.done) { s.done = true; s.doneAt = now; s.held = true; delete s.reopened; }
}
function completeTopics(t, dk) {
  const now = new Date().toISOString();
  (t.subtopics || []).forEach(s => checkTopic(t, s, dk, now));
}

function commit(fn, undoMsg) {
  if (undoMsg) ui.undo = JSON.stringify(state);
  fn();
  syncSchedules();
  Store.save(state);
  render();
  if (undoMsg) toast(undoMsg, true);
}

/* ---------- small pieces ---------- */
// wk = the week the task belongs to (needed to save a subtopic check).
// readOnlyDay = a "YYYY-MM-DD" key: show every topic as it was that day, without buttons (used in History).
// Otherwise: today's view. One-time topics already done are hidden here and live in "Topics completed",
// and repeating topics show only on their scheduled days.
const doneKey = (wk, t) => `${wk}:${t.id}`;
const completedTopics = t => (t.subtopics || []).map((s, i) => ({ s, i }))
  .filter(x => !subDays(t, x.s) && x.s.done && !x.s.held)
  .sort((a, b) => String(a.s.doneAt || '').localeCompare(String(b.s.doneAt || '')) || a.i - b.i); // first checked on top
function taskDetail(t, wk, readOnlyDay, noDone) {
  const list = t.subtopics || [];
  const today = dayKey(new Date());
  const repMark = s => { const d = subDays(t, s); return d ? `<span class="rep-mark" title="Repeats: ${esc(repeatLabel(d))}">${IC.repeat}</span>` : ''; };
  const dk = readOnlyDay || today;
  // A parent topic (one with topics under it) stands out and shows how many of its children are done.
  const isParent = i => descendants(list, i).length > 0;
  const kidsCount = i => {
    const kids = childrenOf(list, i).filter(j => { const d = subDays(t, list[j]); return !d || onDay(d, dk); });
    return kids.length ? `<span class="pc">${kids.filter(j => subDone(t, list[j], dk)).length}/${kids.length}</span>` : '';
  };
  const box = (s, i, done) => {
    const cls = `check sm ${subDays(t, s) ? 'sched' : ''} ${isParent(i) ? 'parent' : ''}`;
    return readOnlyDay
      ? `<span class="${cls} ro" aria-hidden="true">${done ? '✓' : ''}</span>`
      : `<button class="${cls}" data-act="toggle-sub" data-wk="${esc(wk)}" data-id="${esc(t.id)}" data-i="${i}" aria-pressed="${done}" aria-label="Done: ${esc(s.text)}">${done ? '✓' : ''}</button>`;
  };
  // One row of the list. `extra` = more classes (done, reopened).
  const row = (s, i, done, extra) => `<li class="${extra} ${isParent(i) ? 'parent' : ''} ${lvl(s) ? 'child' : ''}" style="--lv:${lvl(s)}">${box(s, i, done)}<span class="t">${esc(s.text)}</span>${isParent(i) ? kidsCount(i) : ''}${repMark(s)}</li>`;
  let subs = '';
  if (readOnlyDay) {
    const doneCount = list.filter(s => subDone(t, s, readOnlyDay)).length;
    subs = list.length ? `<p class="subs-count">Subtopics ${doneCount}/${list.length}</p><ul class="subs">${list.map((s, i) => {
      const done = subDone(t, s, readOnlyDay);
      return row(s, i, done, done ? 'done' : ''); }).join('')}</ul>` : '';
  } else {
    const rows = list.map((s, i) => ({ s, i, days: subDays(t, s) }));
    // A checked one-time topic stays here (held) until you move it to "Topics completed".
    const shown = rows.filter(x => x.days ? onDay(x.days, today) : !x.s.done || x.s.held);
    const otherDays = rows.filter(x => x.days && !onDay(x.days, today)).length;
    const completed = rows.filter(x => !x.days && x.s.done && !x.s.held).length;
    const isDone = x => x.days ? x.s.doneOn === today : x.s.done;
    const held = shown.some(x => !x.days && x.s.held);
    const total = shown.length + completed;
    const doneCount = completed + shown.filter(isDone).length;
    subs = total ? `<p class="subs-count">Subtopics ${doneCount}/${total}</p>` : '';
    if (shown.length) subs += `<ul class="subs">${shown.map(x => {
      const { s, i } = x, done = isDone(x);
      return row(s, i, done, `${done ? 'done' : ''} ${s.reopened ? 'reopened' : ''}`); }).join('')}</ul>`;
    else if (completed) subs += `<p class="small muted">All topics are completed. Open <strong>+</strong> to see them.</p>`;
    if (held) subs += `<button class="btn ghost sm move-done" data-act="move-done" data-wk="${esc(wk)}" data-id="${esc(t.id)}">${IC.next}Move checked to completed</button>`;
    if (otherDays) subs += `<p class="small muted rep-note">${otherDays} repeating ${otherDays === 1 ? 'topic is' : 'topics are'} not for today.</p>`;
    if (!noDone && ui.openDone.has(doneKey(wk, t))) subs += topicsCompleted(t, wk);
  }
  const desc = t.description ? `<p class="desc">${esc(t.description)}</p>` : '';
  const notes = t.notes ? `<div class="notes">${esc(t.notes)}</div>` : '';
  return stopNote(t, wk, readOnlyDay) + subs + desc + notes;
}
// "Where I stopped": a small highlighted button at the top of a task. Click it to read the note
// (to pick the task up again on another day). In History the note is shown as it is.
function stopNote(t, wk, readOnlyDay) {
  if (!t.stoppedAt) return '';
  if (readOnlyDay) return `<div class="stop-note">${esc(t.stoppedAt)}</div>`;
  const open = ui.openStop.has(doneKey(wk, t));
  return `<button class="stop-btn" data-act="toggle-stop" data-wk="${esc(wk)}" data-id="${esc(t.id)}" aria-expanded="${open}">${IC.bookmark}Where I stopped</button>
    ${open ? `<div class="stop-note">${esc(t.stoppedAt)}</div>` : ''}`;
}
// The hidden "Topics completed" section, opened with the + button.
function topicsCompleted(t, wk) {
  const items = completedTopics(t);
  const data = i => `data-wk="${esc(wk)}" data-id="${esc(t.id)}" data-i="${i}"`;
  return `<div class="topics-done" id="td-${esc(t.id)}">
    <div class="td-head"><h4>Topics completed <span class="muted">${items.length}</span></h4>${iconBtn('toggle-done', 'del', 'Close topics completed', `data-wk="${esc(wk)}" data-id="${esc(t.id)}"`)}</div>
    ${items.length ? `<ol>${items.map(({ s, i }, n) => `<li><span class="n">${n + 1}.</span>
      <button class="check sm" data-act="toggle-sub" ${data(i)} aria-pressed="true" aria-label="Undo done: ${esc(s.text)}" title="Undo: back to the list">✓</button>
      <span class="t">${esc(s.text)}</span>${iconBtn('edit-sub', 'edit', 'Rename or schedule this topic', data(i))}</li>`).join('')}</ol>`
      : '<p class="small muted">Nothing here yet. Topics you check move here.</p>'}
  </div>`;
}
// The buttons at the top right of a task: + (topics completed), then the clock (schedule).
function taskActs(t, wk) {
  const n = completedTopics(t).length;
  const open = ui.openDone.has(doneKey(wk, t));
  const plus = n || open ? `<button class="icon plus-btn" data-act="toggle-done" data-wk="${esc(wk)}" data-id="${esc(t.id)}" aria-expanded="${open}" aria-controls="td-${esc(t.id)}" aria-label="Topics completed (${n})" title="Topics completed (${n})">${IC[open ? 'minus' : 'plus']}</button>` : '';
  const sched = `<button class="icon ${t.repeat || (t.subtopics || []).some(s => s.repeat) ? 'on' : ''}" data-act="schedule-task" data-wk="${esc(wk)}" data-id="${esc(t.id)}" aria-label="Schedule" title="${t.repeat ? 'Repeats: ' + esc(repeatLabel(t.repeat.days)) : 'Schedule'}">${IC.clock}</button>`;
  const lock = `<button class="icon lock ${t.private ? 'on' : ''}" data-act="toggle-private" data-wk="${esc(wk)}" data-id="${esc(t.id)}" aria-pressed="${!!t.private}" aria-label="Private: never send to the chat" title="${t.private ? 'Private: the chat never sees this task' : 'Make private (hide from the chat)'}">${IC[t.private ? 'lock' : 'unlock']}</button>`;
  return plus + lock + sched;
}
const editBtn = (t, wk) => iconBtn('edit-task', 'edit', 'Edit task', `data-wk="${esc(wk)}" data-id="${esc(t.id)}"`);
const repeatTag = t => t.repeat ? `<span class="tag rep" title="Repeats">${IC.repeat}${esc(repeatLabel(t.repeat.days))}</span>` : '';
function objTag(t) {
  const o = t.objectiveId && objById(t.objectiveId);
  return o ? `<span class="tag" title="${esc(o.title)}">${esc(o.title.length > 26 ? o.title.slice(0, 25) + '…' : o.title)}</span>` : '';
}
// `period` = the time-of-day block this row is drawn in (a task with several times of day has one row in each).
function checkItem(it, t, dk, wk, detailed, period) {
  return `<li class="item ${it.done ? 'done' : ''}">
    <button class="check" data-act="toggle-item" data-day="${dk}" data-id="${esc(it.taskId)}" aria-pressed="${!!it.done}" aria-label="Done: ${esc(t.title)}">${it.done ? '✓' : ''}</button>
    <div class="item-body">${detailed
      ? `<div class="item-head"><strong>${esc(t.title)}</strong><span class="acts">${taskActs(t, wk)}${editBtn(t, wk)}</span></div>${taskDetail(t, wk)}`
      : `<strong>${esc(t.title)}</strong>${t.repeat ? ` <span class="rep-mark" title="Repeats: ${esc(repeatLabel(t.repeat.days))}">${IC.repeat}</span>` : ''}`}</div>
    ${detailed ? '' : iconBtn('unpick', 'del', it.periods.length > 1 ? `Remove from ${periodsLabel([period])}` : 'Remove from this day', `data-day="${dk}" data-id="${esc(it.taskId)}" data-period="${period}"`)}
  </li>`;
}
function periodBlocks(dk, wk, items, detailed, highlight) {
  const cur = periodOf(new Date());
  const order = PERIODS.map(p => p.k);
  return PERIODS.map(p => {
    const list = items.filter(i => i.periods.includes(p.k));
    const now = highlight && p.k === cur;
    const past = highlight && order.indexOf(p.k) < order.indexOf(cur);
    return `<div class="period ${now ? 'now' : ''} ${past ? 'past' : ''}">
      <div class="period-head"><h3>${p.label}</h3>${now ? '<span class="tag red">Now</span>' : ''}</div>
      ${list.length ? `<ul class="items">${list.map(i => checkItem(i, findTask(wk, i.taskId), dk, wk, detailed, p.k)).join('')}</ul>` : '<p class="small muted">Nothing planned.</p>'}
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
      return `<details data-key="dash-${esc(t.id)}"><summary><span class="t">${esc(t.title)}</span><span class="sum-end">${days ? `<span class="tag">${days}</span>` : ''}${editBtn(t, wk)}</span></summary><div class="task-more">${taskDetail(t, wk, null, true) || '<p class="small muted">No details.</p>'}</div></details>`;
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
    // A repeating task has no "Complete" button: it stops when you turn its schedule off.
    const action = t.repeat && !isDone ? ''
      : !isDone ? `<button class="btn ghost sm" data-act="complete-task" data-id="${esc(t.id)}">${IC.done}Complete</button>`
      : t.completedAt ? `<button class="btn ghost sm" data-act="reopen-task" data-id="${esc(t.id)}">${IC.reopen}Reopen</button>` : '';
    const when = isDone && t.completedAt ? `Completed ${esc(fmt(new Date(t.completedAt), { weekday: 'short', month: 'short', day: 'numeric' }))}`
      : isDone ? 'Done in the daily sprint'
      : t.repeat ? `${IC.repeat} Repeats: ${esc(repeatLabel(t.repeat.days))} · ${esc(periodsLabel(t.repeat.periods))}`
      : days ? 'Planned for ' + esc(days) : 'Not planned on any day yet';
    return `<article class="panel card ${isDone ? 'is-done' : ''}">
        <div class="card-head"><h3>${esc(t.title)}</h3>${taskActs(t, wk)}${iconBtn('edit-task', 'edit', 'Edit task', `data-id="${esc(t.id)}"`)}${iconBtn('del-task', 'del', 'Delete task', `data-id="${esc(t.id)}"`)}</div>
        ${objTag(t) ? `<div>${objTag(t)}</div>` : ''}${taskDetail(t, wk)}
        <div class="card-foot"><span>${when}</span>${action}</div>
      </article>`;
  };
  const doneList = doneTasks.length ? `<details class="done-list" data-key="week-done"><summary>Completed (${doneTasks.length})</summary><div class="cards">${doneTasks.map(card).join('')}</div></details>` : '';
  return `<div class="page-head"><div><h1>Weekly sprint</h1><p class="muted">Best planned on Sunday. Keep it short: a title, a few subtopics, a brief description.</p></div>
    <div class="row"><button class="btn" data-act="import-tasks">Import previous tasks</button><button class="btn red" data-act="add-task">+ Add task</button></div></div>
  <div class="week-nav" style="margin-bottom:18px">${iconBtn('week-prev', 'prev', 'Previous week')}<strong>${esc(weekLabel(d))}</strong>${iconBtn('week-next', 'next', 'Next week')}${isNow ? '' : '<button class="btn ghost" data-act="week-now">This week</button>'}</div>
  ${tasks.length ? `<div class="cards">${tasks.map(card).join('')}</div>`
    : doneTasks.length ? `<div class="empty"><p>Every task of this week is done.</p><button class="btn red" data-act="add-task">+ Add task</button></div>`
    : `<div class="empty"><p>No tasks for this week yet.</p><div class="row" style="justify-content:center"><button class="btn" data-act="import-tasks">Import previous tasks</button><button class="btn red" data-act="add-task">+ Add the first task</button></div></div>`}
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
      return `<li><span class="t">${esc(t.title)}${t.repeat ? ' ' + repeatTag(t) : ''}</span><span class="seg">${PERIODS.map(p =>
        `<button data-act="pick" data-id="${esc(t.id)}" data-period="${p.k}" aria-pressed="${!!(it && it.periods.includes(p.k))}">${p.short}</button>`).join('')}</span></li>`;
    }).join('')}</ul>${archivedNote(allTasks.length - tasks.length)}`
    : allTasks.length ? `<div class="empty"><p>Every task of this week is already done.</p><button class="btn red" data-act="add-day-task">+ Add a task for this day</button></div>${archivedNote(allTasks.length)}`
    : `<div class="empty"><p>This week's sprint is empty.</p><div class="row" style="justify-content:center"><a class="btn" href="#week">Plan the week</a><button class="btn red" data-act="add-day-task">+ Add a task for this day</button></div></div>`;
  return `<div class="page-head"><div><h1>Daily sprint</h1><p class="muted">Tap one or more times of day next to a task (not sure when you'll do it? pick several). Tap again to remove it. A new task here also joins this week's sprint.</p></div>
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
      ${closed.length ? `<details class="done-list" data-key="ideas-done"><summary>Done (${closed.length})</summary>${closed.map(card).join('')}</details>` : ''}
    </section>
  </div>`;
}

/* ---------- brainstorm ---------- */
// Color dots (radio buttons named "color"), used in the "New idea" box and in the Edit pop-up.
const colorPicker = sel => `<div class="dots" role="radiogroup" aria-label="Card color">${BCOLORS.map(([k, name, hex]) =>
  `<label title="${name}"><input type="radio" name="color" value="${k}" ${k === sel ? 'checked' : ''} aria-label="${name}"><span style="--c:${hex}"></span></label>`).join('')}</div>`;
const brainText = b => (b.title + '\n' + b.content).toLowerCase();
// The cards that match the search box. Pinned ideas come first, then the newest.
function brainResults() {
  const q = ui.brainSearch.trim().toLowerCase();
  const found = state.brainstorms.filter(b => !q || brainText(b).includes(q))
    .sort((a, b) => (b.pinned - a.pinned) || b.created.localeCompare(a.created));
  const active = found.filter(b => !b.archived), archived = found.filter(b => b.archived);
  const card = b => `<article class="bcard ${b.pinned ? 'pinned' : ''}" style="--c:${bcolor(b.color)[2]}">
    <div class="bcard-head"><h3>${esc(b.title)}</h3>
      ${b.archived ? '' : `<button class="icon pin" data-act="brain-pin" data-id="${esc(b.id)}" aria-pressed="${b.pinned}" aria-label="${b.pinned ? 'Unpin' : 'Pin to top'}" title="${b.pinned ? 'Unpin' : 'Pin to top'}">${IC.pin}</button>`}</div>
    ${b.content ? `<p class="bcard-text">${esc(b.content)}</p>` : ''}
    <div class="bcard-foot"><span>${esc(fmt(new Date(b.created), { month: 'short', day: 'numeric', year: 'numeric' }))}</span>
      <span class="row">${iconBtn('brain-edit', 'edit', 'Edit', `data-id="${esc(b.id)}"`)}${b.archived
        ? iconBtn('brain-archive', 'reopen', 'Bring back', `data-id="${esc(b.id)}"`)
        : iconBtn('brain-archive', 'archive', 'Archive', `data-id="${esc(b.id)}"`)}${iconBtn('brain-del', 'del', 'Delete', `data-id="${esc(b.id)}"`)}</span></div>
  </article>`;
  const none = !state.brainstorms.some(b => !b.archived)
    ? '<div class="empty"><p>No ideas yet. Write your first one above.</p></div>'
    : '<div class="empty"><p>No idea matches your search.</p></div>';
  return `${active.length ? `<div class="brain-grid">${active.map(card).join('')}</div>` : none}
    ${archived.length ? `<details class="done-list" data-key="brain-archived" ${q ? 'open' : ''}><summary>Archived (${archived.length})</summary>
      <div class="brain-grid">${archived.map(card).join('')}</div></details>` : ''}`;
}
function vBrainstorm() {
  const n = state.brainstorms.filter(b => !b.archived).length;
  return `<div class="page-head"><div><h1>Brainstorm</h1><p class="muted">Any idea that comes to your mind. Write it down, then forget about it.</p></div></div>
  <form class="panel brain-new" data-form="brain" novalidate>
    <input id="brain-title" name="title" maxlength="120" autocomplete="off" placeholder="Title *" aria-label="Title">
    <textarea id="brain-content" name="content" rows="3" placeholder="Write your idea… (Ctrl + Enter saves)" aria-label="Content"></textarea>
    <div class="row brain-new-foot">${colorPicker(ui.brainColor)}<p class="err small" id="brain-err" hidden></p><button class="btn red">Save idea</button></div>
  </form>
  <div class="panel-head brain-bar"><h2>Your ideas <span class="muted small">${n}</span></h2>
    <input id="brain-search" type="search" placeholder="Search ideas" aria-label="Search ideas" value="${esc(ui.brainSearch)}" autocomplete="off"></div>
  <div id="brain-results">${brainResults()}</div>`;
}
function brainForm(b) {
  openForm({ title: 'Edit idea', values: b, fields: [
    { key: 'title', label: 'Title', required: true, max: 120 },
    { key: 'content', label: 'Content', type: 'textarea', rows: 8 },
    { key: 'color', type: 'html', html: `<div class="field"><span class="field-label">Color</span>${colorPicker(b.color)}</div>` }],
    onSave: v => commit(() => Object.assign(b, { title: v.title, content: (v.content || '').trim(), color: bcolor(v.color)[0] })) });
}

const HISTORY_DAYS = 14; // days shown before "Show all"
function vSettings() {
  const groups = historyGroups();
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const shown = ui.historyAll ? groups : groups.slice(0, HISTORY_DAYS);
  const today = dayKey(new Date());
  const period = ps => ps ? periodsLabel(ps) : 'Weekly sprint'; // no periods = completed with the weekly button
  const time = iso => iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
  const day = g => {
    const [y, m, dd] = g.dk.split('-').map(Number), date = new Date(y, m - 1, dd);
    return `<section class="log-day">
      <h3>${g.dk === today ? 'Today' : esc(fmtDay(date))} <span class="muted small">${g.items.length} done</span></h3>
      <div class="week-list">${g.items.map(i => `<details data-key="hist-${g.dk}-${esc(i.taskId)}"><summary>${esc(i.task.title)}<span class="log-meta">${objTag(i.task)}<span class="tag">${esc(period(i.periods))}${i.doneAt ? ' · ' + esc(time(i.doneAt)) : ''}</span></span></summary>
        <div class="task-more">${taskDetail(i.task, weekOfDay(g.dk), g.dk) || '<p class="small muted">No details.</p>'}</div></details>`).join('')}</div>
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

/* ---------- chat (read-only LLM) ----------
   The conversation lives only in this window: it is not saved, and a reload clears it.
   chat.py on the server masks private data, calls the cloud model and restores the real words. */
const CHAT_IDEAS = ['Give me a briefing of today', 'How is my week going?', 'Where did I stop?'];
// Safe text first (esc), then only **bold** becomes HTML.
const chatText = s => esc(s).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
function chatMessage(m, i) {
  if (m.role === 'user') return `<li class="msg user"><p>${esc(m.content)}</p></li>`;
  return `<li class="msg"><p>${chatText(m.content)}</p>
    <details class="small muted" data-key="sent-${i}"><summary>See what was sent to the cloud</summary><pre>${esc('Your message:\n' + m.sent + '\n\nYour data:\n' + m.context)}</pre></details></li>`;
}
function vChat() {
  const info = ui.chatInfo;
  const head = `<div class="page-head"><div><h1>Chat</h1><p class="muted">Ask about your tasks or get a briefing. It can read, but not change anything.</p></div>
    ${ui.chat.length ? '<button class="btn ghost" data-act="chat-new">New chat</button>' : ''}</div>`;
  if (!info) return head + '<p class="muted">Checking the chat…</p>';
  if (info.error) return head + '<div class="empty"><p>The chat works only on the PC version. If you are there, close Ultron and open it again with <strong>start-ultron.bat</strong>.</p></div>';
  if (!info.ready) return head + `<div class="panel chat-setup"><h2>Add your API key</h2><ol>
    <li>In the project folder, copy <strong>.env.example</strong> and name the copy <strong>.env</strong>.</li>
    <li>Paste your key after <strong>LLM_API_KEY=</strong> and save.</li></ol>
    <button class="btn red" data-act="chat-check">Check again</button></div>`;
  const real = info.data === 'real';
  const note = `<p class="note-bar"><span class="tag ${real ? 'red' : ''}">${real ? 'Your real tasks' : 'Invented tasks'}</span><span>${real
    ? 'Private tasks and subjects are left out, and names are masked. It can still miss something.'
    : 'Test mode: the answers are about invented tasks. What you type is still sent, so keep it impersonal.'} Model: ${esc(info.model)}</span></p>`;
  const list = ui.chat.length ? `<ol class="msgs" aria-live="polite">${ui.chat.map(chatMessage).join('')}${ui.chatBusy ? '<li class="msg muted">Thinking…</li>' : ''}</ol>`
    : `<div class="empty"><p>Start with one of these:</p><div class="row">${CHAT_IDEAS.map(t => `<button class="btn" data-act="chat-idea" data-text="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>`;
  return `${head}<div class="chat">${note}${list}
    <form class="panel chat-new" data-form="chat" novalidate>
      <textarea id="chat-input" name="content" rows="2" maxlength="4000" placeholder="Write a message… (Enter sends, Shift + Enter makes a new line)" aria-label="Message"></textarea>
      <button class="btn red" ${ui.chatBusy ? 'disabled' : ''}>Send</button>
      <p class="err small" role="alert" ${ui.chatError ? '' : 'hidden'}>${esc(ui.chatError)}</p>
    </form>${chatPreview()}</div>`;
}
// Shows what would be sent about the real tasks. The server builds it on this PC and sends nothing out.
function chatPreview() {
  const p = ui.chatPreview;
  return `<section class="panel chat-preview"><div class="panel-head"><h2>What the chat can see</h2><button class="btn ghost sm" data-act="chat-preview">${p ? 'Refresh' : 'Preview my real tasks'}</button></div>
    ${!p ? '<p class="small muted">See the exact text of your real tasks after the privacy protections. Nothing is sent.</p>'
    : p.error ? `<p class="err small">${esc(p.error)}</p>`
    : `<p class="small muted">Nothing was sent. To hide a whole task, press the lock on it.</p>
      <details data-key="chat-hidden"><summary>Left out: ${p.hidden.length}</summary><ul class="chat-hidden">${p.hidden.map(h => `<li>${esc(h)}</li>`).join('') || '<li>Nothing</li>'}</ul></details>
      <pre tabindex="0" aria-label="Text the chat can see">${esc(p.text)}</pre>`}</section>`;
}
async function loadChatPreview() {
  try {
    const r = await fetch('/api/chat/preview', { cache: 'no-store' });
    const d = await r.json();
    ui.chatPreview = r.ok ? d : { error: d.error || 'Could not build the preview.' };
  } catch { ui.chatPreview = { error: 'Could not build the preview. Close Ultron and open it again with start-ultron.bat.' }; }
  if (ui.view === 'chat') render();
}
async function loadChatInfo() {
  try {
    const r = await fetch('/api/chat', { cache: 'no-store' });
    if (!r.ok) throw new Error();
    ui.chatInfo = await r.json();
  } catch { ui.chatInfo = { error: true }; }
  if (ui.view === 'chat') render();
}
async function sendChat(text) {
  if (ui.chatBusy || !text.trim()) return;
  const talk = ui.chat; // "New chat" makes a new list, so a late answer cannot land in it
  const question = { role: 'user', content: text.trim() };
  talk.push(question);
  ui.chatBusy = true; ui.chatError = '';
  const box = $('#chat-input'); if (box) box.value = '';
  const show = () => { if (ui.view !== 'chat') return; render(); const l = $('.msgs'); if (l && l.lastElementChild) l.lastElementChild.scrollIntoView({ block: 'nearest' }); };
  show();
  let error = '';
  try {
    const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: talk.slice(-12).map(({ role, content }) => ({ role, content })) }) });
    const d = await r.json();
    if (r.ok) talk.push({ role: 'assistant', content: d.answer, sent: d.sent, context: d.context });
    else error = d.error || 'Something went wrong.';
  } catch { error = 'Could not reach Ultron. Is the server running?'; }
  if (talk !== ui.chat) return;
  ui.chatBusy = false;
  ui.chatError = error;
  if (error) { // give the message back, so it is not lost
    talk.splice(talk.indexOf(question), 1);
    const b = $('#chat-input'); if (b && !b.value) b.value = question.content;
  }
  show();
}

/* ---------- render ---------- */
function render(viewChanged) {
  if (state && syncSchedules()) Store.save(state); // a new day or week may bring repeating tasks
  const v = $('#view');
  const keep = {};
  if (!viewChanged) v.querySelectorAll('input[id]:not([type=radio]),textarea[id]').forEach(el => { if (el.value) keep[el.id] = el.value; });
  const focusId = !viewChanged && document.activeElement && document.activeElement.id;
  // Fold-out sections (<details>) that were open stay open after the redraw.
  const openKeys = viewChanged ? [] : [...v.querySelectorAll('details[data-key][open]')].map(d => d.dataset.key);
  v.innerHTML = { dashboard: vDashboard, objectives: vObjectives, week: vWeek, today: vToday, ideas: vIdeas, brainstorm: vBrainstorm, chat: vChat, settings: vSettings }[ui.view]();
  Object.entries(keep).forEach(([id, val]) => { const el = document.getElementById(id); if (el) el.value = val; });
  v.querySelectorAll('details[data-key]').forEach(d => { if (openKeys.includes(d.dataset.key)) d.open = true; });
  if (focusId) { const el = document.getElementById(focusId); if (el) el.focus(); }
  document.querySelectorAll('.nav a, a.gear').forEach(a => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + ui.view));
  document.querySelectorAll('.nav a[aria-current], a.gear[aria-current]').forEach(a => a.setAttribute('aria-current', 'page'));
  if (ui.focusIdea && ui.view === 'ideas') { ui.focusIdea = false; const t = $('#idea-title'); if (t) t.focus(); }
}
function route() {
  const h = location.hash.slice(1);
  ui.view = VIEWS.includes(h) ? h : 'dashboard';
  if (state) { render(true); window.scrollTo(0, 0); }
  ui.chatPreview = null; // it may be old
  if (ui.view === 'chat') loadChatInfo();
}

/* ---------- modal form & toast ---------- */
let modalSave = null;
function field(f, v) {
  if (f.type === 'html') return f.html;
  const id = 'f-' + f.key;
  const lab = `<label for="${id}">${esc(f.label)}${f.required ? ' <span class="req">*</span>' : ''}${f.hint ? ` <span class="muted small">${esc(f.hint)}</span>` : ''}</label>`;
  if (f.type === 'textarea') return `<div class="field">${lab}<textarea id="${id}" name="${f.key}" rows="${f.rows || 3}">${esc(v)}</textarea></div>`;
  if (f.type === 'select') return `<div class="field">${lab}<select id="${id}" name="${f.key}">${f.options.map(([val, txt]) => `<option value="${esc(val)}" ${val === (v || '') ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select></div>`;
  return `<div class="field">${lab}<input id="${id}" name="${f.key}" value="${esc(v)}" maxlength="${f.max || 200}" autocomplete="off"></div>`;
}
function openForm({ title, fields, values = {}, submit = 'Save', onSave, check }) {
  const m = $('#modal');
  m.innerHTML = `<form class="sheet" id="mform" data-form="modal" novalidate role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <h2>${esc(title)}</h2>${fields.map(f => field(f, values[f.key] ?? '')).join('')}
    <p class="err small" id="merr" hidden></p>
    <div class="row end"><button type="button" class="btn" data-act="close-modal">Cancel</button><button class="btn red">${esc(submit)}</button></div></form>`;
  m.hidden = false;
  modalSave = { fields, onSave, check, start: formSnapshot() };
  const first = m.querySelector('input,textarea,select');
  if (first) first.focus();
}
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; modalSave = null; }
// The text in the pop-up's text boxes, to see later how much was typed since it opened.
function formSnapshot() {
  const f = $('#mform');
  return f ? [...f.querySelectorAll('input[type=text], input:not([type]), textarea')].map(el => el.value) : [];
}
// How many characters were typed (or replaced) since the pop-up opened, in all its text boxes.
// For each box: what is left after removing the part at the start and at the end that did not change.
function typedChars(start, now) {
  return now.reduce((sum, cur, k) => {
    const old = start[k] || '';
    let a = 0;
    while (a < cur.length && a < old.length && cur[a] === old[a]) a++;
    let b = 0;
    while (b < cur.length - a && b < old.length - a && cur[cur.length - 1 - b] === old[old.length - 1 - b]) b++;
    return sum + Math.max(cur.length, old.length) - a - b;
  }, 0);
}
// Less than this many typed characters: a click outside (or Escape) closes the pop-up without asking.
const WARN_AFTER_CHARS = 7;
// A click outside the pop-up (or Escape) asks first when you typed at least WARN_AFTER_CHARS characters.
// "Cancel" inside the pop-up still closes it directly.
function askCloseModal() {
  const m = $('#modal');
  if (m.hidden) return;
  if (!modalSave || typedChars(modalSave.start, formSnapshot()) < WARN_AFTER_CHARS) { closeModal(); return; }
  if (m.querySelector('.confirm-close')) return;
  m.insertAdjacentHTML('beforeend', `<div class="confirm-close"><div class="sheet" role="alertdialog" aria-modal="true" aria-labelledby="cc-title" aria-describedby="cc-text">
    <h2 id="cc-title">Close without saving?</h2>
    <p id="cc-text" class="muted">What you wrote in this window will be lost.</p>
    <div class="row end"><button type="button" class="btn red" data-act="keep-editing">Keep editing</button><button type="button" class="btn" data-act="close-modal">Close and discard</button></div></div></div>`);
  m.querySelector('[data-act="keep-editing"]').focus();
}
function keepEditing() {
  const c = $('#modal').querySelector('.confirm-close');
  if (c) c.remove();
  const first = $('#modal').querySelector('input,textarea,select');
  if (first) first.focus();
}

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
// `inWeek` = the week of the task being edited (the dashboard always edits this week's tasks).
function taskForm(t, day, inWeek) {
  const wk = inWeek || weekKey(day || ui.weekDate);
  const objs = state.objectives.map(o => [o.id, `${o.level === 'big' ? 'Big' : 'Main'}: ${o.title}`]);
  const fields = [
    { key: 'title', label: 'Task title', required: true, max: 140 },
    { key: 'subtopics', label: 'Subtopics', hint: 'one per line · # topic, ## sub-topic, ### deeper…', type: 'textarea', rows: 4 },
    { key: 'description', label: 'Brief description', type: 'textarea', rows: 2 },
    { key: 'notes', label: 'Important notes', hint: 'optional', type: 'textarea', rows: 2 },
    { key: 'stoppedAt', label: 'Where I stopped', hint: 'optional · to continue another day', type: 'textarea', rows: 2 },
    { key: 'objectiveId', label: 'Objective', hint: 'optional', type: 'select', options: [['', 'None'], ...objs] }
  ];
  const isToday = day && dayKey(day) === dayKey(new Date());
  if (day) fields.push({ key: 'periods', type: 'html', html: periodPicker('periods', [isToday ? periodOf(new Date()) : 'morning']) });
  openForm({
    title: t ? 'Edit task' : day ? `New task for ${fmt(day, { weekday: 'long', month: 'short', day: 'numeric' })}` : `New task for ${weekLabel(ui.weekDate).split(':')[0]}`,
    fields,
    values: t ? { ...t, subtopics: topicsText(t.subtopics || []) } : {},
    submit: t ? 'Save' : 'Add task',
    check: fd => day && !fd.getAll('periods').length ? NO_PERIOD : '',
    onSave: (v, fd) => commit(() => {
      // A subtopic whose text did not change keeps its check, its place in "Topics completed" and its schedule.
      // Its level (# / ## / ###…) always follows what you typed.
      const old = ((t && t.subtopics) || []).slice();
      const subtopics = parseTopics(v.subtopics).map(({ text, level }) => {
        const k = old.findIndex(s => s.text === text);
        const s = k >= 0 ? old.splice(k, 1)[0] : { text, done: false };
        if (level) s.level = level; else delete s.level;
        return s;
      });
      const data = { title: v.title, subtopics, description: v.description.trim(), notes: v.notes.trim(), stoppedAt: v.stoppedAt.trim(), objectiveId: v.objectiveId || null };
      if (t) { Object.assign(findTask(wk, t.id), data); return; }
      const id = uid();
      ensureWeek(wk).tasks.push({ id, ...data });
      if (day) ensureDay(dayKey(day)).items.push({ taskId: id, periods: cleanPeriods(fd.getAll('periods'), 'morning'), done: false });
    })
  });
}

// "Import previous tasks" in the weekly sprint: copy tasks of earlier weeks into week `wk`.
// A copy keeps the same `series` as its source, so a task already in `wk` (or already copied) is not offered again,
// and only the newest copy of each task is listed.
const weekStart = wk => { const [y, w] = wk.split('-W').map(Number); return addDays(monday(new Date(y, 0, 4)), (w - 1) * 7); };
function importForm(wk) {
  const seen = new Set(weekTasks(wk).map(t => t.series || t.id));
  const today = dayKey(new Date());
  const weeks = Object.keys(state.weeks).filter(k => k < wk).sort().reverse().map(k => {
    const archived = archivedIds(k, today);
    const tasks = weekTasks(k).filter(t => { const s = t.series || t.id; if (seen.has(s)) return false; seen.add(s); return true; })
      .map(t => ({ t, done: archived.has(t.id) }))
      .sort((a, b) => a.done - b.done); // unfinished tasks first
    return { k, tasks };
  }).filter(w => w.tasks.length);
  if (!weeks.length) { toast('There are no tasks in earlier weeks to import.'); return; }
  // Short preview: the title and up to 2 topics. The "…" only says there is more; it is not a button.
  const item = (k, { t, done }) => {
    const subs = (t.subtopics || []).map(s => s.text);
    const more = subs.length > 2 || t.description || t.notes || t.stoppedAt;
    return `<label class="imp-item"><input type="checkbox" name="imp" value="${esc(k)}|${esc(t.id)}">
      <span class="imp-body"><span class="imp-title">${esc(t.title)}${done ? ' <span class="tag">Done</span>' : ''}</span>
      ${subs.slice(0, 2).map(s => `<span class="imp-sub">${esc(s)}</span>`).join('')}${more ? '<span class="imp-more" title="Has more details">…</span>' : ''}</span></label>`;
  };
  const html = `<p class="small muted" style="margin-bottom:10px">Pick tasks to copy into ${esc(weekLabel(weekStart(wk)).split(':')[0])}, with their topics, description and notes.</p>
    <div class="week-list imp">${weeks.map((w, n) => `<details ${n === 0 ? 'open' : ''}><summary>${esc(weekLabel(weekStart(w.k)))}<span class="tag">${w.tasks.length}</span></summary>
      <div class="imp-list">${w.tasks.map(x => item(w.k, x)).join('')}</div></details>`).join('')}</div>`;
  openForm({
    title: 'Import previous tasks',
    fields: [{ key: 'imp', type: 'html', html }],
    submit: 'Import',
    check: fd => fd.getAll('imp').length ? '' : 'Pick at least one task.',
    onSave: (v, fd) => {
      const picked = fd.getAll('imp').map(x => x.split('|')).map(([k, id]) => findTask(k, id)).filter(Boolean);
      commit(() => picked.forEach(t => ensureWeek(wk).tasks.push(copyTask(t))),
        picked.length === 1 ? `Imported "${picked[0].title}".` : `Imported ${picked.length} tasks.`);
    }
  });
}
// The copy starts fresh (not completed). Topics already done stay done, in "Topics completed" (+),
// so you continue where you stopped. Repeating topics start unchecked.
function copyTask(t) {
  const c = { id: uid(), series: t.series || t.id, title: t.title,
    subtopics: (t.subtopics || []).map(s => {
      const o = { text: s.text, done: !subDays(t, s) && !!s.done };
      if (o.done && s.doneAt) o.doneAt = s.doneAt;
      if (o.done && s.held) o.held = true;
      if (s.repeat) o.repeat = { days: [...s.repeat.days] };
      if (s.level) o.level = s.level;
      return o;
    }),
    description: t.description || '', notes: t.notes || '', stoppedAt: t.stoppedAt || '',
    objectiveId: t.objectiveId && objById(t.objectiveId) ? t.objectiveId : null };
  if (t.repeat) c.repeat = { days: [...t.repeat.days], periods: [...t.repeat.periods] };
  if (t.private) c.private = true;
  return c;
}

// "Don't repeat / Every day / Selected days" + day chips. `p` prefixes the input names.
function repeatPicker(p, days) {
  const mode = !days ? 'none' : days.length === 7 ? 'daily' : 'days';
  return `<div class="rep" data-rep="${p}">
    <div class="seg" role="radiogroup" aria-label="Repeat">${[['none', "Don't repeat"], ['daily', 'Every day'], ['days', 'Selected days']].map(([k, l]) =>
      `<label><input type="radio" name="${p}-mode" value="${k}" ${mode === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <div class="seg days" data-days role="group" aria-label="Days" ${mode === 'days' ? '' : 'hidden'}>${WEEKDAYS.map(n =>
      `<label><input type="checkbox" name="${p}-d" value="${n}" ${mode === 'days' && days.includes(n) ? 'checked' : ''}><span>${DAY_NAMES[n]}</span></label>`).join('')}</div>
  </div>`;
}
// null = don't repeat, [] = "Selected days" with no day ticked (an error), else the days.
function readRepeat(fd, p) {
  const mode = fd.get(p + '-mode');
  if (mode === 'daily') return [0, 1, 2, 3, 4, 5, 6];
  if (mode === 'days') return fd.getAll(p + '-d').map(Number);
  return null;
}
const NO_DAY = 'Pick at least one day for "Selected days".';

// The clock button: repeat the whole task, or only some of its topics.
function scheduleForm(wk, t) {
  const subs = t.subtopics || [];
  const taskOn = !!t.repeat;
  // To keep this window short, only a few topics show at first: the ones that already repeat,
  // then the open ones, then the completed ones. "Show all topics" reveals the rest.
  const rank = s => s.repeat ? 0 : s.done ? 2 : 1;
  const order = subs.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i);
  const nRep = subs.filter(s => s.repeat).length;
  const shownCount = Math.max(2, nRep);
  const html = `<fieldset class="sched">
      <legend>Repeat the whole task</legend>
      ${repeatPicker('task', t.repeat && t.repeat.days)}
      <div data-when ${taskOn ? '' : 'hidden'}>${periodPicker('task-period', t.repeat ? t.repeat.periods : [periodOf(new Date())])}</div>
      <p class="small muted">On these days the task is added by itself to your daily sprint and dashboard, and it carries on into the next weeks. All its topics repeat with it.</p>
    </fieldset>
    <fieldset class="sched">
      <legend><button type="button" class="sched-toggle" data-act="sched-toggle" aria-expanded="false" aria-controls="sched-topics" ${taskOn ? 'disabled' : ''}>${IC.next}Repeat only some topics${nRep ? ` <span class="muted">· ${nRep} ${nRep === 1 ? 'repeats' : 'repeat'}</span>` : ''}</button></legend>
      <p class="small muted" data-topic-note ${taskOn ? '' : 'hidden'}>The whole task repeats, so all its topics repeat with it.</p>
      <div id="sched-topics" data-topic-body hidden>
        ${subs.length ? order.map(({ s, i }, n) => `<div class="sub-rep" ${n >= shownCount ? 'data-more hidden' : ''}><p>${esc(s.text)}</p>${repeatPicker('s' + i, s.repeat && s.repeat.days)}</div>`).join('')
          : '<p class="small muted">This task has no topics. Add them with the pencil (Edit task).</p>'}
        ${order.length > shownCount ? `<button type="button" class="btn ghost sm show-all" data-act="sched-all" data-more="${order.length - shownCount}" aria-expanded="false">Show all topics (${order.length - shownCount} more)</button>` : ''}
        <p class="small muted">A repeating topic is checked for one day only: it comes back unchecked on its next day, and it is hidden on the other days.</p>
      </div>
    </fieldset>`;
  openForm({
    title: `Schedule: ${t.title}`,
    fields: [{ key: 'sched', type: 'html', html }],
    check: fd => {
      const tr = readRepeat(fd, 'task');
      if (tr) return !tr.length ? NO_DAY : !fd.getAll('task-period').length ? NO_PERIOD : '';
      return subs.some((s, i) => { const r = readRepeat(fd, 's' + i); return r && !r.length; }) ? NO_DAY : '';
    },
    onSave: (v, fd) => commit(() => {
      const task = findTask(wk, t.id);
      if (!task) return;
      const tr = readRepeat(fd, 'task');
      if (tr) {
        if (!task.repeat) (task.subtopics || []).forEach(s => { s.done = false; delete s.doneAt; delete s.reopened; delete s.held; }); // every topic now repeats
        const periods = cleanPeriods(fd.getAll('task-period'), 'morning');
        task.repeat = { days: tr, periods };
        // Days already planned (today and later, not done yet) move to the new times of day.
        const today = dayKey(new Date());
        Object.keys(state.days).filter(dk => dk >= today).forEach(dk => (state.days[dk].items || []).forEach(i => {
          if (i.taskId === task.id && !i.done) i.periods = [...periods];
        }));
        task.series = task.series || task.id;
        delete task.completedAt;
        return;
      }
      delete task.repeat;
      (task.subtopics || []).forEach((s, i) => setTopicRepeat(s, readRepeat(fd, 's' + i)));
    }) || toast('Schedule saved.')
  });
}
// Turning a topic into a repeating one takes it out of "Topics completed"; turning it off starts it unchecked.
function setTopicRepeat(s, days) {
  if (days) {
    if (!s.repeat) { s.done = false; delete s.doneAt; delete s.reopened; delete s.held; }
    s.repeat = { days };
  } else if (s.repeat) { delete s.repeat; delete s.doneOn; s.done = false; }
}
// The pencil in "Topics completed": rename the topic and/or schedule it.
function topicForm(wk, t, i) {
  const s = t.subtopics[i];
  openForm({
    title: 'Edit topic',
    fields: [{ key: 'text', label: 'Topic', required: true, max: 240 },
      { key: 'rep', type: 'html', html: `<fieldset class="sched"><legend>Repeat this topic</legend>${t.repeat
        ? '<p class="small muted">The whole task repeats, so this topic repeats with it.</p>'
        : repeatPicker('sub', s.repeat && s.repeat.days) + '<p class="small muted">If it repeats, it goes back to the task list and comes back unchecked on each of its days.</p>'}</fieldset>` }],
    values: { text: s.text },
    check: fd => { const r = readRepeat(fd, 'sub'); return r && !r.length ? NO_DAY : ''; },
    onSave: (v, fd) => commit(() => {
      const task = findTask(wk, t.id), sub = task && task.subtopics[i];
      if (!sub) return;
      sub.text = v.text;
      if (!task.repeat) setTopicRepeat(sub, readRepeat(fd, 'sub'));
    })
  });
}

// Removing a repeating task from a day is remembered, so it is not added back by itself.
function removeFromDay(day, taskId) {
  day.items = day.items.filter(i => i.taskId !== taskId);
  if (Object.values(state.weeks).some(w => (w.tasks || []).some(t => t.id === taskId && t.repeat)))
    day.skip = [...new Set([...(day.skip || []), taskId])];
}
// Take one time of day away from a task; with none left, the task leaves the day.
function unpickPeriod(day, it, p) {
  if (it.periods.length > 1 && it.periods.includes(p)) it.periods = it.periods.filter(k => k !== p);
  else removeFromDay(day, it.taskId);
}

/* ---------- actions ---------- */
const actions = {
  'hide-starter': () => commit(() => { state.meta.starterNote = false; }),
  'quick-idea': () => { ui.focusIdea = true; if (ui.view === 'ideas') render(); },
  'close-modal': closeModal,
  'keep-editing': keepEditing,
  undo: () => { if (!ui.undo) return; state = JSON.parse(ui.undo); ui.undo = null; Store.save(state); render(); $('#toast').hidden = true; },
  // chat
  // Private = never sent to the chat. It applies to the same task in every week (same series or same title).
  'toggle-private': b => { const t = findTask(b.dataset.wk, b.dataset.id); if (!t) return;
    const on = !t.private, key = x => x.series || x.id, name = x => x.title.trim().toLowerCase(), k = key(t), n = name(t);
    commit(() => Object.values(state.weeks).forEach(w => ((w && w.tasks) || []).forEach(x => {
      if (key(x) === k || name(x) === n) { if (on) x.private = true; else delete x.private; } })));
    toast(on ? `"${t.title}" is private: the chat will not see it.` : `The chat can see "${t.title}" again.`); },
  'chat-preview': loadChatPreview,
  'chat-new': () => { ui.chat = []; ui.chatBusy = false; ui.chatError = ''; render(); },
  'chat-check': loadChatInfo,
  'chat-idea': b => sendChat(b.dataset.text),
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
  'import-tasks': () => importForm(weekKey(ui.weekDate)),
  'edit-task': b => { const wk = b.dataset.wk || weekKey(ui.weekDate); taskForm(findTask(wk, b.dataset.id), null, wk); },
  'del-task': b => { const wk = weekKey(ui.weekDate), t = findTask(wk, b.dataset.id);
    commit(() => { ensureWeek(wk).tasks = weekTasks(wk).filter(x => x.id !== t.id);
      Object.values(state.days).forEach(d => { d.items = d.items.filter(i => i.taskId !== t.id); });
      // A deleted repeating task stops repeating (else an older week's copy would bring it back).
      if (t.series) Object.values(state.weeks).forEach(w => (w.tasks || []).forEach(x => { if (x.series === t.series) delete x.repeat; }));
    }, `Deleted "${t.title}".`); },
  // "Complete" on a weekly card: archive the task right away (it moves to Completed and to History).
  'complete-task': b => { const t = findTask(weekKey(ui.weekDate), b.dataset.id);
    commit(() => { t.completedAt = new Date().toISOString(); completeTopics(t, dayKey(new Date())); }, `Moved "${t.title}" to Completed.`); },
  'reopen-task': b => { const t = findTask(weekKey(ui.weekDate), b.dataset.id);
    commit(() => { delete t.completedAt; }, `Reopened "${t.title}".`); },
  'week-prev': () => { ui.weekDate = addDays(ui.weekDate, -7); render(); },
  'week-next': () => { ui.weekDate = addDays(ui.weekDate, 7); render(); },
  'week-now': () => { ui.weekDate = new Date(); render(); },
  // daily sprint
  'add-day-task': () => taskForm(null, ui.dayDate),
  // A task can be on several times of day: each button adds or removes one of them.
  pick: b => commit(() => {
    const day = ensureDay(dayKey(ui.dayDate)), p = b.dataset.period;
    const it = day.items.find(i => i.taskId === b.dataset.id);
    if (!it) { day.items.push({ taskId: b.dataset.id, periods: [p], done: false }); if (day.skip) day.skip = day.skip.filter(id => id !== b.dataset.id); }
    else if (!it.periods.includes(p)) it.periods = cleanPeriods([...it.periods, p]);
    else unpickPeriod(day, it, p);
  }),
  unpick: b => commit(() => {
    const day = ensureDay(b.dataset.day), it = day.items.find(i => i.taskId === b.dataset.id);
    if (it) unpickPeriod(day, it, b.dataset.period);
  }),
  // A one-time topic, when checked, stays in the list (held) until "Move checked to completed".
  // Unchecked inside "Topics completed", it comes back to the list highlighted.
  // A repeating topic is checked for today only.
  // Checking a parent topic also checks all the topics under it. Unchecking it leaves them as they are.
  'toggle-sub': b => {
    const i = +b.dataset.i, t = findTask(b.dataset.wk, b.dataset.id), s = t && t.subtopics[i];
    if (!s) return;
    const today = dayKey(new Date());
    const check = () => { const now = new Date().toISOString(); [i, ...descendants(t.subtopics, i)].forEach(j => checkTopic(t, t.subtopics[j], today, now)); };
    if (subDays(t, s)) { commit(() => { if (s.doneOn === today) delete s.doneOn; else check(); }); return; }
    if (!s.done) { commit(check); return; }
    if (s.held) { commit(() => { s.done = false; delete s.doneAt; delete s.held; }); return; } // unchecked before moving it
    commit(() => { s.done = false; delete s.doneAt; s.reopened = true; });
    toast(`"${s.text}" is back in the list.`);
  },
  // The confirmation: every checked topic of this task goes to "Topics completed" (+).
  'move-done': b => {
    const t = findTask(b.dataset.wk, b.dataset.id);
    if (!t) return;
    const n = (t.subtopics || []).filter(s => s.held).length;
    commit(() => t.subtopics.forEach(s => { delete s.held; }),
      n === 1 ? 'Moved 1 topic to Topics completed (+).' : `Moved ${n} topics to Topics completed (+).`);
  },
  'toggle-stop': b => { const k = `${b.dataset.wk}:${b.dataset.id}`; ui.openStop.has(k) ? ui.openStop.delete(k) : ui.openStop.add(k); render(); },
  'toggle-done': b => { const k = `${b.dataset.wk}:${b.dataset.id}`; ui.openDone.has(k) ? ui.openDone.delete(k) : ui.openDone.add(k); render(); },
  // Schedule window: the arrow opens "Repeat only some topics"; "Show all topics" reveals the rest.
  'sched-toggle': b => { const open = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', open); $('#sched-topics').hidden = !open; },
  'sched-all': b => { const all = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', all);
    $('#modal').querySelectorAll('[data-more]:not(button)').forEach(el => { el.hidden = !all; });
    b.textContent = all ? 'Show fewer topics' : `Show all topics (${b.dataset.more} more)`; },
  'schedule-task': b => { const t = findTask(b.dataset.wk, b.dataset.id); if (t) scheduleForm(b.dataset.wk, t); },
  'edit-sub': b => { const t = findTask(b.dataset.wk, b.dataset.id); if (t && t.subtopics[+b.dataset.i]) topicForm(b.dataset.wk, t, +b.dataset.i); },
  // Checking the whole task also checks all its subtopics. Unchecking it leaves them as they are.
  'toggle-item': b => commit(() => {
    const it = ensureDay(b.dataset.day).items.find(i => i.taskId === b.dataset.id);
    if (!it) return;
    it.done = !it.done;
    if (it.done) it.doneAt = new Date().toISOString(); else delete it.doneAt; // the time shown in History
    const t = findTask(weekOfDay(b.dataset.day), it.taskId);
    if (it.done && t) completeTopics(t, b.dataset.day);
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
    commit(() => { state.improvements = state.improvements.filter(x => x !== i); }, `Deleted "${i.title}".`); },
  // brainstorm
  'brain-pin': b => commit(() => { const x = state.brainstorms.find(y => y.id === b.dataset.id); x.pinned = !x.pinned; }),
  'brain-edit': b => { const x = state.brainstorms.find(y => y.id === b.dataset.id); if (x) brainForm(x); },
  'brain-archive': b => { const x = state.brainstorms.find(y => y.id === b.dataset.id);
    if (x.archived) commit(() => { x.archived = false; });
    else commit(() => { x.archived = true; x.pinned = false; }, `Archived "${x.title}".`); },
  'brain-del': b => { const x = state.brainstorms.find(y => y.id === b.dataset.id);
    commit(() => { state.brainstorms = state.brainstorms.filter(y => y !== x); }, `Deleted "${x.title}".`); }
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || !state) return;
  if (b.dataset.act === 'quick-idea') { actions['quick-idea'](); return; }
  e.preventDefault();
  actions[b.dataset.act] && actions[b.dataset.act](b);
});
// The pop-up closes only when the click both starts and ends on the dark background.
// So selecting text with the mouse and releasing it outside the pop-up does nothing.
let pressedOnBackdrop = false;
$('#modal').addEventListener('pointerdown', e => { pressedOnBackdrop = e.target.id === 'modal'; });
$('#modal').addEventListener('click', e => {
  if (e.target.id === 'modal' && pressedOnBackdrop) askCloseModal();
  pressedOnBackdrop = false;
});
// Schedule window: show the day chips only for "Selected days"; when the whole task repeats, hide the per-topic choices.
$('#modal').addEventListener('change', e => {
  const rep = e.target.closest('[data-rep]');
  if (!rep || !e.target.name.endsWith('-mode')) return;
  const mode = e.target.value;
  rep.querySelector('[data-days]').hidden = mode !== 'days';
  if (rep.dataset.rep !== 'task') return;
  const m = $('#modal'), show = (sel, on) => { const el = m.querySelector(sel); if (el) el.hidden = !on; };
  show('[data-when]', mode !== 'none');
  show('[data-topic-note]', mode !== 'none');
  const tog = m.querySelector('.sched-toggle');
  if (tog) { tog.disabled = mode !== 'none'; show('[data-topic-body]', mode === 'none' && tog.getAttribute('aria-expanded') === 'true'); }
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || $('#modal').hidden) return;
  if ($('#modal').querySelector('.confirm-close')) keepEditing(); else askCloseModal();
});

document.addEventListener('submit', e => {
  const f = e.target;
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f).entries());
  Object.keys(v).forEach(k => { if (typeof v[k] === 'string' && !/subtopics|description|notes|stoppedAt|problem|proposal|content/.test(k)) v[k] = v[k].trim(); });
  if (f.dataset.form === 'modal' && modalSave) {
    const missing = modalSave.fields.filter(x => x.required && !String(v[x.key] || '').trim());
    if (missing.length) { const er = $('#merr'); er.textContent = `Please fill in: ${missing.map(x => x.label).join(', ')}.`; er.hidden = false; return; }
    const fd = new FormData(f); // for fields with several values (the day checkboxes)
    const problem = modalSave.check && modalSave.check(fd);
    if (problem) { const er = $('#merr'); er.textContent = problem; er.hidden = false; return; }
    const { onSave } = modalSave;
    closeModal();
    onSave(v, fd);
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
  } else if (f.dataset.form === 'chat') {
    sendChat(v.content || '');
  } else if (f.dataset.form === 'brain') {
    if (!v.title) { const er = $('#brain-err'); er.textContent = 'Please write a title.'; er.hidden = false; $('#brain-title').focus(); return; }
    const content = (v.content || '').trim();
    f.reset();
    ui.brainColor = 'gray';
    commit(() => { state.brainstorms.push({ id: uid(), title: v.title, content, color: bcolor(v.color)[0], pinned: false, archived: false, created: new Date().toISOString() }); });
    toast(`Saved "${v.title}".`);
    const t = $('#brain-title'); if (t) t.focus();
  }
});
// Brainstorm: the search box filters the cards as you type; the chosen color is kept if the page redraws.
document.addEventListener('input', e => {
  if (e.target.id === 'brain-search') { ui.brainSearch = e.target.value; const r = $('#brain-results'); if (r) r.innerHTML = brainResults(); }
  if (e.target.name === 'color' && e.target.closest('[data-form="brain"]')) ui.brainColor = e.target.value;
});
// Ctrl + Enter in the "New idea" box saves it.
document.addEventListener('keydown', e => {
  const f = e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.closest && e.target.closest('form[data-form="brain"]');
  if (f) { e.preventDefault(); f.requestSubmit(); }
});

// Chat: Enter sends, Shift + Enter makes a new line. (isComposing = still typing an accent.)
document.addEventListener('keydown', e => {
  if (e.target.id !== 'chat-input' || e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault(); e.target.form.requestSubmit();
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
