// routine-events.js — pure conversion between routine templates (groups of
// Task/Event-compatible steps) and individual day calendar events.
// No DOM, no storage. Used by core/scheduler.js, core/assistant-ops.js,
// features/routine/routine.js, and services/google-calendar-sync.js.

const pad = n => String(n).padStart(2, '0');
const clock = minutes => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;

function localDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dateFromString(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(y, m - 1, d);
}

function toMinutes(hhmm) {
  if (typeof hhmm !== 'string' || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h >= 0 && h < 24 && m >= 0 && m < 60 ? h * 60 + m : null;
}

function addMinutes(dateStr, startMinutes, duration) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(y, m - 1, d, 0, startMinutes + duration);
  return `${localDate(dt)}T${clock(dt.getHours() * 60 + dt.getMinutes())}`;
}

function slug(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'item';
}

export function normalizeRoutineStep(step, routine, index = 0) {
  const rawName = String(step?.name || step?.text || step?.title || `Step ${index + 1}`).trim();
  const dur = Math.max(1, parseInt(step?.duration ?? step?.durationMinutes ?? 5, 10) || 5);
  const id = String(step?.id || `s${index + 1}-${slug(rawName)}`);
  return {
    id,
    name: rawName,
    text: rawName,
    duration: dur,
    durationMinutes: dur,
    importance: Number.isFinite(Number(step?.importance)) ? Number(step.importance) : 5,
    urgency: Number.isFinite(Number(step?.urgency)) ? Number(step.urgency) : 5,
    location: typeof step?.location === 'string' ? step.location.trim() : '',
    notes: typeof step?.notes === 'string' ? step.notes.trim() : '',
    isFixed: true,
    isEvent: true,
    startAt: step?.startAt ?? null,
    ...(routine?.id ? { routineId: routine.id } : {}),
  };
}

export function migrateRoutine(routine, index = 0) {
  if (!routine || typeof routine !== 'object') return routine;
  const name = String(routine.name || `Routine ${index + 1}`).trim();
  const startTime = typeof routine.startTime === 'string' ? routine.startTime : '';
  const id = routine.id ? String(routine.id) : `routine-${slug(name)}-${slug(startTime || String(index + 1))}`;
  const rawDays = Array.isArray(routine.weekDays) ? routine.weekDays : [0, 1, 2, 3, 4, 5, 6];
  const weekDays = [...new Set(rawDays.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))];
  const baseRoutine = { ...routine, id, name, startTime };
  const tasks = (Array.isArray(routine.tasks) ? routine.tasks : []).map((st, i) => normalizeRoutineStep(st, baseRoutine, i));
  const totalDuration = tasks.reduce((sum, st) => sum + (parseInt(st.duration, 10) || 0), 0);
  return {
    ...routine,
    id,
    name,
    startTime,
    weekDays,
    tasks,
    totalDuration,
    showTasksInDayView: routine.showTasksInDayView !== false,
    syncToCalendar: Boolean(routine.syncToCalendar),
    schemaVersion: 2,
  };
}

export function migrateRoutinesList(list = []) {
  if (!Array.isArray(list)) return [];
  return list.filter(Boolean).map((r, idx) => migrateRoutine(r, idx));
}

export function routineStepEventId(routineId, stepId, dateStr) {
  return `rstep:${routineId}:${stepId}:${dateStr}`;
}

export function routineStepUid(routineId, stepId, dateStr) {
  const safe = s => String(s || '').replace(/[^a-zA-Z0-9._-]/g, '_');
  return `adhd-rstep-${safe(routineId)}-${safe(stepId)}-${safe(dateStr)}@adhdtools`;
}

export function buildRoutineDayEvents(routine, dateStr) {
  if (!routine || !routine.id || !dateStr) return [];
  const startMinutes = toMinutes(routine.startTime);
  if (startMinutes === null) return [];
  const weekday = dateFromString(dateStr).getDay();
  const days = Array.isArray(routine.weekDays) ? routine.weekDays.map(Number) : [];
  if (!days.includes(weekday)) return [];
  const steps = Array.isArray(routine.tasks) ? routine.tasks : [];
  if (!steps.length) return [];

  let cursor = startMinutes;
  const out = [];
  steps.forEach((rawStep, index) => {
    const step = normalizeRoutineStep(rawStep, routine, index);
    const id = routineStepEventId(routine.id, step.id, dateStr);
    const uid = routineStepUid(routine.id, step.id, dateStr);
    const start = addMinutes(dateStr, cursor, 0);
    const end = addMinutes(dateStr, cursor, step.duration);
    out.push({
      id,
      uid,
      calendarUid: uid,
      calendarInstanceId: `${uid}:${start}`,
      instanceStart: start,
      instanceEnd: end,
      title: step.name,
      rawTitle: step.name,
      start,
      end,
      durationMinutes: step.duration,
      location: step.location,
      description: step.notes || `Routine: ${routine.name || 'Routine'}`,
      isFixed: true,
      isCalendarEvent: true,
      isActionable: false,
      notATask: false,
      localOverride: false,
      source: 'routine-event',
      routineId: routine.id,
      routineName: routine.name || 'Routine',
      routineStepId: step.id,
      routineStepIndex: index,
      routineDate: dateStr,
      updatedAt: routine.updatedAt || new Date().toISOString(),
    });
    cursor += step.duration;
  });
  return out;
}

export function hasMaterializedRoutineForDate(routineId, dateStr, events = [], deletedIds = new Set()) {
  if (!routineId || !dateStr) return false;
  const rid = String(routineId);
  const hasEvent = (events || []).some(ev => {
    if (!ev || String(ev.routineId) !== rid) return false;
    if (ev.routineDate === dateStr) return true;
    if (typeof ev.instanceStart === 'string' && ev.instanceStart.startsWith(dateStr)) return true;
    return typeof ev.start === 'string' && ev.start.startsWith(dateStr);
  });
  if (hasEvent) return true;
  const prefix = `rstep:${rid}:`;
  const suffix = `:${dateStr}`;
  for (const tok of deletedIds || []) {
    const id = typeof tok === 'string' ? tok : tok?.id;
    if (typeof id === 'string' && id.startsWith(prefix) && id.endsWith(suffix)) return true;
  }
  return false;
}

function toDeletedSet(deletedIds) {
  const out = new Set();
  for (const item of deletedIds || []) {
    const id = typeof item === 'string' ? item : item?.id;
    if (id) out.add(String(id));
  }
  return out;
}

function isStepTombstoned(ev, deletedSet) {
  return [
    ev.id,
    ev.uid,
    ev.calendarUid,
    ev.calendarInstanceId,
    `cal:${ev.id}`,
    `cal:${ev.uid}`,
  ].some(tok => tok && deletedSet.has(String(tok)));
}

function eventDate(ev) {
  return ev?.routineDate || (typeof ev?.instanceStart === 'string' ? ev.instanceStart.slice(0, 10) : (typeof ev?.start === 'string' ? ev.start.slice(0, 10) : ''));
}

function sameMaterializedContent(a, b) {
  return (a.title || a.rawTitle || '') === (b.title || b.rawTitle || '')
    && String(a.start || '').slice(0, 16) === String(b.start || '').slice(0, 16)
    && String(a.end || '').slice(0, 16) === String(b.end || '').slice(0, 16)
    && (a.location || '') === (b.location || '')
    && (a.description || '') === (b.description || '');
}

export function planRoutineMaterialization(routine, { fromDate, days = 7, existingEvents = [], deletedIds = [] } = {}) {
  const startDay = fromDate || localDate(new Date());
  const baseDate = dateFromString(startDay);
  const windowDates = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + i);
    windowDates.push(localDate(d));
  }
  const endDay = windowDates[windowDates.length - 1] || startDay;
  const deletedSet = toDeletedSet(deletedIds);

  const desired = windowDates.flatMap(d => buildRoutineDayEvents(routine, d));
  const rid = String(routine?.id || '');
  const matchedExistingIds = new Set();

  const toCreate = [];
  const toUpdate = [];
  const skippedOverrides = [];
  const unchanged = [];

  desired.forEach(nextEv => {
    if (isStepTombstoned(nextEv, deletedSet)) return;
    const match = (existingEvents || []).find(ex => ex && (
      (String(ex.routineId) === rid && String(ex.routineStepId) === String(nextEv.routineStepId) && eventDate(ex) === nextEv.routineDate)
      || ex.id === nextEv.id
      || (ex.uid && ex.uid === nextEv.uid)
    ));
    if (!match) {
      toCreate.push(nextEv);
      return;
    }
    matchedExistingIds.add(match.id);
    if (match.localOverride) {
      skippedOverrides.push(match);
      return;
    }
    if (sameMaterializedContent(match, nextEv)) {
      unchanged.push(match);
      return;
    }
    toUpdate.push({
      existing: match,
      next: {
        ...nextEv,
        id: match.id,
        uid: match.uid || nextEv.uid,
        calendarUid: match.calendarUid || match.uid || nextEv.uid,
        ...(match.gcalEventId ? { gcalEventId: match.gcalEventId } : {}),
        ...(match.gcalCalendarId ? { gcalCalendarId: match.gcalCalendarId } : {}),
        localOverride: false,
      },
    });
  });

  const toDelete = (existingEvents || []).filter(ex => {
    if (!ex || String(ex.routineId) !== rid || ex.source !== 'routine-event' || ex.localOverride) return false;
    if (matchedExistingIds.has(ex.id)) return false;
    const d = eventDate(ex);
    return d >= startDay && d <= endDay;
  });

  return { toCreate, toUpdate, toDelete, skippedOverrides, unchanged, fromDate: startDay, toDate: endDay };
}

const RoutineEvents = {
  normalizeRoutineStep,
  migrateRoutine,
  migrateRoutinesList,
  routineStepEventId,
  routineStepUid,
  buildRoutineDayEvents,
  hasMaterializedRoutineForDate,
  planRoutineMaterialization,
};

if (typeof window !== 'undefined') {
  window.RoutineEvents = RoutineEvents;
}

export default RoutineEvents;
