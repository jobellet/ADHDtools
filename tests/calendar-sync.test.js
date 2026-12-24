// Calendar tool: events deleted in Google Calendar leave the app (CalendarTool.ingestExternalEvents with a scope).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const code = readFileSync('features/calendar/calendar-tool.js', 'utf8');

function setup(storedEvents = []) {
  const store = new Map([['adhd-calendar-events', JSON.stringify(storedEvents)]]);
  const tasks = new Map();
  const sandbox = {
    console, Date, JSON, Set, Map, isNaN, btoa, TextEncoder,
    document: { addEventListener: () => {}, getElementById: () => null },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
    Event: class { constructor(type) { this.type = type; } },
    dispatchEvent: () => {},
    addEventListener: () => {},
    EventBus: { dispatchEvent: () => {} },
    TaskModel: { DEFAULT_USER: 'default' },
    TaskStore: {
      getTaskByHash: hash => tasks.get(hash) || null,
      upsertTaskByHash: (hash, task) => tasks.set(hash, { ...task, hash }),
      getAllTasks: () => [...tasks.values()],
      deleteTasks: hashes => {
        const list = JSON.parse(store.get('adhd-deleted-tasks') || '[]');
        hashes.forEach(h => { tasks.delete(h); list.push({ id: h, deletedAt: new Date().toISOString() }); });
        store.set('adhd-deleted-tasks', JSON.stringify(list));
      },
    },
  };
  sandbox.window = sandbox;
  runInNewContext(code, sandbox);
  const events = () => JSON.parse(store.get('adhd-calendar-events'));
  const removed = () => JSON.parse(store.get('adhd-calendar-removed') || '[]');
  return { cal: sandbox.CalendarTool, events, removed, tasks };
}

const gcal = (uid, title, start, end) => ({ uid, title, start, end, source: 'gcal', isCalendarEvent: true });
const scope = { source: 'gcal', from: new Date(2026, 10, 1).toISOString(), to: new Date(2026, 11, 1).toISOString() };

describe('Calendar: events deleted in Google leave the app', () => {
  it('removes a Google event missing from the fresh list, with its task copy', () => {
    const { cal, events, removed, tasks } = setup();
    const a = gcal('a@google.com', 'Dentist', '2026-11-04T15:00:00', '2026-11-04T16:00:00');
    const b = gcal('b@google.com', 'Meeting', '2026-11-04T13:00:00', '2026-11-04T14:00:00');
    cal.ingestExternalEvents([a, b], scope);
    assert.equal(tasks.size, 2);
    cal.ingestExternalEvents([a], scope);
    assert.deepEqual(events().map(e => e.title), ['Dentist']);
    assert.deepEqual([...tasks.values()].map(t => t.name), ['Dentist']);
    assert.deepEqual(removed().map(t => t.id), ['b@google.com:2026-11-04T13:00:00']);
  });

  it('an empty list removes every Google event of the range (last event deleted)', () => {
    const { cal, events } = setup();
    cal.ingestExternalEvents([gcal('a@google.com', 'Dentist', '2026-11-04T15:00:00', '2026-11-04T16:00:00')], scope);
    cal.ingestExternalEvents([], scope);
    assert.deepEqual(events(), []);
  });

  it('keeps events outside the synced range, local events and other sources', () => {
    const { cal, events } = setup([
      { id: 'local-1', title: 'My own event', start: '2026-11-05T10:00:00', end: '2026-11-05T11:00:00' },
      { uid: 'ics-1@example.org', title: 'From .ics', start: '2026-11-06T10:00:00', end: '2026-11-06T11:00:00' },
      { uid: 'old@google.com', title: 'Last year', start: '2025-11-04T10:00:00', end: '2025-11-04T11:00:00', source: 'gcal' },
    ]);
    cal.ingestExternalEvents([], scope);
    assert.deepEqual(events().map(e => e.title).sort(), ['From .ics', 'Last year', 'My own event']);
  });

  it('removes Google events saved before events had a source (uid …@google.com)', () => {
    const { cal, events } = setup([
      { uid: 'legacy@google.com', title: 'Old sync', start: '2026-11-04T09:00:00', end: '2026-11-04T10:00:00' },
    ]);
    cal.ingestExternalEvents([gcal('a@google.com', 'Dentist', '2026-11-04T15:00:00', '2026-11-04T16:00:00')], scope);
    assert.deepEqual(events().map(e => e.title), ['Dentist']);
  });

  it('removes a locally moved event once it is deleted in Google, keeps it while it exists', () => {
    const moved = {
      uid: 'm@google.com', title: 'Moved', start: '2026-11-04T17:00:00', end: '2026-11-04T18:00:00',
      instanceStart: '2026-11-04T09:00:00', calendarInstanceId: 'm@google.com:2026-11-04T09:00:00',
      localOverride: true, updatedAt: new Date().toISOString(), source: 'gcal',
    };
    const { cal, events } = setup([moved]);
    cal.ingestExternalEvents([gcal('m@google.com', 'Moved', '2026-11-04T09:00:00', '2026-11-04T10:00:00')], scope);
    assert.deepEqual(events().map(e => e.start), ['2026-11-04T17:00:00']);
    cal.ingestExternalEvents([], scope);
    assert.deepEqual(events(), []);
  });

  it('without a scope nothing is removed (.ics import, older callers)', () => {
    const { cal, events } = setup();
    cal.ingestExternalEvents([gcal('a@google.com', 'Dentist', '2026-11-04T15:00:00', '2026-11-04T16:00:00')]);
    cal.ingestExternalEvents([gcal('b@google.com', 'Other', '2026-11-04T13:00:00', '2026-11-04T14:00:00')]);
    assert.equal(events().length, 2);
  });

  it('a title outside Latin-1 (emoji) does not break the sync', () => {
    const { cal, tasks } = setup();
    assert.doesNotThrow(() => cal.ingestExternalEvents([gcal('e@google.com', 'Gym 💪', '2026-11-04T18:00:00', '2026-11-04T19:00:00')], scope));
    assert.equal(tasks.size, 1);
  });
});

describe('Calendar: repeating Google events', () => {
  const week = (day, extra = {}) => ({
    ...gcal('week@google.com', 'Weekly', `2026-11-${day}T10:00:00`, `2026-11-${day}T11:00:00`),
    gcalEventId: `week_202611${day}T090000Z`, gcalCalendarId: 'primary', ...extra,
  });
  const days = events => events.map(e => e.start.slice(8, 13)).sort();
  const four = () => ['02', '09', '16', '23'].map(d => week(d));

  it('a new week does not replace another one', () => {
    const { cal, events } = setup();
    cal.ingestExternalEvents(four(), scope);
    cal.ingestExternalEvents([...four(), week('30')], scope);
    assert.deepEqual(days(events()), ['02T10', '09T10', '16T10', '23T10', '30T10']);
  });

  it('deleting one occurrence keeps the others, also after a sync', () => {
    const { cal, events } = setup();
    cal.ingestExternalEvents(four(), scope);
    cal.deleteEvent('week_20261109T090000Z');
    assert.deepEqual(days(events()), ['02T10', '16T10', '23T10']);
    cal.ingestExternalEvents(four(), scope); // Google still has it for a moment
    assert.deepEqual(days(events()), ['02T10', '16T10', '23T10']);
  });

  it('moving one occurrence here does not hide new ones', () => {
    const { cal, events } = setup();
    cal.ingestExternalEvents(four(), scope);
    cal.updateEvent('week_20261109T090000Z', { start: '2026-11-09T15:00', end: '2026-11-09T16:00' });
    cal.ingestExternalEvents([...four(), week('30')], scope);
    assert.deepEqual(days(events()), ['02T10', '09T15', '16T10', '23T10', '30T10']);
  });

  it('one occurrence deleted in Google leaves alone', () => {
    const { cal, events, tasks } = setup();
    cal.ingestExternalEvents(four(), scope);
    cal.ingestExternalEvents(four().filter(e => !e.start.includes('-16T')), scope);
    assert.deepEqual(days(events()), ['02T10', '09T10', '23T10']);
    assert.equal(tasks.size, 3);
  });
});

describe('Calendar: events changed in Google or sent from the app', () => {
  const at = (hour, extra = {}) => ({
    ...gcal('one@google.com', 'Dentist', `2026-11-04T${hour}:00:00`, `2026-11-04T${hour}:30:00`),
    gcalEventId: 'one', gcalCalendarId: 'primary', ...extra,
  });
  const later = min => new Date(Date.now() + min * 60000).toISOString();

  it('an event moved in Google leaves no copy at its old time, and can move back', () => {
    const { cal, events, tasks } = setup();
    cal.ingestExternalEvents([at('09')], scope);
    cal.ingestExternalEvents([at('15')], scope);
    assert.deepEqual([...tasks.values()].map(t => t.plannerDate), ['2026-11-04T15:00']);
    cal.ingestExternalEvents([at('09', { updatedAt: later(5) })], scope);
    assert.deepEqual(events().map(e => e.start), ['2026-11-04T09:00:00']);
    assert.deepEqual([...tasks.values()].map(t => t.plannerDate), ['2026-11-04T09:00']);
  });

  it('an event deleted in Google then put back comes back', () => {
    const { cal, events, tasks } = setup();
    cal.ingestExternalEvents([at('09')], scope);
    cal.ingestExternalEvents([], scope);
    assert.equal(tasks.size, 0);
    cal.ingestExternalEvents([at('09', { updatedAt: later(5) })], scope);
    assert.equal(events().length, 1);
    assert.equal(tasks.size, 1);
  });

  it('an event made in the app and sent to Google leaves once deleted there', () => {
    const { cal, events } = setup();
    const google = { ...scope, calendars: ['primary'] };
    cal.addEvent({ id: 'ev-1', title: 'Made here', start: '2026-11-04T09:00', end: '2026-11-04T10:00', gcalEventId: 'made', gcalCalendarId: 'primary' });
    cal.addEvent({ id: 'ev-2', title: 'Only here', start: '2026-11-04T11:00', end: '2026-11-04T12:00' });
    cal.ingestExternalEvents([], { ...google, keep: ['made'] }); // just sent: not in Google's list yet
    assert.equal(events().length, 2);
    cal.ingestExternalEvents([], { ...google, calendars: ['work@example.org'] }); // its calendar is not synced
    assert.equal(events().length, 2);
    cal.ingestExternalEvents([], google);
    assert.deepEqual(events().map(e => e.title), ['Only here']);
  });

  it('an event moved here out of the synced range is kept', () => {
    const { cal, events } = setup();
    cal.ingestExternalEvents([at('09')], scope);
    cal.updateEvent('one', { start: '2027-01-15T09:00', end: '2027-01-15T10:00' });
    cal.ingestExternalEvents([], scope);
    assert.equal(events().length, 1);
  });
});
