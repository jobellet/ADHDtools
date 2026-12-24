// assistant-ops.js — the changes an outside AI assistant may make to the user's data.
// One definition per change ("op"): its input schema (shown to the AI as an MCP tool)
// and what it does to tasks, routines and calendar events. Used by BOTH sides so they never disagree:
//   - mcp/server.js       checks the op, previews it, and writes it to the Drive inbox file
//   - features/assistant/assistant-inbox.js (the app) applies it for real
// Pure: no DOM, no storage. Time checks come in through `ctx` (UnifiedScheduler functions).
import { createTask, updateTask, markTaskCompleted } from './task-model.js';
import { normalizeRoutineStep, planRoutineMaterialization } from './routine-events.js';
import { ALARM_KINDS, ALARM_SOUNDS, alarmSettings, normalizeAlarm } from './alarms.js';

export const INBOX_FILENAME = 'adhd-tools-assistant-inbox.json';
export const APPLIED_KEY = 'adhd-assistant-applied'; // ledger of applied op ids (app side)
export const INBOX_KIND = 'assistant-inbox';
export const OP_MAX_AGE_DAYS = 30; // older ops are dropped, never applied
const MAX_STEPS = 20;
const MAX_ROUTINE_STEPS = 30;

const START_RE = '^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}';
const DATE_RE = '^\\d{4}-\\d{2}-\\d{2}';
const TIME_RE = '^([01]\\d|2[0-3]):[0-5]\\d$';

// Common optional safety fields accepted by every write op.
const COMMON_WRITE = {
  dryRun: { type: 'boolean', description: 'If true, preview the change and conflict checks without saving.' },
  idempotencyKey: { type: 'string', minLength: 1, maxLength: 120, description: 'Optional client key so retries never apply the change twice.' },
};
const EXPECTED_VERSION = { type: 'string', minLength: 1, maxLength: 64, description: 'Version from the last read; refuses if the item changed since.' };

// When an item rings (core/alarms.js). The object replaces the whole alarm setting of the item.
const ALARM_PROPS = {
  beforeMinutes: { type: 'array', maxItems: 3, items: { type: 'integer', minimum: 1, maximum: 1440 }, description: 'Ring this many minutes before the start, to get ready. Up to 3 values, e.g. [10] or [60, 10]. [] = never before.' },
  atStart: { type: 'boolean', description: 'Ring when it starts.' },
  atEnd: { type: 'boolean', description: 'Ring when it should be finished.' },
  sound: { type: ['string', 'null'], enum: [...ALARM_SOUNDS, null], description: '"alarm" rings until stopped, "notification" one sound, "silent" no sound. null = the user\'s usual sound.' },
  evenInQuietHours: { type: 'boolean', description: 'true = ring during the quiet hours too. Default false.' },
};
const ALARM = {
  type: ['object', 'null'],
  properties: ALARM_PROPS,
  description: 'When this item rings. Fields you leave out are off: {"atEnd": true} rings only at the end; {"beforeMinutes": [10]} only 10 min before; {"atStart": true, "atEnd": true} at both; {"atStart": false, "atEnd": false} never rings. null = back to the user\'s default for this kind of item (see list_alarms).',
};

// Task fields an op may write, shared by add_task and update_task.
const TASK_INPUT = {
  name: { type: 'string', minLength: 1, maxLength: 200, description: 'What to do, short (e.g. "Call the dentist").' },
  minutes: { type: 'integer', minimum: 5, maximum: 720, description: 'How long it takes, in minutes.' },
  importance: { type: 'integer', minimum: 1, maximum: 10, description: '1 (not important) to 10 (very important).' },
  urgency: { type: 'integer', minimum: 1, maximum: 10, description: '1 (can wait) to 10 (very urgent). Leave out to derive it from the deadline.' },
  deadline: { type: ['string', 'null'], pattern: DATE_RE, description: 'Due date "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM". A start time is NOT a deadline. null = no deadline.' },
  start: { type: ['string', 'null'], pattern: START_RE, description: 'Fixed start "YYYY-MM-DDTHH:MM" (local time). Leave out to let the app place the task in a free slot. null = unfix.' },
  isEvent: { type: 'boolean', description: 'Set true only for app-level appointments stored as tasks; prefer add_event for calendar events.' },
  recurrence: { type: ['string', 'null'], enum: ['none', 'daily', 'weekdays', 'weekly', null], description: 'Repeat pattern: "none", "daily", "weekdays", or "weekly".' },
  notes: { type: 'string', maxLength: 2000, description: 'Extra details.' },
  location: { type: 'string', maxLength: 200, description: 'Where it happens.' },
  alarm: ALARM,
};
const ID = { type: 'string', minLength: 1, description: 'Item id (from list_tasks, list_events, list_routines, or get_schedule).' };

// ---- time & version helpers -----------------------------------------------------------------
const pad = n => String(n).padStart(2, '0');
export const clock = minutes => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;
export const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const normStart = s => s.replace(' ', 'T').slice(0, 16);
const startParts = start => ({ dateStr: start.slice(0, 10), minutes: Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16)) });
const toMinutes = hhmm => {
  if (typeof hhmm !== 'string' || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h >= 0 && h < 24 && m >= 0 && m < 60 ? h * 60 + m : null;
};

function addMinutesToStart(start, minutes) {
  const { dateStr, minutes: startMin } = startParts(start);
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 0, startMin + minutes);
  return `${localDate(dt)}T${clock(dt.getHours() * 60 + dt.getMinutes())}`;
}

function eventDurationMinutes(ev) {
  if (Number.isFinite(Number(ev?.durationMinutes)) && Number(ev.durationMinutes) > 0) {
    return Math.round(Number(ev.durationMinutes));
  }
  if (ev?.start && ev?.end && ev.start.length >= 16 && ev.end.length >= 16) {
    const s = new Date(ev.start);
    const e = new Date(ev.end);
    if (!Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime()) && e > s) {
      return Math.max(5, Math.round((e - s) / 60000));
    }
  }
  return 60;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// Short deterministic FNV-1a hex version for optimistic concurrency across MCP reads and writes.
export function entityVersion(obj) {
  if (!obj || typeof obj !== 'object') return '0';
  const relevant = obj.tasks && Array.isArray(obj.tasks) && 'startTime' in obj
    ? { id: obj.id, name: obj.name, startTime: obj.startTime, weekDays: obj.weekDays, tasks: obj.tasks, showTasksInDayView: obj.showTasksInDayView, ...(obj.alarm ? { alarm: obj.alarm } : {}), updatedAt: obj.updatedAt || null }
    : obj.isCalendarEvent || ('start' in obj && 'title' in obj)
      ? { id: obj.id, title: obj.title, start: obj.start, end: obj.end, location: obj.location || '', description: obj.description || '', isFixed: obj.isFixed !== false, notATask: Boolean(obj.notATask), recurrence: obj.recurrence || null, ...(obj.alarm ? { alarm: obj.alarm } : {}), localOverride: Boolean(obj.localOverride), updatedAt: obj.updatedAt || null }
      : { hash: obj.hash || obj.id, name: obj.name || obj.text, durationMinutes: obj.durationMinutes, importance: obj.importance, urgency: obj.urgency, deadline: obj.deadline || null, plannerDate: obj.plannerDate || null, isFixed: Boolean(obj.isFixed), isEvent: Boolean(obj.isEvent), recurrence: obj.recurrence || null, notes: obj.notes || '', location: obj.location || '', ...(obj.alarm ? { alarm: obj.alarm } : {}), completed: Boolean(obj.completed), isArchived: Boolean(obj.isArchived), updatedAt: obj.updatedAt || null };
  const str = JSON.stringify(relevant);
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `v${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function newId(prefix = 'a') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

function err(code, message, details = {}) {
  return { error: message, code, details };
}

function findTask(tasks, id) {
  return (tasks || []).find(t => t && (t.hash === id || t.id === id)) || null;
}

function findRoutine(routines, id) {
  return (routines || []).find(r => r && (String(r.id) === String(id))) || null;
}

function eventTokens(ev) {
  if (!ev) return [];
  return [
    ev.id,
    ev.uid,
    ev.calendarUid,
    ev.calendarInstanceId,
    ev.gcalEventId,
    ev.hash,
  ].filter(Boolean).map(String);
}

function findEvent(events, id) {
  const needle = String(id);
  return (events || []).find(ev => eventTokens(ev).includes(needle)) || null;
}

function closestMatches(list, query, labelFn, idFn) {
  const q = String(query || '').toLowerCase().trim();
  const tokens = q.split(/\s+/).filter(Boolean);
  return (list || [])
    .map(item => {
      const label = String(labelFn(item) || '');
      const id = String(idFn(item) || '');
      const low = label.toLowerCase();
      let score = 0;
      if (id === q) score += 10;
      if (low === q) score += 8;
      if (low.includes(q) || q.includes(low)) score += 4;
      tokens.forEach(tok => { if (low.includes(tok)) score += 2; });
      return { id, name: label, score };
    })
    .filter(x => x.score > 0 || (list || []).length <= 5)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ id, name }) => ({ id, name }));
}

function checkVersion(item, expectedVersion, label) {
  if (!expectedVersion) return null;
  const currentVersion = entityVersion(item);
  if (currentVersion !== expectedVersion) {
    return err(
      'STALE_VERSION',
      `${label} changed since you read it (expected ${expectedVersion}, current ${currentVersion}). Re-read and retry with the new version.`,
      { expectedVersion, currentVersion, current: item }
    );
  }
  return null;
}

// Map op input fields to task fields.
function toTaskFields(input) {
  const out = {};
  if ('name' in input) { out.name = input.name.trim(); out.text = out.name; }
  if ('minutes' in input) out.durationMinutes = input.minutes;
  if ('importance' in input) out.importance = input.importance;
  if ('urgency' in input) out.urgency = input.urgency;
  if ('deadline' in input) out.deadline = input.deadline === null ? null : (input.deadline.length > 10 ? normStart(input.deadline) : input.deadline.slice(0, 10));
  if ('notes' in input) out.notes = input.notes;
  if ('location' in input) out.location = input.location;
  if ('alarm' in input) out.alarm = normalizeAlarm(input.alarm);
  if ('isEvent' in input) out.isEvent = Boolean(input.isEvent);
  if ('recurrence' in input) out.recurrence = input.recurrence && input.recurrence !== 'none' ? input.recurrence : null;
  if ('start' in input) {
    out.plannerDate = input.start === null ? null : normStart(input.start);
    out.isFixed = input.start !== null;
  }
  return out;
}

function suggestNextFreeSlots(dateStr, fromMinutes, durationMinutes, ignore, ctx, count = 3) {
  const out = [];
  let cursor = fromMinutes;
  for (let i = 0; i < count; i += 1) {
    const next = ctx.findNextFreeSlot({ dateStr, fromMinutes: cursor, durationMinutes, ignore });
    if (next === null || next === undefined) break;
    const slotStart = `${dateStr}T${clock(next)}`;
    if (!out.includes(slotStart)) out.push(slotStart);
    cursor = next + Math.max(15, durationMinutes);
  }
  return out;
}

// Check a fixed start against the day. Returns { start, note? } or { error, code, details }.
function placeStart(start, minutes, ignore, ctx) {
  const { dateStr, minutes: startMinutes } = startParts(start);
  if (!Number.isFinite(startMinutes) || startMinutes < 0 || startMinutes >= 24 * 60) {
    return err('VALIDATION_ERROR', `Invalid start time "${start}".`);
  }
  const clash = ctx.findConflicts({ dateStr, startMinutes, durationMinutes: minutes, ignore });
  if (!clash.length) return { start };
  const next = ctx.findNextFreeSlot({ dateStr, fromMinutes: startMinutes, durationMinutes: minutes, ignore });
  const names = clash.map(b => `"${b.name}" ${clock(b.start)}–${clock(b.end)}`).join(', ');
  if (ctx.onConflict === 'move' && next !== null) {
    return { start: `${dateStr}T${clock(next)}`, note: `${start.slice(11)} was taken by ${names}; moved to ${clock(next)}.` };
  }
  const nextFreeSlots = suggestNextFreeSlots(dateStr, startMinutes, minutes, ignore, ctx, 3);
  const hint = next === null ? 'No free slot left that day.' : `Next free time for ${minutes} min: ${dateStr}T${clock(next)}.`;
  return err(
    'TIME_CONFLICT',
    `That time is taken by ${names}. Nothing is ever booked on top of something else. ${hint}`,
    {
      requestedStart: start,
      durationMinutes: minutes,
      conflicts: clash.map(b => ({ id: b.id, kind: b.kind, name: b.name, start: `${dateStr}T${clock(b.start)}`, end: `${dateStr}T${clock(b.end)}` })),
      nextFreeSlots,
    }
  );
}

// ---- routine helpers ------------------------------------------------------------------------
function routineBookedMinutesFallback(routine, bufferPercent = 10) {
  const steps = (routine?.tasks || []).reduce((sum, s) => sum + (parseInt(s.duration, 10) || 0), 0);
  if (steps <= 0) return 0;
  const pct = Math.max(0, Number(bufferPercent) || 0);
  return Math.max(5, Math.ceil(steps * (1 + pct / 100)));
}

function checkRoutinePlacement(candidate, routines, bufferPercent, findRoutineConflicts) {
  if (typeof findRoutineConflicts !== 'function') return { ok: true };
  const conflicts = findRoutineConflicts(candidate, routines || [], bufferPercent);
  if (!conflicts.length) return { ok: true };
  const booked = routineBookedMinutesFallback(candidate, bufferPercent);
  const baseStart = toMinutes(candidate.startTime) ?? 0;
  let nextFreeStart = null;
  for (let m = baseStart + 5; m + booked <= 24 * 60; m += 5) {
    const probe = { ...candidate, startTime: clock(m) };
    if (!findRoutineConflicts(probe, routines || [], bufferPercent).length) {
      nextFreeStart = clock(m);
      break;
    }
  }
  const names = conflicts.map(r => `"${r.name}" (${r.startTime})`).join(', ');
  const hint = nextFreeStart ? `Next free start time on those weekdays: ${nextFreeStart}.` : 'Try moving it to a different time or fewer weekdays.';
  return err(
    'ROUTINE_CONFLICT',
    `Routine time overlaps with ${names}. ${hint}`,
    {
      conflicts: conflicts.map(r => ({ id: r.id, name: r.name, start: r.startTime, weekDays: r.weekDays })),
      nextFreeStart,
      bookedMinutes: booked,
    }
  );
}

function upcomingRoutineWarnings(candidate, ctx) {
  if (typeof ctx.findConflicts !== 'function') return [];
  const startMinutes = toMinutes(candidate.startTime);
  if (!Number.isFinite(startMinutes)) return [];
  const booked = routineBookedMinutesFallback(candidate, ctx.routineBufferPercent);
  const days = new Set((candidate.weekDays || []).map(Number));
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  const warnings = [];
  for (let d = 0; d < 7; d += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
    if (!days.has(day.getDay())) continue;
    const dateStr = localDate(day);
    const clash = ctx.findConflicts({ dateStr, startMinutes, durationMinutes: booked, ignore: [candidate.id] })
      .filter(b => b.kind !== 'routine');
    clash.forEach(b => warnings.push(`${dateStr}: overlaps "${b.name}" (${clock(b.start)}–${clock(b.end)})`));
  }
  return warnings;
}

const ROUTINE_STEP = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, description: 'Optional step id.' },
    name: { type: 'string', minLength: 1, maxLength: 200, description: 'Step name.' },
    minutes: { type: 'integer', minimum: 1, maximum: 480, description: 'Step length in minutes.' },
    location: { type: 'string', maxLength: 200, description: 'Optional location.' },
    notes: { type: 'string', maxLength: 1000, description: 'Optional step notes.' },
  },
  required: ['name', 'minutes'],
};

const ROUTINE_FIELDS = {
  name: { type: 'string', minLength: 1, maxLength: 120, description: 'Routine name (e.g. "Morning routine").' },
  start: { type: 'string', pattern: TIME_RE, description: 'Start time in 24h "HH:MM" (e.g. "07:00").' },
  weekDays: {
    type: 'array', minItems: 1, maxItems: 7,
    items: { type: 'integer', minimum: 0, maximum: 6 },
    description: 'Weekdays when this routine runs: 0=Sun, 1=Mon, ..., 6=Sat.',
  },
  steps: {
    type: 'array', minItems: 1, maxItems: MAX_ROUTINE_STEPS,
    items: ROUTINE_STEP,
    description: 'Ordered steps in the routine (Task/Event-compatible).',
  },
  showStepsInDayView: { type: 'boolean', description: 'Show individual steps in the day planner timeline (default true).' },
  syncToCalendar: { type: 'boolean', description: 'Pre-fill routine steps as individual day calendar events for the next 7 days.' },
  alarm: ALARM,
};

const EVENT_FIELDS = {
  name: { type: 'string', minLength: 1, maxLength: 200, description: 'Event title (e.g. "Dentist").' },
  start: { type: 'string', pattern: START_RE, description: 'Start time "YYYY-MM-DDTHH:MM" (local time).' },
  minutes: { type: 'integer', minimum: 5, maximum: 720, description: 'Duration in minutes.' },
  location: { type: 'string', maxLength: 200, description: 'Where it happens.' },
  notes: { type: 'string', maxLength: 2000, description: 'Extra details / description.' },
  recurrence: { type: ['string', 'null'], enum: ['none', 'daily', 'weekdays', 'weekly', null], description: 'Optional repeat pattern.' },
  alarm: ALARM,
};

// ---- the ops ------------------------------------------------------------------------------
// plan(input, op, ctx) → { effects, message, ...meta } or { error, code, details }.
export const OPS = {
  add_task: {
    description: 'Add a task. Without "start" the app places it in the next free slot by importance and urgency. With "start" it gets that fixed time (refused if the time is taken).',
    input: { type: 'object', properties: { ...TASK_INPUT, ...COMMON_WRITE }, required: ['name'] },
    assignIds: () => ({ task: newId('a') }),
    plan(input, op, ctx) {
      const fields = { deadline: null, ...toTaskFields(input) };
      const minutes = fields.durationMinutes || ctx.defaultMinutes || 25;
      let note = '';
      if (fields.plannerDate) {
        const placed = placeStart(fields.plannerDate, minutes, [], ctx);
        if (placed.error) return placed;
        fields.plannerDate = placed.start;
        note = placed.note || '';
      }
      const id = op.ids.task;
      const rawTask = { ...fields, durationMinutes: minutes, hash: id, id, ...(ctx.user ? { user: ctx.user } : {}), source: 'assistant', originalTool: 'assistant' };
      return {
        effects: [{ add: rawTask }],
        message: `Added "${fields.name}"${fields.plannerDate ? ` at ${fields.plannerDate.replace('T', ' ')}` : ''}. ${note}`.trim(),
        taskId: id,
        targetId: id,
        targetKind: 'task',
      };
    },
  },

  update_task: {
    description: 'Change a task: name, length, importance, urgency, deadline, fixed start, notes, location or alarm. Only the fields you send change.',
    input: { type: 'object', properties: { id: ID, ...TASK_INPUT, expectedVersion: EXPECTED_VERSION, ...COMMON_WRITE }, required: ['id'] },
    plan(input, op, ctx) {
      const task = findTask(ctx.tasks, input.id);
      if (!task) {
        return err('NOT_FOUND', `No task with id "${input.id}".`, {
          closestMatches: closestMatches(ctx.tasks, input.id, t => t.name || t.text, t => t.hash || t.id),
        });
      }
      const stale = checkVersion(task, input.expectedVersion, `Task "${task.name}"`);
      if (stale) return stale;
      const { id, expectedVersion, dryRun, idempotencyKey, ...rest } = input;
      const changes = toTaskFields(rest);
      if (!Object.keys(changes).length) return err('VALIDATION_ERROR', 'Nothing to change.');
      let note = '';
      const start = 'plannerDate' in changes ? changes.plannerDate : (task.isFixed ? task.plannerDate : null);
      if (start && start.length >= 16 && ('plannerDate' in changes || 'durationMinutes' in changes)) {
        const placed = placeStart(start, changes.durationMinutes || task.durationMinutes || 25, [task.hash, task.id], ctx);
        if (placed.error) return placed;
        changes.plannerDate = placed.start;
        changes.isFixed = true;
        note = placed.note || '';
      }
      const before = {};
      Object.keys(changes).forEach(k => { before[k] = task[k] ?? null; });
      if ('plannerDate' in changes && !('isFixed' in before)) before.isFixed = Boolean(task.isFixed);
      return {
        effects: [{ update: task.hash, changes }],
        message: `Updated "${changes.name || task.name}". ${note}`.trim(),
        taskId: task.hash,
        targetId: task.hash,
        targetKind: 'task',
        before,
      };
    },
  },

  schedule_task: {
    description: 'Give a task a fixed start time. Refused if the time is taken (the answer says the next free time). Use find_free_slots first.',
    input: { type: 'object', properties: { id: ID, start: { ...TASK_INPUT.start, type: 'string' }, expectedVersion: EXPECTED_VERSION, ...COMMON_WRITE }, required: ['id', 'start'] },
    plan(input, op, ctx) {
      return OPS.update_task.plan(input, op, ctx);
    },
  },

  complete_task: {
    description: 'Mark a task as done (only when the user says they finished it).',
    input: { type: 'object', properties: { id: ID, expectedVersion: EXPECTED_VERSION, ...COMMON_WRITE }, required: ['id'] },
    plan(input, op, ctx) {
      const task = findTask(ctx.tasks, input.id);
      if (!task) {
        return err('NOT_FOUND', `No task with id "${input.id}".`, {
          closestMatches: closestMatches(ctx.tasks, input.id, t => t.name || t.text, t => t.hash || t.id),
        });
      }
      const stale = checkVersion(task, input.expectedVersion, `Task "${task.name}"`);
      if (stale) return stale;
      if (task.completed) return { effects: [], message: `"${task.name}" was already done.`, taskId: task.hash, targetId: task.hash, targetKind: 'task' };
      return {
        effects: [{ complete: task.hash }],
        message: `Marked "${task.name}" as done.`,
        taskId: task.hash,
        targetId: task.hash,
        targetKind: 'task',
        before: { completed: false, completedAt: null },
      };
    },
  },

  delete_task: {
    description: 'Delete a task for good (it stays deleted on every device). Preview with dryRun first and ask the user.',
    input: { type: 'object', properties: { id: ID, expectedVersion: EXPECTED_VERSION, ...COMMON_WRITE }, required: ['id'] },
    plan(input, op, ctx) {
      const task = findTask(ctx.tasks, input.id);
      if (!task) {
        return err('NOT_FOUND', `No task with id "${input.id}".`, {
          closestMatches: closestMatches(ctx.tasks, input.id, t => t.name || t.text, t => t.hash || t.id),
        });
      }
      const stale = checkVersion(task, input.expectedVersion, `Task "${task.name}"`);
      if (stale) return stale;
      return {
        effects: [{ delete: task.hash }],
        message: `Deleted "${task.name}".`,
        taskId: task.hash,
        targetId: task.hash,
        targetKind: 'task',
        before: clone(task),
      };
    },
  },

  break_down_task: {
    description: 'Split a big task into small steps (15–30 min each is best for ADHD). The steps become tasks in this order (each waits for the one before) and keep the deadline and importance; the big task is archived.',
    input: {
      type: 'object',
      properties: {
        id: ID,
        steps: {
          type: 'array', minItems: 2, maxItems: MAX_STEPS,
          items: {
            type: 'object',
            properties: { name: TASK_INPUT.name, minutes: TASK_INPUT.minutes },
            required: ['name', 'minutes'],
          },
          description: 'The steps, in order.',
        },
        expectedVersion: EXPECTED_VERSION,
        ...COMMON_WRITE,
      },
      required: ['id', 'steps'],
    },
    assignIds: input => ({ steps: (input.steps || []).map(() => newId('s')) }),
    plan(input, op, ctx) {
      const parent = findTask(ctx.tasks, input.id);
      if (!parent) {
        return err('NOT_FOUND', `No task with id "${input.id}".`, {
          closestMatches: closestMatches(ctx.tasks, input.id, t => t.name || t.text, t => t.hash || t.id),
        });
      }
      const stale = checkVersion(parent, input.expectedVersion, `Task "${parent.name}"`);
      if (stale) return stale;
      if (parent.completed) return err('ALREADY_DONE', `"${parent.name}" is already done.`);
      const effects = input.steps.map((step, i) => {
        const id = op.ids.steps[i];
        return {
          add: {
            hash: id, id, name: step.name.trim(), text: step.name.trim(), durationMinutes: step.minutes,
            importance: parent.importance, urgency: parent.urgency, deadline: parent.deadline ?? null,
            dependency: i === 0 ? (parent.dependency || null) : op.ids.steps[i - 1],
            parentId: parent.hash, user: parent.user,
            notes: `Step ${i + 1}/${input.steps.length} of "${parent.name}"`,
            source: 'assistant', originalTool: 'assistant',
          },
        };
      });
      effects.push({ update: parent.hash, changes: { isArchived: true, archivedReason: 'split' } });
      return {
        effects,
        message: `Split "${parent.name}" into ${input.steps.length} steps.`,
        taskId: parent.hash,
        stepIds: op.ids.steps,
        targetId: parent.hash,
        targetKind: 'task',
        before: { isArchived: Boolean(parent.isArchived), archivedReason: parent.archivedReason || null, stepIds: op.ids.steps },
      };
    },
  },

  add_routine: {
    description: 'Create a recurring routine with ordered steps, start time ("HH:MM"), and weekdays (0=Sun..6=Sat). Refuses if it overlaps another routine.',
    input: {
      type: 'object',
      properties: { ...ROUTINE_FIELDS, ...COMMON_WRITE },
      required: ['name', 'start', 'weekDays', 'steps'],
    },
    assignIds: input => ({ routine: newId('r'), steps: (input.steps || []).map(() => newId('st')) }),
    plan(input, op, ctx) {
      const steps = input.steps.map((s, i) => normalizeRoutineStep({
        id: s.id || op.ids.steps?.[i] || newId('st'),
        name: s.name.trim(),
        duration: s.minutes,
        location: s.location || '',
        notes: s.notes || '',
      }, { id: op.ids.routine }, i));
      const weekDays = [...new Set(input.weekDays.map(Number))].sort((a, b) => a - b);
      const routine = {
        id: op.ids.routine,
        name: input.name.trim(),
        startTime: input.start,
        weekDays,
        tasks: steps,
        totalDuration: steps.reduce((sum, s) => sum + s.duration, 0),
        showTasksInDayView: input.showStepsInDayView !== false,
        syncToCalendar: Boolean(input.syncToCalendar),
        ...('alarm' in input ? { alarm: normalizeAlarm(input.alarm) } : {}),
        updatedAt: op.createdAt || new Date().toISOString(),
      };
      const check = checkRoutinePlacement(routine, ctx.routines, ctx.routineBufferPercent, ctx.findRoutineConflicts);
      if (check.error) return check;
      const warnings = upcomingRoutineWarnings(routine, ctx);
      const bookedMinutes = routineBookedMinutesFallback(routine, ctx.routineBufferPercent);
      return {
        effects: [{ addRoutine: routine }],
        message: `Added routine "${routine.name}" at ${routine.startTime} (${bookedMinutes} min booked incl. buffer).`,
        routineId: routine.id,
        bookedMinutes,
        warnings,
        targetId: routine.id,
        targetKind: 'routine',
      };
    },
  },

  update_routine: {
    description: 'Edit a routine: name, start time ("HH:MM"), weekdays (0=Sun..6=Sat), ordered steps, or showStepsInDayView. Refuses if it overlaps another routine.',
    input: {
      type: 'object',
      properties: {
        id: ID,
        name: ROUTINE_FIELDS.name,
        start: ROUTINE_FIELDS.start,
        weekDays: ROUTINE_FIELDS.weekDays,
        steps: ROUTINE_FIELDS.steps,
        showStepsInDayView: ROUTINE_FIELDS.showStepsInDayView,
        syncToCalendar: ROUTINE_FIELDS.syncToCalendar,
        alarm: ALARM,
        expectedVersion: EXPECTED_VERSION,
        ...COMMON_WRITE,
      },
      required: ['id'],
    },
    assignIds: input => ({ steps: (input.steps || []).map(() => newId('st')) }),
    plan(input, op, ctx) {
      const routine = findRoutine(ctx.routines, input.id);
      if (!routine) {
        return err('NOT_FOUND', `No routine with id "${input.id}".`, {
          closestMatches: closestMatches(ctx.routines, input.id, r => r.name, r => r.id),
        });
      }
      const stale = checkVersion(routine, input.expectedVersion, `Routine "${routine.name}"`);
      if (stale) return stale;
      const changes = {};
      if ('name' in input) changes.name = input.name.trim();
      if ('start' in input) changes.startTime = input.start;
      if ('weekDays' in input) changes.weekDays = [...new Set(input.weekDays.map(Number))].sort((a, b) => a - b);
      if ('showStepsInDayView' in input) changes.showTasksInDayView = Boolean(input.showStepsInDayView);
      if ('syncToCalendar' in input) changes.syncToCalendar = Boolean(input.syncToCalendar);
      if ('alarm' in input) changes.alarm = normalizeAlarm(input.alarm);
      if ('steps' in input) {
        changes.tasks = input.steps.map((s, i) => normalizeRoutineStep({
          id: s.id || op.ids.steps?.[i] || newId('st'),
          name: s.name.trim(),
          duration: s.minutes,
          location: s.location || '',
          notes: s.notes || '',
        }, routine, i));
        changes.totalDuration = changes.tasks.reduce((sum, s) => sum + s.duration, 0);
      }
      if (!Object.keys(changes).length) return err('VALIDATION_ERROR', 'Nothing to change.');
      changes.updatedAt = op.createdAt || new Date().toISOString();
      const draft = { ...routine, ...changes };
      const check = checkRoutinePlacement(draft, ctx.routines, ctx.routineBufferPercent, ctx.findRoutineConflicts);
      if (check.error) return check;
      const warnings = upcomingRoutineWarnings(draft, ctx);
      const bookedMinutes = routineBookedMinutesFallback(draft, ctx.routineBufferPercent);
      return {
        effects: [{ updateRoutine: routine.id, changes }],
        message: `Updated routine "${draft.name}" (${draft.startTime}, ${bookedMinutes} min booked incl. buffer).`,
        routineId: routine.id,
        bookedMinutes,
        warnings,
        targetId: routine.id,
        targetKind: 'routine',
        before: clone(routine),
      };
    },
  },

  delete_routine: {
    description: 'Delete a routine permanently. Preview with dryRun first and ask the user.',
    input: { type: 'object', properties: { id: ID, expectedVersion: EXPECTED_VERSION, ...COMMON_WRITE }, required: ['id'] },
    plan(input, op, ctx) {
      const routine = findRoutine(ctx.routines, input.id);
      if (!routine) {
        return err('NOT_FOUND', `No routine with id "${input.id}".`, {
          closestMatches: closestMatches(ctx.routines, input.id, r => r.name, r => r.id),
        });
      }
      const stale = checkVersion(routine, input.expectedVersion, `Routine "${routine.name}"`);
      if (stale) return stale;
      return {
        effects: [{ deleteRoutine: routine.id }],
        message: `Deleted routine "${routine.name}".`,
        routineId: routine.id,
        targetId: routine.id,
        targetKind: 'routine',
        before: clone(routine),
      };
    },
  },

  fill_routine_calendar: {
    description: 'Pre-fill a routine\'s steps as individual calendar events for the next days (default 7), preserving any single-day manual edits and deleted steps. Syncs to Google Calendar when connected.',
    input: {
      type: 'object',
      properties: {
        id: ID,
        fromDate: { type: 'string', pattern: DATE_RE, description: 'Start date "YYYY-MM-DD" (default: today).' },
        days: { type: 'integer', minimum: 1, maximum: 30, description: 'Number of days to fill (default 7).' },
        ...COMMON_WRITE,
      },
      required: ['id'],
    },
    plan(input, op, ctx) {
      const routine = findRoutine(ctx.routines, input.id);
      if (!routine) {
        return err('NOT_FOUND', `No routine with id "${input.id}".`, {
          closestMatches: closestMatches(ctx.routines, input.id, r => r.name, r => r.id),
        });
      }
      if (!routine.startTime || !(routine.weekDays || []).length || !(routine.tasks || []).length) {
        return err('VALIDATION_ERROR', `Routine "${routine.name}" needs a start time, weekdays, and at least one step before filling calendar events.`);
      }
      const fromDate = input.fromDate ? input.fromDate.slice(0, 10) : localDate(ctx.now || new Date());
      const days = input.days || 7;
      const plan = planRoutineMaterialization(routine, {
        fromDate,
        days,
        existingEvents: ctx.events || [],
        deletedIds: ctx.tombstones || [],
      });
      const effects = [
        ...plan.toCreate.map(ev => ({ addEvent: ev })),
        ...plan.toUpdate.map(({ next }) => ({ updateEvent: next.id, changes: next })),
        ...plan.toDelete.map(ev => ({ removeRoutineEvent: ev.id })),
      ];
      return {
        effects,
        message: `Filled "${routine.name}" into calendar (${plan.toCreate.length} created, ${plan.toUpdate.length} updated, ${plan.toDelete.length} removed, ${plan.skippedOverrides.length} single-day override(s) kept).`,
        routineId: routine.id,
        created: plan.toCreate.length,
        updated: plan.toUpdate.length,
        deleted: plan.toDelete.length,
        skippedOverrides: plan.skippedOverrides.length,
        targetId: routine.id,
        targetKind: 'routine',
        before: {
          createdIds: plan.toCreate.map(e => e.id),
          updatedSnapshots: plan.toUpdate.map(u => clone(u.existing)),
          deletedSnapshots: plan.toDelete.map(d => clone(d)),
        },
      };
    },
  },

  add_event: {
    description: 'Add a fixed calendar event (never treated as a task). Refused if the time is taken (gives next free slots). Syncs to Google Calendar when connected.',
    input: {
      type: 'object',
      properties: { ...EVENT_FIELDS, ...COMMON_WRITE },
      required: ['name', 'start', 'minutes'],
    },
    assignIds: () => ({ event: newId('ev') }),
    plan(input, op, ctx) {
      const startNorm = normStart(input.start);
      const placed = placeStart(startNorm, input.minutes, [], ctx);
      if (placed.error) return placed;
      const id = op.ids.event;
      const title = input.name.trim();
      const ev = {
        id,
        uid: id,
        calendarUid: id,
        calendarInstanceId: `${id}:${placed.start}`,
        title,
        rawTitle: title,
        start: placed.start,
        end: addMinutesToStart(placed.start, input.minutes),
        location: input.location || '',
        description: input.notes || '',
        isFixed: true,
        isCalendarEvent: true,
        isActionable: false,
        notATask: false,
        localOverride: true,
        recurrence: input.recurrence && input.recurrence !== 'none' ? input.recurrence : null,
        ...('alarm' in input ? { alarm: normalizeAlarm(input.alarm) } : {}),
        source: 'assistant',
        updatedAt: op.createdAt || new Date().toISOString(),
      };
      return {
        effects: [{ addEvent: ev }],
        message: `Added event "${title}" at ${placed.start.replace('T', ' ')} (${input.minutes} min). ${placed.note || ''}`.trim(),
        eventId: id,
        targetId: id,
        targetKind: 'event',
      };
    },
  },

  update_event: {
    description: 'Edit, move, or resize an event (works for both app events and synced Google/ICS calendar events). Refuses if the new time is taken.',
    input: {
      type: 'object',
      properties: {
        id: ID,
        name: EVENT_FIELDS.name,
        start: EVENT_FIELDS.start,
        minutes: EVENT_FIELDS.minutes,
        location: EVENT_FIELDS.location,
        notes: EVENT_FIELDS.notes,
        recurrence: EVENT_FIELDS.recurrence,
        alarm: ALARM,
        notATask: { type: 'boolean', description: 'If true, show the event on the calendar without blocking task time.' },
        expectedVersion: EXPECTED_VERSION,
        ...COMMON_WRITE,
      },
      required: ['id'],
    },
    plan(input, op, ctx) {
      const ev = findEvent(ctx.events, input.id);
      if (ev) {
        const stale = checkVersion(ev, input.expectedVersion, `Event "${ev.title || ev.rawTitle}"`);
        if (stale) return stale;
        const changes = {};
        if ('name' in input) { changes.title = input.name.trim(); changes.rawTitle = changes.title; }
        if ('location' in input) changes.location = input.location;
        if ('notes' in input) changes.description = input.notes;
        if ('recurrence' in input) changes.recurrence = input.recurrence && input.recurrence !== 'none' ? input.recurrence : null;
        if ('notATask' in input) changes.notATask = Boolean(input.notATask);

        const curMinutes = eventDurationMinutes(ev);
        const nextMinutes = 'minutes' in input ? input.minutes : curMinutes;
        const curStart = typeof ev.start === 'string' && ev.start.length >= 16 ? ev.start.slice(0, 16) : null;
        const requestedStart = 'start' in input ? normStart(input.start) : curStart;

        let note = '';
        if ((('start' in input) || ('minutes' in input)) && requestedStart && !('notATask' in changes && changes.notATask)) {
          if (!ev.notATask || ('notATask' in changes && !changes.notATask)) {
            const ignore = [
              ...eventTokens(ev),
              ev.start ? `cal-${ev.start}` : null,
            ].filter(Boolean);
            const placed = placeStart(requestedStart, nextMinutes, ignore, ctx);
            if (placed.error) return placed;
            changes.start = placed.start;
            changes.end = addMinutesToStart(placed.start, nextMinutes);
            note = placed.note || '';
          } else {
            changes.start = requestedStart;
            changes.end = addMinutesToStart(requestedStart, nextMinutes);
          }
        } else if ('minutes' in input && requestedStart) {
          changes.end = addMinutesToStart(requestedStart, nextMinutes);
        }

        // An alarm is ours only: alone, it must not cut the event off from Google's own changes.
        if ('alarm' in input) {
          if (!Object.keys(changes).length) changes.localOverride = Boolean(ev.localOverride);
          changes.alarm = normalizeAlarm(input.alarm);
        }
        if (!Object.keys(changes).length) return err('VALIDATION_ERROR', 'Nothing to change.');
        changes.updatedAt = op.createdAt || new Date().toISOString();
        const isExternal = Boolean(ev.gcalEventId || (ev.source && ev.source !== 'assistant'));
        return {
          effects: [{ updateEvent: ev.id, changes }],
          message: `Updated event "${changes.title || ev.title || ev.rawTitle}"${changes.start ? ` at ${changes.start.replace('T', ' ')}` : ''}. ${note}`.trim(),
          eventId: ev.id,
          targetId: ev.id,
          targetKind: 'event',
          before: clone(ev),
          ...(isExternal ? { syncNote: ev.gcalEventId ? 'will_sync_gcal' : 'local_override' } : {}),
        };
      }

      // Fallback: app-native `isEvent` task created earlier.
      const task = findTask(ctx.tasks, input.id);
      if (task && task.isEvent) {
        const mapped = { ...input };
        if ('notes' in mapped) mapped.notes = input.notes;
        return OPS.update_task.plan(mapped, op, ctx);
      }
      return err('NOT_FOUND', `No event with id "${input.id}".`, {
        closestMatches: closestMatches(ctx.events || [], input.id, e => e.title || e.rawTitle, e => e.id),
      });
    },
  },

  delete_event: {
    description: 'Delete an event (prevents Google Calendar / ICS re-sync from bringing it back; deletes from Google Calendar when connected). Ask the user first.',
    input: { type: 'object', properties: { id: ID, expectedVersion: EXPECTED_VERSION, ...COMMON_WRITE }, required: ['id'] },
    plan(input, op, ctx) {
      const ev = findEvent(ctx.events, input.id);
      if (ev) {
        const stale = checkVersion(ev, input.expectedVersion, `Event "${ev.title || ev.rawTitle}"`);
        if (stale) return stale;
        return {
          effects: [{ deleteEvent: ev.id }],
          message: `Deleted event "${ev.title || ev.rawTitle}".`,
          eventId: ev.id,
          targetId: ev.id,
          targetKind: 'event',
          before: clone(ev),
        };
      }
      const task = findTask(ctx.tasks, input.id);
      if (task && task.isEvent) {
        return OPS.delete_task.plan(input, op, ctx);
      }
      return err('NOT_FOUND', `No event with id "${input.id}".`, {
        closestMatches: closestMatches(ctx.events || [], input.id, e => e.title || e.rawTitle, e => e.id),
      });
    },
  },

  set_alarms: {
    description: 'Set when up to 50 items ring, in one change: tasks, events and routines together (e.g. "no alarms this weekend", "remind me 15 min before every meeting"). For one item you can also send "alarm" in update_task / update_event / update_routine.',
    input: {
      type: 'object',
      properties: { ids: { type: 'array', minItems: 1, maxItems: 50, items: ID, description: 'Ids of tasks, events or routines.' }, alarm: ALARM, ...COMMON_WRITE },
      required: ['ids', 'alarm'],
    },
    plan(input, op, ctx) {
      const alarm = normalizeAlarm(input.alarm);
      const effects = [];
      const before = [];
      const missing = [];
      [...new Set(input.ids.map(id => id.replace(/^routine:([^:]+):\d{4}-\d{2}-\d{2}$/, '$1')))].forEach(id => {
        const task = findTask(ctx.tasks, id);
        const routine = task ? null : findRoutine(ctx.routines, id);
        const ev = task || routine ? null : findEvent(ctx.events, id);
        if (task) { effects.push({ update: task.hash, changes: { alarm } }); before.push({ update: task.hash, changes: { alarm: task.alarm || null } }); }
        else if (routine) { effects.push({ updateRoutine: routine.id, changes: { alarm } }); before.push({ updateRoutine: routine.id, changes: { alarm: routine.alarm || null } }); }
        else if (ev) {
          const localOverride = Boolean(ev.localOverride);
          effects.push({ updateEvent: ev.id, changes: { alarm, localOverride } });
          before.push({ updateEvent: ev.id, changes: { alarm: ev.alarm || null, localOverride } });
        } else missing.push(id);
      });
      if (missing.length) return err('NOT_FOUND', `No task, event or routine with id ${missing.map(id => `"${id}"`).join(', ')}. Nothing was changed.`, { missing });
      return { effects, message: `Set the alarm of ${effects.length} item(s).`, targetId: input.ids[0], targetKind: 'alarms', before };
    },
  },

  set_alarm_settings: {
    description: 'Change what rings by default for each kind of item, and the quiet hours. Only what you send changes. kinds: task (has its own fixed time), flexible (placed by the app), event (calendar), routine. Ask the user first: it affects every item without its own alarm.',
    input: {
      type: 'object',
      properties: {
        defaults: {
          type: 'object',
          properties: Object.fromEntries(ALARM_KINDS.map(kind => [kind, { type: 'object', properties: ALARM_PROPS, description: `Default alarm for kind "${kind}"; fields left out are off.` }])),
          description: 'New default alarm per kind.',
        },
        quietHours: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean', description: 'Quiet hours on or off.' },
            from: { type: 'string', pattern: TIME_RE, description: 'Start "HH:MM", e.g. "22:00".' },
            to: { type: 'string', pattern: TIME_RE, description: 'End "HH:MM", e.g. "07:00" (07:00 itself rings).' },
          },
          description: 'Nothing rings in this window, except items with evenInQuietHours.',
        },
        ...COMMON_WRITE,
      },
    },
    plan(input, op, ctx) {
      const now = alarmSettings(ctx.config);
      const defaults = { ...now.defaults };
      Object.entries(input.defaults || {}).forEach(([kind, alarm]) => { defaults[kind] = normalizeAlarm(alarm); });
      const quietHours = { ...now.quietHours, ...(input.quietHours || {}) };
      if (!Object.keys(input.defaults || {}).length && !Object.keys(input.quietHours || {}).length) return err('VALIDATION_ERROR', 'Nothing to change.');
      return {
        effects: [{ config: { alarmDefaults: defaults, quietHours } }],
        message: 'Changed the alarm settings.',
        targetId: 'alarm-settings',
        targetKind: 'config',
        before: [{ config: { alarmDefaults: now.defaults, quietHours: now.quietHours } }],
      };
    },
  },

  undo_change: {
    description: 'Undo a previous assistant change by its changeId (restores the previous task, routine, or event).',
    input: { type: 'object', properties: { changeId: { type: 'string', minLength: 1, description: 'The changeId returned when the change was made.' }, ...COMMON_WRITE }, required: ['changeId'] },
    plan(input, op, ctx) {
      const entry = (ctx.audit || []).find(a => a && a.id === input.changeId && a.ok !== false);
      if (!entry) {
        return err('UNDO_UNAVAILABLE', `No applied or pending change found with id "${input.changeId}".`);
      }
      const { tool, targetId, before } = entry;
      if ((tool === 'set_alarms' || tool === 'set_alarm_settings') && Array.isArray(before)) {
        return { effects: before, message: `Undid ${tool}.`, undoneChangeId: input.changeId };
      }
      if (tool === 'add_task' && targetId) {
        return { effects: [{ delete: targetId }], message: `Undid ${tool}: deleted "${entry.name || targetId}".`, undoneChangeId: input.changeId };
      }
      if ((tool === 'update_task' || tool === 'schedule_task') && targetId && before) {
        return { effects: [{ update: targetId, changes: before }], message: `Undid ${tool} on "${targetId}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'complete_task' && targetId) {
        return { effects: [{ update: targetId, changes: { completed: false, completedAt: null } }], message: `Marked "${targetId}" pending again.`, undoneChangeId: input.changeId };
      }
      if (tool === 'delete_task' && before) {
        return { effects: [{ undelete: before }], message: `Restored task "${before.name || targetId}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'break_down_task' && targetId && before) {
        const effects = [{ update: targetId, changes: { isArchived: Boolean(before.isArchived), archivedReason: before.archivedReason || null } }];
        (before.stepIds || []).forEach(sid => effects.push({ delete: sid }));
        return { effects, message: `Undid break_down_task on "${targetId}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'add_routine' && targetId) {
        return { effects: [{ deleteRoutine: targetId }], message: `Undid add_routine: removed "${targetId}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'update_routine' && targetId && before) {
        const check = checkRoutinePlacement(before, ctx.routines, ctx.routineBufferPercent, ctx.findRoutineConflicts);
        if (check.error) return check;
        return { effects: [{ updateRoutine: targetId, changes: before }], message: `Restored previous version of routine "${before.name}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'delete_routine' && before) {
        const check = checkRoutinePlacement(before, ctx.routines, ctx.routineBufferPercent, ctx.findRoutineConflicts);
        if (check.error) return check;
        return { effects: [{ addRoutine: before }], message: `Restored routine "${before.name}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'add_event' && targetId) {
        return { effects: [{ deleteEvent: targetId }], message: `Undid add_event: removed "${targetId}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'update_event' && targetId && before) {
        if (entry.targetKind === 'task') {
          return { effects: [{ update: targetId, changes: before }], message: `Restored previous version of event "${targetId}".`, undoneChangeId: input.changeId };
        }
        return { effects: [{ updateEvent: targetId, changes: before }], message: `Restored previous version of event "${before.title || targetId}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'delete_event' && before) {
        if (entry.targetKind === 'task') {
          return { effects: [{ undelete: before }], message: `Restored event "${before.name || targetId}".`, undoneChangeId: input.changeId };
        }
        return { effects: [{ addEvent: before }], message: `Restored event "${before.title || targetId}".`, undoneChangeId: input.changeId };
      }
      if (tool === 'fill_routine_calendar' && before) {
        const effects = [
          ...(before.createdIds || []).map(id => ({ removeRoutineEvent: id })),
          ...(before.updatedSnapshots || []).map(ev => ({ updateEvent: ev.id, changes: ev })),
          ...(before.deletedSnapshots || []).map(ev => ({ addEvent: ev })),
        ];
        return { effects, message: `Undid fill_routine_calendar on "${targetId}".`, undoneChangeId: input.changeId };
      }
      return err('UNDO_UNAVAILABLE', `Change "${input.changeId}" (${tool}) does not have an undo snapshot.`);
    },
  },
};

// ---- validation ----------------------------------------------------------------------------
function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

// Small JSON-schema check (the subset used above). Returns a list of problems.
export function validate(value, schema, path = 'input') {
  const types = [].concat(schema.type || []);
  const t = typeOf(value);
  if (types.length && !types.includes(t) && !(t === 'integer' && types.includes('number'))) {
    return [`${path} must be ${types.join(' or ')}`];
  }
  const errors = [];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} must be one of ${schema.enum.join(', ')}`);
  if (t === 'string') {
    if (schema.minLength && value.trim().length < schema.minLength) errors.push(`${path} is empty`);
    if (schema.maxLength && value.length > schema.maxLength) errors.push(`${path} is too long`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path} has the wrong format`);
  }
  if (t === 'integer' || t === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} must be ≥ ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path} must be ≤ ${schema.maximum}`);
  }
  if (t === 'array') {
    if (schema.minItems && value.length < schema.minItems) errors.push(`${path} needs at least ${schema.minItems} items`);
    if (schema.maxItems && value.length > schema.maxItems) errors.push(`${path} has more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(v, schema.items, `${path}[${i}]`)));
  }
  if (t === 'object' && schema.properties) {
    (schema.required || []).forEach(k => { if (!(k in value)) errors.push(`${path}.${k} is required`); });
    Object.keys(value).forEach(k => {
      if (!(k in schema.properties)) errors.push(`${path}.${k} is not a known field`);
      else errors.push(...validate(value[k], schema.properties[k], `${path}.${k}`));
    });
  }
  return errors;
}

// Build a new op (MCP side): check the input and give new items their ids now,
// so later ops can point to them before the app has applied anything.
export function makeOp(tool, input, now = new Date()) {
  const def = OPS[tool];
  if (!def) return err('UNKNOWN_TOOL', `Unknown change "${tool}".`);
  const problems = validate(input ?? {}, def.input);
  if (problems.length) return err('VALIDATION_ERROR', problems.join('; '), { problems });
  const { dryRun, idempotencyKey, ...cleanInput } = input || {};
  return {
    op: {
      id: newId('op'),
      tool,
      createdAt: now.toISOString(),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      input: cleanInput,
      ids: def.assignIds?.(cleanInput) || {},
    },
  };
}

// Plan one op against the current state. ctx: { tasks, routines, events, audit, user,
// config (alarm settings), findConflicts, findNextFreeSlot, findRoutineConflicts, routineBufferPercent,
// onConflict: 'refuse' (MCP) | 'move' (app), defaultMinutes, now }.
export function planOp(op, ctx) {
  const def = OPS[op?.tool];
  if (!def) return err('UNKNOWN_TOOL', `Unknown change "${op?.tool}".`);
  const problems = validate(op.input ?? {}, def.input);
  if (problems.length) return err('VALIDATION_ERROR', problems.join('; '), { problems });
  return def.plan(op.input, { ...op, ids: op.ids || {} }, ctx);
}

// Apply effects to plain arrays (MCP preview and tests). The app applies the same
// effects through TaskStore, Routine storage, and CalendarTool instead.
export function applyEffects({ tasks = [], tombstones = [], routines = [], events = [], config = {} }, effects, now = new Date()) {
  let list = [...tasks];
  let dead = [...tombstones];
  let routineList = [...routines];
  let eventList = [...events];
  let settings = config;
  const ts = now.toISOString();

  effects.forEach(e => {
    if (e.config) settings = { ...settings, ...e.config };
    else if (e.add) list.push(createTask(e.add, e.add));
    else if (e.update) list = list.map(t => (t.hash === e.update ? updateTask(t, e.changes) : t));
    else if (e.complete) list = list.map(t => (t.hash === e.complete ? markTaskCompleted(t, ts) : t));
    else if (e.delete) {
      list = list.filter(t => t.hash !== e.delete && t.id !== e.delete);
      dead = [...dead.filter(x => x.id !== e.delete), { id: e.delete, deletedAt: ts }];
    } else if (e.undelete) {
      const restored = e.undelete;
      const rid = restored.hash || restored.id;
      if (!list.some(t => t.hash === rid || t.id === rid)) list.push(createTask(restored, restored));
      dead = dead.filter(x => x.id !== restored.hash && x.id !== restored.id);
    } else if (e.addRoutine) {
      const r = { ...e.addRoutine, updatedAt: e.addRoutine.updatedAt || ts };
      routineList = [...routineList.filter(x => x.id !== r.id), r];
      dead = dead.filter(x => x.id !== `routine:${r.id}`);
    } else if (e.updateRoutine) {
      routineList = routineList.map(r => (String(r.id) === String(e.updateRoutine) ? { ...r, ...e.changes, id: r.id, updatedAt: e.changes.updatedAt || ts } : r));
    } else if (e.deleteRoutine) {
      routineList = routineList.filter(r => String(r.id) !== String(e.deleteRoutine));
      const tok = `routine:${e.deleteRoutine}`;
      dead = [...dead.filter(x => x.id !== tok), { id: tok, deletedAt: ts }];
    } else if (e.addEvent) {
      const ev = { ...e.addEvent, updatedAt: e.addEvent.updatedAt || ts };
      eventList = [...eventList.filter(x => x.id !== ev.id), ev];
      dead = dead.filter(x => !eventTokens(ev).includes(x.id) && x.id !== `cal:${ev.id}`);
    } else if (e.updateEvent) {
      eventList = eventList.map(ev => (String(ev.id) === String(e.updateEvent)
        ? { ...ev, ...e.changes, localOverride: e.changes?.localOverride !== undefined ? Boolean(e.changes.localOverride) : true, updatedAt: e.changes.updatedAt || ts }
        : ev));
    } else if (e.removeRoutineEvent) {
      eventList = eventList.filter(ev => String(ev.id) !== String(e.removeRoutineEvent));
    } else if (e.deleteEvent) {
      const target = findEvent(eventList, e.deleteEvent);
      const toks = target ? eventTokens(target) : [String(e.deleteEvent)];
      const tokSet = new Set([...toks, ...toks.map(t => `cal:${t}`)]);
      eventList = eventList.filter(ev => String(ev.id) !== String(e.deleteEvent));
      dead = [...dead.filter(x => !tokSet.has(x.id)), ...[...tokSet].map(id => ({ id, deletedAt: ts }))];
    }
  });

  return { tasks: list, tombstones: dead, routines: routineList, events: eventList, config: settings };
}

// Ops still waiting: not applied yet by the app and not too old.
export function pendingOps(inbox, appliedLedger = [], now = new Date()) {
  const applied = new Set((Array.isArray(appliedLedger) ? appliedLedger : []).map(x => x?.id));
  const minTime = now.getTime() - OP_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  return (inbox?.ops || []).filter(op => op && op.id && !applied.has(op.id) && Date.parse(op.createdAt) >= minTime);
}

export function emptyInbox() {
  return { kind: INBOX_KIND, version: 1, ops: [] };
}
