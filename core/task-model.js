import { normalizeAlarm } from './alarms.js';

export const DEFAULT_USER = 'main';

function getConfig() {
  if (typeof window !== 'undefined') {
    const cfg = (typeof window !== "undefined" ? window.ConfigManager : null)?.getConfig?.() || (typeof window !== "undefined" ? window.ConfigManager : null)?.DEFAULT_CONFIG;
    if (cfg) return cfg;
  }
  return { defaultTaskMinutes: 25 };
}

function normalizeNumber(val, fallback) {
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

export function computeUrgencyFromDeadline(deadline) {
  if (!deadline) return 5;
  const now = new Date();
  const due = new Date(deadline);
  if (isNaN(due.getTime())) return 5;
  const diffDays = Math.floor((due.setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0)) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return 10;
  if (diffDays === 1) return 9;
  if (diffDays <= 3) return 8;
  if (diffDays <= 5) return 7;
  if (diffDays <= 7) return 6;
  return 5;
}

function baseHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return `task-${Math.abs(hash)}`;
}

function generateHash({ user, name, createdAt, seed }) {
  const basis = `${user || DEFAULT_USER}|${name || 'task'}|${createdAt || new Date().toISOString()}|${seed || ''}`;
  return baseHash(basis);
}

// Calendar events are placed from the calendar itself (core/scheduler.js,
// loadCalendarBlocks);
// the copies the Calendar tool keeps in TaskStore ("passive" events) and
// all-day items must never book time.
export function isPassiveOrAllDay(task) {
  if (!task) return false;
  if (task.isAllDay || task.notATask) return true;
  if (typeof task.plannerDate === 'string' && task.plannerDate.length === 10 && Number(task.durationMinutes) >= 12 * 60) return true;
  return Boolean(task.isCalendarEvent && task.isActionable === false);
}

export function computeAchievementScore(task) {
  const durationHours = normalizeNumber(task.durationMinutes, 0) / 60;
  const importance = normalizeNumber(task.importance, 0);
  const score = importance * durationHours;
  return Number.isFinite(score) ? Number(score.toFixed(2)) : 0;
}

export function createTask(raw = {}, overrides = {}) {
  const cfg = getConfig();
  const createdAt = raw.createdAt || new Date().toISOString();
  const user = raw.user || DEFAULT_USER;
  const name = raw.name || raw.title || raw.text || 'Untitled Task';
  // An explicit `deadline: null` means "no deadline"; otherwise a planned time counts as one.
  const deadline = raw.deadline === null ? null : (raw.deadline || raw.plannerDate || null);
  const durationMinutes = normalizeNumber(
    raw.durationMinutes ?? raw.duration ?? raw.estimatedMinutes,
    normalizeNumber(cfg?.defaultTaskMinutes, 60)
  );
  const importance = normalizeNumber(raw.importance ?? raw.priority, 5);
  const urgency = normalizeNumber(raw.urgency, computeUrgencyFromDeadline(deadline));
  const base = {
    user,
    name,
    text: raw.text || name,
    createdAt,
    deadline,
    plannerDate: raw.plannerDate || null,
    startTime: raw.startTime || null,
    durationMinutes,
    importance: Math.max(1, Math.min(10, importance || 1)),
    urgency: Math.max(1, Math.min(10, urgency || 1)),
    dependency: raw.dependency || raw.dependsOn || null,
    completed: Boolean(raw.completed || raw.isCompleted),
    completedAt: raw.completedAt || null,
    achievementScore: normalizeNumber(raw.achievementScore, 0),
    isFixed: raw.isFixed ?? false,
    isEvent: Boolean(raw.isEvent || raw.itemType === 'event'),
    recurrence: raw.recurrence && raw.recurrence !== 'none' ? raw.recurrence : null,
    needsBreakdown: typeof raw.needsBreakdown === 'boolean' ? raw.needsBreakdown : false,
    source: raw.source || raw.originalTool || 'manual',
    originalTool: raw.originalTool || raw.source || 'manual',
    location: raw.location || null,
    locationCoords: raw.locationCoords || null,
    startLocationCoords: raw.startLocationCoords || null,
    travelMode: raw.travelMode || null,
    alarm: normalizeAlarm(raw.alarm), // null = the user's default alarm (core/alarms.js)
  };
  const hash = raw.hash || raw.id || generateHash(base);
  const task = {
    ...base,
    hash,
    id: raw.id || hash,
  };
  if (task.completed && !task.completedAt) {
    task.completedAt = new Date().toISOString();
  }
  const merged = { ...task, ...overrides };
  if (!merged.achievementScore && merged.completed) {
    merged.achievementScore = computeAchievementScore(merged);
  }
  return merged;
}

export function updateTask(task, updates) {
  const updatedAt = updates?.updatedAt || new Date().toISOString();
  const next = { ...task, ...updates, updatedAt, createdAt: task.createdAt || new Date().toISOString(), hash: task.hash, id: task.id };
  // Keep fields the model does not normalize (notes, category, snoozedUntil…);
  // normalized fields (duration, importance, deadline…) come from createTask.
  return { ...next, ...createTask(next, {}), updatedAt };
}

export function markTaskCompleted(task, completedAt = new Date().toISOString()) {
  const updated = updateTask(task, { completed: true, completedAt });
  return { ...updated, achievementScore: computeAchievementScore(updated) };
}

if (typeof window !== 'undefined') {
  if (typeof window !== "undefined") window.TaskModel = {
    createTask,
    updateTask,
    markTaskCompleted,
    computeUrgencyFromDeadline,
    computeAchievementScore,
    isPassiveOrAllDay,
    DEFAULT_USER,
  };
}

export default {
  createTask,
  updateTask,
  markTaskCompleted,
  computeUrgencyFromDeadline,
  computeAchievementScore,
  DEFAULT_USER,
};
