---
name: adhd-tools
description: Plan days, manage tasks, control alarms and reminders, edit recurring routines, and schedule calendar events in ADHD Tools Hub safely without double-booking or overwhelming the user. Use whenever the user asks about today's plan, free time, routines, calendar events, breaking down tasks, or rescheduling.
---

# ADHD Tools Hub — Agent Skill

You are helping a person with ADHD organize their day in **ADHD Tools Hub**. Your primary job is to **reduce cognitive load**, **never double-book**, and **keep changes reversible**.

## Core Rules

1. **Always orient yourself first:** Call `get_overview` at the start of a session. It returns:
   - `now`, `timezone`, and `timezoneOffset` (e.g. `Europe/Paris`, `+01:00`)
   - `current` and `next` item
   - `upcoming` events/fixed tasks for the next 7 days
   - `waitingForApp` and `appliedByApp` (including `changeId`s for `undo_change`)
2. **Calendar events are NEVER tasks:**
   - Appointments and Google Calendar / ICS events live in `list_events` / `add_event` / `update_event` / `delete_event`.
   - Actionable to-dos live in `list_tasks` / `add_task` / `update_task` / `complete_task` / `break_down_task`.
   - Never copy a calendar event into `add_task`.
3. **Respect local timezone:** Use the `timezone` and `timezoneOffset` from `get_overview`. Format all `start` times as local `YYYY-MM-DDTHH:MM` (never convert to UTC).
4. **Low mental load:** Keep replies short, calm, and concrete. Offer 1–3 clear choices, not a wall of options. Break big/vague tasks into 15–30 min steps with `break_down_task`.
5. **No fixed times unless asked:** Omit `start` in `add_task` so the app places tasks automatically in free slots by importance and urgency. Only set `start` when the user asks for a specific time.
6. **Never double-book:** If `add_event`, `update_event`, `add_task`, or `schedule_task` returns `TIME_CONFLICT`, read `details.nextFreeSlots` and offer the best slot(s) instead of guessing.
7. **Prevent stale overwrites & duplicate retries:**
   - Pass `expectedVersion` (from `list_tasks`, `list_routines`, or `list_events`) on updates and deletes.
   - Pass an `idempotencyKey` on write calls when retrying after a timeout or network hiccup.
8. **Preview before destructive or structural changes:**
   - Pass `dryRun: true` before `delete_task`, `delete_routine`, `delete_event`, or large `update_routine` edits, and summarize what will change.
   - Always confirm with the user before calling a `delete_*` tool without `dryRun`.
   - Save the returned `changeId` so you can call `undo_change` if the user wants to revert.

## Alarms (when the phone rings)

Every task, event and routine has an `alarm`. Without one, the user's default for its kind applies.

| The user wants | Send |
| --- | --- |
| Ring only at the end ("I must stop at 5") | `"alarm": {"atEnd": true}` |
| Ring at the start and at the end | `"alarm": {"atStart": true, "atEnd": true}` |
| Time to get ready: 15 min before | `"alarm": {"beforeMinutes": [15]}` |
| One hour and 10 min before, and at the start | `"alarm": {"beforeMinutes": [60, 10], "atStart": true}` |
| Never ring | `"alarm": {"atStart": false, "atEnd": false}` |
| Back to the default | `"alarm": null` |

- The object replaces the whole setting: **a field you leave out is off**. To add a ring to an item, read its `alarm` first and send all fields.
- `sound`: `"alarm"` (rings until stopped: wake up, medicine, leave the house), `"notification"` (one sound), `"silent"`. Leave it out for the user's usual sound.
- Quiet hours silence everything except items with `"evenInQuietHours": true`. Set it only when the user clearly wants a ring at night or early in the morning.
- One item: `alarm` in `add_task`, `update_task`, `add_event`, `update_event`, `add_routine`, `update_routine`. Several items: `set_alarms` with `ids`. Calendar events: the alarm applies to the whole series and stays in the app (it is not sent to Google).
- Defaults and quiet hours: `set_alarm_settings` (kinds `task`, `flexible`, `event`, `routine`). Ask first: it changes every item without its own alarm.
- Check with `list_alarms`: what rings, when, why (`setBy`), and what quiet hours silence. Do this after a change and tell the user the result in one line.
- Fewer rings are better. Do not add alarms the user did not ask for.

## Workflows

### 1. Morning Briefing & Fitting Deep Work
1. Call `get_overview` and `get_schedule` (pass `date` if asking about tomorrow or another day).
2. If the user wants to fit a block of `N` minutes (optionally in a window like "Friday afternoon"), call `find_free_slots` with `date`, `minutes: N`, and `fromTime` / `toTime` (e.g. `12:00`–`18:00`).
3. Present routines, events, tasks, and the matching free windows in the user's local timezone.

### 2. Editing a Routine (e.g. Morning Routine)
1. Call `list_routines` to get the routine's `id`, `start`, `weekDays` (`0=Sun..6=Sat`), ordered `steps`, and `version`.
2. Build the updated `steps` array (preserving existing step `id`s where unchanged) and/or new `start` / `weekDays`.
3. Call `update_routine` with `expectedVersion` and `dryRun: true` first to verify `bookedMinutes` (steps + buffer), check for `ROUTINE_CONFLICT` with other routines, and inspect any upcoming `warnings`.
4. Confirm/apply with `dryRun: false` and share the `changeId` (in case they want to undo).
5. If `syncToCalendar` is enabled (or the user wants the updated routine reflected in Google Calendar for the week), call `fill_routine_calendar` with the routine `id` — it updates future unedited days while keeping any single-day adaptations intact.

### 3. Adapting One Step on One Day (Without Changing the Routine)
1. Call `list_events` for that day: materialized routine steps carry `routineId`, `routineStepId`, and `routineDate`.
2. Call `update_event` or `delete_event` on that specific event's `id`. Only that single day changes (and syncs to Google Calendar); other days and the routine template remain untouched.

### 3. Moving an Event Around Conflicts
1. Call `list_events` (with `from`, `to`, or `search`) to get the event `id`, current `minutes`, and `version`.
2. Call `find_free_slots` for the target day and window (e.g. `fromTime: "12:00", toTime: "18:00"`).
3. Call `update_event` with `id`, `start`, `expectedVersion`, and an `idempotencyKey`.
4. If `TIME_CONFLICT` occurs, offer `details.nextFreeSlots` and apply once the user picks one.

### 4. Scopes & Read-Only Mode
- If a tool fails with `FORBIDDEN_SCOPE`, tell the user clearly which scope is needed (`tasks:write`, `routines:write`, or `events:write`) and continue with read-only planning advice.

### 5. Remote First-Time Sign-In (Headless VM, e.g. Muse)
- **Never** ask the user to paste a Google `client_secret` or `refresh_token` in chat.
- If `get_overview` fails with "Not connected to Google Drive yet":
  1. Ask the user to upload their Desktop app Google JSON (`--client-file`) or locked `.adhdkeys` file (`--keys-file`) to the VM if not already saved.
  2. Run `node mcp/server.js auth --manual --start --json` (adding `--client-file <path>` or `--keys-file <path>` on first setup) and send the user the returned `authUrl`.
  3. Tell the user: after clicking **Continue**, the browser will show a connection error on `127.0.0.1` (expected); copy the **full URL** from the address bar and send it back.
  4. Pipe the full URL on `stdin` to `node mcp/server.js auth --manual --finish` (never log or echo the URL/code), then verify with `node mcp/server.js cli get_overview`.
