// Browser tests: what rings, when and how; choosing it in the forms and in Settings; the short Settings page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launch, openApp } from './harness.js';

const DAY = '2026-09-26';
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

const task = (name, time, minutes, extra = {}) => ({
  hash: name, id: name, user: 'main', name, plannerDate: time ? `${DAY}T${time}` : null, durationMinutes: minutes, isFixed: Boolean(time), deadline: null, ...extra,
});
const event = (extra = {}) => ({
  id: 'e1', uid: 'uid-1', calendarUid: 'uid-1', title: 'Meeting', start: `${DAY}T15:00`, end: `${DAY}T16:00`, isFixed: true, isCalendarEvent: true, ...extra,
});
const alarmWindow = page => page.evaluate(() => document.querySelector('.alarm-card')?.innerText || '');
async function at(page, ms) { await page.clock.runFor(ms); }

test('tasks ring as chosen: silent when placed by the app, start, end only, get ready, quiet hours', async () => {
  const { page, context, errors } = await openApp(browser, server.url, {
    device: 'phone', time: `${DAY}T11:58:30`,
    storage: { 'adhd-unified-tasks': [
      task('Laundry', null, 30),
      task('Call', '12:00', 10),
      task('Focus', '12:15', 5, { alarm: { atEnd: true } }),
      task('Leave', '12:35', 10, { alarm: { beforeMinutes: [10] } }),
      task('Night', '23:00', 10),
    ] },
  });
  try {
    assert.equal(await alarmWindow(page), '', 'the app-placed task running now does not ring');
    await at(page, 95_000); // 12:00:05
    assert.match(await alarmWindow(page), /Call/);
    await page.click('#alarm-stop-btn');
    await at(page, 10.5 * 60_000); // 12:10: Call is over, Laundry starts
    assert.equal(await alarmWindow(page), '', 'no ring at the end, none for the app-placed task');
    await at(page, 5 * 60_000); // 12:15:35
    assert.equal(await alarmWindow(page), '', 'Focus asked for its end only');
    await at(page, 4.6 * 60_000); // 12:20:11
    assert.match(await alarmWindow(page), /Focus/);
    await page.click('#alarm-stop-btn');
    const toast = page.evaluate(() => new Promise(resolve => {
      const show = window.DataManager.showNotification;
      window.DataManager.showNotification = (msg, ...rest) => { resolve(msg); return show(msg, ...rest); };
    }));
    await at(page, 5 * 60_000); // 12:25
    assert.match(await toast, /Leave.*10 min/);
    assert.equal(await alarmWindow(page), '', '"get ready" is gentle');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('quiet hours keep the evening silent, and the phone apps get the same list with a sound per alarm', async () => {
  const { page, context, errors } = await openApp(browser, server.url, {
    device: 'phone', time: `${DAY}T22:29:30`,
    storage: { 'adhd-unified-tasks': [
      task('Night', '22:30', 10),
      task('Pills', '23:00', 5, { alarm: { atStart: true, sound: 'notification', evenInQuietHours: true } }),
      { ...task('Tomorrow', '09:00', 30, { alarm: { atStart: true, atEnd: true, sound: 'alarm' } }), plannerDate: '2026-09-27T09:00' },
    ] },
  });
  try {
    const list = await page.evaluate(() => {
      const calls = [];
      window.__TAURI__ = { core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return null; } } };
      window.dispatchEvent(new Event('scheduleNeedsRefresh'));
      return calls.filter(c => c[0] === 'native_schedule_alarms').at(-1)[1].alarms
        .map(a => [new Date(a.at).toTimeString().slice(0, 5), a.body, a.style]);
    });
    assert.deepEqual(list, [['23:00', 'Pills', 'standard'], ['09:00', 'Tomorrow', 'intrusive'], ['09:30', 'Tomorrow', 'intrusive']]);
    await at(page, 60_000);
    assert.equal(await alarmWindow(page), '', '22:30 is in the quiet hours');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('event form: the alarm is saved; an alarm on a Google event survives sync and does not freeze the event', async () => {
  const { page, context, errors } = await openApp(browser, server.url, {
    device: 'phone', time: `${DAY}T11:00:00`,
    storage: { 'adhd-unified-tasks': [], 'adhd-calendar-events': [event()] },
  });
  try {
    await page.evaluate(() => window.switchTool('planner'));
    await at(page, 300);
    await page.click('#add-event-btn');
    assert.equal(await page.locator('#event-done-btn').isVisible(), false, 'no "Done" on a new event');
    await page.fill('#event-title', 'Dentist');
    await page.fill('#event-time', '12:00');
    assert.match(await page.locator('#event-alarm select').first().evaluate(s => s.selectedOptions[0].text), /Usual \(At the start\)/);
    await page.locator('#event-alarm select').first().selectOption('custom');
    await page.locator('#event-alarm [data-f="minutes"]').fill('45');
    await page.locator('#event-alarm [data-f="end"]').check();
    await page.click('.event-save');
    const saved = await page.evaluate(() => window.TaskStore.getAllTasks().find(t => t.name === 'Dentist').alarm);
    await page.evaluate(() => window.DayPlanner.rerender());
    await page.locator('.timeline .event', { hasText: 'Dentist' }).first().click();
    assert.equal(await page.locator('#event-alarm select').first().evaluate(x => x.selectedOptions[0].text), '45 min before, At the end');
    await page.click('.event-save');
    assert.deepEqual(await page.evaluate(() => window.TaskStore.getAllTasks().find(t => t.name === 'Dentist').alarm), saved, 'opening and saving keeps it');
    assert.deepEqual(saved, { beforeMinutes: [45], atStart: false, atEnd: true, sound: null, evenInQuietHours: false });

    await page.locator('.timeline .event', { hasText: 'Meeting' }).first().click();
    await at(page, 100);
    assert.match(await page.locator('#event-alarm select').first().evaluate(s => s.selectedOptions[0].text), /Usual \(10 min before\)/);
    await page.locator('#event-alarm select').first().selectOption('none');
    await page.click('.event-save');
    const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('adhd-calendar-events')).map(e => [e.start.slice(11, 16), e.localOverride, e.alarm?.beforeMinutes]));
    assert.deepEqual(await read(), [['15:00', false, []]]);
    // Google moves the meeting: the app follows and keeps the alarm.
    await page.evaluate(ev => window.CalendarTool.ingestExternalEvents([ev]), { ...event(), id: 'e1b', start: `${DAY}T17:00`, end: `${DAY}T18:00` });
    assert.deepEqual(await read(), [['17:00', false, []]]);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('quick add understands "remind me", and an assistant changes alarms and defaults in the app', async () => {
  const { page, context, errors } = await openApp(browser, server.url, {
    device: 'phone', time: `${DAY}T11:00:00`,
    storage: { 'adhd-calendar-events': [event({ localOverride: false })],
      'adhd-tool-routines': [{ id: 'r1', name: 'Evening', startTime: '20:00', weekDays: [0, 1, 2, 3, 4, 5, 6], tasks: [{ id: 's', name: 'Tidy', duration: 10 }] }] },
  });
  try {
    const parsed = await page.evaluate(() => window.TaskParser.parse('Call mom tomorrow at 5pm for 20 min, remind me 10 min before'));
    assert.deepEqual([parsed.durationMinutes, parsed.alarm.beforeMinutes, parsed.alarm.atStart], [20, [10], false]);
    assert.doesNotMatch(parsed.name, /remind/i);

    const result = await page.evaluate(async () => {
      const { makeOp } = await import('/core/assistant-ops.js');
      const now = new Date();
      const ops = [
        makeOp('set_alarms', { ids: ['e1', 'r1'], alarm: { atStart: true, atEnd: true } }, now).op,
        makeOp('set_alarm_settings', { defaults: { task: { beforeMinutes: [5] } }, quietHours: { enabled: false } }, now).op,
      ];
      const applied = await window.AssistantInbox.applyInbox({ ops }, now);
      const read = () => ({
        event: JSON.parse(localStorage.getItem('adhd-calendar-events'))[0],
        routine: JSON.parse(localStorage.getItem('adhd-tool-routines'))[0],
        settings: window.TaskAlarms.alarmSettings(window.ConfigManager.getConfig()),
      });
      const after = read();
      await window.AssistantInbox.undoChange(ops[0].id);
      return { applied, after, undone: read() };
    });
    assert.deepEqual(result.applied, { applied: 2, failed: 0 });
    assert.equal(result.after.event.alarm.atEnd, true);
    assert.equal(result.after.event.localOverride, false, 'Google still controls the event');
    assert.equal(result.after.routine.alarm.atEnd, true);
    assert.deepEqual([result.after.settings.defaults.task.beforeMinutes, result.after.settings.quietHours.enabled], [[5], false]);
    assert.deepEqual([result.undone.event.alarm, result.undone.routine.alarm], [null, null]);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

for (const device of ['phone', 'desktop']) {
  test(`Settings is short: five sections, .ics import under "More settings", alarms apply at once (${device})`, async () => {
    const { page, context, errors } = await openApp(browser, server.url, { device, time: `${DAY}T11:00:00` });
    try {
      await page.evaluate(() => window.switchTool('settings'));
      await at(page, 300);
      const top = await page.$$eval('#settings .settings-grid > .settings-panel', els => els.map(e => e.querySelector('summary').textContent.trim()));
      assert.deepEqual(top, ['My day', 'Alarms', 'Google Calendar & Drive', 'AI assistant (optional)', 'More settings']);
      assert.equal(await page.locator('#import-ics-btn').isVisible(), false);
      assert.ok(await page.evaluate(() => document.getElementById('import-ics-btn').closest('.settings-panel').parentElement.closest('.settings-panel')), '.ics import is inside another section');

      await page.locator('#settings summary', { hasText: 'Alarms' }).click();
      await page.locator('[data-kind="event"] select').first().selectOption('startEnd');
      await page.fill('#setting-quiet-from', '21:00');
      await page.locator('#setting-quiet-from').blur();
      const s = await page.evaluate(() => window.TaskAlarms.alarmSettings(window.ConfigManager.getConfig()));
      assert.deepEqual([s.defaults.event.atStart, s.defaults.event.atEnd, s.quietHours.from], [true, true, '21:00']);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll');
      await page.locator('#settings summary', { hasText: 'My day' }).click();
      await page.fill('#setting-task-buffer', '0');
      await page.locator('#setting-task-buffer').blur();
      assert.equal(await page.evaluate(() => window.ConfigManager.getConfig().bufferDurationMinutes), 0, 'saved without a Save button');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}
