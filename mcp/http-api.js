// http-api.js — REST + OpenAPI 3.1 adapter over mcp/tools.js (zero dependencies).
// Serves /openapi.json and /api/v1/* for Twin-class cloud agents, GPT Actions, and HTTP clients.
import { timingSafeEqual } from 'node:crypto';
import { listTools, callTool, TOOL_SCOPES } from './tools.js';

export function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

// Parse ADHD_MCP_TOKENS (JSON map { token: ["read", ...] }) and/or ADHD_MCP_TOKEN (full access).
export function parseTokenMap({ token, tokensJson, defaultScopes = ['read', 'write'] } = {}) {
  const entries = [];
  if (tokensJson) {
    let parsed;
    try {
      parsed = typeof tokensJson === 'string' ? JSON.parse(tokensJson) : tokensJson;
    } catch {
      throw new Error('ADHD_MCP_TOKENS must be valid JSON mapping tokens to scope arrays or comma strings.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('ADHD_MCP_TOKENS must be a JSON object.');
    }
    for (const [tok, val] of Object.entries(parsed)) {
      if (tok.length < 16) throw new Error('Every token in ADHD_MCP_TOKENS must be at least 16 characters.');
      const scopes = Array.isArray(val) ? val : String(val || '').split(/[\s,]+/).filter(Boolean);
      entries.push({ token: tok, scopes: scopes.length ? scopes : ['read'] });
    }
  }
  if (token) {
    if (token.length < 24) throw new Error('Set ADHD_MCP_TOKEN to a long random secret (24+ characters), e.g. `openssl rand -hex 24`.');
    entries.push({ token, scopes: defaultScopes });
  }
  return entries;
}

export function authenticateToken(candidate, entries) {
  if (!candidate || !entries.length) return null;
  for (const entry of entries) {
    if (sameSecret(candidate, entry.token)) return { scopes: entry.scopes };
  }
  return null;
}

export function buildOpenApiSpec({ serverUrl = 'http://localhost:8787' } = {}) {
  const tools = listTools();
  const paths = {
    '/api/v1/tools': {
      get: {
        operationId: 'listTools',
        summary: 'List available tools and schemas',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'List of tools' } },
      },
    },
  };
  for (const tool of tools) {
    const scope = TOOL_SCOPES[tool.name] || 'read';
    paths[`/api/v1/tools/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.title || tool.name,
        description: `${tool.description} (Required scope: ${scope})`,
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: false,
          content: { 'application/json': { schema: tool.inputSchema } },
        },
        responses: {
          200: { description: 'Tool succeeded' },
          400: { description: 'Validation error' },
          401: { description: 'Unauthorized' },
          403: { description: 'Insufficient scope' },
          404: { description: 'Item not found' },
          409: { description: 'Scheduling conflict or stale version' },
        },
      },
    };
  }
  const getRoutes = [
    ['/api/v1/overview', 'get_overview', []],
    ['/api/v1/schedule', 'get_schedule', [{ name: 'date', in: 'query', schema: { type: 'string' } }]],
    ['/api/v1/free-slots', 'find_free_slots', [
      { name: 'date', in: 'query', schema: { type: 'string' } },
      { name: 'minutes', in: 'query', schema: { type: 'integer' } },
      { name: 'fromTime', in: 'query', schema: { type: 'string' } },
      { name: 'toTime', in: 'query', schema: { type: 'string' } },
    ]],
    ['/api/v1/tasks', 'list_tasks', [
      { name: 'filter', in: 'query', schema: { type: 'string', enum: ['pending', 'overdue', 'done', 'all'] } },
      { name: 'search', in: 'query', schema: { type: 'string' } },
      { name: 'limit', in: 'query', schema: { type: 'integer' } },
    ]],
    ['/api/v1/routines', 'list_routines', []],
    ['/api/v1/events', 'list_events', [
      { name: 'from', in: 'query', schema: { type: 'string' } },
      { name: 'to', in: 'query', schema: { type: 'string' } },
      { name: 'search', in: 'query', schema: { type: 'string' } },
      { name: 'limit', in: 'query', schema: { type: 'integer' } },
    ]],
  ];
  for (const [path, toolName, parameters] of getRoutes) {
    paths[path] = {
      get: {
        operationId: `get_${toolName}`,
        summary: `REST alias for ${toolName}`,
        security: [{ bearerAuth: [] }],
        parameters,
        responses: { 200: { description: 'OK' } },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'ADHD Tools Hub Agent API',
      version: '1.0.0',
      description: 'Read schedules, tasks, routines, and events; queue safe, conflict-checked edits via Google Drive inbox.',
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
      },
    },
    paths,
  };
}

function statusForError(code) {
  switch (code) {
    case 'FORBIDDEN_SCOPE': return 403;
    case 'NOT_FOUND': return 404;
    case 'TIME_CONFLICT':
    case 'ROUTINE_CONFLICT':
    case 'STALE_VERSION': return 409;
    case 'UNKNOWN_TOOL':
    case 'VALIDATION_ERROR':
    case 'UNDO_UNAVAILABLE':
    case 'ALREADY_DONE': return 400;
    default: return 400;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

export async function handleRestRequest(req, res, { url, store, scopes, serverUrl, readJsonBody }) {
  if (url.pathname === '/openapi.json' && req.method === 'GET') {
    sendJson(res, 200, buildOpenApiSpec({ serverUrl }));
    return true;
  }
  if (!url.pathname.startsWith('/api/v1/')) return false;

  if (url.pathname === '/api/v1/tools' && req.method === 'GET') {
    if (scopes && !scopes.includes('*') && !scopes.includes('read')) {
      sendJson(res, 403, { error: 'Requires read scope.', code: 'FORBIDDEN_SCOPE' });
      return true;
    }
    sendJson(res, 200, { tools: listTools() });
    return true;
  }

  let toolName = null;
  let args = {};

  if (url.pathname.startsWith('/api/v1/tools/') && req.method === 'POST') {
    toolName = decodeURIComponent(url.pathname.slice('/api/v1/tools/'.length));
    const parsed = await readJsonBody(req, res);
    if (parsed === undefined) return true; // readJsonBody already sent error
    args = parsed || {};
  } else if (req.method === 'GET') {
    const map = {
      '/api/v1/overview': 'get_overview',
      '/api/v1/schedule': 'get_schedule',
      '/api/v1/free-slots': 'find_free_slots',
      '/api/v1/tasks': 'list_tasks',
      '/api/v1/routines': 'list_routines',
      '/api/v1/events': 'list_events',
    };
    toolName = map[url.pathname] || null;
    if (toolName) {
      for (const [k, v] of url.searchParams.entries()) {
        if (k === 'minutes' || k === 'limit') {
          const num = Number(v);
          args[k] = Number.isFinite(num) ? num : v;
        } else {
          args[k] = v;
        }
      }
    }
  }

  if (!toolName) {
    sendJson(res, 404, { error: `Route not found: ${req.method} ${url.pathname}`, code: 'NOT_FOUND' });
    return true;
  }

  try {
    const out = await callTool(await store(), toolName, args, new Date(), { scopes });
    if (out.error) {
      sendJson(res, statusForError(out.code), { error: out.error, code: out.code || 'OP_FAILED', ...(out.details ? { details: out.details } : {}) });
      return true;
    }
    sendJson(res, 200, out.result);
  } catch (err) {
    sendJson(res, 500, { error: err.message, code: 'INTERNAL_ERROR' });
  }
  return true;
}
