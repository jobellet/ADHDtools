# Talk to your planner with any AI agent (MCP, REST, CLI)

Connect **any AI agent** — Claude, ChatGPT, Cursor, Antigravity, Hermes / OpenClaw, Muse, Twin, Le Chat, or custom scripts — to read your day and safely manage **tasks, routines, and calendar events**:

> *"What does tomorrow look like, and where could I fit 45 minutes of deep work?"* · *"Move my morning routine 30 minutes earlier on weekdays and add a 10-minute 'medication' step after breakfast."* · *"Move Thursday's dentist appointment to Friday afternoon."*

Changes are checked twice (by the server, then by the app) so **nothing is ever double-booked**, **Google Calendar events are never turned into tasks**, and every change has a **`changeId` for undo**.

**Your Google Drive is the storage.** There is no server of ours, and for local agents you don't need ngrok, Tailscale, or a cloud host.

Something goes wrong? Each step has a **Stuck?** box with links to the fix for each message you may see. All fixes are on one page: [Fixing problems](mcp-troubleshooting.md).

## How it works

```
 AI agent (MCP / REST / CLI) ──► ADHD Tools bridge ──► your Google Drive (private app folder) ◄── the app (Web / Android / iOS / Desktop)
                                 (local or self-hosted)  • backup   (written by the app)
                                                         • inbox    (written by the bridge)
```

1. The app backs up your data to a **private app folder** in your Google Drive (see [Sync across devices](sync-across-devices.md)).
2. The bridge **reads** that backup to answer the agent: tasks, routines, calendar events, and the plan of the day.
3. When the agent changes something, the bridge **does not** touch the backup. It writes the change to a second file, the **inbox**.
4. While the app is open, it reads the inbox (at start, when you come back to it, and every 2 minutes). It applies each change once with the same rules as when you edit in the app, syncs events with Google Calendar if connected (avoiding duplicates across Web/Android), records a snapshot for undo, and backs up again.

## Before you start (5 minutes)

You need three things:

- **The app connected to Google Drive.** In the app: *More → About → Sync Across Devices → Back up now*. You should see *"Backup saved to your Google Drive"*. Keep **Automatic sync** on.
  > **Stuck?** "Needs a Google Client ID" → [no Client ID yet](mcp-troubleshooting.md#no-client-id) · "origin_mismatch" → [add the app's address](mcp-troubleshooting.md#origin-mismatch) · nothing happens → [pop-up blocked](mcp-troubleshooting.md#popup-blocked) · "Drive API 403" → [turn on the Drive API](mcp-troubleshooting.md#drive-api-disabled)
- **Node.js 18 or newer** on the computer or VM where the bridge runs. Check: `node --version`.
  > **Stuck?** "command not found" or an old version → [install Node.js](mcp-troubleshooting.md#node-version)
- **This project on that machine:**
  ```bash
  git clone https://github.com/jobellet/ADHDtools.git
  cd ADHDtools
  ```
  (Zero runtime dependencies — no `npm install` needed for the server.)

## Step 1 — Make a "Desktop" client in Google Cloud (5 minutes)

The bridge needs its own Google sign-in, a **Desktop app** client. It must be in the **same Google Cloud project** as the app's Web client: Google only shares the private app folder inside one project.

1. Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients).
2. At the top left, check the **project name**. It must be the project where you see your **Web application** client (the one the app uses).
3. Click **+ Create client** → **Application type: Desktop app** → name it `ADHD Tools assistant` → **Create**.
4. Copy the **Client ID** and the **Client secret** now.
5. Open [Audience](https://console.cloud.google.com/auth/audience) → **Test users** → check that **your own email** is in the list.

> **Stuck?** Can't find "Clients" or "Credentials" → [where the menus are now](mcp-troubleshooting.md#find-clients) · not sure about the project → [which project](mcp-troubleshooting.md#wrong-project) · secret not shown → [make a new secret](mcp-troubleshooting.md#client-secret) · "Make internal"? → [no, keep External](mcp-troubleshooting.md#make-internal)

### Publish once so unattended agents never lose access every 7 days

While the project is in **Testing**, Google expires the refresh token after **7 days**. That's fine to start with, **but for proactive/cron agents (Muse, Hermes, Twin) you should publish once** so the token stays valid:

1. Open [Branding](https://console.cloud.google.com/auth/branding) and fill in:
   - **App name:** `ADHD Tools (personal)`; **User support email** and **Developer contact:** your email.
   - **Application home page:** `https://jobellet.github.io/ADHDtools/`
   - **Application privacy policy link:** `https://github.com/jobellet/ADHDtools/blob/main/docs/privacy.md`
   - **Authorized domains:** `jobellet.github.io` and `github.com`.
   - Click **Save**.
2. Open [Audience](https://console.cloud.google.com/auth/audience) → **Publish app** → **Confirm**.

> **Stuck?** "Publish app" is greyed out → [fill in Branding, or skip](mcp-troubleshooting.md#publish-greyed-out) · Google asks for verification → [what to do](mcp-troubleshooting.md#verification-required)

## Step 2 — Sign in once

In a terminal, inside the `ADHDtools` folder:

```bash
npm run mcp:auth -- --client-id "YOUR_DESKTOP_CLIENT_ID" --client-secret "YOUR_CLIENT_SECRET"
```

1. Choose **the same Google account you use in the app**.
2. If Google says *"Google hasn't verified this app"*: click **Advanced → Go to … (unsafe)**. It is your own app.
3. Click **Continue**. The terminal says **`Connected. Found the app backup from …`**.

The sign-in key is saved in `~/.config/adhd-tools-mcp/credentials.json` (mode `600`). **To sign in again later**, just run `npm run mcp:auth`.

> **Stuck?** "Usage: npm run mcp:auth …" → [how to type the command](mcp-troubleshooting.md#auth-usage) · no page opens → [open the link yourself](mcp-troubleshooting.md#browser-did-not-open) · "Access blocked" / "Error 403: access_denied" → [add yourself as test user](mcp-troubleshooting.md#access-blocked-test-user) · "Google hasn't verified this app" → [it's normal](mcp-troubleshooting.md#unverified-warning) · "redirect_uri_mismatch" → [use a Desktop client](mcp-troubleshooting.md#redirect-uri-mismatch) · "invalid_client" → [ID or secret wrong](mcp-troubleshooting.md#invalid-client) · "This site can't be reached (127.0.0.1)" or "timed out" → [run it again](mcp-troubleshooting.md#auth-timeout) · "did not return a refresh token" → [remove old access](mcp-troubleshooting.md#no-refresh-token) · "no app backup found" → [back up / same account / same project](mcp-troubleshooting.md#no-backup) · "Drive API … disabled" → [turn on the Drive API](mcp-troubleshooting.md#drive-api-disabled)

### Remote machine or agent VM without a browser (Muse, Hermes, VPS)

When the bridge runs on a headless Linux VM (such as **Muse's VM**, a remote **Hermes** host, or any VPS), your browser cannot reach `127.0.0.1` on that VM — and you should **never paste your Client secret or refresh token into a chat**.

Use `--manual` (loopback + PKCE `S256` + anti-CSRF `state` verification) with your **same Desktop app client**:

1. **Provision the Desktop client once (no secret in chat):**
   - **Option A — Google Cloud JSON file:** In [Clients](https://console.cloud.google.com/auth/clients) → your **Desktop app** client → **Download JSON**, transfer the file to the VM (file upload, SCP, etc.), and pass `--client-file /path/to/client_secret.json` below.
   - **Option B — Encrypted `.adhdkeys` file:** On your own computer, run:
     ```bash
     npm run keys:file -- --lock
     ```
     (encrypts the Desktop client with AES-256-GCM + PBKDF2-SHA256; never includes a refresh token). Transfer the `.adhdkeys` file to the VM and pass the passphrase over a **separate** channel (interactive prompt or `ADHD_KEYS_PASSPHRASE`), using `--keys-file /path/to/file.adhdkeys`.
   - Once loaded, the client ID and secret are saved in `~/.config/adhd-tools-mcp/credentials.json` (mode `600`) and you can delete the transfer file.

2. **Sign in without a browser on the VM:**
   - **Interactive terminal (SSH):**
     ```bash
     node mcp/server.js auth --manual --client-file /path/to/client_secret.json
     # or: node mcp/server.js auth --manual --keys-file /path/to/file.adhdkeys
     ```
     Open the printed Google URL in your own browser, click **Continue** (your browser will show *"This site can't be reached"* on `127.0.0.1` — that is expected), then copy the **full URL** from the address bar and paste it into the terminal.
   - **Two-step mode for remote agents without interactive `stdin` (e.g. Muse):**
     ```bash
     # Step A — generate the sign-in URL (valid 10 minutes, state + PKCE saved in mode 600):
     node mcp/server.js auth --manual --start --json --client-file /path/to/client_secret.json
     # (Subsequent retries or renewals need no file: `node mcp/server.js auth --manual --start --json`)
     ```
     The agent sends you `authUrl`. You approve in your browser, copy the **full** `http://127.0.0.1:…/?state=…&code=…` redirect URL from the address bar (the one-time code is unusable without the PKCE verifier that stays on the VM), and the agent finishes via `stdin`:
     ```bash
     # Step B — pipe the full redirect URL on stdin (never logged):
     printf '%s\n' '<FULL_REDIRECT_URL>' | node mcp/server.js auth --manual --finish
     ```

3. **Verify:**
   ```bash
   node mcp/server.js cli get_overview
   ```
   It should return your real day as JSON.

> **Stuck?** "Could not unlock / read .adhdkeys" or client file error → [fix keys/client file](mcp-troubleshooting.md#keys-file-error) · "anti-CSRF state does not match" / "Expected the full redirect URL" → [copy the full 127.0.0.1 URL](mcp-troubleshooting.md#manual-auth-state-mismatch) · "Manual sign-in session expired" → [start a fresh link](mcp-troubleshooting.md#manual-auth-expired) · "No pending manual sign-in session" → [run `--start` first](mcp-troubleshooting.md#manual-auth-no-pending)

## Step 3 — Connect your agent

### Claude Desktop, Claude Code, Cursor, Antigravity IDE, LM Studio (local stdio)

Add to your MCP config using **full paths** (`which node` / `where node` and `pwd` inside `ADHDtools`):

```json
{
  "mcpServers": {
    "adhd-tools": {
      "command": "/full/path/to/node",
      "args": ["/full/path/to/ADHDtools/mcp/server.js"]
    }
  }
}
```

To restrict a local agent to read-only or specific domains, add `"env": { "ADHD_MCP_SCOPES": "read" }` (or `"read,tasks:write,routines:write,events:write"`).

> **Stuck?** No tools, "failed to start" or "spawn node ENOENT" → [full paths and restart](mcp-troubleshooting.md#server-not-listed) · "Unexpected token" / "invalid JSON" → [don't use npm in the config](mcp-troubleshooting.md#npm-in-config) · Windows paths → [use / in paths](mcp-troubleshooting.md#windows-paths)

### Hermes Agent / OpenClaw / Mistral Vibe

1. Configure the stdio MCP server (example for `~/.hermes/config.yaml` or `~/.vibe/config.toml`):
   ```toml
   [[mcp_servers]]
   name = "adhd-tools"
   transport = "stdio"
   command = "/full/path/to/node"
   args = ["/full/path/to/ADHDtools/mcp/server.js"]
   ```
2. Copy or symlink [skills/adhd-tools/SKILL.md](../skills/adhd-tools/SKILL.md) into the agent's skills directory so it follows ADHD-friendly workflows (`dryRun` previews, timezone safety, routine conflict handling).

### Muse (personal agent VM or remote connector)

- **On Muse's Linux VM (easiest, zero hosting):** Clone `ADHDtools`, follow [Remote machine or agent VM without a browser](#remote-machine-or-agent-vm-without-a-browser-muse-hermes-vps) (`auth --manual --start` / `--finish` with `--client-file` or `--keys-file` so no secret ever touches the chat), then configure stdio MCP (`node /path/to/ADHDtools/mcp/server.js`) or shell out to the JSON CLI (`node mcp/server.js cli ...`), and load [skills/adhd-tools/SKILL.md](../skills/adhd-tools/SKILL.md).
- **Remote HTTPS connector:** Run `node mcp/server.js http` on your host (see below) with `ADHD_MCP_PUBLIC_URL` set for OAuth 2.1, or a scoped Bearer token in Muse's vault.

<a name="le-chat-mistral-on-the-web-or-phone-and-other-web-apps"></a>
### Self-hosted HTTPS server (Claude.ai, ChatGPT, Le Chat, Twin, remote Muse)

Run `node mcp/server.js http` on any Node host (Cloud Run, Fly.io, Render, or your own VPS behind HTTPS):

1. Print your Google env vars once: `npm run mcp:auth -- --client-id … --client-secret … --print-env`
2. Set these environment variables on your host:
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`
   - `ADHD_MCP_TOKEN`: a random 24+ char secret (`openssl rand -hex 24`)
   - Optional least-privilege tokens: `ADHD_MCP_TOKENS='{"read-token-24chars...":["read"],"full-token-24chars...":["read","write"]}'`
   - Optional **OAuth 2.1** (for Claude.ai / ChatGPT / Muse custom connectors): set `ADHD_MCP_PUBLIC_URL=https://YOUR-HOST` (serves `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`, PKCE `S256` `/oauth/authorize` + `/oauth/token`). Enter `ADHD_MCP_TOKEN` on the approval screen.
   - `ADHD_TZ`: your IANA timezone (e.g. `Europe/Paris`)
   - `HOST=0.0.0.0` and `PORT` if required.
3. Check `https://YOUR-HOST/health` returns `ok`.

- **Claude.ai / ChatGPT / Le Chat (MCP):** Point the connector to `https://YOUR-HOST/mcp` (OAuth 2.1 or `Authorization: Bearer <token>`; Le Chat also accepts `https://YOUR-HOST/mcp/<token>`).
- **Twin & REST/OpenAPI agents:** Import `https://YOUR-HOST/openapi.json` (OpenAPI 3.1) with `Authorization: Bearer <token>`, or call `/api/v1/overview`, `/api/v1/schedule`, `/api/v1/free-slots`, `/api/v1/tasks`, `/api/v1/routines`, `/api/v1/events`, and `POST /api/v1/tools/<tool_name>`.

> **Stuck?** "401" / the connector does not connect → [check the address and token](mcp-troubleshooting.md#le-chat-401)

### Shell / Generic LLM Agents (`--json` CLI)

Any agent with terminal access can call the same core directly without MCP or HTTP:

```bash
node mcp/server.js cli list
node mcp/server.js cli get_overview
node mcp/server.js cli find_free_slots --json '{"date":"2026-12-13","minutes":45,"fromTime":"12:00","toTime":"18:00"}'
```

## Step 4 — Check everything

```bash
git pull
npm run mcp:check
```

> **Stuck?** The AI says it can't find or use the tools → [tools not usable in this chat](mcp-troubleshooting.md#ai-cant-see-tools) · worked before, not after a Node update → [node path changed](mcp-troubleshooting.md#node-path-changed) · you shared your Client secret → [change it](mcp-troubleshooting.md#secret-shared)

## Step 5 — Try it

- *"What does tomorrow look like, and where could I fit 45 minutes of deep work?"*
- *"What will ring today? Keep only the alarms for my appointments, 15 minutes before."*
- *"Move my morning routine 30 minutes earlier on weekdays and add a 10-minute 'medication' step after breakfast."*
- *"Move Thursday's dentist appointment to Friday afternoon."*
- *"My tax report is too big. Split it into 20-minute steps."*

> **Stuck?** "Not connected to Google Drive yet" → [sign in](mcp-troubleshooting.md#not-connected) · "invalid_grant" → [sign in again](mcp-troubleshooting.md#invalid-grant) · "Queued" but nothing in the app → [open the app, Back up now](mcp-troubleshooting.md#changes-not-showing) · the assistant doesn't see a new task → [it reads the last backup](mcp-troubleshooting.md#assistant-sees-old-data) · "That time is taken" → [on purpose](mcp-troubleshooting.md#time-taken) · "Google Drive 4xx/5xx" → [Drive errors](mcp-troubleshooting.md#drive-error)

## Tools, Resources & Prompts

### Tools (20)

| Tool | Scope | What it does |
| --- | --- | --- |
| `get_overview` | `read` | Date, time, timezone + offset, current/next item, upcoming 7 days, counts, recent `changeId`s, pending inbox ops |
| `list_tasks` | `read` | Real tasks (`pending`, `overdue`, `done`, `all`), excluding calendar events |
| `get_schedule` | `read` | Day timeline: routines (+ buffer), calendar events, fixed tasks, and today's auto-placed tasks |
| `find_free_slots` | `read` | Free windows for `minutes`, with optional `fromTime` / `toTime` (`HH:MM`) window |
| `list_routines` | `read` | Routines, step IDs/minutes, weekdays, booked duration (+ buffer), and `version` |
| `list_events` | `read` | Calendar events (Google Calendar, ICS, assistant events; never tasks) over a date range with `version` |
| `add_task` | `tasks:write` | Add a task (auto-placed unless `start` is given; refuses conflicts) |
| `update_task` | `tasks:write` | Update task fields (`expectedVersion`, `dryRun`, `idempotencyKey` supported) |
| `schedule_task` | `tasks:write` | Give a task a fixed `start` (refuses conflicts with `nextFreeSlots`) |
| `complete_task` | `tasks:write` | Mark a task as done |
| `delete_task` | `tasks:write` | Delete a task across devices (destructive; preview with `dryRun` and confirm first) |
| `break_down_task` | `tasks:write` | Split a big task into ordered 15–30 min steps; archives the parent |
| `add_routine` | `routines:write` | Create a routine with steps, `start` (`HH:MM`), and `weekDays` (refuses routine overlaps) |
| `update_routine` | `routines:write` | Edit a routine's name, start, weekdays, or steps (refuses overlaps; warns on upcoming events) |
| `delete_routine` | `routines:write` | Delete a routine permanently (destructive; preview with `dryRun` and confirm first) |
| `fill_routine_calendar` | `routines:write` | Pre-fill a routine's steps as individual calendar events for upcoming days (preserves single-day edits; syncs to Google Calendar) |
| `add_event` | `events:write` | Add a fixed calendar event (never a task; syncs to Google Calendar if connected) |
| `update_event` | `events:write` | Move, resize, or edit an event (works for both app events and synced Google/ICS events) |
| `delete_event` | `events:write` | Delete an event and prevent Google/ICS re-sync from bringing it back |
| `list_alarms` | What will ring on a day, when and why; the defaults and the quiet hours |
| `set_alarms` | When up to 50 tasks, events or routines ring (minutes before, start, end, sound, at night) |
| `set_alarm_settings` | The default alarms for each kind of item, and the quiet hours |
| `undo_change` | `write` (or matching domain) | Revert a change by `changeId` using its saved before-snapshot |

### MCP Resources & Prompts
- **Resources:** `adhd://overview`, `adhd://today`, `adhd://routines`, `adhd://events`
- **Prompts:** `morning_briefing`, `plan_my_day`, `adjust_routine`

## Good to know

- **Safety & Retries:** Every write tool accepts `dryRun: true` (preview without saving) and `idempotencyKey` (safe retries). Updates and deletes accept `expectedVersion` (optimistic concurrency).
- **The app must be open** to apply inbox changes and push Google Calendar updates. Changes wait in the inbox for up to 30 days.
- **Privacy:** API keys and Client IDs are never in the backup. The bridge only requests `drive.appdata` and cannot see other Drive files. See the [privacy policy](privacy.md).
- **Local test without Google:** `ADHD_MCP_DATA_DIR=/some/folder node mcp/server.js` reads `adhd-tools-hub-backup.json` from that folder and writes the inbox there.

---

[← Back to README](../README.md) · [Fixing problems](mcp-troubleshooting.md) · [Agent Skill](../skills/adhd-tools/SKILL.md) · For developers: [mcp/AGENTS.md](../mcp/AGENTS.md)
