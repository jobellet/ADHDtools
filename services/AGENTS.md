# services/ — storage and integrations (read [../AGENTS.md](../AGENTS.md) first)

Classic scripts, no screen of their own (they add small UI blocks into Settings or About).

| File | Role | Adds UI to |
| --- | --- | --- |
| `timestamp-storage.js` | Wraps `localStorage.setItem` and `localStorage.removeItem` to log when each key changed (`adhd-storage-log`, used to merge backups), debounces native disk sync (`DataManager.syncToNativeDisk()`), and notifies `DriveSync.notifyLocalChange()`. Must load first. | — |
| `data-manager.js` | `window.EventBus` (created here), `window.DataManager` (legacy task API over `TaskStore`), export/import JSON, email export, conflict dialog, `showNotification()`, `syncToNativeDisk()` / `restoreFromNativeDisk()` (Tauri native bridge mirroring). Excludes secrets via `isSensitiveKey()`. | About → Data Management |
| `google-auth.js` | `window.GoogleAuth`: OAuth token client (Client ID only, no API key); shares cached tokens across Calendar + Drive scopes. | — |
| `google-calendar-sync.js` | Private Google Calendar sync → `CalendarTool.ingestExternalEvents(events, { source: 'gcal', from, to, calendars, keep })` (all selected calendars at once, so events deleted in Google leave the app); `window.GoogleCalendarSync` for the sync button; requests combined Calendar + Drive scopes so one sign-in enables both; export button on each planned task in the day planner (only when connected). Fires `capabilitiesChanged` on connect/disconnect. | Settings → Google Calendar & Drive |
| `drive-sync.js` | `window.DriveSync`: continuous cross-device sync via Google Drive `appDataFolder`, using `DataManager.mergeFromBackup` (→ `core/sync-merge.js`). Debounces auto-push (~3.5 s) after local changes (never pushes when the pull before it failed), polls for remote changes every 15 s (plus on focus/visibility/online), and applies updates live in-place (`cloudSyncApplied`). `readAppFile(name)` reads another app-folder file (the assistant inbox). | About → Sync Across Devices |
| `credentials-sync.js` | `window.CredentialsSync`: one-click save / load of one `.adhdkeys` file with API keys and Google clients (plain by default, optional passphrase → AES-GCM; import auto-detects and reloads). File v3 keeps the browser's "Web application" client and the native "Desktop app" client (ID + secret) apart (`google.web` / `google.native`); loading makes the right one active (`gcalClientId`/`gcalClientSecret`) for this app and remembers both in `gcalWebClientId`, `gcalNativeClientId`, `gcalNativeClientSecret`. Old v1/v2 files: ID + secret = native, ID alone = web. Refresh tokens never go in the file. `scripts/make-keys-file.cjs` (`npm run keys:file`) writes the same file from the AI assistant's Google client on the computer (see `mcp/store.js` → `credentialsPath`). | Settings → Credentials Sync |
| `cross-tool-interaction.js` | `window.CrossTool.sendTaskToTool(task, tool)` → fires `ef-receiveTaskFor-<Tool>` on `EventBus`. | — |
| `attention-service.js` | `window.AttentionService`: background attention and native bridge (wake lock, intrusive repeating alarm + foreground activation, desktop notifications, pip, native tray/title, `scheduleAlarms()` hands the coming alarms to the native app so Android rings them with the screen off). | — |

## Rules
- **Sync must not resurrect deleted tasks:** merges filter `adhd-unified-tasks` with the tombstones in
  `adhd-deleted-tasks` from both sides (`core/sync-merge.js` and `detectCollisions` in `data-manager.js`).
  Same for calendar events deleted in Google: `adhd-calendar-removed` filters `adhd-calendar-events`.
- **On the website the Google sign-in lasts about an hour** (no refresh token in the browser); silent syncs
  stop after that. The sync button (`features/sync`) turns red then, and one tap signs in again.
- **Secrets never leave the device** unencrypted: keep new secret keys matched by `isSensitiveKey()`.
- Google calls go directly browser → Google. No other hosts. Scopes: see `google-calendar-sync.js`, `drive-sync.js`.
- `import()` paths in classic scripts resolve from the script's own URL (`../core/…` from here).
- User setup guides: [docs/google-calendar-sync.md](../docs/google-calendar-sync.md), [docs/sync-across-devices.md](../docs/sync-across-devices.md).
