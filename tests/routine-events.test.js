import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRoutineStep,
  migrateRoutine,
  migrateRoutinesList,
  buildRoutineDayEvents,
  hasMaterializedRoutineForDate,
  planRoutineMaterialization,
} from '../core/routine-events.js';
import { getRoutineBlocks, getBusyBlocks } from '../core/scheduler.js';
import { mergeBackup } from '../core/sync-merge.js';

const ROUTINE = {
  id: 'r-morning',
  name: 'Morning Routine',
  startTime: '07:00',
  weekDays: [1, 2, 3, 4, 5], // Mon-Fri
  syncToCalendar: true,
  tasks: [
    { id: 's1', name: 'Shower', duration: 20, location: 'Bathroom', notes: 'Warm' },
    { id: 's2', name: 'Breakfast', duration: 15 },
  ],
};

describe('routine-events engine', () => {
  test('normalizeRoutineStep produces Task/Event-compatible objects', () => {
    const step = normalizeRoutineStep({ name: 'Coffee', duration: 10, location: 'Kitchen' }, ROUTINE, 0);
    assert.equal(step.name, 'Coffee');
    assert.equal(step.text, 'Coffee');
    assert.equal(step.duration, 10);
    assert.equal(step.durationMinutes, 10);
    assert.equal(step.location, 'Kitchen');
    assert.equal(step.isFixed, true);
    assert.equal(step.isEvent, true);
    assert.equal(step.routineId, 'r-morning');
  });

  test('buildRoutineDayEvents creates sequential calendar events only on scheduled weekdays', () => {
    // 2026-12-14 is Monday (1), 2026-12-13 is Sunday (0)
    assert.deepEqual(buildRoutineDayEvents(ROUTINE, '2026-12-13'), []);
    const mon = buildRoutineDayEvents(ROUTINE, '2026-12-14');
    assert.equal(mon.length, 2);
    assert.equal(mon[0].start, '2026-12-14T07:00');
    assert.equal(mon[0].end, '2026-12-14T07:20');
    assert.equal(mon[0].location, 'Bathroom');
    assert.equal(mon[0].description, 'Warm');
    assert.equal(mon[0].isCalendarEvent, true);
    assert.equal(mon[0].isActionable, false);
    assert.equal(mon[1].start, '2026-12-14T07:20');
    assert.equal(mon[1].end, '2026-12-14T07:35');
  });

  test('planRoutineMaterialization preserves single-day localOverride and tombstones while updating template days', () => {
    const mon = buildRoutineDayEvents(ROUTINE, '2026-12-14');
    const tue = buildRoutineDayEvents(ROUTINE, '2026-12-15');
    // User moved Monday Breakfast to 08:00 (single-day override) and deleted Tuesday Shower (tombstone)
    const existingEvents = [
      { ...mon[0], gcalEventId: 'g-mon-1' },
      { ...mon[1], start: '2026-12-14T08:00', end: '2026-12-14T08:15', localOverride: true, gcalEventId: 'g-mon-2' },
      { ...tue[1], gcalEventId: 'g-tue-2' },
      { id: 'rstep:r-morning:oldstep:2026-12-15', source: 'routine-event', routineId: 'r-morning', routineStepId: 'oldstep', routineDate: '2026-12-15', gcalEventId: 'g-old' },
    ];
    const deletedIds = [{ id: tue[0].id }];
    const updatedRoutine = {
      ...ROUTINE,
      startTime: '06:45',
      tasks: [...ROUTINE.tasks, { id: 's3', name: 'Meds', duration: 5 }],
    };

    const plan = planRoutineMaterialization(updatedRoutine, {
      fromDate: '2026-12-14',
      days: 2,
      existingEvents,
      deletedIds,
    });

    assert.equal(plan.skippedOverrides.length, 1, 'Monday Breakfast override kept untouched');
    assert.equal(plan.skippedOverrides[0].start, '2026-12-14T08:00');
    assert.ok(!plan.toCreate.some(e => e.id === tue[0].id), 'deleted Tuesday Shower stays deleted');
    assert.equal(plan.toCreate.length, 2, 'Meds added on Mon & Tue');
    assert.equal(plan.toUpdate.length, 2, 'non-overridden Mon Shower and Tue Breakfast shift to new times');
    assert.equal(plan.toUpdate[0].next.gcalEventId, 'g-mon-1');
    assert.equal(plan.toDelete.length, 1, 'removed step pruned');
    assert.equal(plan.toDelete[0].id, 'rstep:r-morning:oldstep:2026-12-15');
  });

  test('scheduler suppresses virtual routine block when materialized into calendar events (no double-booking)', () => {
    const monEvents = buildRoutineDayEvents(ROUTINE, '2026-12-14');
    assert.equal(hasMaterializedRoutineForDate('r-morning', '2026-12-14', monEvents), true);
    assert.equal(hasMaterializedRoutineForDate('r-morning', '2026-12-15', monEvents), false);

    const blocksMon = getRoutineBlocks('2026-12-14', { routines: [ROUTINE], calendarEvents: monEvents });
    assert.equal(blocksMon.length, 0, 'virtual block suppressed on materialized day');
    const busyMon = getBusyBlocks('2026-12-14', { routines: [ROUTINE], calendarEvents: monEvents, tasks: [] });
    assert.equal(busyMon.length, 2);
    assert.deepEqual(busyMon.map(b => [b.kind, b.name, b.start, b.end]), [
      ['event', 'Shower', 420, 440],
      ['event', 'Breakfast', 440, 455],
    ]);

    const blocksTue = getRoutineBlocks('2026-12-15', { routines: [ROUTINE], calendarEvents: monEvents });
    assert.equal(blocksTue.length, 1, 'non-materialized day keeps virtual routine block');
  });

  test('sync-merge deduplicates routine step events across devices and preserves single-day override', () => {
    const [shower] = buildRoutineDayEvents(ROUTINE, '2026-12-14');
    const phoneCopy = { ...shower, id: 'gcal-id-1', gcalEventId: 'g-1', localOverride: false };
    const laptopOverride = { ...shower, start: '2026-12-14T07:30', end: '2026-12-14T07:50', gcalEventId: 'g-1', localOverride: true, updatedAt: '2026-12-14T06:00:00Z' };
    const { updates } = mergeBackup(
      { metadata: { app: 'ADHD Tools Hub' }, 'adhd-calendar-events': [laptopOverride] },
      { 'adhd-calendar-events': JSON.stringify([phoneCopy]) },
    );
    assert.equal(updates['adhd-calendar-events'].length, 1);
    assert.equal(updates['adhd-calendar-events'][0].start, '2026-12-14T07:30');
    assert.equal(updates['adhd-calendar-events'][0].localOverride, true);
  });

  test('migrateRoutinesList upgrades legacy v1 routines losslessly, deterministically, and idempotently', () => {
    const legacy = [{
      name: 'Old Morning',
      startTime: '07:15',
      weekDays: ['1', '3', '5'],
      updatedAt: '2026-10-01T08:00:00Z',
      tasks: [
        { name: 'Water', duration: '3' },
        { name: 'Coffee', duration: 10 },
      ],
    }];
    const migratedOnce = migrateRoutinesList(legacy);
    const migratedTwice = migrateRoutinesList(migratedOnce);
    assert.deepEqual(migratedOnce, migratedTwice, 'migration is strictly idempotent');
    const r = migratedOnce[0];
    assert.equal(r.schemaVersion, 2);
    assert.equal(r.name, 'Old Morning');
    assert.equal(r.startTime, '07:15');
    assert.deepEqual(r.weekDays, [1, 3, 5]);
    assert.equal(r.totalDuration, 13);
    assert.equal(r.syncToCalendar, false);
    assert.equal(r.updatedAt, '2026-10-01T08:00:00Z', 'passive migration never bumps updatedAt');
    assert.equal(r.tasks[0].durationMinutes, 3);
    assert.equal(r.tasks[0].text, 'Water');
    assert.equal(r.tasks[0].isEvent, true);
    assert.ok(r.id && r.tasks[0].id && r.tasks[1].id);
  });

  test('sync-merge merges legacy v1 backup with v2 device cleanly without conflicts or loss', () => {
    const legacyPhone = {
      id: 'r-old',
      name: 'Morning',
      startTime: '07:00',
      weekDays: [1, 2, 3, 4, 5],
      tasks: [{ id: 's1', name: 'Shower', duration: 15 }],
    };
    const v2Laptop = migrateRoutine(legacyPhone);
    const { updates, conflicts, added, updated } = mergeBackup(
      { metadata: { app: 'ADHD Tools Hub' }, 'adhd-tool-routines': [legacyPhone] },
      { 'adhd-tool-routines': JSON.stringify([v2Laptop]) },
    );
    assert.equal(conflicts.length, 0);
    assert.equal(added, 0);
    assert.equal(updated, 0);
    assert.deepEqual(updates['adhd-tool-routines'], [v2Laptop]);
  });
});
