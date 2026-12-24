# mcp/ — Agent bridge: MCP server, REST/OpenAPI, optional OAuth 2.1, CLI (read [../AGENTS.md](../AGENTS.md) first)

Node only (no browser, no npm packages). Lets any AI assistant (Muse, Hermes/OpenClaw, Twin, Claude, Cursor, Antigravity, Le Chat, shell agents) read the user's day and safely edit tasks, routines, and events through the user's own Google Drive. User setup guide: [docs/mcp.md](../docs/mcp.md); shipped Agent Skill: [skills/adhd-tools/SKILL.md](../skills/adhd-tools/SKILL.md).

| File | Role |
| --- | --- |
| `server.js` | Entry: MCP JSON-RPC over stdio (default), HTTP (`http`: Streamable HTTP `/mcp`, REST `/api/v1/*`, OpenAPI 3.1 endpoint `/openapi`, optional OAuth 2.1), `cli` (`--json`), `auth`, and `check`. `handle()` = protocol (tools, resources, prompts); `INSTRUCTIONS` = system guidance. |
| `tools.js` | The 23 tools, MCP resources (`adhd://overview`, `adhd://today`, `adhd://routines`, `adhd://events`), and prompts (`morning_briefing`, `plan_my_day`, `adjust_routine`). `loadState()` reads the Drive backup + pending inbox and runs `core/scheduler.js` in memory. Read tools: `get_overview`, `list_tasks`, `get_schedule`, `find_free_slots`, `list_routines`, `list_events`, `list_alarms`. Write tools (`OPS` in `core/assistant-ops.js`): `add_task`, `update_task`, `schedule_task`, `complete_task`, `delete_task`, `break_down_task`, `add_routine`, `update_routine`, `delete_routine`, `fill_routine_calendar`, `add_event`, `update_event`, `delete_event`, `set_alarms`, `set_alarm_settings`, `undo_change`. Enforces scopes (`TOOL_SCOPES`), `dryRun`, `idempotencyKey`, and `expectedVersion`. |
| `http-api.js` | REST (`/api/v1/*`) + auto-generated OpenAPI 3.1 spec and scoped Bearer token parsing (`ADHD_MCP_TOKENS` / `ADHD_MCP_TOKEN`). |
| `oauth.js` | Optional zero-dependency OAuth 2.1 (RFC 9728 protected-resource metadata, RFC 8414 authorization-server metadata, Dynamic Client Registration `/oauth/register`, PKCE `S256` `/oauth/authorize` + `/oauth/token`), enabled when `ADHD_MCP_PUBLIC_URL` is set. |
| `store.js` | Where data lives: Google Drive app folder (refresh token from `auth` or env vars) or a local folder (`ADHD_MCP_DATA_DIR`, tests). |
| `auth.js` | One-time Google sign-in: local loopback + PKCE (default), or remote/headless `--manual` (interactive or two-step `--start`/`--finish` with `pendingAuthPath()`, anti-CSRF `state`, 10-min TTL), with `--client-file` (Google JSON) or `--keys-file` (`.adhdkeys`, plain or AES-256-GCM locked). Saves credentials in `credentialsPath()` (mode 600). |
| `check.js` | `npm run mcp:check`: tests Node, Google sign-in, the backup, the tools, the AI app's config (Claude Desktop path per OS), starts the server like the AI app does, shows its log. Each ✗ prints a `help()` link. |
| `coverage.js` | For every TaskStore method, scheduler function, task field, storage key and global: which tool uses it, or why not. Checked by `tests/mcp-coverage.test.js`. |

## Data flow (do not break)
- The **backup** file (`BACKUP_FILENAME` in `store.js`) is written only by the app. The server only reads it.
- The **inbox** file (`INBOX_FILENAME` in `core/assistant-ops.js`) is written only by the server. The app only reads it
  (`features/assistant/assistant-inbox.js`), applies each op once, records snapshots in
  `adhd-assistant-applied` (for `undo_change`), syncs events with Google Calendar if connected, and backs up again.
  One writer per file = no lost changes.
- Calendar events (`adhd-calendar-events`) are **never** treated as tasks in `list_tasks` or task counts.
- An op is planned twice with the same code (`core/assistant-ops.js`): by the server with
  `onConflict: 'refuse'` (returns `TIME_CONFLICT`/`ROUTINE_CONFLICT` with `nextFreeSlots`/`nextFreeStart`) and by the app with
  `onConflict: 'move'` (the day may have changed; never double-book).
- Secrets: the backup never has API keys or Client IDs (`isSensitiveKey`); the server only reads the
  keys marked `read` in `coverage.js`.

## Error messages
Every error a user can see ends with `help('<anchor>')` (in `store.js`): a link to its section in
[docs/mcp-troubleshooting.md](../docs/mcp-troubleshooting.md). New message → new section there + a **Stuck?**
link in `docs/mcp.md`. `tests/mcp.test.js` checks that every anchor exists and every fix is linked from the guide.

## When you add something to the app
`npm test` fails in `tests/mcp-coverage.test.js` when the app gets a new TaskStore method, scheduler function,
task field, `adhd-…` storage key, `window.*` global or assistant op that `coverage.js` does not list. Then:
1. Decide: should the assistant see or change it? If yes, extend a tool in `tools.js` or add an op to
   `OPS` in `core/assistant-ops.js` (schema + `plan`), and name that tool in `coverage.js`.
   If not, write `'no: <reason>'`.
2. A new tool also needs: a row in the tools table of `docs/mcp.md`, a mention here, a call in
   `tests/mcp.test.js` or `tests/assistant-ops.test.js`, and a sample input in `tests/mcp-coverage.test.js`.
3. Changing how a stored shape looks: the server reads old backups too (users keep their data).

## Checks
`npm test` (protocol over stdio and HTTP, REST/OpenAPI, OAuth 2.1, CLI, ops, coverage) and `npm run test:ui` (`tests/ui/assistant.test.js`:
server → inbox → the real app applies it → backup → server sees it done).
Try it by hand: `ADHD_MCP_DATA_DIR=/tmp/x node mcp/server.js` and type JSON-RPC lines, or `ADHD_MCP_DATA_DIR=/tmp/x node mcp/server.js cli get_overview`.
