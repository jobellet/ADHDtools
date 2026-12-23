// Keeps the MCP server (mcp/) in step with the app. When someone adds a TaskStore method,
// a scheduler function, a task field, a storage key, a global or an assistant op, this test
// fails until mcp/coverage.js says how the AI assistant handles it (a tool, or "no: why").
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');
const mem = new Map();
global.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };

const coverage = await import('../mcp/coverage.js');
const { default: TaskStore } = await import('../core/task-store.js');
const { default: UnifiedScheduler } = await import('../core/scheduler.js');
const { createTask } = await import('../core/task-model.js');
const { OPS, makeOp, planOp } = await import('../core/assistant-ops.js');
const { READ_TOOLS } = await import('../mcp/tools.js');

const TOOLS = new Set([...Object.keys(READ_TOOLS), ...Object.keys(OPS)]);
const HOW = 'Add it to mcp/coverage.js: "tool:<name>" if the assistant can use it, else "no: <reason>". See mcp/AGENTS.md.';

function checkValues(table, allowed) {
  const bad = Object.entries(table).filter(([, v]) => {
    if (allowed.includes(v)) return false;
    if (v.startsWith('tool:')) return !TOOLS.has(v.slice(5));
    return !/^no: \S+ \S+ \S+/.test(v);
  });
  assert.deepEqual(bad, [], 'values must be a real "tool:<name>", or "no: <reason of 3+ words>"');
}

function sameKeys(actual, listed, what) {
  const missing = actual.filter(k => !(k in listed));
  const stale = Object.keys(listed).filter(k => !actual.includes(k));
  assert.deepEqual(missing, [], `new ${what} not covered by the MCP server. ${HOW}`);
  assert.deepEqual(stale, [], `${what} listed in mcp/coverage.js no longer exist: remove them`);
}

// One realistic input per op; a new op needs one here (and so a decision on its fields).
const parent = { hash: 'p1', id: 'p1', name: 'Big', durationMinutes: 120, importance: 5, urgency: 5, deadline: '2099-01-01', user: 'main' };
const sampleRoutine = { id: 'r1', name: 'Morning', startTime: '07:00', weekDays: [0, 1, 2, 3, 4, 5, 6], tasks: [{ id: 'st1', name: 'Shower', duration: 15 }], showTasksInDayView: true };
const sampleEvent = { id: 'e1', uid: 'e1', title: 'Dentist', start: '2099-01-02T10:00', end: '2099-01-02T11:00', isFixed: true, isCalendarEvent: true, isActionable: false };
const SAMPLES = {
  add_task: { name: 'A', minutes: 15, importance: 5, urgency: 5, deadline: '2099-01-01', start: '2099-01-01T10:00', isEvent: false, recurrence: 'none', notes: 'n', location: 'l' },
  update_task: { id: 'p1', name: 'B', minutes: 20, importance: 6, urgency: 6, deadline: null, start: '2099-01-01T11:00', isEvent: true, recurrence: 'daily', notes: 'n', location: 'l' },
  schedule_task: { id: 'p1', start: '2099-01-01T12:00' },
  complete_task: { id: 'p1' },
  delete_task: { id: 'p1' },
  break_down_task: { id: 'p1', steps: [{ name: 'a', minutes: 15 }, { name: 'b', minutes: 15 }] },
  add_routine: { name: 'Evening', start: '21:00', weekDays: [0, 1, 2, 3, 4, 5, 6], steps: [{ name: 'Read', minutes: 20, location: 'Sofa', notes: 'Fiction' }], syncToCalendar: false },
  update_routine: { id: 'r1', start: '06:30', steps: [{ name: 'Shower', minutes: 15 }, { name: 'Med', minutes: 10 }], syncToCalendar: true },
  delete_routine: { id: 'r1' },
  fill_routine_calendar: { id: 'r1', fromDate: '2099-01-01', days: 3 },
  add_event: { name: 'Call', start: '2099-01-03T14:00', minutes: 30, location: 'Phone', notes: 'n' },
  update_event: { id: 'e1', start: '2099-01-03T15:00', minutes: 45 },
  delete_event: { id: 'e1' },
  set_alarms: { ids: ['p1', 'r1', 'e1'], alarm: { beforeMinutes: [10], atEnd: true } },
  set_alarm_settings: { defaults: { event: { beforeMinutes: [15] } }, quietHours: { from: '21:30' } },
  undo_change: { changeId: 'op-prior' },
};

describe('MCP coverage (mcp/coverage.js)', () => {
  test('every TaskStore method is covered', () => {
    sameKeys(Object.keys(TaskStore), coverage.taskStore, 'TaskStore methods');
    checkValues(coverage.taskStore, []);
  });

  test('every UnifiedScheduler function is covered', () => {
    sameKeys(Object.keys(UnifiedScheduler), coverage.scheduler, 'UnifiedScheduler functions');
    checkValues(coverage.scheduler, []);
  });

  test('every assistant op has a sample input here and its fields are covered', () => {
    assert.deepEqual(Object.keys(OPS).filter(k => !SAMPLES[k]), [], 'add a sample input for the new op to SAMPLES in this test');
    const ctx = {
      tasks: [parent],
      routines: [sampleRoutine],
      events: [sampleEvent],
      tombstones: [],
      audit: [{ id: 'op-prior', tool: 'add_task', targetId: 'p1', ok: true }],
      onConflict: 'refuse',
      findConflicts: () => [],
      findNextFreeSlot: () => 0,
      findRoutineConflicts: () => [],
    };
    const written = new Set();
    for (const [tool, input] of Object.entries(SAMPLES)) {
      const { op, error } = makeOp(tool, input);
      assert.equal(error, undefined, `${tool}: ${error}`);
      const plan = planOp(op, ctx);
      assert.equal(plan.error, undefined, `${tool}: ${plan.error}`);
      plan.effects.forEach(e => Object.keys(e.add || (e.update ? e.changes : null) || {}).forEach(k => written.add(k)));
    }
    const fields = [...new Set([...Object.keys(createTask({ name: 'x' })), ...written])];
    const missing = fields.filter(k => !(k in coverage.taskFields));
    assert.deepEqual(missing, [], `new task fields: decide in mcp/coverage.js taskFields ("read", "write" or "no: …"). ${HOW}`);
    const stale = Object.keys(coverage.taskFields).filter(k => !fields.includes(k) && !read('mcp/tools.js').includes(`t.${k}`));
    assert.deepEqual(stale, [], 'task fields listed in mcp/coverage.js that nothing uses any more');
    checkValues(coverage.taskFields, ['read', 'write']);
  });

  test('every storage key the app uses is covered', () => {
    const walk = dir => readdirSync(join(ROOT, dir)).flatMap(n => (statSync(join(ROOT, dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
    const files = ['core', 'shell', 'services', 'features'].flatMap(walk).filter(f => f.endsWith('.js'));
    const keys = new Set();
    files.forEach(f => [...read(f).matchAll(/['"`](adhd-[a-z0-9-]+)['"`]/g)].forEach(m => keys.add(m[1])));
    ['core/assistant-ops.js'].forEach(f => [...read(f).matchAll(/APPLIED_KEY = '([^']+)'/g)].forEach(m => keys.add(m[1])));
    sameKeys([...keys], coverage.storageKeys, 'localStorage keys');
    checkValues(coverage.storageKeys, ['read']);
  });

  test('every global in AGENTS.md is covered', () => {
    const rows = [...read('AGENTS.md').matchAll(/^\| `(\w+)` \| `([^`]+)` \|/gm)].map(m => m[1]);
    sameKeys(rows, coverage.globals, 'globals (AGENTS.md table)');
    checkValues(coverage.globals, []);
  });

  test('every tool is documented and tested', () => {
    const guide = read('docs/mcp.md');
    const agents = read('mcp/AGENTS.md');
    const tests = read('tests/mcp.test.js') + read('tests/assistant-ops.test.js');
    for (const tool of TOOLS) {
      assert.ok(guide.includes(`\`${tool}\``), `docs/mcp.md: describe the tool \`${tool}\``);
      assert.ok(agents.includes(`\`${tool}\``), `mcp/AGENTS.md: list the tool \`${tool}\``);
      assert.ok(tests.includes(`'${tool}'`), `tests: call the tool '${tool}' at least once`);
    }
  });

  test('the MCP server and the app use the same Drive file names', async () => {
    const { BACKUP_FILENAME } = await import('../mcp/store.js');
    assert.ok(read('services/drive-sync.js').includes(`'${BACKUP_FILENAME}'`));
  });
});
