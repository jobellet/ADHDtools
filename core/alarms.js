// alarms.js — when an item rings. One model for the app, the phone apps and every AI agent.
//
// An alarm setting (field `alarm` of a task, calendar event or routine; null = use the default):
//   { beforeMinutes: [10],        ring this many minutes before the start (to get ready), up to 3 times
//     atStart: true, atEnd: false,
//     sound: 'alarm' | 'notification' | 'silent' | null,   null = the style chosen in Settings
//     evenInQuietHours: false }   ring at night too
// Nothing set (no beforeMinutes, atStart and atEnd false) = this item never rings.
// Pure: no DOM, no storage. Used by core/scheduler.js, core/task-parser.js, core/assistant-ops.js,
// features/now/now-view.js, features/alarms/ and mcp/tools.js.

export const ALARM_SOUNDS = ['alarm', 'notification', 'silent'];
export const ALARM_KINDS = ['task', 'flexible', 'event', 'routine'];
const STYLE_OF_SOUND = { alarm: 'intrusive', notification: 'standard', silent: 'subtle' };
const MAX_BEFORE = 3;
const MAX_BEFORE_MINUTES = 1440;

export const NO_ALARM = Object.freeze({ beforeMinutes: [], atStart: false, atEnd: false, sound: null, evenInQuietHours: false });

// Used until the user (or an assistant) changes them: config keys `alarmDefaults` and `quietHours`.
export const DEFAULT_ALARM_SETTINGS = {
  defaults: {
    task: { ...NO_ALARM, atStart: true },             // the user chose its time
    flexible: { ...NO_ALARM },                        // the app placed it and may move it: silent
    event: { ...NO_ALARM, beforeMinutes: [10] },
    routine: { ...NO_ALARM, atStart: true, evenInQuietHours: true }, // a 06:30 wake-up routine must ring
  },
  quietHours: { enabled: true, from: '22:00', to: '07:00' },
};

// Any input → a clean alarm setting, or null (= use the default).
export function normalizeAlarm(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const list = Array.isArray(raw.beforeMinutes) ? raw.beforeMinutes : [raw.beforeMinutes];
  const beforeMinutes = [...new Set(list.map(Number).filter(n => Number.isFinite(n) && n >= 1).map(n => Math.min(MAX_BEFORE_MINUTES, Math.round(n))))]
    .sort((a, b) => b - a)
    .slice(0, MAX_BEFORE);
  return {
    beforeMinutes,
    atStart: Boolean(raw.atStart),
    atEnd: Boolean(raw.atEnd),
    sound: ALARM_SOUNDS.includes(raw.sound) ? raw.sound : null,
    evenInQuietHours: Boolean(raw.evenInQuietHours),
  };
}

export function isSilentAlarm(alarm) {
  return !alarm || (!alarm.beforeMinutes.length && !alarm.atStart && !alarm.atEnd);
}

const isClock = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const clockMinutes = v => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));

// The user's alarm settings (app config), filled up with the defaults.
export function alarmSettings(config = {}) {
  const stored = config?.alarmDefaults || {};
  const quiet = config?.quietHours || {};
  const defaults = {};
  ALARM_KINDS.forEach(kind => {
    defaults[kind] = normalizeAlarm(stored[kind]) || normalizeAlarm(DEFAULT_ALARM_SETTINGS.defaults[kind]);
  });
  const base = DEFAULT_ALARM_SETTINGS.quietHours;
  return {
    defaults,
    quietHours: {
      enabled: typeof quiet.enabled === 'boolean' ? quiet.enabled : base.enabled,
      from: isClock(quiet.from) ? quiet.from : base.from,
      to: isClock(quiet.to) ? quiet.to : base.to,
    },
  };
}

// Is this moment inside the quiet hours? The end time itself already rings.
export function inQuietHours(date, quietHours) {
  if (!quietHours?.enabled || !isClock(quietHours.from) || !isClock(quietHours.to)) return false;
  const at = date.getHours() * 60 + date.getMinutes();
  const from = clockMinutes(quietHours.from);
  const to = clockMinutes(quietHours.to);
  if (from === to) return false;
  return from < to ? at >= from && at < to : at >= from || at < to;
}

// Which default applies: 'routine', 'event', 'task' (has its own time) or 'flexible' (placed by the app).
export function alarmKindOf(item) {
  if (!item) return 'flexible';
  if (item.source === 'routine' || item.routineId) return 'routine';
  if (item.source === 'calendar' || item.isCalendarEvent || item.isEvent) return 'event';
  return item.isFixed && !item.autoPinned ? 'task' : 'flexible';
}

const toDate = value => (value instanceof Date ? value : new Date(value));

// The alarm settings that are in force for each slot. Steps of a routine that were written to the
// calendar ring together as one routine: before/at the start of the first, at the end of the last.
function resolveSlots(slots, settings) {
  const list = slots
    .map(slot => ({ ...slot, startTime: toDate(slot.startTime), endTime: toDate(slot.endTime) }))
    .filter(slot => slot.task && !Number.isNaN(slot.startTime.getTime()) && !Number.isNaN(slot.endTime.getTime()));
  const groups = new Map();
  list.forEach(slot => {
    if (!slot.task.routineStepId) return;
    const key = `${slot.task.routineId}:${slot.task.routineDate || slot.startTime.toDateString()}`;
    const group = groups.get(key) || { first: slot, last: slot };
    if (slot.startTime < group.first.startTime) group.first = slot;
    if (slot.endTime > group.last.endTime) group.last = slot;
    groups.set(key, group);
  });
  return list.map(slot => {
    const kind = alarmKindOf(slot.task);
    const own = normalizeAlarm(slot.task.alarm);
    if (slot.task.routineStepId && !own) {
      const { first, last } = groups.get(`${slot.task.routineId}:${slot.task.routineDate || slot.startTime.toDateString()}`);
      const routine = normalizeAlarm(slot.task.routineAlarm);
      const base = routine || settings.defaults.routine;
      const alarm = {
        ...base,
        beforeMinutes: slot === first ? base.beforeMinutes : [],
        atStart: slot === first && base.atStart,
        atEnd: slot === last && base.atEnd,
      };
      return { slot, kind, alarm, custom: Boolean(routine), name: slot.task.routineName || null };
    }
    return { slot, kind, alarm: own || settings.defaults[kind], custom: Boolean(own), name: null };
  });
}

// Every ring to come, soonest first.
// slots: [{ task, startTime, endTime }] →
//   [{ id, kind: 'before' | 'start' | 'end', at: ms, minutes, style, name, custom, quiet, slot }]
// style: 'intrusive' | 'standard' | 'subtle' | null (null = the style chosen in Settings).
// With includeQuiet, rings silenced by the quiet hours are listed too, with quiet: true.
export function planAlarms({ slots = [], now = new Date(), config = {}, settings = alarmSettings(config), horizonHours = 36, includeQuiet = false } = {}) {
  const nowMs = toDate(now).getTime();
  const limit = nowMs + horizonHours * 3600000;
  const alarms = [];
  resolveSlots(slots, settings).forEach(({ slot, kind: itemKind, alarm, custom, name }) => {
    const key = slot.task.hash || slot.task.id || slot.task.name || '';
    const start = slot.startTime.getTime();
    const end = slot.endTime.getTime();
    const ownStyle = alarm.sound ? STYLE_OF_SOUND[alarm.sound] : null;
    const add = (kind, at, minutes = 0) => {
      if (at <= nowMs || at > limit) return;
      const quiet = !alarm.evenInQuietHours && inQuietHours(new Date(at), settings.quietHours);
      if (quiet && !includeQuiet) return;
      // "Get ready" is a gentle reminder unless the item asks for the full alarm.
      const gentle = kind === 'before' && !ownStyle && config?.notificationStyle !== 'subtle';
      alarms.push({
        id: `${kind}${minutes || ''}:${key}:${at}`, kind, at, minutes,
        style: ownStyle || (gentle ? 'standard' : null),
        name: name || slot.task.name || slot.task.text || '', itemKind, custom, quiet, slot,
      });
    };
    alarm.beforeMinutes.forEach(minutes => add('before', start - minutes * 60000, minutes));
    if (alarm.atStart) add('start', start);
    if (alarm.atEnd) add('end', end);
  });
  // One item ends as another starts: the start alarm says it all, ring once.
  const starts = alarms.filter(a => a.kind === 'start' && !a.quiet);
  return alarms
    .filter(a => a.kind !== 'end' || !starts.some(s => s.slot !== a.slot && Math.abs(s.at - a.at) < 60000))
    .sort((a, b) => a.at - b.at);
}

// Scheduler blocks of a day (UnifiedScheduler.getBusyBlocks) → slots for planAlarms.
export function slotsFromBlocks(blocks, dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const at = minutes => new Date(y, m - 1, d, 0, minutes);
  return (blocks || []).map(block => ({
    task: { hash: block.id, name: block.name, ...(block.alarmInfo || {}) },
    startTime: at(block.start),
    endTime: at(block.end),
  }));
}

// ---- plain words → alarm setting (quick add works offline, in the app's four languages) --------
const PRE = '(?:,|;|\\band\\b|\\bet\\b|\\bund\\b|\\by\\b)?\\s*';
const MIN = '(\\d{1,3})\\s*(?:minutes?|mins?|minutos?|minuten|m)\\b';
const REMIND = '(?:remind me|alarm|alert(?: me)?|notify me|rappelle[- ]moi|rappel|alarme|pr[ée]viens[- ]moi|erinner(?:e)? mich|erinnerung|wecker|av[ií]same|recu[ée]rdame|recordatorio|alarma)';
const PHRASES = [
  [new RegExp(`${PRE}(?:\\b(?:no|without(?: an?)?)\\s+(?:alarm|reminder|alert)s?\\b|\\b(?:sans|pas d['’e])\\s*(?:alarme|rappel|alerte)s?\\b|\\b(?:ohne|kein(?:en?)?)\\s+(?:alarm|wecker|erinnerung)\\b|\\bsin\\s+(?:alarma|recordatorio|aviso)\\b)`, 'i'),
    () => ({ ...NO_ALARM })],
  [new RegExp(`${PRE}\\b${REMIND}\\s+(?:me\\s+)?${MIN}\\s*(?:before|early|beforehand|avant|vorher|davor|antes)(?:\\s+(?:it starts?|the start|le d[ée]but|de empezar))?`, 'i'),
    m => ({ ...NO_ALARM, beforeMinutes: [Number(m[1])] })],
  [new RegExp(`${PRE}\\b${REMIND}\\s+(?:at|on|au|am|zum|al)\\s+(?:the\\s+)?(?:start and (?:at )?(?:the )?end|d[ée]but et (?:[àa] la )?(?:au )?fin|anfang und (?:am )?ende|inicio y (?:al )?final)\\b`, 'i'),
    () => ({ ...NO_ALARM, atStart: true, atEnd: true })],
  [new RegExp(`${PRE}\\b${REMIND}\\s+(?:at the end|when (?:it )?(?:ends|finishes)|[àa] la fin|am ende|zum ende|al (?:final|terminar))\\b`, 'i'),
    () => ({ ...NO_ALARM, atEnd: true })],
  [new RegExp(`${PRE}\\b${REMIND}\\s+(?:at the start|when it starts|au d[ée]but|am anfang|zum start|al (?:inicio|empezar))\\b`, 'i'),
    () => ({ ...NO_ALARM, atStart: true })],
];

// "Call mom at 5pm, remind me 10 min before" → { alarm: {...}, rest: "Call mom at 5pm" }
export function extractAlarmPhrase(text) {
  const source = String(text || '');
  for (const [re, make] of PHRASES) {
    const m = source.match(re);
    if (m) return { alarm: make(m), rest: (source.slice(0, m.index) + source.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').replace(/[\s,;]+$/, '').trim() };
  }
  return { alarm: null, rest: source };
}

const TaskAlarms = {
  ALARM_SOUNDS, ALARM_KINDS, NO_ALARM, normalizeAlarm, isSilentAlarm, alarmSettings, inQuietHours,
  alarmKindOf, planAlarms, slotsFromBlocks, extractAlarmPhrase,
};

if (typeof window !== 'undefined') window.TaskAlarms = TaskAlarms;

export default TaskAlarms;
