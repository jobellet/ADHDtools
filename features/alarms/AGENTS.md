# features/alarms — choose when an item rings (no screen of its own)

Read first: [../AGENTS.md](../AGENTS.md). The model and all rules are in `core/alarms.js`; the ringing is in
`features/now/now-view.js` (`armAlarms`, `ringDueAlarms`) and `services/attention-service.js`.

| File | Role |
| --- | --- |
| `alarm-picker.js` | `window.AlarmPicker.mount(el, { label, getKind, onChange })` → `{ get, set, refresh }`. One list (Usual / none / 10 min before / start / end / start and end / Custom…); details show only under Custom. `describe(alarm)` = one line of text. |
| `alarm-settings.js` | Settings → Alarms: a picker per kind (`#alarm-defaults`) and the quiet hours. Saves at once to the config keys `alarmDefaults` and `quietHours`. |
| `alarms.css` | Styles of the picker. |
| `strings.js` | Keys `alarm.*`. |

- Used in: `#event-alarm` (planner form), `#routine-edit-modal-alarm` (routine editor), Settings.
- `null` = the user's default for that kind. A stored alarm always has every field.
- The alarm of a calendar event is kept in the app only, for the whole series. Changing just the alarm must not
  set `localOverride` (Google must keep moving the event).
- AI assistants set the same field (`alarm` in `core/assistant-ops.js`); the quick-add parser understands
  "remind me 10 min before" in four languages.
