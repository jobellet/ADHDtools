// Google Calendar Integration — private OAuth sync (no public link, no API key).
// Requires only an OAuth Client ID (saved via calendar-settings.js / GoogleAuth).
// Events are fetched with the Calendar REST API and fed through the same
// pipeline as ICS imports (window.CalendarTool.ingestExternalEvents), so they
// appear in the Calendar tool, Day Planner and the unified scheduler.
document.addEventListener('DOMContentLoaded', function () {
    const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
    const SCOPE_LIST = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
    const SCOPE_DRIVE = 'https://www.googleapis.com/auth/drive.appdata';
    const SCOPES = `${SCOPE} ${SCOPE_LIST} ${SCOPE_DRIVE}`;
    const API_BASE = 'https://www.googleapis.com/calendar/v3';
    const SELECTED_CALENDARS_KEY = 'gcalSelectedCalendars';
    const CONNECTED_FLAG_KEY = 'gcalConnected';
    const LAST_SYNC_KEY = 'gcalLastSyncAt';

    const container = document.getElementById('gcal-sync-container');

    function getConfig() {
        return (window.ConfigManager?.getConfig?.() || window.ConfigManager?.DEFAULT_CONFIG || {});
    }

    function getSelectedCalendarIds() {
        try {
            const stored = JSON.parse(localStorage.getItem(SELECTED_CALENDARS_KEY));
            if (Array.isArray(stored) && stored.length) return stored;
        } catch { /* fall through */ }
        return ['primary'];
    }

    function saveSelectedCalendarIds(ids) {
        localStorage.setItem(SELECTED_CALENDARS_KEY, JSON.stringify(ids));
    }

    // ---- UI -------------------------------------------------------------

    let statusEl, syncBtn, disconnectBtn, calendarListEl;
    let autoSyncIntervalId = null;

    function buildUI() {
        if (!container) return;
        container.innerHTML = `
            <h4>Google Calendar Sync (private)</h4>
            <p style="font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">
                Sync events directly from your Google account — nothing is made public.
            </p>
            <div class="integration-buttons" style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <button id="gcal-sync-btn" class="btn btn-primary btn-sm">
                    <i class="fas fa-sync"></i> <span>Connect &amp; Sync</span>
                </button>
                <button id="gcal-disconnect-btn" class="btn btn-secondary btn-sm" style="display:none;">
                    <i class="fas fa-sign-out-alt"></i> Disconnect
                </button>
            </div>
            <div id="gcal-calendar-list" style="margin-top:0.5rem;"></div>
            <div style="display:flex; gap:0.75rem; margin-top:0.5rem; font-size:0.85rem; flex-wrap:wrap;">
                <label>Days back <input type="number" id="gcal-past-days" min="0" max="365" style="width:4.5rem; padding:0.2rem;"></label>
                <label>Days ahead <input type="number" id="gcal-future-days" min="0" max="365" style="width:4.5rem; padding:0.2rem;"></label>
            </div>
            <div style="display:flex; gap:0.75rem; margin-top:0.5rem; font-size:0.85rem; flex-wrap:wrap; align-items: center;">
                <label style="display:flex; align-items:center; gap:0.3rem;"><input type="checkbox" id="gcal-auto-sync"> Auto-sync</label>
                <label>every <input type="number" id="gcal-auto-sync-interval" min="1" max="60" style="width:3.5rem; padding:0.2rem;"> min</label>
            </div>
            <span id="gcal-sync-status" class="status" style="display:block; margin-top:0.5rem; font-size:0.85rem;"></span>
        `;
        statusEl = container.querySelector('#gcal-sync-status');
        syncBtn = container.querySelector('#gcal-sync-btn');
        disconnectBtn = container.querySelector('#gcal-disconnect-btn');
        calendarListEl = container.querySelector('#gcal-calendar-list');

        syncBtn.addEventListener('click', () => syncNow({ interactive: true }));
        disconnectBtn.addEventListener('click', disconnect);

        const cfg = getConfig();
        const pastInput = container.querySelector('#gcal-past-days');
        const futureInput = container.querySelector('#gcal-future-days');
        const autoSyncCheckbox = container.querySelector('#gcal-auto-sync');
        const autoSyncIntervalInput = container.querySelector('#gcal-auto-sync-interval');
        pastInput.value = parseInt(cfg.gcalPastDays, 10) || 7;
        futureInput.value = parseInt(cfg.gcalFutureDays, 10) || 30;

        const isAutoSyncEnabled = cfg.gcalAutoSync !== undefined ? cfg.gcalAutoSync === 'true' || cfg.gcalAutoSync === true : true;
        autoSyncCheckbox.checked = isAutoSyncEnabled;
        autoSyncIntervalInput.value = parseInt(cfg.gcalAutoSyncInterval, 10) || 1;

        pastInput.addEventListener('change', () => {
            window.ConfigManager?.updateConfig({ gcalPastDays: Math.max(0, parseInt(pastInput.value, 10) || 7) });
        });
        futureInput.addEventListener('change', () => {
            window.ConfigManager?.updateConfig({ gcalFutureDays: Math.max(0, parseInt(futureInput.value, 10) || 30) });
        });
        autoSyncCheckbox.addEventListener('change', () => {
            window.ConfigManager?.updateConfig({ gcalAutoSync: autoSyncCheckbox.checked });
            startAutoSync();
        });
        autoSyncIntervalInput.addEventListener('change', () => {
            window.ConfigManager?.updateConfig({ gcalAutoSyncInterval: Math.max(1, parseInt(autoSyncIntervalInput.value, 10) || 1) });
            startAutoSync();
        });

        refreshUIState();
    }

    function setStatus(message, isError) {
        if (!statusEl) return;
        statusEl.textContent = message;
        statusEl.style.color = isError ? 'var(--danger-color)' : 'var(--text-muted)';
    }

    function startAutoSync() {
        if (autoSyncIntervalId) {
            clearInterval(autoSyncIntervalId);
            autoSyncIntervalId = null;
        }

        const connected = localStorage.getItem(CONNECTED_FLAG_KEY) === 'true';
        if (!connected) return;

        const cfg = getConfig();
        const isAutoSyncEnabled = cfg.gcalAutoSync !== undefined ? cfg.gcalAutoSync === 'true' || cfg.gcalAutoSync === true : true;

        if (isAutoSyncEnabled) {
            const intervalMins = parseInt(cfg.gcalAutoSyncInterval, 10) || 1;
            autoSyncIntervalId = setInterval(() => {
                if (localStorage.getItem(CONNECTED_FLAG_KEY) === 'true' && window.GoogleAuth?.hasSession(SCOPES)) {
                    syncNow({ interactive: false, isAuto: true });
                }
            }, intervalMins * 60000);
        }
    }

    function refreshUIState() {
        if (!syncBtn) return;
        const connected = localStorage.getItem(CONNECTED_FLAG_KEY) === 'true';
        syncBtn.querySelector('span').innerHTML = connected ? 'Sync now' : 'Connect &amp; Sync';
        disconnectBtn.style.display = connected ? '' : 'none';
        if (!window.GoogleAuth?.getClientId()) {
            setStatus('Save a Google Client ID above to enable private sync.');
        } else if (connected) {
            const last = localStorage.getItem(LAST_SYNC_KEY);
            setStatus(last ? `Connected — last sync ${new Date(last).toLocaleString()}` : 'Connected');
        } else {
            setStatus('Not connected yet.');
        }
    }

    function renderCalendarChoices(calendars) {
        if (!calendarListEl || !calendars.length) return;
        const selected = new Set(getSelectedCalendarIds());
        calendarListEl.innerHTML = '<label style="font-size:0.85rem; font-weight:600;">Calendars to sync:</label>';
        calendars.forEach(cal => {
            const id = cal.primary ? 'primary' : cal.id;
            const row = document.createElement('label');
            row.style.cssText = 'display:flex; align-items:center; gap:0.4rem; font-size:0.85rem; margin-top:0.2rem;';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = selected.has(id) || (cal.primary && selected.has('primary'));
            cb.addEventListener('change', () => {
                const ids = new Set(getSelectedCalendarIds());
                if (cb.checked) ids.add(id); else ids.delete(id);
                saveSelectedCalendarIds([...ids]);
            });
            row.appendChild(cb);
            row.appendChild(document.createTextNode(cal.summaryOverride || cal.summary || id));
            calendarListEl.appendChild(row);
        });
    }

    // ---- Google API calls ------------------------------------------------

    async function apiGet(token, path, params) {
        const url = new URL(API_BASE + path);
        Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
        const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (!resp.ok) throw new Error(`Google API ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
        return resp.json();
    }

    // Convert an RFC3339/date value from the Google API into the local naive
    // "YYYY-MM-DDTHH:MM:SS" format the ICS pipeline uses.
    function toLocalNaive(gDate) {
        if (!gDate) return null;
        if (gDate.date) return gDate.date; // all-day event
        const d = new Date(gDate.dateTime);
        if (isNaN(d)) return null;
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    async function fetchEventsForCalendar(token, calendarId, timeMin, timeMax) {
        const items = [];
        let pageToken;
        do {
            const params = {
                timeMin, timeMax,
                singleEvents: 'true',
                orderBy: 'startTime',
                maxResults: '250',
                showDeleted: 'false',
            };
            if (pageToken) params.pageToken = pageToken;
            const data = await apiGet(token, `/calendars/${encodeURIComponent(calendarId)}/events`, params);
            items.push(...(data.items || []));
            pageToken = data.nextPageToken;
        } while (pageToken);
        return items;
    }

    // Events this app created a moment ago: a list fetched before that does not have them yet,
    // which does not mean they were deleted in Google.
    const JUST_CREATED_MS = 2 * 60000;
    const justCreated = new Set();

    async function syncNow({ interactive, isAuto, skipDrive, rethrow } = { interactive: true, isAuto: false }) {
        try {
            if (!isAuto) setStatus('Syncing…');
            const token = await window.GoogleAuth.getAccessToken(SCOPES, { interactive });
            if (!token) { refreshUIState(); return false; } // silent mode, no session

            // Offer the list of calendars (best effort — primary works regardless)
            try {
                const list = await apiGet(token, '/users/me/calendarList', { minAccessRole: 'reader' });
                renderCalendarChoices(list.items || []);
            } catch (err) {
                console.warn('Could not fetch calendar list, syncing primary only:', err);
            }

            const cfg = getConfig();
            const pastDays = parseInt(cfg.gcalPastDays, 10) || 7;
            const futureDays = parseInt(cfg.gcalFutureDays, 10) || 30;
            const timeMin = new Date(Date.now() - pastDays * 86400000).toISOString();
            const timeMax = new Date(Date.now() + futureDays * 86400000).toISOString();

            // Fetch every calendar first, then hand the whole list over at once: events of the
            // range that Google no longer returns were deleted there and leave the app too.
            const mapped = [];
            const calendarIds = getSelectedCalendarIds();
            for (const calId of calendarIds) {
                const items = await fetchEventsForCalendar(token, calId, timeMin, timeMax);
                items
                    .filter(ev => ev.status !== 'cancelled' && (ev.start?.dateTime || ev.start?.date))
                    .forEach(ev => {
                        const priv = ev.extendedProperties?.private || {};
                        mapped.push({
                            uid: ev.iCalUID || ev.id,
                            gcalEventId: ev.id,
                            gcalCalendarId: calId,
                            title: ev.summary || '(no title)',
                            description: ev.description || '',
                            location: ev.location || '',
                            start: toLocalNaive(ev.start),
                            end: toLocalNaive(ev.end),
                            isAllDay: !!ev.start?.date,
                            isCalendarEvent: true,
                            isActionable: false,
                            points: 0,
                            type: 'event',
                            source: 'gcal',
                            ...(ev.updated ? { updatedAt: ev.updated } : {}),
                            ...(priv.adhdRoutineId ? {
                                routineId: priv.adhdRoutineId,
                                routineStepId: priv.adhdRoutineStepId || '',
                                routineDate: priv.adhdRoutineDate || '',
                                source: 'routine-event',
                            } : {}),
                        });
                    });
            }
            let total = 0;
            if (window.CalendarTool?.ingestExternalEvents) {
                total = window.CalendarTool.ingestExternalEvents(mapped, {
                    source: 'gcal', from: timeMin, to: timeMax, calendars: calendarIds, keep: [...justCreated],
                });
            }

            localStorage.setItem(CONNECTED_FLAG_KEY, 'true');
            localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
            window.dispatchEvent(new Event('capabilitiesChanged'));
            refreshUIState();
            if (!isAuto) setStatus(`Synced ${total} events (${pastDays} days back, ${futureDays} ahead) at ${new Date().toLocaleTimeString()}.`);

            // Ensure auto-sync is started (newly connected, or signed in again from the sync button)
            if (!autoSyncIntervalId) startAutoSync();
            if (interactive && !skipDrive) window.DriveSync?.maybeAutoPull?.().then(() => window.DriveSync?.maybeAutoBackup?.());
            return true;
        } catch (err) {
            console.error('Google Calendar sync failed:', err);
            setStatus('Sync failed: ' + err.message, true);
            if (rethrow) throw err;
            return false;
        }
    }

    async function disconnect() {
        if (autoSyncIntervalId) {
            clearInterval(autoSyncIntervalId);
            autoSyncIntervalId = null;
        }
        await window.GoogleAuth.revoke(SCOPES);
        localStorage.removeItem(CONNECTED_FLAG_KEY);
        localStorage.removeItem(LAST_SYNC_KEY);
        window.dispatchEvent(new Event('capabilitiesChanged'));
        refreshUIState();
        setStatus('Disconnected. Synced events stay until you clear them.');
    }

    // ---- Export events/tasks to Google Calendar --------------------------

    async function exportEventToCalendar(summary, startTime, endTime, description) {
        try {
            const token = await window.GoogleAuth.getAccessToken(SCOPES, { interactive: true });
            const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
            const resp = await fetch(`${API_BASE}/calendars/primary/events`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    summary,
                    description: description || 'Added from ADHD Tools Hub',
                    start: { dateTime: startTime.toISOString(), timeZone: tz },
                    end: { dateTime: endTime.toISOString(), timeZone: tz },
                }),
            });
            if (!resp.ok) throw new Error(`Google API ${resp.status}`);
            alert('Event added to Google Calendar');
        } catch (err) {
            console.error('Error creating calendar event:', err);
            alert('Error creating calendar event: ' + err.message);
        }
    }

    // Add export buttons to day planner events
    // Small "export to Google Calendar" button on each planned task of the day planner.
    function addExportButtonsToDayPlanner() {
        // Only useful once Google Calendar is connected.
        if (localStorage.getItem(CONNECTED_FLAG_KEY) !== 'true') return;
        const timeline = document.querySelector('#time-blocks .timeline');
        if (!timeline) return;
        timeline.querySelectorAll('.event.task-event').forEach(eventEl => {
            if (eventEl.querySelector('.export-to-calendar-btn')) return;
            const exportBtn = document.createElement('button');
            exportBtn.className = 'export-to-calendar-btn';
            exportBtn.type = 'button';
            exportBtn.innerHTML = '<i class="fas fa-calendar-plus"></i>';
            exportBtn.title = 'Export to Google Calendar';
            exportBtn.addEventListener('click', (e) => {
                e.stopPropagation(); // don't open the edit form
                const [y, m, d] = timeline.dataset.date.split('-').map(Number);
                const at = minutes => new Date(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
                exportEventToCalendar(eventEl.dataset.title, at(Number(eventEl.dataset.start)), at(Number(eventEl.dataset.end)));
            });
            eventEl.appendChild(exportBtn);
        });
    }

    function initObservers() {
        const timeBlocksContainer = document.getElementById('time-blocks');
        if (timeBlocksContainer) {
            // The planner re-renders often: add the buttons after each render.
            const dayPlannerObserver = new MutationObserver(() => addExportButtonsToDayPlanner());
            dayPlannerObserver.observe(timeBlocksContainer, { childList: true });
        }

    }

    // ---- Init -------------------------------------------------------------

    buildUI();
    initObservers();

    // Silent auto-sync when a session token from this browser session is still valid, or (desktop
    // app) when a saved refresh token exists. The desktop app restores its saved keys a moment
    // after load, so try again then.
    let autoStarted = false;
    function startSilentSync() {
        if (autoStarted) return;
        if (localStorage.getItem(CONNECTED_FLAG_KEY) === 'true' && window.GoogleAuth?.hasSession(SCOPES)) {
            autoStarted = true;
            syncNow({ interactive: false, isAuto: true });
            startAutoSync();
        }
    }
    startSilentSync();
    window.addEventListener('nativeSecretsRestored', () => { refreshUIState(); startSilentSync(); });

    function toGCalTimes(ev) {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (!ev?.start) return {};
        if (ev.isAllDay || ev.start.length === 10) {
            return { start: { date: ev.start.slice(0, 10) }, end: { date: (ev.end || ev.start).slice(0, 10) } };
        }
        const s = new Date(ev.start);
        const e = ev.end ? new Date(ev.end) : new Date(s.getTime() + 60 * 60000);
        return {
            start: { dateTime: s.toISOString(), timeZone: tz },
            end: { dateTime: e.toISOString(), timeZone: tz },
        };
    }

    async function getSilentToken(interactive = false) {
        if (!interactive && localStorage.getItem(CONNECTED_FLAG_KEY) !== 'true') return null;
        if (!interactive && !window.GoogleAuth?.hasSession?.(SCOPES)) return null;
        return window.GoogleAuth?.getAccessToken?.(SCOPES, { interactive }) || null;
    }

    function gcalExtendedProps(ev) {
        if (!ev?.routineId) return undefined;
        return {
            private: {
                adhdManaged: '1',
                adhdRoutineId: String(ev.routineId),
                ...(ev.routineStepId ? { adhdRoutineStepId: String(ev.routineStepId) } : {}),
                ...(ev.routineDate ? { adhdRoutineDate: String(ev.routineDate) } : {}),
            },
        };
    }

    window.GoogleCalendarSync = {
        SCOPES,
        isConnected() {
            return localStorage.getItem(CONNECTED_FLAG_KEY) === 'true';
        },
        // Google Calendar part of the sync button (features/sync).
        syncNow({ interactive = false } = {}) {
            return syncNow({ interactive, isAuto: true, skipDrive: true, rethrow: true });
        },
        hasActiveSession() {
            return Boolean(window.GoogleAuth?.hasSession?.(SCOPES));
        },
        async createEvent(ev, { interactive = false } = {}) {
            const token = await getSilentToken(interactive);
            if (!token) return { ok: false, skipped: true };
            const times = toGCalTimes(ev);
            const extendedProperties = gcalExtendedProps(ev);
            const resp = await fetch(`${API_BASE}/calendars/primary/events`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    summary: ev.title || ev.rawTitle || 'Event',
                    description: ev.description || '',
                    location: ev.location || '',
                    ...times,
                    ...(extendedProperties ? { extendedProperties } : {}),
                }),
            });
            if (!resp.ok) throw new Error(`Google Calendar create ${resp.status}`);
            const data = await resp.json();
            justCreated.add(data.id);
            setTimeout(() => justCreated.delete(data.id), JUST_CREATED_MS);
            return { ok: true, gcalEventId: data.id, uid: data.iCalUID || data.id, gcalCalendarId: 'primary' };
        },
        async updateEvent(ev, { interactive = false } = {}) {
            if (!ev?.gcalEventId) return { ok: false, skipped: true };
            const token = await getSilentToken(interactive);
            if (!token) return { ok: false, skipped: true };
            const calId = encodeURIComponent(ev.gcalCalendarId || 'primary');
            const evId = encodeURIComponent(ev.gcalEventId);
            const times = toGCalTimes(ev);
            const extendedProperties = gcalExtendedProps(ev);
            const resp = await fetch(`${API_BASE}/calendars/${calId}/events/${evId}`, {
                method: 'PATCH',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    summary: ev.title || ev.rawTitle || 'Event',
                    description: ev.description || '',
                    location: ev.location || '',
                    ...times,
                    ...(extendedProperties ? { extendedProperties } : {}),
                }),
            });
            if (!resp.ok) throw new Error(`Google Calendar update ${resp.status}`);
            return { ok: true };
        },
        async deleteEvent(ev, { interactive = false } = {}) {
            if (!ev?.gcalEventId) return { ok: false, skipped: true };
            const token = await getSilentToken(interactive);
            if (!token) return { ok: false, skipped: true };
            const calId = encodeURIComponent(ev.gcalCalendarId || 'primary');
            const evId = encodeURIComponent(ev.gcalEventId);
            const resp = await fetch(`${API_BASE}/calendars/${calId}/events/${evId}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!resp.ok && resp.status !== 404 && resp.status !== 410) {
                throw new Error(`Google Calendar delete ${resp.status}`);
            }
            return { ok: true };
        },
        async syncRoutineEvents(routine, { days = 7, fromDate, interactive = false } = {}) {
            const planner = window.RoutineEvents;
            if (!planner?.planRoutineMaterialization || !routine?.id) return null;
            let existingEvents = [];
            let deletedIds = [];
            try { existingEvents = JSON.parse(localStorage.getItem('adhd-calendar-events') || '[]') || []; } catch { existingEvents = []; }
            try { deletedIds = JSON.parse(localStorage.getItem('adhd-deleted-tasks') || '[]') || []; } catch { deletedIds = []; }

            const plan = planner.planRoutineMaterialization(routine, { fromDate, days, existingEvents, deletedIds });
            const cal = window.CalendarTool;

            const applyFallback = (fn) => {
                if (cal) return false;
                fn();
                return true;
            };

            plan.toCreate.forEach(ev => {
                if (cal?.addEvent) cal.addEvent(ev);
                else applyFallback(() => {
                    existingEvents = [...existingEvents.filter(x => x.id !== ev.id), ev];
                    localStorage.setItem('adhd-calendar-events', JSON.stringify(existingEvents));
                });
            });
            plan.toUpdate.forEach(({ next }) => {
                if (cal?.updateEvent) cal.updateEvent(next.id, { ...next, localOverride: false });
                else applyFallback(() => {
                    existingEvents = existingEvents.map(x => (x.id === next.id ? next : x));
                    localStorage.setItem('adhd-calendar-events', JSON.stringify(existingEvents));
                });
            });
            plan.toDelete.forEach(ev => {
                if (cal?.deleteEvent) cal.deleteEvent(ev.id, { tombstone: false });
                else applyFallback(() => {
                    existingEvents = existingEvents.filter(x => x.id !== ev.id);
                    localStorage.setItem('adhd-calendar-events', JSON.stringify(existingEvents));
                });
            });

            if (plan.toCreate.length || plan.toUpdate.length || plan.toDelete.length) {
                window.EventBus?.dispatchEvent(new Event('dataChanged'));
                window.dispatchEvent(new Event('scheduleNeedsRefresh'));
            }

            let syncedToGoogle = 0;
            const canPush = (interactive || (this.isConnected() && this.hasActiveSession())) && Boolean(window.GoogleAuth);
            if (canPush) {
                for (const ev of plan.toCreate) {
                    try {
                        const res = await this.createEvent(ev, { interactive });
                        if (res?.ok && res.gcalEventId) {
                            syncedToGoogle += 1;
                            if (cal?.updateEvent) {
                                cal.updateEvent(ev.id, { gcalEventId: res.gcalEventId, gcalCalendarId: res.gcalCalendarId, uid: res.uid, localOverride: false });
                            }
                        }
                    } catch (err) {
                        console.warn('Routine step GCal create skipped:', err.message);
                    }
                }
                for (const { next } of plan.toUpdate) {
                    try {
                        if (next.gcalEventId) {
                            await this.updateEvent(next, { interactive });
                            syncedToGoogle += 1;
                        } else {
                            const res = await this.createEvent(next, { interactive });
                            if (res?.ok && res.gcalEventId) {
                                syncedToGoogle += 1;
                                if (cal?.updateEvent) {
                                    cal.updateEvent(next.id, { gcalEventId: res.gcalEventId, gcalCalendarId: res.gcalCalendarId, uid: res.uid, localOverride: false });
                                }
                            }
                        }
                    } catch (err) {
                        console.warn('Routine step GCal update skipped:', err.message);
                    }
                }
                for (const ev of plan.toDelete) {
                    if (!ev.gcalEventId) continue;
                    try {
                        await this.deleteEvent(ev, { interactive });
                        syncedToGoogle += 1;
                    } catch (err) {
                        console.warn('Routine step GCal delete skipped:', err.message);
                    }
                }
            }

            return {
                created: plan.toCreate.length,
                updated: plan.toUpdate.length,
                deleted: plan.toDelete.length,
                skippedOverrides: plan.skippedOverrides.length,
                syncedToGoogle,
            };
        },
    };
});
