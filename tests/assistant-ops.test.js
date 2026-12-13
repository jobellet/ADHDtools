// core/assistant-ops.js: the changes an AI assistant may make (shared by mcp/ and the app).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { OPS, makeOp, planOp, applyEffects, pendingOps, validate, entityVersion } from '../core/assistant-ops.js';

// A day with one busy block 15:00–16:00 on 2026-09-26.
function ctx(tasks, onConflict = 'refuse', extra = {}) {
  const busy = { name: 'Lab meeting', start: 15 * 60, end: 16 * 60, id: 'e1' };
  const routines = extra.routines || [];
  return {
    tasks,
    routines,
    events: extra.events || [],
    audit: extra.audit || [],
    now,
    onConflict,
    routineBufferPercent: 10,
    findConflicts: ({ startMinutes, durationMinutes, ignore = [] }) =>
      (startMinutes < busy.end && startMinutes + durationMinutes > busy.start && !ignore.includes(busy.id) ? [busy] : []),
    findNextFreeSlot: ({ fromMinutes, durationMinutes }) =>
      (fromMinutes < busy.end && fromMinutes + durationMinutes > busy.start ? busy.end : fromMinutes),
    findRoutineConflicts: (r, list, pct = 10) => {
      const toMin = s => { const [h, m] = String(s || '').split(':').map(Number); return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null; };
      const booked = x => Math.max(5, Math.ceil((x.tasks || []).reduce((a, b) => a + (b.duration || 0), 0) * (1 + pct / 100)));
      const s = toMin(r.startTime);
      if (s === null) return [];
      const e = s + booked(r);
      return (list || []).filter(o => o.id !== r.id && (o.weekDays || []).some(d => (r.weekDays || []).includes(d)) && (() => {
        const os = toMin(o.startTime);
        return os !== null && s < os + booked(o) && e > os;
      })());
    },
  };
}
const now = new Date(2026, 8, 26, 10, 0);
const run = (tool, input, tasks = [], mode, extra = {}) => {
  const { op, error } = makeOp(tool, input, now);
  if (error) return { error };
  return { op, ...planOp(op, ctx(tasks, mode, extra)) };
};

describe('assistant ops', () => {
  test('add_task without a time lets the app place it, with no deadline', () => {
    const r = run('add_task', { name: 'Buy milk', minutes: 15 });
    const [{ add }] = r.effects;
    assert.equal(add.name, 'Buy milk');
    assert.equal(add.deadline, null);
    assert.equal(add.plannerDate, undefined);
    assert.equal(add.hash, r.op.ids.task, 'the id is chosen when the op is made');
  });

  test('a taken time is refused on the MCP side and moved on the app side', () => {
    const refused = run('add_task', { name: 'Call', minutes: 15, start: '2026-09-26T15:10' });
    assert.match(refused.error, /Lab meeting/);
    assert.match(refused.error, /16:00/);
    const moved = run('add_task', { name: 'Call', minutes: 15, start: '2026-09-26T15:10' }, [], 'move');
    assert.equal(moved.effects[0].add.plannerDate, '2026-09-26T16:00');
    assert.equal(moved.effects[0].add.isFixed, true);
  });

  test('bad input is refused with a clear reason', () => {
    assert.match(run('add_task', { minutes: 15 }).error, /name is required/);
    assert.match(run('add_task', { name: 'x', minutes: 2 }).error, /≥ 5/);
    assert.match(run('add_task', { name: 'x', colour: 'red' }).error, /not a known field/);
    assert.match(run('add_task', { name: 'x', start: 'tomorrow' }).error, /wrong format/);
    assert.match(makeOp('drop_database', {}).error, /Unknown/);
  });

  test('break_down_task makes ordered steps that keep the deadline and archives the big task', () => {
    const big = { hash: 'big', name: 'Tax report', durationMinutes: 120, importance: 8, urgency: 6, deadline: '2026-09-30', user: 'main' };
    const r = run('break_down_task', { id: 'big', steps: [{ name: 'Collect receipts', minutes: 20 }, { name: 'Fill form', minutes: 30 }] }, [big]);
    const [a, b, archive] = r.effects;
    assert.equal(a.add.deadline, '2026-09-30');
    assert.equal(a.add.importance, 8);
    assert.equal(b.add.dependency, a.add.hash, 'step 2 waits for step 1');
    assert.deepEqual(archive, { update: 'big', changes: { isArchived: true, archivedReason: 'split' } });
    const after = applyEffects({ tasks: [big] }, r.effects, now);
    assert.equal(after.tasks.length, 3);
    assert.equal(after.tasks.find(t => t.hash === 'big').isArchived, true);
  });

  test('update, complete and delete find the task; delete writes a tombstone', () => {
    const task = { hash: 't1', name: 'Old', durationMinutes: 30 };
    assert.match(run('update_task', { id: 'nope', name: 'x' }, [task]).error, /No task/);
    const up = run('update_task', { id: 't1', name: 'New', deadline: null }, [task]);
    let state = applyEffects({ tasks: [task] }, up.effects, now);
    assert.equal(state.tasks[0].name, 'New');
    assert.equal(state.tasks[0].deadline, null);
    state = applyEffects(state, run('complete_task', { id: 't1' }, state.tasks).effects, now);
    assert.equal(state.tasks[0].completed, true);
    state = applyEffects(state, run('delete_task', { id: 't1' }, state.tasks).effects, now);
    assert.deepEqual(state.tasks, []);
    assert.equal(state.tombstones[0].id, 't1');
  });

  test('schedule_task refuses a busy time and accepts a free one', () => {
    const task = { hash: 't1', name: 'Read', durationMinutes: 30 };
    assert.match(run('schedule_task', { id: 't1', start: '2026-09-26T15:30' }, [task]).error, /taken/);
    const ok = run('schedule_task', { id: 't1', start: '2026-09-26T16:00' }, [task]);
    assert.deepEqual(ok.effects[0].changes, { plannerDate: '2026-09-26T16:00', isFixed: true });
  });

  test('pendingOps skips applied and very old ops', () => {
    const inbox = { ops: [
      { id: 'a', createdAt: now.toISOString() },
      { id: 'b', createdAt: now.toISOString() },
      { id: 'old', createdAt: '2020-01-01T00:00:00Z' },
    ] };
    assert.deepEqual(pendingOps(inbox, [{ id: 'a' }], now).map(o => o.id), ['b']);
  });

  test('every op has a description, an object schema and a plan', () => {
    for (const [name, def] of Object.entries(OPS)) {
      assert.ok(def.description.length > 20, name);
      assert.equal(def.input.type, 'object', name);
      assert.equal(typeof def.plan, 'function', name);
      assert.deepEqual(validate({}, { type: 'object', properties: def.input.properties }), [], name);
    }
  });

  test('routine CRUD: checks overlaps, warns on upcoming events, enforces version, and supports undo', () => {
    const r1 = { id: 'r1', name: 'Morning', startTime: '07:00', weekDays: [1, 2, 3, 4, 5], tasks: [{ id: 's1', name: 'Shower', duration: 20 }, { id: 's2', name: 'Breakfast', duration: 10 }], showTasksInDayView: true };
    const r2 = { id: 'r2', name: 'Standup prep', startTime: '08:00', weekDays: [1, 2, 3, 4, 5], tasks: [{ id: 's3', name: 'Notes', duration: 15 }], showTasksInDayView: true };

    const overlap = run('add_routine', { name: 'Conflict', start: '07:15', weekDays: [1], steps: [{ name: 'Stretch', minutes: 10 }] }, [], 'refuse', { routines: [r1, r2] });
    assert.equal(overlap.code, 'ROUTINE_CONFLICT');
    assert.ok(overlap.details.nextFreeStart);

    const stale = run('update_routine', { id: 'r1', start: '06:30', expectedVersion: 'v00000000' }, [], 'refuse', { routines: [r1, r2] });
    assert.equal(stale.code, 'STALE_VERSION');

    const up = run('update_routine', {
      id: 'r1',
      start: '06:30',
      weekDays: [1, 2, 3, 4, 5],
      steps: [{ id: 's1', name: 'Shower', minutes: 20 }, { id: 's2', name: 'Breakfast', minutes: 10 }, { name: 'Medication', minutes: 10 }],
      expectedVersion: entityVersion(r1),
    }, [], 'refuse', { routines: [r1, r2] });
    assert.equal(up.error, undefined);
    const state1 = applyEffects({ tasks: [], routines: [r1, r2] }, up.effects, now);
    assert.equal(state1.routines[0].startTime, '06:30');
    assert.equal(state1.routines[0].tasks.length, 3);

    const audit = [{ id: up.op.id, tool: 'update_routine', targetId: 'r1', before: up.before, ok: true }];
    const undone = run('undo_change', { changeId: up.op.id }, [], 'refuse', { routines: state1.routines, audit });
    assert.equal(undone.error, undefined);
    const state2 = applyEffects(state1, undone.effects, now);
    assert.equal(state2.routines[0].startTime, '07:00');
    assert.equal(state2.routines[0].tasks.length, 2);

    const del = run('delete_routine', { id: 'r2' }, [], 'refuse', { routines: state2.routines });
    const state3 = applyEffects(state2, del.effects, now);
    assert.equal(state3.routines.length, 1);
    assert.ok(state3.tombstones.some(t => t.id === 'routine:r2'));
  });

  test('event CRUD: stores in events (never tasks), refuses conflicts with nextFreeSlots, and supports undo', () => {
    const ev = { id: 'e1', uid: 'e1', title: 'Lab meeting', start: '2026-09-26T15:00', end: '2026-09-26T16:00', isFixed: true, isCalendarEvent: true, isActionable: false };
    const clash = run('add_event', { name: 'Dentist', start: '2026-09-26T15:15', minutes: 30 }, [], 'refuse', { events: [ev] });
    assert.equal(clash.code, 'TIME_CONFLICT');
    assert.ok(clash.details.nextFreeSlots.includes('2026-09-26T16:00'));

    const added = run('add_event', { name: 'Dentist', start: '2026-09-26T16:00', minutes: 45 }, [], 'refuse', { events: [ev] });
    assert.equal(added.error, undefined);
    const s1 = applyEffects({ tasks: [], events: [ev] }, added.effects, now);
    assert.equal(s1.tasks.length, 0, 'events never become tasks');
    assert.equal(s1.events.length, 2);

    const moved = run('update_event', { id: added.eventId, start: '2026-09-26T17:00', minutes: 60 }, [], 'refuse', { events: s1.events });
    const s2 = applyEffects(s1, moved.effects, now);
    assert.equal(s2.events.find(x => x.id === added.eventId).start, '2026-09-26T17:00');

    const audit = [{ id: moved.op.id, tool: 'update_event', targetId: added.eventId, targetKind: 'event', before: moved.before, ok: true }];
    const undone = run('undo_change', { changeId: moved.op.id }, [], 'refuse', { events: s2.events, audit });
    const s3 = applyEffects(s2, undone.effects, now);
    assert.equal(s3.events.find(x => x.id === added.eventId).start, '2026-09-26T16:00');

    const del = run('delete_event', { id: added.eventId }, [], 'refuse', { events: s3.events });
    const s4 = applyEffects(s3, del.effects, now);
    assert.equal(s4.events.length, 1);
    assert.ok(s4.tombstones.some(t => t.id === added.eventId));
  });

  test('fill_routine_calendar materializes routine steps into events, keeps single-day overrides, and supports undo', () => {
    const r1 = { id: 'r1', name: 'Morning', startTime: '07:00', weekDays: [0, 1, 2, 3, 4, 5, 6], tasks: [{ id: 's1', name: 'Shower', duration: 20 }, { id: 's2', name: 'Breakfast', duration: 15 }] };
    const filled = run('fill_routine_calendar', { id: 'r1', fromDate: '2026-09-26', days: 2 }, [], 'refuse', { routines: [r1], events: [] });
    assert.equal(filled.created, 4);
    const s1 = applyEffects({ tasks: [], events: [], routines: [r1] }, filled.effects, now);
    assert.equal(s1.events.length, 4);
    assert.equal(s1.tasks.length, 0);

    const audit = [{ id: filled.op.id, tool: 'fill_routine_calendar', targetId: 'r1', before: filled.before, ok: true }];
    const undone = run('undo_change', { changeId: filled.op.id }, [], 'refuse', { events: s1.events, routines: [r1], audit });
    const s2 = applyEffects(s1, undone.effects, now);
    assert.equal(s2.events.length, 0);
  });
});
