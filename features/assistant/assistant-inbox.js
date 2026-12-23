// assistant-inbox.js — applies the changes an AI assistant queued through the MCP/REST/CLI bridge.
// The assistant writes ops to a private Drive file (the "inbox"); this script reads it while the
// app is open (on start, when the user comes back, every 2 minutes), applies each new change once
// through TaskStore, Routine storage, and CalendarTool, remembers it in `adhd-assistant-applied`
// (with snapshots for undo), syncs events to Google Calendar if connected, and backs up to Drive.
(function () {
  const CHECK_EVERY_MS = 2 * 60 * 1000;
  const LEDGER_MAX = 500;
  const ROUTINES_KEY = 'adhd-tool-routines';
  const EVENTS_KEY = 'adhd-calendar-events';
  const DELETED_KEY = 'adhd-deleted-tasks';
  let running = null;

  const t = (key, vars, fallback) => window.I18n?.t(key, vars, fallback) ?? fallback;

  function readJson(key, fallback) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || 'null');
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function readList(key) {
    const val = readJson(key, []);
    return Array.isArray(val) ? val : [];
  }

  function writeTombstones(addTokens = [], removeTokens = []) {
    const removeSet = new Set(removeTokens.filter(Boolean));
    let list = readList(DELETED_KEY).filter(x => x && !removeSet.has(x.id));
    const have = new Set(list.map(x => x.id));
    const ts = new Date().toISOString();
    addTokens.filter(Boolean).forEach(id => {
      if (!have.has(id)) {
        list.push({ id, deletedAt: ts });
        have.add(id);
      }
    });
    localStorage.setItem(DELETED_KEY, JSON.stringify(list));
  }

  function findEventLocal(id) {
    const list = readList(EVENTS_KEY);
    return list.find(ev => ev && [ev.id, ev.uid, ev.calendarUid, ev.calendarInstanceId, ev.gcalEventId].includes(id)) || null;
  }

  function runEffect(e, flags, gcalQueue) {
    const store = window.TaskStore;
    if (e.config) {
      // Alarm settings only (core/assistant-ops.js, set_alarm_settings).
      const { alarmDefaults, quietHours } = e.config;
      window.ConfigManager?.updateConfig({ alarmDefaults, quietHours });
    } else if (e.add) {
      store.addTask(e.add);
      flags.tasks = true;
    } else if (e.update) {
      store.updateTaskByHash(e.update, e.changes);
      flags.tasks = true;
    } else if (e.complete) {
      store.markComplete(e.complete);
      flags.tasks = true;
    } else if (e.delete) {
      store.deleteTasks([e.delete]);
      flags.tasks = true;
    } else if (e.undelete) {
      store.undeleteTasks([e.undelete]);
      flags.tasks = true;
    } else if (e.addRoutine) {
      const routines = readList(ROUTINES_KEY).filter(r => r && String(r.id) !== String(e.addRoutine.id));
      routines.push(e.addRoutine);
      localStorage.setItem(ROUTINES_KEY, JSON.stringify(routines));
      writeTombstones([], [`routine:${e.addRoutine.id}`]);
      flags.routines = true;
    } else if (e.updateRoutine) {
      const routines = readList(ROUTINES_KEY).map(r => (r && String(r.id) === String(e.updateRoutine)
        ? { ...r, updatedAt: new Date().toISOString(), ...e.changes, id: r.id }
        : r));
      localStorage.setItem(ROUTINES_KEY, JSON.stringify(routines));
      flags.routines = true;
    } else if (e.deleteRoutine) {
      const routines = readList(ROUTINES_KEY).filter(r => r && String(r.id) !== String(e.deleteRoutine));
      localStorage.setItem(ROUTINES_KEY, JSON.stringify(routines));
      writeTombstones([`routine:${e.deleteRoutine}`], []);
      flags.routines = true;
    } else if (e.addEvent) {
      const created = window.CalendarTool?.addEvent
        ? window.CalendarTool.addEvent(e.addEvent)
        : (() => {
            const list = readList(EVENTS_KEY).filter(ev => ev && ev.id !== e.addEvent.id);
            list.push(e.addEvent);
            localStorage.setItem(EVENTS_KEY, JSON.stringify(list));
            return e.addEvent;
          })();
      writeTombstones([], [e.addEvent.id, e.addEvent.uid, `cal:${e.addEvent.id}`]);
      flags.events = true;
      gcalQueue.push({ action: 'create', event: created || e.addEvent });
    } else if (e.updateEvent) {
      const beforeEv = findEventLocal(e.updateEvent);
      const updated = window.CalendarTool?.updateEvent
        ? window.CalendarTool.updateEvent(e.updateEvent, e.changes)
        : (() => {
            const list = readList(EVENTS_KEY).map(ev => (ev && ev.id === e.updateEvent
              ? { ...ev, ...e.changes, localOverride: true }
              : ev));
            localStorage.setItem(EVENTS_KEY, JSON.stringify(list));
            return list.find(ev => ev && ev.id === e.updateEvent) || null;
          })();
      flags.events = true;
      const target = updated || (beforeEv ? { ...beforeEv, ...e.changes } : null);
      const ours = Object.keys(e.changes || {}).every(k => ['alarm', 'localOverride', 'updatedAt'].includes(k)); // Google has no use for it
      if (target?.gcalEventId && !ours) gcalQueue.push({ action: 'update', event: target });
    } else if (e.removeRoutineEvent) {
      const beforeEv = findEventLocal(e.removeRoutineEvent);
      if (window.CalendarTool?.deleteEvent) {
        window.CalendarTool.deleteEvent(e.removeRoutineEvent, { tombstone: false });
      } else {
        const list = readList(EVENTS_KEY).filter(ev => ev && ev.id !== e.removeRoutineEvent);
        localStorage.setItem(EVENTS_KEY, JSON.stringify(list));
      }
      flags.events = true;
      if (beforeEv?.gcalEventId) gcalQueue.push({ action: 'delete', event: beforeEv });
    } else if (e.deleteEvent) {
      const beforeEv = findEventLocal(e.deleteEvent);
      if (window.CalendarTool?.deleteEvent) {
        window.CalendarTool.deleteEvent(e.deleteEvent);
      } else {
        const list = readList(EVENTS_KEY).filter(ev => ev && ev.id !== e.deleteEvent);
        localStorage.setItem(EVENTS_KEY, JSON.stringify(list));
        writeTombstones([e.deleteEvent, `cal:${e.deleteEvent}`], []);
      }
      flags.events = true;
      if (beforeEv?.gcalEventId) gcalQueue.push({ action: 'delete', event: beforeEv });
    }
  }

  async function syncEventsToGoogleCalendar(queue) {
    const gcal = window.GoogleCalendarSync;
    if (!queue.length || !gcal?.isConnected?.()) return;
    for (const item of queue) {
      try {
        if (item.action === 'create') {
          const res = await gcal.createEvent(item.event);
          if (res?.ok && res.gcalEventId && window.CalendarTool?.updateEvent) {
            window.CalendarTool.updateEvent(item.event.id, {
              gcalEventId: res.gcalEventId,
              gcalCalendarId: res.gcalCalendarId || 'primary',
              uid: res.uid,
              localOverride: item.event.localOverride ?? true,
            });
          }
        } else if (item.action === 'update') {
          await gcal.updateEvent(item.event);
        } else if (item.action === 'delete') {
          await gcal.deleteEvent(item.event);
        }
      } catch (err) {
        console.warn('Google Calendar sync for assistant event skipped:', err.message);
      }
    }
  }

  function buildContext(ops, ledger, onConflict, now) {
    const scheduler = window.UnifiedScheduler;
    const cfg = window.ConfigManager?.getConfig?.() || {};
    return {
      tasks: window.TaskStore.getAllTasks(),
      routines: readList(ROUTINES_KEY),
      events: readList(EVENTS_KEY),
      tombstones: readList(DELETED_KEY),
      audit: ledger,
      user: window.UserContext?.getActiveUser?.() || null,
      onConflict,
      now,
      config: cfg,
      defaultMinutes: Number(cfg.defaultTaskMinutes) || 25,
      routineBufferPercent: Number(cfg.routineBufferPercent) || 10,
      findConflicts: args => scheduler.findConflicts(args),
      findNextFreeSlot: args => scheduler.findNextFreeSlot(args),
      findRoutineConflicts: (r, list, pct) => scheduler.findRoutineConflicts(r, list, pct),
    };
  }

  // Apply the waiting ops of `inbox`. Returns { applied, failed }.
  async function applyInbox(inbox, now = new Date()) {
    const ops = await import('../../core/assistant-ops.js');
    const scheduler = window.UnifiedScheduler;
    if (!window.TaskStore || !scheduler) return { applied: 0, failed: 0 };
    const ledger = readList(ops.APPLIED_KEY);
    const seenKeys = new Set(ledger.map(x => x?.idempotencyKey).filter(Boolean));
    const waiting = ops.pendingOps(inbox, ledger, now);
    let applied = 0;
    let failed = 0;
    const flags = { tasks: false, routines: false, events: false };
    const gcalQueue = [];

    waiting.forEach(op => {
      if (op.idempotencyKey && seenKeys.has(op.idempotencyKey)) {
        ledger.push({ id: op.id, idempotencyKey: op.idempotencyKey, tool: op.tool, at: now.toISOString(), ok: true, message: 'Duplicate idempotencyKey skipped.' });
        return;
      }
      const plan = ops.planOp(op, buildContext(ops, ledger, 'move', now));
      if (plan.error) {
        failed += 1;
        ledger.push({ id: op.id, ...(op.idempotencyKey ? { idempotencyKey: op.idempotencyKey } : {}), tool: op.tool, at: now.toISOString(), ok: false, message: plan.error });
        return;
      }
      plan.effects.forEach(e => runEffect(e, flags, gcalQueue));
      applied += 1;
      if (op.idempotencyKey) seenKeys.add(op.idempotencyKey);
      ledger.push({
        id: op.id,
        ...(op.idempotencyKey ? { idempotencyKey: op.idempotencyKey } : {}),
        tool: op.tool,
        at: now.toISOString(),
        ok: true,
        message: plan.message,
        ...(plan.targetId ? { targetId: plan.targetId } : {}),
        ...(plan.targetKind ? { targetKind: plan.targetKind } : {}),
        ...(plan.before !== undefined ? { before: plan.before } : {}),
      });
    });

    if (!waiting.length) return { applied, failed };
    localStorage.setItem(ops.APPLIED_KEY, JSON.stringify(ledger.slice(-LEDGER_MAX)));
    if (flags.routines) {
      window.RoutinePlayer?.reload?.();
      window.dispatchEvent(new Event('routinesChanged'));
    }
    if (flags.tasks || flags.events) {
      window.EventBus?.dispatchEvent(new CustomEvent('dataChanged'));
    }
    if (flags.tasks || flags.routines || flags.events) {
      window.dispatchEvent(new Event('scheduleNeedsRefresh'));
    }
    if (applied) {
      window.DataManager?.showNotification(t('assistant.applied', { n: applied }, `Your assistant made ${applied} change(s).`), 'success');
    }
    if (failed) {
      window.DataManager?.showNotification(t('assistant.failed', { n: failed }, `${failed} assistant change(s) could not be applied.`), 'error');
    }
    if (gcalQueue.length) {
      await syncEventsToGoogleCalendar(gcalQueue);
    }
    return { applied, failed };
  }

  async function undoChange(changeId, now = new Date()) {
    const ops = await import('../../core/assistant-ops.js');
    if (!window.TaskStore || !window.UnifiedScheduler) return { error: 'App not ready.' };
    const ledger = readList(ops.APPLIED_KEY);
    const { op, error } = ops.makeOp('undo_change', { changeId }, now);
    if (error) return { error };
    const plan = ops.planOp(op, buildContext(ops, ledger, 'move', now));
    if (plan.error) return { error: plan.error };
    const flags = { tasks: false, routines: false, events: false };
    const gcalQueue = [];
    plan.effects.forEach(e => runEffect(e, flags, gcalQueue));
    ledger.push({ id: op.id, tool: 'undo_change', at: now.toISOString(), ok: true, message: plan.message, targetId: changeId });
    localStorage.setItem(ops.APPLIED_KEY, JSON.stringify(ledger.slice(-LEDGER_MAX)));
    if (flags.routines) {
      window.RoutinePlayer?.reload?.();
      window.dispatchEvent(new Event('routinesChanged'));
    }
    if (flags.tasks || flags.events) window.EventBus?.dispatchEvent(new CustomEvent('dataChanged'));
    window.dispatchEvent(new Event('scheduleNeedsRefresh'));
    window.DataManager?.showNotification(t('assistant.undone', {}, 'Undid assistant change.'), 'success');
    if (gcalQueue.length) await syncEventsToGoogleCalendar(gcalQueue);
    return { ok: true, message: plan.message };
  }

  function getAuditLog() {
    return readList('adhd-assistant-applied');
  }

  // Read the inbox from Drive and apply it. Never opens a Google popup by itself.
  async function check({ interactive = false } = {}) {
    if (running) return running;
    running = (async () => {
      try {
        const sync = window.DriveSync;
        if (!sync?.isAutoSyncOn?.() && !interactive) return null;
        const ops = await import('../../core/assistant-ops.js');
        const inbox = await sync.readAppFile(ops.INBOX_FILENAME, { interactive });
        if (!inbox) return null;
        const result = await applyInbox(inbox);
        // Back up at once, so the assistant sees what was applied.
        if (result.applied || result.failed) await sync.backupToDrive({ silent: true, skipInbox: true });
        return result;
      } catch (err) {
        console.warn('Assistant inbox skipped:', err.message);
        return null;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => check(), 1500); // after the startup pull (services/drive-sync.js)
    setInterval(() => { if (document.visibilityState === 'visible') check(); }, CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  });

  window.AssistantInbox = { check, applyInbox, undoChange, getAuditLog };
})();
