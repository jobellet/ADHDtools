// core/alarms.js: which items ring, when, and how loud.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_ALARM, alarmKindOf, alarmSettings, extractAlarmPhrase, inQuietHours, normalizeAlarm, planAlarms, slotsFromBlocks,
} from '../core/alarms.js';
import { buildSchedule, getBusyBlocks } from '../core/scheduler.js';

const DAY = '2026-12-22';
const at = (h, m = 0) => new Date(2026, 11, 22, h, m);
const slot = (task, from, to) => ({ task: { hash: task.name, ...task }, startTime: at(...from), endTime: at(...to) });
const rings = (slots, opts = {}) => planAlarms({ slots, now: at(0), horizonHours: 48, ...opts })
  .map(a => `${a.name} ${a.kind} ${String(new Date(a.at).getHours()).padStart(2, '0')}:${String(new Date(a.at).getMinutes()).padStart(2, '0')}`);

const fixed = { name: 'Dentist', isFixed: true };
const flexible = { name: 'Laundry' };

describe('Alarms', () => {
  test('defaults: tasks placed by the app never ring; the others ring once', () => {
    assert.deepEqual(rings([
      slot(flexible, [10], [10, 30]),
      slot({ name: 'Pinned', autoPinned: true }, [11], [11, 30]),
      slot(fixed, [12], [13]),
      slot({ name: 'Meeting', source: 'calendar' }, [15], [16]),
      slot({ name: 'Evening', source: 'routine', routineId: 'r' }, [20], [20, 30]),
    ]), ['Dentist start 12:00', 'Meeting before 14:50', 'Evening start 20:00']);
  });

  test("an item's own setting wins: start and end, end only, before only, never", () => {
    const own = alarm => [slot({ ...fixed, alarm }, [12], [13])];
    assert.deepEqual(rings(own({ atStart: true, atEnd: true })), ['Dentist start 12:00', 'Dentist end 13:00']);
    assert.deepEqual(rings(own({ atEnd: true })), ['Dentist end 13:00']);
    assert.deepEqual(rings(own({ beforeMinutes: [10, 60] })), ['Dentist before 11:00', 'Dentist before 11:50']);
    assert.deepEqual(rings(own({ atStart: false })), []);
    assert.deepEqual(rings([slot({ ...flexible, alarm: { atEnd: true } }, [10], [10, 30])]), ['Laundry end 10:30']);
  });

  test('quiet hours silence everything, except items that ask for it', () => {
    const slots = [
      slot(fixed, [23], [23, 30]),
      slot({ name: 'Pills', isFixed: true, alarm: { atStart: true, evenInQuietHours: true } }, [23, 45], [23, 50]),
      slot({ name: 'Early', isFixed: true }, [6, 30], [6, 45]),
      slot({ name: 'Seven', isFixed: true }, [7], [7, 30]),
      slot({ name: 'Wake up', source: 'routine', routineId: 'w' }, [6], [6, 20]),
    ];
    assert.deepEqual(rings(slots), ['Wake up start 06:00', 'Seven start 07:00', 'Pills start 23:45']);
    assert.ok(rings(slots, { config: { quietHours: { enabled: false } } }).includes('Dentist start 23:00'));
    assert.equal(planAlarms({ slots, now: at(0), includeQuiet: true }).filter(a => a.quiet).length, 2);
  });

  test('quiet hours: over midnight, inside one day, and same start and end', () => {
    const night = { enabled: true, from: '22:00', to: '07:00' };
    assert.deepEqual([at(21, 59), at(22), at(3), at(7)].map(d => inQuietHours(d, night)), [false, true, true, false]);
    const nap = { enabled: true, from: '13:00', to: '14:00' };
    assert.deepEqual([at(12), at(13, 30), at(14)].map(d => inQuietHours(d, nap)), [false, true, false]);
    assert.equal(inQuietHours(at(3), { enabled: true, from: '08:00', to: '08:00' }), false);
  });

  test('one ring when an item starts as another ends', () => {
    const both = { atStart: true, atEnd: true };
    assert.deepEqual(rings([slot({ ...fixed, alarm: both }, [12], [13]), slot({ name: 'Lunch', isFixed: true, alarm: both }, [13], [14])]),
      ['Dentist start 12:00', 'Lunch start 13:00', 'Lunch end 14:00']);
    // The next item is silent: the end still rings.
    assert.deepEqual(rings([slot({ ...fixed, alarm: { atEnd: true } }, [12], [13]), slot(flexible, [13], [14])]), ['Dentist end 13:00']);
  });

  test('sound: own choice, a gentle "before", else the style from Settings', () => {
    const styles = (alarm, config) => planAlarms({ slots: [slot({ ...fixed, alarm }, [12], [13])], now: at(0), config }).map(a => a.style);
    assert.deepEqual(styles({ beforeMinutes: [10], atStart: true }), ['standard', null]);
    assert.deepEqual(styles({ beforeMinutes: [10], atStart: true, sound: 'alarm' }), ['intrusive', 'intrusive']);
    assert.deepEqual(styles({ beforeMinutes: [10] }, { notificationStyle: 'subtle' }), [null]);
  });

  test('nothing in the past, nothing after the horizon, broken slots ignored; ids change with the time', () => {
    const slots = [slot(fixed, [9], [10]), slot({ name: 'Later', isFixed: true }, [20], [21]), { task: {}, startTime: 'x', endTime: 'y' }];
    const plan = planAlarms({ slots, now: at(9, 30), horizonHours: 5 });
    assert.deepEqual(plan, []);
    assert.ok(planAlarms({ slots, now: at(8) })[0].id.includes(String(at(9).getTime())));
  });

  test('routine steps in the calendar ring as one routine', () => {
    const step = (id, from, to, extra = {}) => slot({ name: id, hash: id, source: 'calendar', routineId: 'r', routineName: 'Morning', routineStepId: id, routineDate: DAY, ...extra }, from, to);
    const steps = extra => [step('a', [8], [8, 10], extra), step('b', [8, 10], [8, 30], extra), step('c', [8, 30], [8, 40], extra)];
    assert.deepEqual(rings(steps()), ['Morning start 08:00']);
    assert.deepEqual(rings(steps({ routineAlarm: { beforeMinutes: [5], atEnd: true } })), ['Morning before 07:55', 'Morning end 08:40']);
  });

  test('the scheduler passes alarms on: tasks, events, routines and their steps, today and other days', () => {
    const config = {
      dayStart: '00:00', dayEnd: '23:59',
      routines: [{ id: 'r', name: 'Morning', startTime: '08:00', weekDays: [0, 1, 2, 3, 4, 5, 6], tasks: [{ name: 'Wash', duration: 10 }], alarm: { atEnd: true } }],
      routineRuns: {},
      calendarEvents: [{ id: 'e', title: 'Meeting', start: `${DAY}T15:00`, end: `${DAY}T16:00`, alarm: { beforeMinutes: [30] } }],
    };
    const tasks = [{ hash: 't', name: 'Call', plannerDate: `${DAY}T12:00`, durationMinutes: 15, isFixed: true, alarm: { atStart: true, atEnd: true } }];
    const expected = ['Morning end 08:11', 'Call start 12:00', 'Call end 12:15', 'Meeting before 14:30'];
    const today = buildSchedule({ tasks, now: at(0), config }).map(s => ({ task: s.task, startTime: at(0, s.scheduledStart), endTime: at(0, s.scheduledEnd) }));
    assert.deepEqual(rings(today), expected);
    assert.deepEqual(rings(slotsFromBlocks(getBusyBlocks(DAY, { ...config, tasks }), DAY)), expected);
  });

  test('settings: partial or broken values are completed with the defaults', () => {
    const s = alarmSettings({ alarmDefaults: { event: { atStart: true } }, quietHours: { from: '25:99', to: '08:00' } });
    assert.deepEqual(s.defaults.event, { ...NO_ALARM, atStart: true });
    assert.equal(s.defaults.task.atStart, true);
    assert.deepEqual(s.quietHours, { enabled: true, from: '22:00', to: '08:00' });
    assert.equal(normalizeAlarm(null), null);
    assert.deepEqual(normalizeAlarm({ beforeMinutes: ['5', 5, -3, 99999, 20, 30], sound: 'loud' }).beforeMinutes, [1440, 30, 20]);
    assert.equal(alarmKindOf({ isEvent: true, isFixed: true }), 'event');
  });

  test('reminders in plain words, in four languages, and out of the task name', () => {
    const cases = {
      'Call mom at 5pm, remind me 10 min before': [{ beforeMinutes: [10] }, 'Call mom at 5pm'],
      'Appeler maman à 17h, rappelle-moi 15 minutes avant': [{ beforeMinutes: [15] }, 'Appeler maman à 17h'],
      'Zahnarzt um 9 Uhr, erinnere mich 30 Minuten vorher': [{ beforeMinutes: [30] }, 'Zahnarzt um 9 Uhr'],
      'Cita a las 9, avísame 20 minutos antes': [{ beforeMinutes: [20] }, 'Cita a las 9'],
      'Laundry no alarm': [{}, 'Laundry'],
      'Lessive sans alarme': [{}, 'Lessive'],
      'Deep work 2h, alarm at the end': [{ atEnd: true }, 'Deep work 2h'],
      'Réunion à 14h, alarme au début et à la fin': [{ atStart: true, atEnd: true }, 'Réunion à 14h'],
    };
    Object.entries(cases).forEach(([text, [alarm, rest]]) => {
      assert.deepEqual(extractAlarmPhrase(text), { alarm: { ...NO_ALARM, ...alarm }, rest }, text);
    });
    ['Buy an alarm clock', 'Fix the alarm at the office', 'Acheter une alarme'].forEach(text => {
      assert.deepEqual(extractAlarmPhrase(text), { alarm: null, rest: text });
    });
  });
});
