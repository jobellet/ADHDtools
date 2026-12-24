# Using the App

The app is built to give you as little to think about as possible. At any moment you do one of three things:

1. **Do** the one thing on the screen (the **Now** view).
2. **Rest** and see what comes next (the break countdown).
3. **Plan** ahead: place tasks, split big ones into small steps (the **Plan** view).

The app picks the right screen for you when you open it.

## What opens when you start the app

| Situation | What you see |
| --- | --- |
| A task, routine or calendar event is scheduled now | **Now** view: that one thing, a big countdown and 2–3 buttons |
| Nothing now, but something starts soon (15 min by default) | **Now** view in *break* mode: a countdown until the next item |
| Nothing planned now | **Plan** view (the day planner) |

While you stay on these screens, the app follows your schedule and switches between them by itself. As soon as you open another screen yourself, it stops switching until you open the app again.

## Navigation

| Tab | Use it to |
| --- | --- |
| **Now** | Do the current task, routine or event |
| **Plan** | See the whole day, add events at a time, plan ahead |
| **Add** | Type or speak a new task in plain words |
| **Routines** | Create, edit and start routines |
| **More** | Other tools (Task Breakdown, Focus Mode, Pomodoro, Calendar, Habits, Rewards), Settings, user profile and language |

On a phone the tabs are at the bottom of the screen; on a computer they are at the top.

## The Now view

**For a task**

- **Done** — marks the task complete (you earn points) and moves on to the next one.
- **Focus** — opens the full-screen focus timer for the time that is left.
- **Not now** — gives three choices:
  - **Later today**: the task comes back in one hour.
  - **Tomorrow**: the task moves to tomorrow.
  - **Too big: split it**: opens Task Breakdown to cut it into small steps.

Each time you push a task back, its urgency goes up a little, so it does not get lost.

**For a routine**

- **Start routine** opens the full-screen routine player: one step at a time, with a timer. Tap **Step done** (or press the space bar) when a step is done.
- If you close the player, the Now view shows the current step and its own timer. **Step done** moves to the next step.
- **Skip today** frees the routine's time for today.
- When a routine is finished early, the rest of its booked time becomes free for the next task.

**For a calendar event**

- You see the countdown until it ends, plus **Edit** when you want to change something.
- **Edit** gives two choices:
  - **In 15 min** / **In 60 min**: moves the event later today (it keeps its length). The move is refused when the new time is taken by something else.
  - **It’s an event, not a task**: the event stays in your calendar, but stops blocking time. Tasks can be scheduled during it, and the Now view shows the task, not the event. Timers belong to tasks, not to events.

On the right (or below, on a phone) you see **Next up**: the next few items with their start time and length.

## Adding tasks (Add)

Write or say the task the way you would tell a friend:

| You type | The app understands |
| --- | --- |
| `Call mom tomorrow at 5pm for 20 min !7` | tomorrow, 17:00, 20 minutes, importance 7, fixed time |
| `Tax report by Friday for 2h` | deadline Friday, 2 hours, placed by the app |
| `Buy milk` | no time: the app fits it into a free slot |

- `!1` … `!10` sets the importance.
- **Voice input (microphone):** click the microphone button to speak your task. While listening, the microphone turns red and pulses; click it again (or pause speaking) to finish. Your spoken words are transcribed into the text box so you can review and edit them before clicking **Add**. The expected language matches the language chosen in the app's language selector, and AI automatically detects the spoken language.
- **No double booking:** if the time you ask for is already taken (by a routine, an event or another task), the task goes to the next free slot, and the app tells you why.
- This works offline. With an [AI provider](ai-providers.md) set up, the app understands more varied sentences.

## Routines

A routine is a list of steps with durations (for example *Morning: water 2 min, shower 15 min, breakfast 13 min*), a start time and week days.

- **A routine books its time.** It takes its steps' total time **plus a buffer** (10 % by default) in your day. A 30-minute routine at 07:00 blocks 07:00–07:33, and nothing else can be scheduled there.
- **Two routines can't overlap** on the same day. If you try, Save is refused and the app names the routine in the way.
- The buffer is set in **Settings → My day → Routine buffer**.
- **Settings → More settings → Display and routines → Start the routine player by itself** starts the player automatically when the routine's time begins.
- **Editing steps:** on a phone the editor shows only the step names, so the list stays short. Tap a step to change its duration, optional location or notes, move it with the ↑ ↓ arrows, or delete it. On a computer every step shows its duration and details directly.
- **Pre-filling your calendar & Google Calendar:** enable **Pre-fill calendar events (next 7 days)** (or tap **Fill calendar**) in a routine to turn its steps into individual events for the coming week (and push them to Google Calendar if connected). That blocks your family/shared calendar during your routine while letting you drag, resize, or delete **one step on a single day** in the Plan view without affecting the routine template or other days.
- **Changing the order:** drag a step by its handle (⋮⋮) with your finger or the mouse, or use the ↑ ↓ arrows. Tap **Save** to keep the new order.
- You can export and import a routine's steps as CSV from the routine editor.

## The Plan view

- The **strip on top** shows what is happening now or next, with a countdown. **Open** goes to the Now view.
- The **timeline** shows the whole day. Times on the left mark the **start and end of each item**, plus a few whole hours; the red label is the time now.
- **Zoom:** pinch with two fingers on a phone (zoom out to see most of the day), or pinch on a trackpad / Ctrl+scroll on a computer. The app remembers your zoom.
- On a computer the planner fills the window.
- Blocks:
  - orange — routines (booked time, buffer included),
  - purple — tasks with a fixed time,
  - dashed — tasks the app placed for you (they move with the clock until they start),
  - blue — calendar events.
- **All-day events** (birthdays, holidays…) are not drawn as blocks and never take time from your day.
- **Add an event:** tap **+** (or an empty spot of the timeline, which pre-fills that time), or tap **Record** (or the microphone inside the modal) to speak the event and its parameters (start time, duration or start–end range, recurrence, task vs. event, "after [another task/event]", location, travel mode, importance/urgency) and review/edit the pre-filled fields before saving. The form asks only three things: **what**, **start** (including a **Start now** button to set the current time in one click) and **how long** (one tap: 15, 30, 45, 60, 90 min, or type another number). Type (Task vs. Event/Appointment), Repeat (Once, Every day, Weekdays, Every week), Importance, urgency, deadline, "do this after" and "pick a task from your list" are folded under **More options**.
- **Events are never overdue:** A scheduled time on the planner is not a deadline, and items marked as **Event / Appointment** never show up as overdue once their time passes.
- **One-click Done (✓):** Mark any task as done directly from its block on the timeline (**✓** button), inside the Edit modal (**Done** button), or in the **Plan ahead** list (**✓** button next to 🗑).
- If the time is already taken (routine, event or another task), the form says by what and offers a **Use HH:MM** button with the next free time. Nothing is ever booked on top of something else.
- Tap an event in the timeline to change it, or **Delete** it.
- **Drag to reschedule (desktop & web):** click and hold any event or task on the timeline and drag it **up or down** to shift its start time earlier or later while keeping the exact same duration (snapped to 5-minute steps; refuses overlaps). Drag the bottom handle of a block to resize its duration.
- **Right-click context menu:** right-click any block on the timeline to quickly change its duration (`15m`–`90m`), nudge its time (`-30m`, `-15m`, `+15m`, `+30m`), toggle whether a calendar event blocks time or leaves free time for tasks, put a task back in the stack, open full settings, or delete the event.
- **Imported Google Calendar & ICS events are not immutable:** you can drag, resize, edit, or delete imported calendar events right from the Day Planner timeline. Deleted calendar events stay deleted across future Google Calendar and Drive syncs.
- **Lock plan** pins today's automatic plan, so times stop moving.
- **Plan ahead** lists tasks with deadlines and big tasks (over 30–45 minutes). **Split** sends a task to Task Breakdown so you can cut it into 15–30 minute steps that fit into your day.
- **Delete tasks you no longer need:** the 🗑 button deletes one task; **Delete all overdue (N)** deletes every task whose deadline has passed, in one click. An **Undo** bar stays for 15 seconds. Deleted tasks stay deleted on your other devices too (Google Drive sync).
- **Events deleted in Google Calendar** leave the planner at the next sync (every minute while signed in), on all your devices.

## Sync button (Google)

Once Google is set up (Calendar connected or a Drive backup made), a small cloud button appears in the top bar (on a phone: in the bottom bar, next to **Thoughts**). Without Google you never see it.

- **Green dot:** signed in; Calendar and Drive sync on their own. Tap to sync right now.
- **Red dot:** not signed in. On the website, Google's sign-in lasts about an hour, so the dot turns red after that: tap it once to sign in again and sync. The desktop and Android apps stay signed in.

## Your AI assistant (optional, MCP)

You can let an AI assistant (Mistral, Claude…) read your day, add tasks, give them a time and split big ones, through your Google Drive. Setup: [Talk to your planner with your AI assistant](mcp.md).

- Keep the app open: it applies the assistant's changes within about 2 minutes (or at once when you tap **Back up now**), and shows *"Your assistant made N change(s)."*
- The assistant follows the same rules as you: if a time is taken, the task moves to the next free time.



Pick English, Deutsch, Français or Español in **More** (flags at the bottom). The Now view, the planner, Add and the routine player follow the language. Some older tools (Pomodoro, Habits, Rewards…) are still partly in English. Without an AI provider, write new tasks in English (the offline parser only understands English); with AI you can write in your language.

## Desktop and Android apps

The Android app ([android.md](android.md)) rings task, routine and event alarms like an alarm clock, even with the screen off or the app closed; it shows the running timer in the notification shade and stays signed in to Google.

If you run the app inside the native desktop app (`npm run desktop` or `npm run desktop:install` on macOS; install steps in the [README](../README.md)):
- **Background Timer Notifications:** You get system notifications when timers or routines finish, even if the app is in the background.
- **Screen Wake Lock:** While you are in a Focus or Routine session, your screen stays awake automatically.
- **Floating Mini-player:** On desktop, you can switch to a floating mini-player via Picture-in-Picture mode to keep your current task visible over other windows.
- **Background Disk Mirroring:** All your settings, tasks, routines, and Google/API keys are automatically saved to disk securely. If you clear the webview cache, restart, or update the app, your data and connections stay safe and reload automatically on startup.
- **Native Voice Recognition (macOS):** Uses macOS Speech Recognition directly in the selected UI language (make sure **ADHD Tools** is allowed under **System Settings → Privacy & Security → Microphone** and **Speech Recognition**).

## The app adapts to your setup

You only see the options you use:

- **Google Calendar connected** → the `.ics` file / link import and the "How to link calendar" guide are hidden.
- **No Google set up** → no sync button.
- **No AI provider** → **AI Plan** and **AI Breakdown** buttons are hidden.
- **No voice input in your browser** → voice buttons are hidden.

To see everything again, turn on **Settings → More settings → Display and routines → Show all options**.

## Alarms: you choose what rings

Your phone should not ring for everything. Every task, event and routine has an **Alarm** choice:

| Choice | Good for |
| --- | --- |
| **Usual (…)** | Most items: your default from Settings |
| **No alarm** | Things you do when you do them |
| **10 min before** | Appointments: time to get ready |
| **At the start** | Something that must begin on time |
| **At the end** | Something that must stop on time |
| **At the start and the end** | Focus blocks, cooking |
| **Custom…** | Another number of minutes before, another sound, or ringing at night too |

- **Where:** in the form when you add or tap a task or event, and in the routine editor.
- **Defaults (Settings → Alarms):** tasks with a set time ring at the start, calendar events 10 minutes before, routines at the start. **Tasks the app places for you never ring**, because the app may move them.
- **Quiet hours (Settings → Alarms):** nothing rings from 22:00 to 07:00, except routines and items set to ring at night too. Voice alerts are quiet then as well.
- "Before" alarms are gentle: one sound, no alarm window, unless you choose another sound.
- When you add a task in words, say it: *"Call mom at 5pm, remind me 10 min before"*, *"lessive sans alarme"*.
- The alarm of a calendar event is for the whole series and stays in this app. Google Calendar has its own notifications: switch those off in Google if you get two.
- Timers you start yourself (routine player steps, Pomodoro, Focus) still ring when they end.
- Your [AI assistant](mcp.md) can set all of this: *"No alarms for my chores, but ring 1 hour and 15 minutes before the train."*

## Useful settings

| Setting | Default | What it does |
| --- | --- | --- |
| Start / end of day | 00:00 / 22:00 | Hours shown and used in the planner |
| Routine buffer | 10 % | Extra time each routine books |
| Pause between tasks | 5 min | Gap the app keeps between two tasks |
| “Next task” countdown window | 15 min | How early the break countdown appears |
| Start the routine player by itself | off | Auto-start routines at their time |
| Show all options | off | Show options your setup doesn't need |
| Voice alerts (Settings → Alarms) | on, 5 min early | Reads calendar events aloud before and when they start. The first time, a small 🔊 bubble shows in the bottom-right corner; tap it to read more or to **Turn off** voice alerts. It never blocks the app |

---

[← Back to README](../README.md)

## Moving your keys to a new device

**Settings → More settings → Credentials file:** press **Save credentials file** on a device that already works, then **Load credentials file** in the app on the new device. The file keeps the browser's Google client and the Android/desktop one apart, and each app takes its own (Android: see [android.md](android.md) → Connect Google, or run `npm run keys:file` on your computer). Optionally lock the file with a passphrase under *More options*. The file contains your secrets: never commit or share it.
