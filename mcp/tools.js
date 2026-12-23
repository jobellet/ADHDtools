// tools.js — the MCP/REST/CLI tools: read the app's data from the Drive backup, and queue
// changes in the inbox file. Reuses the app's own code (core/) so the rules stay the same:
// same scheduler, same "never double-book" check, same task model.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { BACKUP_FILENAME } from './store.js';
import { STORAGE_READ } from './coverage.js';

// The scheduler reads calendar events from localStorage: give it an in-memory one,
// filled from the backup before each call. Set it before core/ is imported.
const memory = new Map();
globalThis.localStorage = {
  getItem: k => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: k => memory.delete(k),
  clear: () => memory.clear(),
  key: i => [...memory.keys()][i] ?? null,
  get length() { return memory.size; },
};
const scheduler = await import('../core/scheduler.js');
const { isPassiveOrAllDay } = await import('../core/task-model.js');
const { migrateRoutinesList } = await import('../core/routine-events.js');
const { alarmSettings, normalizeAlarm, planAlarms, slotsFromBlocks } = await import('../core/alarms.js');
const ops = await import('../core/assistant-ops.js');
const { OPS, INBOX_FILENAME, APPLIED_KEY, makeOp, planOp, applyEffects, pendingOps, emptyInbox, clock, localDate, entityVersion } = ops;

// The app's default settings (shell/config.js), so an unchanged setup plans the same day.
function appDefaults() {
  const sandbox = { window: {}, localStorage: { getItem: () => null, setItem() {} }, console };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../shell/config.js', import.meta.url), 'utf8'), sandbox);
  return { ...(sandbox.window.ConfigManager?.DEFAULT_CONFIG || {}) };
}
const DEFAULTS = appDefaults();

const toMinutes = hhmm => {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};
const asList = v => (Array.isArray(v) ? v : []);

export function timezoneInfo(now = new Date()) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const off = -now.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  const pad = n => String(n).padStart(2, '0');
  return { timezone, timezoneOffset: `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}` };
}

function isEventTombstoned(ev, deadIds) {
  if (!ev || !deadIds.size) return false;
  return [
    ev.id,
    ev.uid,
    ev.calendarUid,
    ev.calendarInstanceId,
    ev.gcalEventId,
    ev.calendarInstanceId ? `cal:${ev.calendarInstanceId}` : null,
    ev.calendarUid ? `cal:${ev.calendarUid}` : null,
    ev.uid ? `cal:${ev.uid}` : null,
    ev.id ? `cal:${ev.id}` : null,
    ev.gcalEventId ? `cal:${ev.gcalEventId}` : null,
  ].some(tok => tok && deadIds.has(tok));
}

function isCalendarTaskCopy(t) {
  return Boolean(t && (t.isCalendarEvent || isPassiveOrAllDay(t) || t.source === 'calendar' || t.source === 'calendar-import'));
}

// ---- scopes --------------------------------------------------------------------------------
export const TOOL_SCOPES = {
  get_overview: 'read',
  list_tasks: 'read',
  get_schedule: 'read',
  find_free_slots: 'read',
  list_routines: 'read',
  list_events: 'read',
  list_alarms: 'read',
  add_task: 'tasks:write',
  update_task: 'tasks:write',
  schedule_task: 'tasks:write',
  complete_task: 'tasks:write',
  delete_task: 'tasks:write',
  break_down_task: 'tasks:write',
  add_routine: 'routines:write',
  update_routine: 'routines:write',
  delete_routine: 'routines:write',
  fill_routine_calendar: 'routines:write',
  add_event: 'events:write',
  update_event: 'events:write',
  delete_event: 'events:write',
  set_alarms: 'tasks:write',
  set_alarm_settings: 'tasks:write',
  undo_change: 'write',
};

export function hasScope(grantedScopes, requiredScope) {
  if (!grantedScopes || !requiredScope) return true;
  const list = Array.isArray(grantedScopes) ? grantedScopes : String(grantedScopes).split(/[\s,]+/).filter(Boolean);
  if (!list.length) return false;
  const set = new Set(list);
  if (set.has('*')) return true;
  if (set.has(requiredScope)) return true;
  if (requiredScope.endsWith(':write') && set.has('write')) return true;
  return false;
}

// ---- state: backup + changes still waiting in the inbox ------------------------------------
export async function loadState(store, now = new Date()) {
  const backup = (await store.readJson(BACKUP_FILENAME))?.data || null;
  const inbox = (await store.readJson(INBOX_FILENAME))?.data || emptyInbox();
  const data = {};
  STORAGE_READ.forEach(k => { if (backup && k in backup) data[k] = backup[k]; });

  const config = { ...DEFAULTS, ...(data['adhd-tools-config'] || {}) };
  const activeUser = typeof data['adhd-active-user'] === 'string' ? data['adhd-active-user'] : null;
  const tombstones = asList(data['adhd-deleted-tasks']);
  const dead = new Set(tombstones.map(x => x?.id).filter(Boolean));
  const tasks = asList(data['adhd-unified-tasks']).filter(t => t && !dead.has(t.hash) && !dead.has(t.id));
  const routines = migrateRoutinesList(asList(data['adhd-tool-routines'])).filter(r => r && !dead.has(`routine:${r.id}`));
  const events = asList(data['adhd-calendar-events']).filter(ev => ev && !isEventTombstoned(ev, dead));
  const routineRuns = data['adhd-routine-runs'] || {};
  const audit = asList(data[APPLIED_KEY]).map(x => ({ ...x }));

  memory.clear();
  memory.set('adhd-calendar-events', JSON.stringify(events));
  memory.set('adhd-deleted-tasks', JSON.stringify(tombstones));

  const state = { backup, inbox, config, activeUser, routines, events, routineRuns, audit, now, tasks, tombstones, pending: [] };
  // Show the AI its own changes that the app has not applied yet (as the app would apply them).
  const waiting = pendingOps(inbox, data[APPLIED_KEY], now);
  waiting.forEach(op => {
    const plan = planOp(op, context(state, 'move'));
    if (plan.error) { state.pending.push({ op, error: plan.error }); return; }
    ({ tasks: state.tasks, tombstones: state.tombstones, routines: state.routines, events: state.events, config: state.config } = applyEffects(state, plan.effects, now));
    memory.set('adhd-calendar-events', JSON.stringify(state.events));
    memory.set('adhd-deleted-tasks', JSON.stringify(state.tombstones));
    state.audit.push({
      id: op.id,
      ...(op.idempotencyKey ? { idempotencyKey: op.idempotencyKey } : {}),
      tool: op.tool,
      at: op.createdAt,
      ok: true,
      message: plan.message,
      ...(plan.targetId ? { targetId: plan.targetId } : {}),
      ...(plan.targetKind ? { targetKind: plan.targetKind } : {}),
      ...(plan.before !== undefined ? { before: plan.before } : {}),
    });
    state.pending.push({ op, message: plan.message });
  });
  return state;
}

// Like the app: archived tasks are hidden; the plan shows the active profile, but busy
// times count every profile (TaskStore.getPendingTasks is not filtered by user).
const active = state => state.tasks.filter(t => !t.isArchived);
const mine = state => active(state).filter(t => !state.activeUser || !t.user || t.user === state.activeUser);
const overrides = state => ({
  ...state.config,
  tasks: active(state).filter(t => !t.completed),
  routines: state.routines,
  routineRuns: state.routineRuns,
  calendarEvents: state.events,
});

function context(state, onConflict) {
  const o = overrides(state);
  return {
    tasks: active(state),
    routines: state.routines,
    events: state.events,
    tombstones: state.tombstones,
    audit: state.audit,
    user: state.activeUser,
    onConflict,
    now: state.now,
    config: state.config,
    defaultMinutes: Number(state.config.defaultTaskMinutes) || 25,
    routineBufferPercent: Number(state.config.routineBufferPercent) || 10,
    findConflicts: args => scheduler.findConflicts({ ...args, overrides: o }),
    findNextFreeSlot: args => scheduler.findNextFreeSlot({ ...args, overrides: o }),
    findRoutineConflicts: (r, list, pct) => scheduler.findRoutineConflicts(r, list, pct),
  };
}

const SOUND_OF_STYLE = { intrusive: 'alarm', standard: 'notification', subtle: 'silent' };

// ---- views ---------------------------------------------------------------------------------
function taskView(t, now) {
  const overdue = !t.completed && t.deadline && !isPassiveOrAllDay(t) && new Date(t.deadline) < now;
  const view = {
    id: t.hash || t.id,
    name: t.name || t.text,
    minutes: t.durationMinutes,
    importance: t.importance,
    urgency: t.urgency,
    deadline: t.deadline || null,
    start: t.isFixed && typeof t.plannerDate === 'string' && t.plannerDate.length >= 16 ? t.plannerDate.slice(0, 16) : null,
    status: t.completed ? 'done' : (overdue ? 'overdue' : 'pending'),
    version: entityVersion(t),
  };
  if (t.isEvent) view.isEvent = true;
  if (t.recurrence) view.recurrence = t.recurrence;
  if (t.notes) view.notes = t.notes;
  if (t.location) view.location = t.location;
  if (t.dependency) view.waitsFor = t.dependency;
  if (t.parentId) view.stepOf = t.parentId;
  if (normalizeAlarm(t.alarm)) view.alarm = normalizeAlarm(t.alarm);
  return view;
}

function eventDuration(ev) {
  if (Number.isFinite(Number(ev?.durationMinutes)) && Number(ev.durationMinutes) > 0) return Math.round(Number(ev.durationMinutes));
  if (ev?.start && ev?.end && ev.start.length >= 16 && ev.end.length >= 16) {
    const s = new Date(ev.start);
    const e = new Date(ev.end);
    if (!Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime()) && e > s) {
      return Math.max(5, Math.round((e - s) / 60000));
    }
  }
  return null;
}

function eventView(ev) {
  const view = {
    id: ev.id || ev.uid,
    name: ev.title || ev.rawTitle || '(no title)',
    start: typeof ev.start === 'string' ? ev.start.slice(0, 16) : null,
    end: typeof ev.end === 'string' ? ev.end.slice(0, 16) : null,
    minutes: eventDuration(ev),
    allDay: Boolean(ev.isAllDay || (typeof ev.start === 'string' && ev.start.length === 10)),
    source: ev.gcalEventId ? 'google_calendar' : (ev.source || 'calendar'),
    gcalSynced: Boolean(ev.gcalEventId),
    localOverride: Boolean(ev.localOverride),
    notATask: Boolean(ev.notATask),
    version: entityVersion(ev),
  };
  if (ev.location) view.location = ev.location;
  if (ev.description) view.notes = ev.description;
  if (ev.recurrence) view.recurrence = ev.recurrence;
  if (normalizeAlarm(ev.alarm)) view.alarm = normalizeAlarm(ev.alarm);
  if (ev.routineId) {
    view.routineId = ev.routineId;
    if (ev.routineName) view.routineName = ev.routineName;
    if (ev.routineStepId) view.routineStepId = ev.routineStepId;
    if (ev.routineDate) view.routineDate = ev.routineDate;
  }
  return view;
}

function kindOf(task) {
  if (task.source === 'routine') return 'routine';
  if (task.source === 'calendar' || task.isCalendarEvent) return 'calendar_event';
  return task.isFixed && !task.autoPinned ? 'fixed' : 'auto-placed';
}

function schedule(state, dateStr) {
  const tz = timezoneInfo(state.now);
  const today = localDate(state.now);
  if (dateStr === today) {
    const pending = mine(state).filter(t => !t.completed && !isCalendarTaskCopy(t));
    const slots = scheduler.buildSchedule({ tasks: pending, now: state.now, config: overrides(state) });
    const placed = new Set(slots.map(s => s.task.hash));
    const open = new Set(pending.map(t => t.hash));
    const notPlaced = pending
      .filter(t => !placed.has(t.hash) && !isPassiveOrAllDay(t) && !(typeof t.plannerDate === 'string' && t.plannerDate.slice(0, 10) !== today))
      .map(t => ({ id: t.hash, name: t.name, minutes: t.durationMinutes,
        why: t.dependency && open.has(t.dependency) ? `waits for ${t.dependency}` : 'no free time left today' }));
    return {
      date: dateStr,
      ...tz,
      items: slots.map(s => ({
        start: clock(s.scheduledStart),
        end: clock(s.scheduledEnd),
        name: s.task.name || s.task.text,
        kind: kindOf(s.task),
        id: s.task.hash || s.task.routineId || null,
      })),
      notPlacedToday: notPlaced,
    };
  }
  const blocks = scheduler.getBusyBlocks(dateStr, overrides(state));
  return {
    date: dateStr,
    ...tz,
    items: blocks.map(b => ({
      start: clock(b.start),
      end: clock(b.end),
      name: b.name,
      kind: b.kind === 'task' ? 'fixed' : (b.kind === 'event' ? 'calendar_event' : b.kind),
      id: b.id,
    })),
    note: 'Only fixed items are shown for other days; flexible tasks are placed on the day itself.',
  };
}

// Next calendar events and fixed tasks in the coming days (routines left out: they repeat).
function upcoming(state, days = 7, max = 10) {
  const out = [];
  const nowMin = state.now.getHours() * 60 + state.now.getMinutes();
  for (let d = 0; d < days && out.length < max; d += 1) {
    const day = new Date(state.now.getFullYear(), state.now.getMonth(), state.now.getDate() + d);
    const dateStr = localDate(day);
    scheduler.getBusyBlocks(dateStr, overrides(state))
      .filter(b => b.kind !== 'routine' && (d > 0 || b.end > nowMin))
      .forEach(b => out.push({ start: `${dateStr}T${clock(b.start)}`, end: clock(b.end), name: b.name, kind: b.kind === 'task' ? 'fixed task' : 'event', id: b.id }));
  }
  return out.slice(0, max);
}

function freeSlots(state, dateStr, minutes, fromTime = null, toTime = null) {
  const dayStart = toMinutes(state.config.dayStart) ?? 0;
  const dayEnd = toMinutes(state.config.dayEnd) ?? 24 * 60;
  const winStart = fromTime ? Math.max(dayStart, toMinutes(fromTime) ?? dayStart) : dayStart;
  const winEnd = toTime ? Math.min(dayEnd, toMinutes(toTime) ?? dayEnd) : dayEnd;
  const isToday = dateStr === localDate(state.now);
  const nowMin = state.now.getHours() * 60 + state.now.getMinutes();
  let cursor = Math.max(winStart, isToday ? Math.ceil(nowMin / 5) * 5 : winStart);
  const out = [];
  scheduler.getBusyBlocks(dateStr, overrides(state)).forEach(b => {
    const limit = Math.min(b.start, winEnd);
    if (limit - cursor >= minutes) out.push([cursor, limit]);
    cursor = Math.max(cursor, b.end);
  });
  if (winEnd - cursor >= minutes) out.push([cursor, winEnd]);
  return out.filter(([a, b]) => b - a >= minutes).map(([a, b]) => ({ start: `${dateStr}T${clock(a)}`, end: clock(b), minutes: b - a }));
}

// ---- tools ---------------------------------------------------------------------------------
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Day "YYYY-MM-DD" (default: today).' };
const TIME = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'Optional time "HH:MM".' };

const TOOL_TITLES = {
  get_overview: 'Get Day Overview',
  list_tasks: 'List Tasks',
  get_schedule: 'Get Day Schedule',
  find_free_slots: 'Find Free Slots',
  list_routines: 'List Routines',
  list_events: 'List Calendar Events',
  list_alarms: 'List Alarms',
  add_task: 'Add Task',
  update_task: 'Update Task',
  schedule_task: 'Schedule Task',
  complete_task: 'Complete Task',
  delete_task: 'Delete Task',
  break_down_task: 'Break Down Task',
  add_routine: 'Add Routine',
  update_routine: 'Update Routine',
  delete_routine: 'Delete Routine',
  fill_routine_calendar: 'Fill Routine Into Calendar',
  add_event: 'Add Calendar Event',
  update_event: 'Update Calendar Event',
  delete_event: 'Delete Calendar Event',
  set_alarms: 'Set Alarms',
  set_alarm_settings: 'Set Alarm Settings',
  undo_change: 'Undo Assistant Change',
};

export const READ_TOOLS = {
  get_overview: {
    description: 'Start here. Today\'s date, time and timezone, the current and next item, upcoming events and fixed tasks (7 days), counts, day settings, recent agent changes (for undo), and pending inbox changes.',
    input: { type: 'object', properties: {} },
    run(state) {
      const today = localDate(state.now);
      const s = schedule(state, today);
      const nowClock = clock(state.now.getHours() * 60 + state.now.getMinutes());
      const tasks = mine(state).filter(t => !isCalendarTaskCopy(t)).map(t => taskView(t, state.now));
      return {
        now: `${today}T${nowClock}`,
        ...timezoneInfo(state.now),
        day: { start: state.config.dayStart, end: state.config.dayEnd, pauseBetweenTasksMinutes: state.config.bufferDurationMinutes, routineBufferPercent: state.config.routineBufferPercent },
        activeUser: state.activeUser || 'main',
        current: s.items.find(i => i.start <= nowClock && nowClock < i.end) || null,
        next: s.items.find(i => i.start > nowClock) || null,
        upcoming: upcoming(state),
        counts: {
          pending: tasks.filter(t => t.status !== 'done').length,
          overdue: tasks.filter(t => t.status === 'overdue').length,
          scheduledToday: s.items.length,
          notPlacedToday: s.notPlacedToday.length,
          routines: state.routines.length,
          events: state.events.length,
        },
        lastAppBackup: state.backup?.metadata?.exportedAt || null,
        waitingForApp: state.pending.map(p => ({ changeId: p.op.id, change: p.op.tool, at: p.op.createdAt, result: p.error ? `will fail: ${p.error}` : p.message })),
        appliedByApp: asList(state.backup?.[APPLIED_KEY]).slice(-10).map(x => ({ changeId: x.id, tool: x.tool, at: x.at, ok: x.ok, result: x.message, undoable: Boolean(x.before !== undefined || x.targetId) })),
        howChangesArrive: 'Your changes go to an inbox file on Google Drive. The app applies them when it is open (it checks every 2 minutes and when the user comes back to it), syncs events with Google Calendar if connected, then backs up again.',
      };
    },
  },
  list_tasks: {
    description: 'List real tasks (excludes Google Calendar events, which live in list_events). filter: pending (default), overdue, done, all.',
    input: {
      type: 'object',
      properties: {
        filter: { type: 'string', enum: ['pending', 'overdue', 'done', 'all'] },
        search: { type: 'string', maxLength: 100 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
    },
    run(state, { filter = 'pending', search = '', limit = 50 } = {}) {
      const q = search.toLowerCase();
      const list = mine(state)
        .filter(t => !t.isArchived && !isCalendarTaskCopy(t))
        .map(t => taskView(t, state.now))
        .filter(t => filter === 'all' || (filter === 'pending' ? t.status !== 'done' : t.status === filter))
        .filter(t => !q || String(t.name).toLowerCase().includes(q) || String(t.notes || '').toLowerCase().includes(q));
      return { count: list.length, tasks: list.slice(0, limit) };
    },
  },
  get_schedule: {
    description: 'The plan of a day: routines (with their buffer), calendar events, fixed tasks and, for today, the tasks the app places automatically.',
    input: { type: 'object', properties: { date: DATE } },
    run(state, { date } = {}) { return schedule(state, date || localDate(state.now)); },
  },
  find_free_slots: {
    description: 'Free time windows of a day that can hold `minutes` (auto-placed tasks move out of the way, so they do not count as busy). Optional fromTime/toTime ("HH:MM") narrow the search window.',
    input: { type: 'object', properties: { date: DATE, minutes: { type: 'integer', minimum: 5, maximum: 720 }, fromTime: TIME, toTime: TIME } },
    run(state, { date, minutes = 30, fromTime, toTime } = {}) {
      const day = date || localDate(state.now);
      return { date: day, ...timezoneInfo(state.now), minutes, free: freeSlots(state, day, minutes, fromTime, toTime) };
    },
  },
  list_alarms: {
    description: 'What will ring and when, for a day (default today, from now on): each ring with its item, whether it comes before the start, at the start or at the end, its sound, and whether it is the item\'s own setting or the default. Also the rings silenced by quiet hours, and the current defaults and quiet hours.',
    input: { type: 'object', properties: { date: DATE } },
    run(state, { date } = {}) {
      const today = localDate(state.now);
      const day = date || today;
      const settings = alarmSettings(state.config);
      const dayStart = new Date(`${day}T00:00:00`);
      let slots;
      if (day === today) {
        const pending = mine(state).filter(t => !t.completed && !isCalendarTaskCopy(t));
        slots = scheduler.buildSchedule({ tasks: pending, now: state.now, config: overrides(state) }).map(s => ({
          task: s.task,
          startTime: new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate(), 0, s.scheduledStart),
          endTime: new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate(), 0, s.scheduledEnd),
        }));
      } else {
        slots = slotsFromBlocks(scheduler.getBusyBlocks(day, overrides(state)), day);
      }
      const from = day === today ? state.now : new Date(dayStart.getTime() - 1);
      const rings = planAlarms({ slots, now: from, config: state.config, settings, horizonHours: 48, includeQuiet: true })
        .filter(a => localDate(new Date(a.at)) === day)
        .map(a => ({
          at: `${day}T${clock(new Date(a.at).getHours() * 60 + new Date(a.at).getMinutes())}`,
          name: a.name,
          id: a.itemKind === 'routine' ? String(a.slot.task.routineId || a.slot.task.hash) : (a.slot.task.hash || null),
          itemKind: a.itemKind,
          rings: a.kind === 'before' ? `${a.minutes} min before the start` : (a.kind === 'start' ? 'at the start' : 'at the end'),
          sound: SOUND_OF_STYLE[a.style || state.config.notificationStyle] || 'alarm',
          setBy: a.custom ? 'item' : 'default',
          quiet: a.quiet,
        }));
      const strip = ({ quiet, ...ring }) => ring;
      return {
        date: day,
        ...timezoneInfo(state.now),
        alarmsOn: state.config.desktopNotifications !== false,
        rings: rings.filter(r => !r.quiet).map(strip),
        silencedByQuietHours: rings.filter(r => r.quiet).map(strip),
        defaults: settings.defaults,
        quietHours: settings.quietHours,
      };
    },
  },
  list_routines: {
    description: 'The user\'s routines: ids, steps (with ids and durations), start time, weekdays (numbers 0..6 and names), booked time (steps + buffer), and version.',
    input: { type: 'object', properties: {} },
    run(state) {
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const bufferPercent = Number(state.config.routineBufferPercent) || 10;
      return {
        ...timezoneInfo(state.now),
        bufferPercent,
        routines: state.routines.map(r => ({
          id: r.id,
          name: r.name,
          start: r.startTime || null,
          weekDays: (r.weekDays || []).map(Number),
          days: (r.weekDays || []).map(d => days[Number(d)]),
          steps: (r.tasks || []).map(s => ({
            ...(s.id ? { id: s.id } : {}),
            name: s.name,
            minutes: Number(s.duration) || 0,
            ...(s.location ? { location: s.location } : {}),
            ...(s.notes ? { notes: s.notes } : {}),
          })),
          showStepsInDayView: r.showTasksInDayView !== false,
          syncToCalendar: Boolean(r.syncToCalendar),
          bookedMinutes: scheduler.routineBookedMinutes(r, bufferPercent),
          ...(normalizeAlarm(r.alarm) ? { alarm: normalizeAlarm(r.alarm) } : {}),
          version: entityVersion(r),
        })),
      };
    },
  },
  list_events: {
    description: 'List calendar events (Google Calendar, ICS imports, and assistant events; never treated as tasks) in a date range. Defaults to today + 14 days.',
    input: {
      type: 'object',
      properties: {
        from: DATE,
        to: DATE,
        search: { type: 'string', maxLength: 100 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
    },
    run(state, { from, to, search = '', limit = 100 } = {}) {
      const startDate = from || localDate(state.now);
      const endDate = to || localDate(new Date(state.now.getFullYear(), state.now.getMonth(), state.now.getDate() + 14));
      const q = search.toLowerCase();
      const calEvents = state.events
        .filter(ev => ev && ev.start)
        .filter(ev => {
          const d = ev.start.slice(0, 10);
          return d >= startDate && d <= endDate;
        })
        .map(eventView);
      const taskEvents = mine(state)
        .filter(t => !t.isArchived && t.isEvent && !isCalendarTaskCopy(t) && typeof t.plannerDate === 'string')
        .filter(t => {
          const d = t.plannerDate.slice(0, 10);
          return d >= startDate && d <= endDate;
        })
        .map(t => ({
          id: t.hash || t.id,
          name: t.name || t.text,
          start: t.plannerDate.slice(0, 16),
          end: null,
          minutes: t.durationMinutes,
          allDay: false,
          source: 'app_task_event',
          gcalSynced: false,
          localOverride: true,
          notATask: false,
          version: entityVersion(t),
          ...(t.location ? { location: t.location } : {}),
          ...(t.notes ? { notes: t.notes } : {}),
          ...(t.recurrence ? { recurrence: t.recurrence } : {}),
        }));
      const combined = [...calEvents, ...taskEvents]
        .filter(ev => !q || String(ev.name).toLowerCase().includes(q) || String(ev.notes || '').toLowerCase().includes(q) || String(ev.location || '').toLowerCase().includes(q))
        .sort((a, b) => String(a.start).localeCompare(String(b.start)));
      return { from: startDate, to: endDate, ...timezoneInfo(state.now), count: combined.length, events: combined.slice(0, limit) };
    },
  },
};

const DESTRUCTIVE_TOOLS = new Set(['delete_task', 'delete_routine', 'delete_event']);
const IDEMPOTENT_TOOLS = new Set(['update_task', 'schedule_task', 'complete_task', 'update_routine', 'update_event', 'undo_change']);

export function listTools() {
  const read = Object.entries(READ_TOOLS).map(([name, t]) => ({
    name,
    title: TOOL_TITLES[name] || name,
    description: t.description,
    inputSchema: t.input,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }));
  const write = Object.entries(OPS).map(([name, t]) => ({
    name,
    title: TOOL_TITLES[name] || name,
    description: `${t.description} Supports dryRun=true to preview. The change reaches the app at its next sync.`,
    inputSchema: t.input,
    annotations: {
      readOnlyHint: false,
      destructiveHint: DESTRUCTIVE_TOOLS.has(name),
      idempotentHint: IDEMPOTENT_TOOLS.has(name),
      openWorldHint: false,
    },
  }));
  return [...read, ...write];
}

// ---- resources & prompts -------------------------------------------------------------------
export function listResources() {
  return [
    { uri: 'adhd://overview', name: 'Day Overview', description: 'Current date/time, active/next item, counts, and pending assistant changes.', mimeType: 'application/json' },
    { uri: 'adhd://today', name: 'Today Schedule', description: 'Full timeline for today including routines, events, and auto-placed tasks.', mimeType: 'application/json' },
    { uri: 'adhd://routines', name: 'Routines', description: 'All recurring routines, steps, weekdays, and booked durations.', mimeType: 'application/json' },
    { uri: 'adhd://events', name: 'Upcoming Events', description: 'Calendar events for the next 14 days.', mimeType: 'application/json' },
  ];
}

export async function readResource(store, uri, now = new Date()) {
  const state = await loadState(store, now);
  let data;
  if (uri === 'adhd://overview') data = READ_TOOLS.get_overview.run(state);
  else if (uri === 'adhd://today') data = READ_TOOLS.get_schedule.run(state, { date: localDate(now) });
  else if (uri === 'adhd://routines') data = READ_TOOLS.list_routines.run(state);
  else if (uri === 'adhd://events') data = READ_TOOLS.list_events.run(state, {});
  else return { error: `Unknown resource "${uri}".`, code: 'NOT_FOUND' };
  return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }] };
}

export function listPrompts() {
  return [
    { name: 'morning_briefing', description: 'Concise ADHD-friendly briefing of today: current/next item, routines, events, and top 1–3 priorities.', arguments: [] },
    { name: 'plan_my_day', description: 'Review free slots and unscheduled tasks to build a realistic, buffer-friendly plan without double-booking.', arguments: [] },
    { name: 'adjust_routine', description: 'Preview and safely adjust a routine (start time, weekdays, or steps) while checking overlaps.', arguments: [{ name: 'goal', description: 'What the user wants to change in their routine.', required: false }] },
  ];
}

export function getPrompt(name, args = {}) {
  if (name === 'morning_briefing') {
    return {
      description: 'ADHD-friendly morning briefing',
      messages: [{ role: 'user', content: { type: 'text', text: 'Call get_overview and get_schedule. Give me a calm, short briefing: (1) what is happening right now or next, (2) today\'s events and routines, and (3) the single best next step to start with.' } }],
    };
  }
  if (name === 'plan_my_day') {
    return {
      description: 'Realistic day planning without double-booking',
      messages: [{ role: 'user', content: { type: 'text', text: 'Call get_overview, get_schedule, list_tasks (pending), and find_free_slots. Suggest a realistic plan that respects buffers and breaks any overwhelming task into 15–30 min steps with break_down_task. Confirm before booking fixed times.' } }],
    };
  }
  if (name === 'adjust_routine') {
    return {
      description: 'Preview and update a routine safely',
      messages: [{ role: 'user', content: { type: 'text', text: `Call list_routines first to get the current routine id, steps, and version. Preview the change with update_routine (dryRun: true) before applying it. User request: ${args.goal || '(ask what they want to adjust)'}` } }],
    };
  }
  return { error: `Unknown prompt "${name}".` };
}

// Writes go one at a time (read inbox → add op → write inbox).
let queue = Promise.resolve();

export async function callTool(store, name, args = {}, now = new Date(), { scopes } = {}) {
  const requiredScope = TOOL_SCOPES[name];
  if (READ_TOOLS[name]) {
    if (!hasScope(scopes, requiredScope)) {
      return { error: `Permission denied: "${name}" requires scope "${requiredScope}".`, code: 'FORBIDDEN_SCOPE', details: { requiredScope } };
    }
    const problems = ops.validate(args, READ_TOOLS[name].input);
    if (problems.length) return { error: problems.join('; '), code: 'VALIDATION_ERROR', details: { problems } };
    return { result: READ_TOOLS[name].run(await loadState(store, now), args) };
  }
  if (!OPS[name]) return { error: `Unknown tool "${name}".`, code: 'UNKNOWN_TOOL' };

  if (name !== 'undo_change' && !hasScope(scopes, requiredScope)) {
    return { error: `Permission denied: "${name}" requires scope "${requiredScope}".`, code: 'FORBIDDEN_SCOPE', details: { requiredScope } };
  }
  if (name === 'undo_change' && scopes && !hasScope(scopes, 'read')) {
    return { error: 'Permission denied: read/write scope required.', code: 'FORBIDDEN_SCOPE', details: { requiredScope: 'write' } };
  }

  const job = queue.then(async () => {
    const built = makeOp(name, args, now);
    if (built.error) return { error: built.error, code: built.code || 'VALIDATION_ERROR', details: built.details };

    const state = await loadState(store, now);

    // Enforce domain write scope on undo_change based on the target change's original tool.
    if (name === 'undo_change' && scopes) {
      const targetEntry = state.audit.find(a => a && a.id === args?.changeId);
      const targetScope = targetEntry ? TOOL_SCOPES[targetEntry.tool] : 'write';
      if (!hasScope(scopes, targetScope || 'write')) {
        return { error: `Permission denied: undoing "${targetEntry?.tool || args?.changeId}" requires scope "${targetScope || 'write'}".`, code: 'FORBIDDEN_SCOPE', details: { requiredScope: targetScope || 'write' } };
      }
    }

    // Idempotency check across applied ledger and pending inbox ops (skipped for dryRun).
    if (!args?.dryRun && args?.idempotencyKey) {
      const existingApplied = asList(state.backup?.[APPLIED_KEY]).find(x => x && x.idempotencyKey === args.idempotencyKey);
      if (existingApplied) {
        return { result: { ok: true, deduplicated: true, changeId: existingApplied.id, message: existingApplied.message, note: 'Already applied for this idempotencyKey.' } };
      }
      const existingPending = state.pending.find(p => p.op?.idempotencyKey === args.idempotencyKey);
      if (existingPending) {
        return { result: { ok: true, deduplicated: true, changeId: existingPending.op.id, message: existingPending.message, note: 'Already queued for this idempotencyKey.' } };
      }
    }

    const plan = planOp(built.op, context(state, 'refuse'));
    if (plan.error) return { error: plan.error, code: plan.code || 'OP_FAILED', details: plan.details };

    const { message, effects, before, targetId, targetKind, ...meta } = plan;
    if (args?.dryRun) {
      return {
        result: {
          ok: true,
          dryRun: true,
          message,
          effects,
          ...meta,
          note: 'Preview only. Nothing was queued.',
        },
      };
    }

    const applied = state.backup?.[APPLIED_KEY];
    const inbox = { ...emptyInbox(), ops: [...pendingOps(state.inbox, applied, now), built.op] };
    await store.writeJson(INBOX_FILENAME, inbox);
    return {
      result: {
        ok: true,
        message,
        ...meta,
        changeId: built.op.id,
        note: 'Queued. The app applies it at its next sync.',
      },
    };
  });
  queue = job.catch(() => {});
  return job;
}
