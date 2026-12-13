// End-to-end browser test: routines as Task/Event-compatible steps materialized into
// calendar events & Google Calendar, with single-day adaptation leaving other days intact.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launch, openApp, sampleDay } from './harness.js';

const MON = '2026-09-28'; // Monday
const TUE = '2026-09-29'; // Tuesday
const NOW = new Date(`${MON}T06:00:00`);
let server;
let browser;

before(async () => {
  server = await startServer();
  browser = await launch();
});
after(async () => {
  await browser?.close();
  server?.stop();
});

test('routine steps fill calendar & GCal, never become tasks, and single-day edit leaves other days untouched', async () => {
  const seed = sampleDay(MON);
  seed['adhd-tool-routines'] = [{
    id: 'r1',
    name: 'Morning routine',
    startTime: '07:00',
    weekDays: [1, 2], // Mon, Tue
    syncToCalendar: false,
    tasks: [
      { id: 's1', name: 'Shower', duration: 20, location: 'Bathroom', notes: 'Quick' },
      { id: 's2', name: 'Breakfast', duration: 15 },
    ],
  }];
  seed['adhd-calendar-events'] = [];
  seed['adhd-unified-tasks'] = [];

  const gcalRequests = [];
  let nextId = 1;
  const gcalRoute = [/^https:\/\/www\.googleapis\.com\/calendar\/v3\//, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    gcalRequests.push({ method, path: url.pathname, body });
    if (method === 'POST') {
      const id = `gcal-r-${nextId++}`;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, iCalUID: `${id}@google.com` }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  }];
  const driveRoute = [/^https:\/\/www\.googleapis\.com\/(upload\/)?drive\/v3\//, async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/drive/v3/files' && req.method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ files: [] }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'backup-1' }) });
  }];

  const storage = {
    ...seed,
    gcalClientId: 'test-client.apps.googleusercontent.com',
    gcalConnected: 'true',
  };
  const session = {
    'google-token:https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/drive.appdata': {
      token: 'fake-cal',
      expiresAt: NOW.getTime() + 3600_000,
    },
  };

  const { page, context, errors, external } = await openApp(browser, server.url, {
    device: 'desktop',
    time: NOW.toISOString(),
    storage,
    session,
    routes: [driveRoute, gcalRoute],
  });

  try {
    // 1. Open Routine tab, edit routine, and click "Fill calendar"
    await page.evaluate(() => {
      window.switchTool('routine');
      window.RoutinePlayer.edit('r1');
    });
    await page.waitForSelector('#routine-edit-modal:not(.hidden)');
    await page.click('#routine-fill-calendar-btn');

    await page.waitForFunction(() => {
      const evs = JSON.parse(localStorage.getItem('adhd-calendar-events') || '[]');
      return evs.filter(e => e.source === 'routine-event').length === 4 && evs.every(e => e.gcalEventId);
    });

    const afterFill = await page.evaluate(() => ({
      events: JSON.parse(localStorage.getItem('adhd-calendar-events') || '[]'),
      tasks: window.TaskStore.getAllTasks(),
    }));
    assert.equal(afterFill.events.length, 4, 'Mon + Tue × 2 steps materialized');
    assert.equal(afterFill.tasks.length, 0, 'routine steps never created as tasks');
    const posts = gcalRequests.filter(r => r.method === 'POST');
    assert.equal(posts.length, 4);
    assert.equal(posts[0].body.extendedProperties.private.adhdRoutineId, 'r1');
    assert.equal(posts[0].body.location, 'Bathroom');

    // 2. Single-day adaptation: open planner on Monday, move Monday's Breakfast via CalendarTool (and check GCal PATCH)
    await page.evaluate(() => window.switchTool('planner'));
    await page.clock.runFor(300);
    const drawnMon = await page.$$eval('#time-blocks .timeline-lane .event.routine-step-event', els => els.map(e => e.dataset.title));
    assert.deepEqual(drawnMon, ['Shower', 'Breakfast']);

    // Simulate single-day move of Monday's Breakfast (like dragging in Day Planner)
    const monBreakfast = afterFill.events.find(e => e.routineDate === MON && e.routineStepId === 's2');
    await page.evaluate(ev => {
      const updated = window.CalendarTool.updateEvent(ev.id, { start: '2026-09-28T08:00', end: '2026-09-28T08:15' });
      window.GoogleCalendarSync.updateEvent(updated);
    }, monBreakfast);
    await page.waitForTimeout(100);
    assert.ok(gcalRequests.some(r => r.method === 'PATCH' && r.path.includes(monBreakfast.gcalEventId)));

    // 3. Re-fill with updated routine start time (06:30): Tuesday shifts to 06:30, Monday's Breakfast stays at 08:00!
    await page.evaluate(async () => {
      const list = JSON.parse(localStorage.getItem('adhd-tool-routines') || '[]');
      list[0].startTime = '06:30';
      localStorage.setItem('adhd-tool-routines', JSON.stringify(list));
      await window.RoutinePlayer.fillCalendar('r1', { days: 7, interactive: false });
    });

    const afterRefresh = await page.evaluate(() => JSON.parse(localStorage.getItem('adhd-calendar-events') || '[]'));
    const monB2 = afterRefresh.find(e => e.routineDate === MON && e.routineStepId === 's2');
    const tueS2 = afterRefresh.find(e => e.routineDate === TUE && e.routineStepId === 's1');
    assert.equal(monB2.start, `${MON}T08:00`, 'single-day override preserved');
    assert.equal(tueS2.start, `${TUE}T06:30`, 'other days updated from template');

    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally {
    await context.close();
  }
});
