#!/usr/bin/env node
// ADHD Tools Hub — MCP server, REST/OpenAPI API, optional OAuth 2.1, and JSON CLI.
// Lets any AI assistant read your day and safely edit tasks, routines, and events.
// Data goes through your own Google Drive (or local folder); no server of ours.
//
//   node mcp/server.js            stdio transport (desktop AI apps start it themselves)
//   node mcp/server.js http       HTTP transport (MCP + REST/OpenAPI + optional OAuth 2.1)
//   node mcp/server.js cli ...    JSON CLI (`cli list` or `cli <tool> --json '{...}'`)
//   node mcp/server.js auth       one-time Google sign-in (saves a refresh token locally)
//   node mcp/server.js check      test the whole setup and print the fix for what fails
//
// Setup guide: docs/mcp.md. Only JSON-RPC / CLI JSON goes to stdout; logs go to stderr.
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createStore } from './store.js';
import { parseTokenMap, authenticateToken, handleRestRequest } from './http-api.js';
import { createOAuthHandler } from './oauth.js';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const log = (...args) => console.error('[adhd-tools-mcp]', ...args);

if (process.env.ADHD_TZ) process.env.TZ = process.env.ADHD_TZ; // the user's time zone, if the server runs elsewhere

export const INSTRUCTIONS = `You help a person with ADHD plan their day in the ADHD Tools Hub app.
- Call get_overview first: it gives today's date, time, timezone, current/next item, counts, and recent changeIds.
- Keep mental load low: few questions, short answers, one next step.
- Calendar events (list_events, add_event, update_event, delete_event) are NOT tasks; never treat Google Calendar events as tasks.
- Big or vague tasks: use break_down_task with steps of 15–30 minutes, in order.
- Only give a fixed time ("start") to a task when the user asks for a time. Otherwise leave it out: the app places tasks in free time by importance and urgency.
- Routines (list_routines, add_routine, update_routine, delete_routine) book their steps + buffer. Read list_routines before editing and pass expectedVersion.
- Nothing may be booked on top of something else. If a time is taken, the tool returns structured conflicts and nextFreeSlots: offer one.
- A start time is not a deadline. Only set "deadline" for real due dates.
- Alarms: every task, event and routine can have its own "alarm" (before the start, at the start, at the end, sound, quiet hours). Read list_alarms before you change alarms; use set_alarms for several items and set_alarm_settings only for the user's defaults. Leave "alarm" out unless the user talks about reminders: the defaults are meant to keep the phone quiet.
- Preview risky or destructive edits with dryRun: true, ask before delete_*, and use undo_change(changeId) if needed.
- Your changes appear in the app after it syncs (when it is open, within about 2 minutes).`;

let toolsModule = null;
const tools = async () => (toolsModule ||= await import('./tools.js'));

function formatToolError(out) {
  if (!out.code && !out.details) return out.error;
  return JSON.stringify({ error: out.error, code: out.code || 'OP_FAILED', ...(out.details ? { details: out.details } : {}) }, null, 2);
}

// ---- JSON-RPC ----------------------------------------------------------------------------
export async function handle(message, store, opts = {}) {
  const { id, method, params = {} } = message || {};
  const isNotification = id === undefined || id === null;
  const reply = result => (isNotification ? null : { jsonrpc: '2.0', id, result });
  const fail = (code, msg) => (isNotification ? null : { jsonrpc: '2.0', id, error: { code, message: msg } });
  const scopes = opts.scopes;

  if (!message || message.jsonrpc !== '2.0' || typeof method !== 'string') return fail(-32600, 'Invalid request');
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: { name: 'adhd-tools', title: 'ADHD Tools Hub', version: VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: (await tools()).listTools() });
    case 'tools/call': {
      try {
        const out = await (await tools()).callTool(await store(), params.name, params.arguments || {}, new Date(), { scopes });
        if (out.error) return reply({ content: [{ type: 'text', text: formatToolError(out) }], isError: true });
        return reply({ content: [{ type: 'text', text: JSON.stringify(out.result, null, 2) }], isError: false });
      } catch (err) {
        log('tool failed:', err.message);
        return reply({ content: [{ type: 'text', text: `Could not reach your data: ${err.message}` }], isError: true });
      }
    }
    case 'resources/list':
      return reply({ resources: (await tools()).listResources() });
    case 'resources/read': {
      try {
        const t = await tools();
        if (scopes && !t.hasScope(scopes, 'read')) return fail(-32001, 'Permission denied: requires read scope.');
        const out = await t.readResource(await store(), params.uri, new Date());
        if (out.error) return fail(-32602, out.error);
        return reply(out);
      } catch (err) {
        return fail(-32603, `Could not read resource: ${err.message}`);
      }
    }
    case 'prompts/list':
      return reply({ prompts: (await tools()).listPrompts() });
    case 'prompts/get': {
      const out = (await tools()).getPrompt(params.name, params.arguments || {});
      if (out.error) return fail(-32602, out.error);
      return reply(out);
    }
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

async function handleBody(body, store, opts) {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(m => handle(m, store, opts)))).filter(Boolean);
    return out.length ? out : null;
  }
  return handle(body, store, opts);
}

// The store is made on first use, so the client can connect (and list tools) before sign-in.
function lazyStore() {
  let made = null;
  return () => (made ||= createStore().catch(err => { made = null; throw err; }));
}

function configuredScopes(env = process.env) {
  if (!env.ADHD_MCP_SCOPES) return undefined;
  return env.ADHD_MCP_SCOPES.split(/[\s,]+/).filter(Boolean);
}

// ---- stdio ---------------------------------------------------------------------------------
function runStdio() {
  const store = lazyStore();
  const scopes = configuredScopes();
  const rl = createInterface({ input: process.stdin });
  const inFlight = new Set();
  rl.on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      return;
    }
    const job = handleBody(msg, store, { scopes })
      .then(out => { if (out) process.stdout.write(`${JSON.stringify(out)}\n`); })
      .catch(err => log('failed:', err.message))
      .finally(() => inFlight.delete(job));
    inFlight.add(job);
  });
  // Client closed stdin: finish the answers still running, then stop.
  rl.on('close', () => Promise.allSettled([...inFlight]).then(() => process.exit(0)));
  log('ready (stdio)');
}

// ---- CLI (--json) --------------------------------------------------------------------------
export async function runCli(argv, store = lazyStore(), env = process.env) {
  const cmd = argv[0];
  const t = await tools();
  if (!cmd || cmd === 'list' || cmd === '--help' || cmd === '-h') {
    const out = { tools: t.listTools().map(x => ({ name: x.name, title: x.title, scope: t.TOOL_SCOPES[x.name], description: x.description })) };
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    return 0;
  }
  let rawArgs = {};
  const jsonIdx = argv.indexOf('--json');
  if (jsonIdx >= 0 && argv[jsonIdx + 1] !== undefined) {
    try { rawArgs = JSON.parse(argv[jsonIdx + 1]); } catch (err) {
      process.stdout.write(`${JSON.stringify({ ok: false, code: 'VALIDATION_ERROR', error: `Invalid --json payload: ${err.message}` })}\n`);
      return 2;
    }
  } else if (argv[1] && !argv[1].startsWith('--')) {
    try { rawArgs = JSON.parse(argv[1]); } catch (err) {
      process.stdout.write(`${JSON.stringify({ ok: false, code: 'VALIDATION_ERROR', error: `Invalid JSON argument: ${err.message}` })}\n`);
      return 2;
    }
  }
  const scopes = configuredScopes(env);
  try {
    const res = await t.callTool(await store(), cmd, rawArgs, new Date(), { scopes });
    if (res.error) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: res.error, code: res.code || 'OP_FAILED', ...(res.details ? { details: res.details } : {}) }, null, 2)}\n`);
      return 1;
    }
    process.stdout.write(`${JSON.stringify(res.result, null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'STORE_ERROR', error: err.message }, null, 2)}\n`);
    return 1;
  }
}

// ---- HTTP (Streamable HTTP + REST/OpenAPI + optional OAuth 2.1) ----------------------------
async function readJsonBody(req, res) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) { res.writeHead(413).end(); return undefined; }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try { return JSON.parse(raw); } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
    return undefined;
  }
}

export function createHttpServer({ token, tokensJson, publicUrl, store = lazyStore() } = {}) {
  const tokenEntries = parseTokenMap({ token, tokensJson });
  if (!tokenEntries.length) {
    throw new Error('Set ADHD_MCP_TOKEN to a long random secret (24+ characters), e.g. `openssl rand -hex 24`.');
  }
  const oauthSecret = token || tokenEntries[0].token;
  const oauth = publicUrl ? createOAuthHandler({ publicUrl, secret: oauthSecret }) : null;

  return createServer(async (req, res) => {
    const url = new URL(req.url, publicUrl || `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'); return; }

    if (oauth && await oauth.handle(req, res, url)) return;

    // /openapi.json is public metadata (contains no user data).
    if (url.pathname === '/openapi.json' && req.method === 'GET') {
      await handleRestRequest(req, res, { url, store, scopes: ['read'], serverUrl: publicUrl || url.origin, readJsonBody });
      return;
    }

    const pathToken = url.pathname.startsWith('/mcp/') ? url.pathname.slice(5) : null;
    const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const auth = (pathToken && authenticateToken(pathToken, tokenEntries))
      || (bearer && authenticateToken(bearer, tokenEntries))
      || (bearer && oauth && oauth.verifyToken(bearer));

    const isProtectedPath = url.pathname === '/mcp' || url.pathname.startsWith('/mcp/') || url.pathname.startsWith('/api/v1/');
    if (!auth) {
      if (isProtectedPath) {
        const headers = oauth ? { 'WWW-Authenticate': oauth.wwwAuthenticate() } : {};
        res.writeHead(401, headers).end();
      } else {
        res.writeHead(404).end();
      }
      return;
    }

    if (url.pathname.startsWith('/api/v1/')) {
      await handleRestRequest(req, res, { url, store, scopes: auth.scopes, serverUrl: publicUrl || url.origin, readJsonBody });
      return;
    }

    if (url.pathname !== '/mcp' && !pathToken) { res.writeHead(404).end(); return; }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }

    const body = await readJsonBody(req, res);
    if (body === undefined) return;
    const out = await handleBody(body, store, { scopes: auth.scopes });
    if (!out) { res.writeHead(202).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
  });
}

// ---- entry ---------------------------------------------------------------------------------
const isMain = Boolean(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
if (isMain) {
  const command = process.argv[2] || 'stdio';
  if (command === 'check') {
    const { runCheck } = await import('./check.js');
    process.exit((await runCheck()) ? 1 : 0);
  } else if (command === 'auth') {
    const { runAuth } = await import('./auth.js');
    await runAuth(process.argv.slice(3));
  } else if (command === 'cli') {
    process.exit(await runCli(process.argv.slice(3)));
  } else if (command === 'http') {
    const port = Number(process.env.PORT || 8787);
    const host = process.env.HOST || '127.0.0.1';
    try {
      const server = createHttpServer({
        token: process.env.ADHD_MCP_TOKEN,
        tokensJson: process.env.ADHD_MCP_TOKENS,
        publicUrl: process.env.ADHD_MCP_PUBLIC_URL,
      });
      server.listen(port, host, () => log(`ready on http://${host}:${port}/mcp (REST: /api/v1, OpenAPI: /openapi.json)`));
    } catch (err) {
      console.error(err.message);
      process.exit(2);
    }
  } else if (command === 'stdio') {
    runStdio();
  } else {
    console.error('Usage: node mcp/server.js [stdio|http|cli|auth|check]');
    process.exit(2);
  }
}
