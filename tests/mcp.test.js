// mcp/: the MCP server speaks the protocol, reads the app backup and writes only the inbox.
// Uses a local folder instead of Google Drive (ADHD_MCP_DATA_DIR). See mcp/AGENTS.md.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../mcp/server.js', import.meta.url));
const today = new Date();
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DAY = ymd(today);
const TOMORROW = ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1));

function writeBackup(dir, extra = {}) {
  const backup = {
    'adhd-unified-tasks': [
      { hash: 'big', id: 'big', user: 'main', name: 'Tax report', durationMinutes: 120, importance: 8, urgency: 6, deadline: '2099-01-01' },
      { hash: 'gone', id: 'gone', user: 'main', name: 'Deleted one', durationMinutes: 10 },
    ],
    'adhd-deleted-tasks': [{ id: 'gone', deletedAt: '2026-01-01T00:00:00Z' }],
    'adhd-tool-routines': [{ id: 'r1', name: 'Morning routine', startTime: '07:00', weekDays: [0, 1, 2, 3, 4, 5, 6],
      tasks: [{ name: 'Shower', duration: 20 }, { name: 'Breakfast', duration: 10 }] }],
    'adhd-calendar-events': [
      { id: 'e1', title: 'Lab meeting', start: `${DAY}T23:00`, end: `${DAY}T23:30`, isFixed: true },
      { id: 'e2', title: 'Dentist', start: `${TOMORROW}T10:00`, end: `${TOMORROW}T11:00`, isFixed: true },
    ],
    'adhd-ai-settings': { apiKey: 'secret' },
    metadata: { app: 'ADHD Tools Hub', exportedAt: new Date().toISOString() },
    ...extra,
  };
  writeFileSync(join(dir, 'adhd-tools-hub-backup.json'), JSON.stringify(backup));
  return backup;
}

// Talk to the server over stdio.
function startServer(env) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  const extraLines = [];
  createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line);
    if (waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); } else extraLines.push(msg);
  });
  let next = 1;
  const request = (method, params) => new Promise(resolve => {
    const id = next++;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const call = async (name, args = {}) => {
    const { result } = await request('tools/call', { name, arguments: args });
    return { isError: result.isError, text: result.content[0].text, data: result.isError ? null : JSON.parse(result.content[0].text) };
  };
  return { child, request, call, extraLines, stop: () => child.kill() };
}

describe('MCP server (stdio, local folder)', () => {
  let dir;
  let server;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'adhd-mcp-'));
    writeBackup(dir);
    server = startServer({ ADHD_MCP_DATA_DIR: dir });
  });
  after(() => {
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  test('initialize, notifications and ping follow the protocol', async () => {
    const init = await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.ok(init.result.capabilities.tools);
    assert.match(init.result.instructions, /get_overview/);
    server.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    assert.deepEqual((await server.request('ping')).result, {});
    assert.equal((await server.request('nope/nothing')).error.code, -32601);
    assert.deepEqual(server.extraLines, [], 'notifications get no answer');
  });

  test('tools/list gives valid tools', async () => {
    const { result } = await server.request('tools/list');
    const names = result.tools.map(t => t.name);
    for (const name of ['get_overview', 'list_tasks', 'get_schedule', 'find_free_slots', 'list_routines', 'list_events',
      'add_task', 'update_task', 'schedule_task', 'complete_task', 'delete_task', 'break_down_task',
      'add_routine', 'update_routine', 'delete_routine', 'fill_routine_calendar', 'add_event', 'update_event', 'delete_event', 'undo_change']) {
      assert.ok(names.includes(name), name);
    }
    result.tools.forEach(t => {
      assert.match(t.name, /^[a-z_]+$/);
      assert.ok(t.title, `${t.name} has title`);
      assert.ok(t.annotations && typeof t.annotations.readOnlyHint === 'boolean', `${t.name} has annotations`);
      assert.equal(t.inputSchema.type, 'object');
      assert.ok(t.description.length > 20);
    });
  });

  test('reads the backup: tasks, routines, schedule; hides deleted tasks and secrets', async () => {
    const overview = await server.call('get_overview');
    assert.equal(overview.isError, false);
    assert.equal(overview.data.counts.pending, 1);
    assert.ok(overview.data.upcoming.some(u => u.name === 'Dentist' && u.start === `${TOMORROW}T10:00`), 'next events of the coming days');
    const tasks = await server.call('list_tasks', { filter: 'all' });
    assert.deepEqual(tasks.data.tasks.map(t => t.id), ['big']);
    const routines = await server.call('list_routines');
    assert.equal(routines.data.routines[0].bookedMinutes, 33, 'routine books steps + 10 %');
    const day = await server.call('get_schedule', { date: DAY });
    assert.ok(day.data.items.some(i => i.name === 'Morning routine' && i.start === '07:00' && i.end === '07:33'));
    assert.doesNotMatch(JSON.stringify([overview, tasks, routines, day]), /secret/);
  });

  test('writes go to the inbox only, never to the backup', async () => {
    const before = readFileSync(join(dir, 'adhd-tools-hub-backup.json'), 'utf8');
    const added = await server.call('add_task', { name: 'Buy milk', minutes: 15 });
    assert.equal(added.isError, false, added.text);
    const split = await server.call('break_down_task', { id: 'big', steps: [{ name: 'Collect receipts', minutes: 20 }, { name: 'Fill form', minutes: 30 }] });
    assert.equal(split.isError, false, split.text);
    assert.equal(readFileSync(join(dir, 'adhd-tools-hub-backup.json'), 'utf8'), before);
    const inbox = JSON.parse(readFileSync(join(dir, 'adhd-tools-assistant-inbox.json'), 'utf8'));
    assert.deepEqual(inbox.ops.map(o => o.tool), ['add_task', 'break_down_task']);
    // The AI sees its own waiting changes.
    const overview = await server.call('get_overview');
    assert.equal(overview.data.waitingForApp.length, 2);
    const tasks = await server.call('list_tasks');
    assert.ok(tasks.data.tasks.some(t => t.name === 'Buy milk'));
    assert.ok(!tasks.data.tasks.some(t => t.id === 'big'), 'the split task is archived');
  });

  test('a busy time is refused with the next free time', async () => {
    const r = await server.call('add_task', { name: 'Call bank', minutes: 15, start: `${DAY}T07:10` });
    assert.equal(r.isError, true);
    assert.match(r.text, /Morning routine/);
    assert.match(r.text, /07:35/);
  });

  test('calendar events live in list_events and never appear in list_tasks', async () => {
    const dir2 = mkdtempSync(join(tmpdir(), 'adhd-mcp-ev-'));
    writeBackup(dir2, {
      'adhd-unified-tasks': [
        { hash: 't1', id: 't1', user: 'main', name: 'Real task', durationMinutes: 20 },
        { hash: 'calcopy', id: 'calcopy', user: 'main', name: 'Synced GCal', plannerDate: `${TOMORROW}T09:00`, durationMinutes: 60, isFixed: true, isCalendarEvent: true, isActionable: false, source: 'calendar-import' },
      ],
    });
    const s2 = startServer({ ADHD_MCP_DATA_DIR: dir2 });
    try {
      const tasks = await s2.call('list_tasks', { filter: 'all' });
      assert.deepEqual(tasks.data.tasks.map(t => t.id), ['t1']);
      const events = await s2.call('list_events', { from: DAY, to: TOMORROW });
      assert.equal(events.data.events.length, 2);
      assert.ok(events.data.events.some(e => e.name === 'Dentist' && e.version));
    } finally {
      s2.stop();
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  test('acceptance examples: routine edit + dryRun + undo, event reschedule + idempotency, tomorrow free slots, and read-only scope', async () => {
    const dir2 = mkdtempSync(join(tmpdir(), 'adhd-mcp-acc-'));
    writeBackup(dir2);
    const s2 = startServer({ ADHD_MCP_DATA_DIR: dir2 });
    try {
      // 1. Routine edit: shift 30 min earlier on weekdays + add 10 min Medication step after Breakfast, preview then apply then undo.
      const rBefore = (await s2.call('list_routines')).data.routines[0];
      const preview = await s2.call('update_routine', {
        id: rBefore.id,
        start: '06:30',
        weekDays: [1, 2, 3, 4, 5],
        steps: [...rBefore.steps, { name: 'Medication', minutes: 10 }],
        expectedVersion: rBefore.version,
        dryRun: true,
      });
      assert.equal(preview.isError, false);
      assert.equal(preview.data.dryRun, true);
      assert.equal((await s2.call('list_routines')).data.routines[0].start, '07:00', 'dryRun does not mutate');

      const applied = await s2.call('update_routine', {
        id: rBefore.id,
        start: '06:30',
        weekDays: [1, 2, 3, 4, 5],
        steps: [...rBefore.steps, { name: 'Medication', minutes: 10 }],
        expectedVersion: rBefore.version,
      });
      assert.equal(applied.isError, false);
      const rAfter = (await s2.call('list_routines')).data.routines[0];
      assert.equal(rAfter.start, '06:30');
      assert.equal(rAfter.steps.length, 3);
      assert.equal(rAfter.steps[2].name, 'Medication');

      const undone = await s2.call('undo_change', { changeId: applied.data.changeId });
      assert.equal(undone.isError, false);
      const rRestored = (await s2.call('list_routines')).data.routines[0];
      assert.equal(rRestored.start, '07:00');
      assert.equal(rRestored.steps.length, 2);

      // 2. Event reschedule: conflict returns nextFreeSlots; idempotencyKey prevents duplicate queue on retry.
      await s2.call('add_event', { name: 'Busy afternoon', start: `${TOMORROW}T14:00`, minutes: 90 });
      const evs = (await s2.call('list_events', { from: TOMORROW, to: TOMORROW })).data.events;
      const dentist = evs.find(e => e.name === 'Dentist');
      const clash = await s2.call('update_event', { id: dentist.id, start: `${TOMORROW}T14:15` });
      assert.equal(clash.isError, true);
      const errObj = JSON.parse(clash.text);
      assert.equal(errObj.code, 'TIME_CONFLICT');
      assert.ok(errObj.details.nextFreeSlots.some(s => s.startsWith(`${TOMORROW}T15:30`)));

      const moved1 = await s2.call('update_event', { id: dentist.id, start: `${TOMORROW}T15:30`, idempotencyKey: 'move-dentist-1' });
      const moved2 = await s2.call('update_event', { id: dentist.id, start: `${TOMORROW}T15:30`, idempotencyKey: 'move-dentist-1' });
      assert.equal(moved1.data.changeId, moved2.data.changeId);
      assert.equal(moved2.data.deduplicated, true);

      // 3. Tomorrow overview + free slots for 45 min deep work in afternoon window.
      const sched = await s2.call('get_schedule', { date: TOMORROW });
      assert.ok(sched.data.timezone && sched.data.timezoneOffset);
      assert.ok(sched.data.items.some(i => i.name === 'Dentist' && i.start === '15:30'));
      const free = await s2.call('find_free_slots', { date: TOMORROW, minutes: 45, fromTime: '12:00', toTime: '18:00' });
      assert.ok(free.data.free.some(w => w.start === `${TOMORROW}T12:00` && w.minutes === 120));

      // MCP resources & prompts
      const resList = await s2.request('resources/list');
      assert.ok(resList.result.resources.some(r => r.uri === 'adhd://overview'));
      const resRead = await s2.request('resources/read', { uri: 'adhd://routines' });
      assert.ok(JSON.parse(resRead.result.contents[0].text).routines.length >= 1);
      const prompts = await s2.request('prompts/list');
      assert.ok(prompts.result.prompts.some(p => p.name === 'morning_briefing'));
      const gotPrompt = await s2.request('prompts/get', { name: 'adjust_routine', arguments: { goal: '30 min earlier' } });
      assert.match(gotPrompt.result.messages[0].content.text, /list_routines/);

      // 3b. Fill routine into calendar events and adapt one single day's step without altering other days.
      const filled = await s2.call('fill_routine_calendar', { id: 'r1', fromDate: DAY, days: 2 });
      assert.equal(filled.isError, false, filled.text);
      assert.equal(filled.data.created, 4);
      const rEvents = (await s2.call('list_events', { from: DAY, to: TOMORROW })).data.events.filter(e => e.routineId === 'r1');
      assert.equal(rEvents.length, 4);
      const day1Shower = rEvents.find(e => e.routineDate === DAY && e.name === 'Shower');
      const day2Shower = rEvents.find(e => e.routineDate === TOMORROW && e.name === 'Shower');
      const adapted = await s2.call('update_event', { id: day1Shower.id, start: `${DAY}T08:00`, minutes: 25 });
      assert.equal(adapted.isError, false, adapted.text);
      const rEventsAfter = (await s2.call('list_events', { from: DAY, to: TOMORROW })).data.events.filter(e => e.routineId === 'r1');
      assert.equal(rEventsAfter.find(e => e.id === day1Shower.id).start, `${DAY}T08:00`);
      assert.equal(rEventsAfter.find(e => e.id === day2Shower.id).start, `${TOMORROW}T07:00`);
    } finally {
      s2.stop();
      rmSync(dir2, { recursive: true, force: true });
    }

    // 4. Read-only scope allows reads and refuses writes with FORBIDDEN_SCOPE.
    const dirRo = mkdtempSync(join(tmpdir(), 'adhd-mcp-ro-'));
    writeBackup(dirRo);
    const sRo = startServer({ ADHD_MCP_DATA_DIR: dirRo, ADHD_MCP_SCOPES: 'read' });
    try {
      const free = await sRo.call('find_free_slots', { date: TOMORROW, minutes: 45 });
      assert.equal(free.isError, false);
      const denied = await sRo.call('update_routine', { id: 'r1', start: '06:30' });
      assert.equal(denied.isError, true);
      assert.equal(JSON.parse(denied.text).code, 'FORBIDDEN_SCOPE');
      const deniedEvent = await sRo.call('update_event', { id: 'e2', start: `${TOMORROW}T16:00` });
      assert.equal(JSON.parse(deniedEvent.text).code, 'FORBIDDEN_SCOPE');
      const deniedUndo = await sRo.call('undo_change', { changeId: 'op-1' });
      assert.equal(JSON.parse(deniedUndo.text).code, 'FORBIDDEN_SCOPE');
    } finally {
      sRo.stop();
      rmSync(dirRo, { recursive: true, force: true });
    }
  });

  test('alarms: an agent reads what rings, sets it finely for tasks, events and routines, changes the defaults, and undoes', async () => {
    const alarmDir = mkdtempSync(join(tmpdir(), 'adhd-mcp-alarms-'));
    writeBackup(alarmDir);
    const s = startServer({ ADHD_MCP_DATA_DIR: alarmDir });
    const rings = async () => (await s.call('list_alarms', { date: TOMORROW })).data;
    try {
      let day = await rings();
      const find = name => day.rings.filter(r => r.name === name).map(r => `${r.at.slice(11)} ${r.rings} ${r.sound} ${r.setBy}`);
      assert.deepEqual(find('Dentist'), ['09:50 10 min before the start notification default']);
      const event = day.rings.find(r => r.name === 'Dentist').id;
      const routine = day.rings.find(r => r.name === 'Morning routine').id;

      const added = await s.call('add_task', { name: 'Medicine', minutes: 5, start: `${TOMORROW}T23:30`, alarm: { atStart: true, atEnd: true, sound: 'alarm', evenInQuietHours: true } });
      assert.equal(added.isError, false, added.text);
      await s.call('add_task', { name: 'Read', minutes: 20, start: `${TOMORROW}T22:30` });
      const set = await s.call('set_alarms', { ids: [event, routine], alarm: { beforeMinutes: [60, 15] } });
      assert.equal(set.isError, false, set.text);
      day = await rings();
      assert.deepEqual(find('Dentist'), ['09:00 60 min before the start notification item', '09:45 15 min before the start notification item']);
      assert.deepEqual(find('Medicine'), ['23:30 at the start alarm item', '23:35 at the end alarm item']);
      assert.deepEqual(day.silencedByQuietHours.map(r => r.name).sort(), ['Morning routine', 'Morning routine', 'Read'], '06:00, 06:45 and 22:30 are quiet');

      const settings = await s.call('set_alarm_settings', { defaults: { task: { atEnd: true } }, quietHours: { from: '23:00' } });
      assert.equal(settings.isError, false, settings.text);
      day = await rings();
      assert.deepEqual(find('Read'), ['22:50 at the end alarm default']);
      assert.deepEqual(day.quietHours, { enabled: true, from: '23:00', to: '07:00' });

      await s.call('undo_change', { changeId: settings.data.changeId });
      await s.call('undo_change', { changeId: set.data.changeId });
      day = await rings();
      assert.deepEqual(find('Dentist'), ['09:50 10 min before the start notification default']);
      assert.equal(day.quietHours.from, '22:00');

      const wrong = await s.call('set_alarms', { ids: [event, 'nope'], alarm: null });
      assert.match(wrong.text, /nope/);
      assert.match((await s.call('update_task', { id: 'big', alarm: { beforeMinutes: [0] } })).text, /≥ 1/);
    } finally {
      s.stop();
      rmSync(alarmDir, { recursive: true, force: true });
    }
  });

  test('bad input and unknown tools are errors, not crashes', async () => {
    assert.match((await server.call('add_task', { minutes: 5 })).text, /name is required/);
    assert.match((await server.call('update_task', { id: 'nope', name: 'x' })).text, /No task/);
    assert.match((await server.call('rm_rf')).text, /Unknown tool/);
  });

  test('ops the app already applied leave the inbox', async () => {
    const inbox = JSON.parse(readFileSync(join(dir, 'adhd-tools-assistant-inbox.json'), 'utf8'));
    writeBackup(dir, { 'adhd-assistant-applied': inbox.ops.map(o => ({ id: o.id, ok: true })) });
    await server.call('add_task', { name: 'Water plants', minutes: 5 });
    const after = JSON.parse(readFileSync(join(dir, 'adhd-tools-assistant-inbox.json'), 'utf8'));
    assert.deepEqual(after.ops.map(o => o.input.name), ['Water plants']);
  });
});

describe('MCP server without Google sign-in', () => {
  test('lists tools and explains how to connect instead of crashing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'adhd-mcp-home-'));
    const server = startServer({ ADHD_MCP_DATA_DIR: '', ADHD_MCP_CREDENTIALS: join(home, 'none.json'), GOOGLE_REFRESH_TOKEN: '' });
    try {
      assert.ok((await server.request('tools/list')).result.tools.length > 5);
      const r = await server.call('get_overview');
      assert.equal(r.isError, true);
      assert.match(r.text, /mcp:auth/);
      assert.ok(!existsSync(join(home, 'none.json')));
    } finally {
      server.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('MCP server over HTTP', () => {
  test('needs the secret token; answers JSON-RPC', async () => {
    const { createHttpServer } = await import('../mcp/server.js');
    assert.throws(() => createHttpServer({ token: 'short' }), /ADHD_MCP_TOKEN/);
    const token = 'x'.repeat(32);
    const http = createHttpServer({ token, store: async () => { throw new Error('no store in this test'); } });
    await new Promise(r => http.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${http.address().port}`;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    try {
      assert.equal((await fetch(`${base}/mcp`, { method: 'POST', body })).status, 401);
      assert.equal((await fetch(`${base}/mcp/wrong`, { method: 'POST', body })).status, 401);
      const ok = await fetch(`${base}/mcp`, { method: 'POST', body, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
      assert.equal(ok.status, 200);
      assert.ok((await ok.json()).result.tools.length > 5);
      const viaPath = await fetch(`${base}/mcp/${token}`, { method: 'POST', body });
      assert.equal(viaPath.status, 200);
      const note = await fetch(`${base}/mcp/${token}`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
      assert.equal(note.status, 202);
      assert.equal((await fetch(`${base}/mcp/${token}`)).status, 405);
    } finally {
      http.close();
    }
  });

  test('serves REST /api/v1/*, /openapi.json, scoped tokens, optional OAuth 2.1, and CLI --json', async () => {
    const { createHttpServer, runCli } = await import('../mcp/server.js');
    const { createFileStore } = await import('../mcp/store.js');
    const { createHash } = await import('node:crypto');
    const dirHttp = mkdtempSync(join(tmpdir(), 'adhd-mcp-http-'));
    writeBackup(dirHttp);
    const readTok = 'read-token-' + 'r'.repeat(20);
    const fullTok = 'full-token-' + 'f'.repeat(20);
    const http = createHttpServer({
      token: fullTok,
      tokensJson: JSON.stringify({ [readTok]: ['read'], [fullTok]: ['read', 'write'] }),
      publicUrl: 'https://adhd.example.test',
      store: async () => createFileStore(dirHttp),
    });
    await new Promise(r => http.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${http.address().port}`;
    try {
      // OpenAPI spec
      const spec = await (await fetch(`${base}/openapi.json`)).json();
      assert.equal(spec.openapi, '3.1.0');
      assert.ok(spec.paths['/api/v1/tools/update_routine']);
      assert.ok(spec.paths['/api/v1/events']);

      // 401 advertises RFC 9728 resource_metadata
      const unauth = await fetch(`${base}/api/v1/overview`);
      assert.equal(unauth.status, 401);
      assert.match(unauth.headers.get('www-authenticate') || '', /resource_metadata=/);

      // Scoped Bearer tokens on REST
      const ov = await fetch(`${base}/api/v1/overview`, { headers: { Authorization: `Bearer ${readTok}` } });
      assert.equal(ov.status, 200);
      const roWrite = await fetch(`${base}/api/v1/tools/add_event`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${readTok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Test', start: `${TOMORROW}T16:00`, minutes: 30 }),
      });
      assert.equal(roWrite.status, 403);

      const okWrite = await fetch(`${base}/api/v1/tools/add_event`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${fullTok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Team sync', start: `${TOMORROW}T16:00`, minutes: 30 }),
      });
      assert.equal(okWrite.status, 200);
      assert.equal((await okWrite.json()).ok, true);

      // OAuth 2.1 metadata + DCR + PKCE S256
      const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
      assert.equal(prm.resource, 'https://adhd.example.test/mcp');
      const asm = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
      assert.equal(asm.token_endpoint, 'https://adhd.example.test/oauth/token');
      const reg = await (await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['https://client.example.test/cb'] }),
      })).json();
      assert.ok(reg.client_id);

      const verifier = 'verifier-' + 'v'.repeat(40);
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const authRes = await fetch(`${base}/oauth/authorize`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: reg.client_id,
          redirect_uri: 'https://client.example.test/cb',
          state: 'st1',
          code_challenge: challenge,
          resource: 'https://adhd.example.test/mcp',
          scope: 'read',
          secret: fullTok,
        }),
      });
      assert.equal(authRes.status, 302);
      const code = new URL(authRes.headers.get('location')).searchParams.get('code');
      const tokRes = await (await fetch(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'https://client.example.test/cb',
          code_verifier: verifier,
          resource: 'https://adhd.example.test/mcp',
        }),
      })).json();
      assert.ok(tokRes.access_token);
      const mcpCall = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokRes.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_events', arguments: {} } }),
      });
      assert.equal(mcpCall.status, 200);
      const mcpJson = await mcpCall.json();
      assert.equal(mcpJson.result.isError, false);

      // CLI --json
      let cliOut = '';
      const origWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = chunk => { cliOut += chunk; return true; };
      try {
        const exitCode = await runCli(['find_free_slots', '--json', JSON.stringify({ date: TOMORROW, minutes: 30 })], async () => createFileStore(dirHttp), {});
        assert.equal(exitCode, 0);
        const parsed = JSON.parse(cliOut);
        assert.equal(parsed.date, TOMORROW);
      } finally {
        process.stdout.write = origWrite;
      }
    } finally {
      http.close();
      rmSync(dirHttp, { recursive: true, force: true });
    }
  });
});

// Every error the user can meet links to a fix that exists (docs/mcp-troubleshooting.md).
describe('MCP setup docs', () => {
  const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  // GitHub's heading ids: lower case, drop punctuation, spaces → "-".
  const slug = h => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const anchorsOf = text => new Set([
    ...[...text.matchAll(/<a name="([^"]+)"><\/a>/g)].map(m => m[1]),
    ...[...text.matchAll(/^#{1,6} (.+)$/gm)].map(m => slug(m[1])),
  ]);
  const docs = {
    'docs/mcp.md': read('docs/mcp.md'),
    'docs/mcp-troubleshooting.md': read('docs/mcp-troubleshooting.md'),
    'docs/google-calendar-sync.md': read('docs/google-calendar-sync.md'),
  };
  const anchors = Object.fromEntries(Object.entries(docs).map(([k, v]) => [k, anchorsOf(v)]));
  const fixes = [...docs['docs/mcp-troubleshooting.md'].matchAll(/<a name="([^"]+)"><\/a>/g)].map(m => m[1]);

  test('every #link in the guides and READMEs points to a real section', () => {
    const broken = [];
    const sources = { ...docs, 'README.md': read('README.md'), 'README.fr.md': read('README.fr.md'), 'README.de.md': read('README.de.md'), 'README.es.md': read('README.es.md') };
    for (const [file, text] of Object.entries(sources)) {
      for (const [, target, anchor] of text.matchAll(/\]\(((?:docs\/)?[\w-]*\.md)?#([^)\s]+)\)/g)) {
        const doc = target ? `docs/${target.replace(/^docs\//, '')}` : file;
        if (!anchors[doc]) continue; // links to other docs are checked by their own tests
        if (!anchors[doc].has(anchor)) broken.push(`${file} → ${doc}#${anchor}`);
      }
    }
    assert.deepEqual(broken, []);
  });

  test('every fix is reachable from a step of the setup guide', () => {
    const linked = new Set([...docs['docs/mcp.md'].matchAll(/mcp-troubleshooting\.md#([\w-]+)/g)].map(m => m[1]));
    assert.deepEqual(fixes.filter(a => !linked.has(a)), [], 'add a "Stuck?" link in docs/mcp.md');
  });

  test('every error the server prints links to an existing fix', () => {
    const code = ['mcp/store.js', 'mcp/auth.js', 'mcp/server.js', 'mcp/tools.js'].map(read).join('\n');
    const used = [...code.matchAll(/help\('([^']+)'\)/g)].map(m => m[1]);
    assert.ok(used.length >= 8);
    const all = anchors['docs/mcp-troubleshooting.md'];
    assert.deepEqual(used.filter(a => !all.has(a)), []);
  });
});

describe('npm run mcp:check', () => {
  const run = env => new Promise(resolve => {
    const child = spawn(process.execPath, [SERVER, 'check'], { env: { ...process.env, ...env } });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out }));
  });

  test('passes on a good setup and starts the server like the AI app does', async () => {
    const { clientConfigs } = await import('../mcp/check.js');
    const home = mkdtempSync(join(tmpdir(), 'adhd-check-'));
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), APPDATA: join(home, 'AppData'), ADHD_MCP_DATA_DIR: home };
    writeBackup(home);
    const [{ config }] = clientConfigs(env);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(config, '..'), { recursive: true });
    try {
      writeFileSync(config, JSON.stringify({ mcpServers: { 'adhd-tools': { command: process.execPath, args: [SERVER], env: { ADHD_MCP_DATA_DIR: home } } } }));
      const good = await run(env);
      assert.equal(good.code, 0, good.out);
      assert.match(good.out, /can start the server: 23 tools/);

      writeFileSync(config, JSON.stringify({ mcpServers: { 'adhd-tools': { command: '/nowhere/bin/node', args: [SERVER] } } }));
      const broken = await run({ ...env, ADHD_MCP_DATA_DIR: '', ADHD_MCP_CREDENTIALS: join(home, 'none.json') });
      assert.equal(broken.code, 1);
      assert.match(broken.out, /does not exist/);
      assert.match(broken.out, /mcp-troubleshooting\.md#server-not-listed/);
      assert.match(broken.out, /mcp-troubleshooting\.md#not-connected/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('Remote agent auth (--manual, --client-file, --keys-file)', () => {
  test('two-step --manual --start / --finish with encrypted .adhdkeys, state verification, PKCE, and zero secret leaks', async () => {
    const { createServer } = await import('node:http');
    const { createHash } = await import('node:crypto');
    const { PassThrough } = await import('node:stream');
    const { createRequire } = await import('node:module');
    const { statSync } = await import('node:fs');
    const { buildKeysFile } = createRequire(import.meta.url)('../scripts/make-keys-file.cjs');
    const { runAuth, pendingAuthPath } = await import('../mcp/auth.js');

    const CLIENT_ID = '12345-remote.apps.googleusercontent.com';
    const CLIENT_SECRET = 'GOCSPX-super-secret-value';
    const AUTH_CODE = '4/0AcvDMr-one-time-auth-code';
    const REFRESH_TOKEN = '1//09-super-secret-refresh-token';
    const PASSPHRASE = 'amber river cedar lantern';

    let tokenRequests = [];
    let tokenMode = 'ok';
    const fakeTokenServer = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const params = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
      tokenRequests.push(params);
      if (tokenMode === 'invalid_grant') {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant', error_description: 'Code was already redeemed.' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        access_token: 'ya29.fake-access',
        expires_in: 3600,
        refresh_token: REFRESH_TOKEN,
      }));
    });
    await new Promise(r => fakeTokenServer.listen(0, '127.0.0.1', r));
    const tokenUrl = `http://127.0.0.1:${fakeTokenServer.address().port}/token`;

    const dir = mkdtempSync(join(tmpdir(), 'adhd-remote-auth-'));
    const credsFile = join(dir, 'credentials.json');
    const keysFile = join(dir, 'client.adhdkeys');
    writeFileSync(keysFile, buildKeysFile({ nativeId: CLIENT_ID, nativeSecret: CLIENT_SECRET, passphrase: PASSPHRASE }));

    const env = { ADHD_MCP_CREDENTIALS: credsFile, ADHD_KEYS_PASSPHRASE: PASSPHRASE };
    const makeStream = text => {
      const s = new PassThrough();
      if (text !== undefined) s.end(text);
      return s;
    };
    const capture = () => {
      let out = '';
      return { stream: { write(chunk) { out += String(chunk); return true; } }, text: () => out };
    };

    try {
      // 1. --finish before --start fails with manual-auth-no-pending.
      const errNoPending = capture();
      await assert.rejects(
        () => runAuth(['--manual', '--finish'], { env, tokenUrl, stdin: makeStream(''), stderr: errNoPending.stream, stdout: capture().stream, skipDriveCheck: true, throwOnError: true }),
        /manual-auth-no-pending/,
      );

      // 2. --start --json --keys-file unlocks encrypted .adhdkeys, persists client pair, and writes auth-pending.json (0600).
      let fakeNow = 1_700_000_000_000;
      const startOut = capture();
      const startErr = capture();
      await runAuth(['--manual', '--start', '--json', '--keys-file', keysFile], {
        env, tokenUrl, stdin: makeStream(''), stdout: startOut.stream, stderr: startErr.stream,
        now: () => fakeNow, skipDriveCheck: true, throwOnError: true,
      });
      const startPayload = JSON.parse(startOut.text());
      assert.ok(startPayload.authUrl.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
      const authUrlObj = new URL(startPayload.authUrl);
      const state = authUrlObj.searchParams.get('state');
      const challenge = authUrlObj.searchParams.get('code_challenge');
      const redirectUri = authUrlObj.searchParams.get('redirect_uri');
      assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal(authUrlObj.searchParams.get('code_challenge_method'), 'S256');
      assert.ok(existsSync(pendingAuthPath(env)));
      if (process.platform !== 'win32') {
        assert.equal(statSync(pendingAuthPath(env)).mode & 0o777, 0o600);
      }
      // Secrets never appear in stdout/stderr.
      assert.doesNotMatch(startOut.text() + startErr.text(), new RegExp(`${CLIENT_SECRET}|${PASSPHRASE}`));

      // 3. --finish with wrong state fails, does not leak code, and keeps auth-pending.json for retry.
      const badStateErr = capture();
      await assert.rejects(
        () => runAuth(['--manual', '--finish'], {
          env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
          stdin: makeStream(`${redirectUri}/?state=wrong-state&code=${AUTH_CODE}\n`),
          stdout: capture().stream, stderr: badStateErr.stream,
          now: () => fakeNow + 1000, skipDriveCheck: true, throwOnError: true,
        }),
        /manual-auth-state-mismatch/,
      );
      assert.doesNotMatch(badStateErr.text(), new RegExp(AUTH_CODE));
      assert.ok(existsSync(pendingAuthPath(env)), 'pending state kept so user can retry pasting');

      // 4. --finish with bare code (no URL) fails with manual-auth-state-mismatch and keeps auth-pending.json.
      const bareErr = capture();
      await assert.rejects(
        () => runAuth(['--manual', '--finish'], {
          env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
          stdin: makeStream(`${AUTH_CODE}\n`),
          stdout: capture().stream, stderr: bareErr.stream,
          now: () => fakeNow + 2000, skipDriveCheck: true, throwOnError: true,
        }),
        /manual-auth-state-mismatch/,
      );
      assert.doesNotMatch(bareErr.text(), new RegExp(AUTH_CODE));
      assert.ok(existsSync(pendingAuthPath(env)));

      // 5. --finish with valid redirect URL succeeds, verifies PKCE verifier matches challenge, deletes pending file, never logs secrets.
      const finOut = capture();
      const finErr = capture();
      await runAuth(['--manual', '--finish'], {
        env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
        stdin: makeStream(`${redirectUri}/?state=${state}&code=${AUTH_CODE}&scope=https://www.googleapis.com/auth/drive.appdata\n`),
        stdout: finOut.stream, stderr: finErr.stream,
        now: () => fakeNow + 5000, skipDriveCheck: true, throwOnError: true,
      });
      assert.equal(existsSync(pendingAuthPath(env)), false, 'pending state deleted after use');
      assert.equal(tokenRequests.length, 1);
      assert.equal(tokenRequests[0].grant_type, 'authorization_code');
      assert.equal(tokenRequests[0].code, AUTH_CODE);
      assert.equal(tokenRequests[0].redirect_uri, redirectUri);
      assert.equal(tokenRequests[0].client_id, CLIENT_ID);
      assert.equal(tokenRequests[0].client_secret, CLIENT_SECRET);
      assert.equal(createHash('sha256').update(tokenRequests[0].code_verifier).digest('base64url'), challenge);

      const saved = JSON.parse(readFileSync(credsFile, 'utf8'));
      assert.deepEqual(saved, { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: REFRESH_TOKEN });
      assert.doesNotMatch(finOut.text() + finErr.text(), new RegExp(`${CLIENT_SECRET}|${REFRESH_TOKEN}|${AUTH_CODE}`));

      // 6. Expired pending session fails with manual-auth-expired and cleans up auth-pending.json.
      await runAuth(['--manual', '--start'], {
        env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
        stdin: makeStream(''), stdout: capture().stream, stderr: capture().stream,
        now: () => fakeNow, manualTtlMs: 60_000, skipDriveCheck: true, throwOnError: true,
      });
      await assert.rejects(
        () => runAuth(['--manual', '--finish'], {
          env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
          stdin: makeStream(''), stdout: capture().stream, stderr: capture().stream,
          now: () => fakeNow + 61_000, skipDriveCheck: true, throwOnError: true,
        }),
        /manual-auth-expired/,
      );
      assert.equal(existsSync(pendingAuthPath(env)), false);

      // 7. Google token endpoint returning invalid_grant maps to manual-auth-expired.
      tokenMode = 'invalid_grant';
      const s2Out = capture();
      await runAuth(['--manual', '--start', '--json'], {
        env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
        stdin: makeStream(''), stdout: s2Out.stream, stderr: capture().stream,
        now: () => fakeNow, skipDriveCheck: true, throwOnError: true,
      });
      const u2 = new URL(JSON.parse(s2Out.text()).authUrl);
      await assert.rejects(
        () => runAuth(['--manual', '--finish'], {
          env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
          stdin: makeStream(`${u2.searchParams.get('redirect_uri')}/?state=${u2.searchParams.get('state')}&code=stale-code\n`),
          stdout: capture().stream, stderr: capture().stream,
          now: () => fakeNow + 1000, skipDriveCheck: true, throwOnError: true,
        }),
        /manual-auth-expired/,
      );
    } finally {
      fakeTokenServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('interactive --manual with Google Cloud --client-file (and rejects web client JSON)', async () => {
    const { createServer } = await import('node:http');
    const { PassThrough } = await import('node:stream');
    const { runAuth } = await import('../mcp/auth.js');

    const CLIENT_ID = '99999-desk.apps.googleusercontent.com';
    const CLIENT_SECRET = 'GOCSPX-desk-file-secret';
    const fakeTokenServer = createServer(async (req, res) => {
      for await (const _ of req) { /* drain */ }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        access_token: 'ya29.ok', expires_in: 3600, refresh_token: '1//interactive-rt',
      }));
    });
    await new Promise(r => fakeTokenServer.listen(0, '127.0.0.1', r));
    const tokenUrl = `http://127.0.0.1:${fakeTokenServer.address().port}/token`;

    const dir = mkdtempSync(join(tmpdir(), 'adhd-client-file-'));
    const credsFile = join(dir, 'credentials.json');
    const webJson = join(dir, 'web.json');
    const deskJson = join(dir, 'desktop.json');
    writeFileSync(webJson, JSON.stringify({ web: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET } }));
    writeFileSync(deskJson, JSON.stringify({ installed: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET } }));

    try {
      // Rejects a Web client JSON with redirect-uri-mismatch.
      await assert.rejects(
        () => runAuth(['--manual', '--client-file', webJson], {
          env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
          stdin: new PassThrough(), stdout: { write: () => true }, stderr: { write: () => true },
          skipDriveCheck: true, throwOnError: true,
        }),
        /redirect-uri-mismatch/,
      );

      // Accepts a Desktop installed JSON and completes interactive manual flow.
      const stdin = new PassThrough();
      let stderrText = '';
      const stderr = {
        write(chunk) {
          stderrText += String(chunk);
          const m = stderrText.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?\S+/);
          if (m && !stdin.writableEnded) {
            const u = new URL(m[0]);
            stdin.end(`${u.searchParams.get('redirect_uri')}/?state=${u.searchParams.get('state')}&code=4/interactive-code\n`);
          }
          return true;
        },
      };
      await runAuth(['--manual', '--client-file', deskJson], {
        env: { ADHD_MCP_CREDENTIALS: credsFile }, tokenUrl,
        stdin, stdout: { write: () => true }, stderr,
        skipDriveCheck: true, throwOnError: true,
      });
      const saved = JSON.parse(readFileSync(credsFile, 'utf8'));
      assert.deepEqual(saved, { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: '1//interactive-rt' });
      assert.doesNotMatch(stderrText, new RegExp(`${CLIENT_SECRET}|1//interactive-rt|4/interactive-code`));
    } finally {
      fakeTokenServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
