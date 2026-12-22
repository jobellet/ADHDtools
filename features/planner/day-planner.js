import { renderDayPlanner, relabelTimeline, getMinuteHeight, clockLabel } from './render-day.js';
import { populateTaskOptions, getDefaultTime, getDayBounds, getDefaultDurationMinutes, localDateString } from './planner-utils.js';
import { planDayWithAI } from './ai-plan.js';
import { createTask } from '../../core/task-model.js';
import { geocode, getRoute } from './routing.js';

let editingTaskId = null;
let editingCalendarEvent = null;
let pendingExternalTask = null;
let currentDate = new Date();
let activeContextMenu = null;

const wrapTask = (task) => createTask(task, task);
const getTaskFromStore = (id) => {
    if (window.TaskStore?.getTaskByHash) return window.TaskStore.getTaskByHash(id);
    if (window.DataManager?.getTask) return window.DataManager.getTask(id);
    return null;
};

const addTaskToStore = (task) => {
    if (window.TaskStore?.addTask) return window.TaskStore.addTask(task);
    return window.DataManager?.addTask ? window.DataManager.addTask(task) : null;
};

const updateTaskInStore = (id, updates) => {
    if (window.TaskStore?.updateTaskByHash) return window.TaskStore.updateTaskByHash(id, updates);
    if (window.DataManager?.updateTask) return window.DataManager.updateTask(id, updates);
    return null;
};

let dateDisplay,
    timeBlocksContainer,
    addEventBtn,
    clearBtn,
    generateScheduleBtn,
    aiPlanBtn,
    recordBtn,
    eventModal,
    closeButton,
    eventForm,
    eventTitleInput,
    eventTimeSelect,
    eventTaskSelect,
    eventDurationInput,
    eventImportanceInput,
    eventUrgencyInput,
    eventDeadlineInput,
    eventDependencySelect,
    eventLocationInput,
    eventLocationSuggestions,
    eventTravelModeContainer,
    eventTravelModeSelect,
    eventTypeSelect,
    eventRecurrenceSelect,
    eventVoiceBtn,
    eventModalTitle;

let selectedLocationCoords = null;
let locationDebounce = null;

let alarmPicker = null;
let eventFormStart = ''; // the calendar event as the form showed it, to see what changed

const tr = (key, vars) => (window.I18n ? window.I18n.t(key, vars) : key);

function setDuration(minutes) {
    eventDurationInput.value = minutes;
    eventModal.querySelectorAll('.event-chip[data-minutes]').forEach(chip => {
        const on = Number(chip.dataset.minutes) === Number(minutes);
        chip.classList.toggle('active', on);
        chip.setAttribute('aria-pressed', String(on));
    });
}

function showConflict(message, freeMinutes) {
    const box = eventModal.querySelector('#event-conflict');
    box.innerHTML = '';
    if (!message) {
        box.hidden = true;
        return;
    }
    const text = document.createElement('p');
    text.textContent = message;
    box.appendChild(text);
    if (Number.isFinite(freeMinutes)) {
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'btn btn-primary btn-sm';
        use.textContent = tr('event.useFree', { time: minutesToTime(freeMinutes) });
        use.addEventListener('click', () => {
            eventTimeSelect.value = minutesToTime(freeMinutes);
            showConflict(null);
        });
        box.appendChild(use);
    }
    box.hidden = false;
}

function openModal(task, presetTime, externalTask, calendarEvent) {
    closeContextMenu();
    eventModal.classList.add('active');
    eventModal.style.display = 'flex';
    document.body.classList.add('modal-open');
    populateTaskOptions(eventTaskSelect);
    if (eventTaskSelect.options[0]) eventTaskSelect.options[0].textContent = '—';
    populateDependencyOptions();
    showConflict(null);
    eventModal.querySelector('.event-more').open = false;
    const removeBtn = eventModal.querySelector('#event-remove-btn');
    removeBtn.hidden = !(task || calendarEvent);
    const doneBtn = eventModal.querySelector('#event-done-btn');
    if (doneBtn) doneBtn.hidden = !task;
    pendingExternalTask = null;
    editingCalendarEvent = null;
    if (calendarEvent && !task) {
        editingTaskId = null;
        editingCalendarEvent = calendarEvent;
        eventModalTitle.textContent = tr('event.titleEdit');
        eventTitleInput.value = (calendarEvent.title || calendarEvent.rawTitle || '').replace(/\[(FIX|FLEX)\]\s*/gi, '').trim();
        const startStr = calendarEvent.start && calendarEvent.start.length >= 16 ? calendarEvent.start.slice(11, 16) : getDefaultTime();
        const endStr = calendarEvent.end && calendarEvent.end.length >= 16 ? calendarEvent.end.slice(11, 16) : null;
        const startM = parseTimeToMinutes(startStr);
        const endM = endStr ? parseTimeToMinutes(endStr) : null;
        const dur = (startM !== null && endM !== null && endM > startM) ? (endM - startM) : getDefaultDurationMinutes();
        eventTimeSelect.value = presetTime || startStr;
        setDuration(dur);
        if (eventTypeSelect) eventTypeSelect.value = 'event';
        if (eventRecurrenceSelect) eventRecurrenceSelect.value = 'none';
        eventImportanceInput.value = 5;
        eventUrgencyInput.value = 5;
        eventDeadlineInput.value = '';
        eventDependencySelect.value = '';
        eventLocationInput.value = calendarEvent.location || '';
        selectedLocationCoords = null;
        eventTravelModeContainer.style.display = 'none';
        eventTitleInput.disabled = false;
        eventTaskSelect.value = '';
        eventTaskSelect.disabled = true;
        const dateStr = localDateString(currentDate);
        eventFormStart = JSON.stringify({
            title: eventTitleInput.value,
            rawTitle: eventTitleInput.value,
            start: `${dateStr}T${eventTimeSelect.value}`,
            end: `${dateStr}T${minutesToTime(Math.min(1439, (parseTimeToMinutes(eventTimeSelect.value) ?? 540) + dur))}`,
            location: eventLocationInput.value.trim(),
            isFixed: Boolean(eventTimeSelect.value),
        });
    } else if (task) {
        editingTaskId = task.hash || task.id;
        eventModalTitle.textContent = presetTime ? tr('event.titleSchedule') : tr('event.titleEdit');
        eventTitleInput.value = (task.name || task.text || '').replace(/\[(FIX|FLEX)\]\s*/gi, '').trim();
        eventTimeSelect.value = presetTime || (task.plannerDate && task.plannerDate.length >= 16 ? task.plannerDate.slice(11, 16) : getDefaultTime());
        const estDuration = task.duration || task.durationMinutes || task.estimatedMinutes || window.TaskParser?.estimateTypicalDuration?.(task.name || task.text) || getDefaultDurationMinutes();
        setDuration(estDuration);
        if (eventTypeSelect) eventTypeSelect.value = task.isEvent ? 'event' : 'task';
        if (eventRecurrenceSelect) eventRecurrenceSelect.value = task.recurrence || 'none';
        eventImportanceInput.value = task.importance || 5;
        eventUrgencyInput.value = task.urgency || 5;
        const realDeadline = task.deadline && task.deadline.slice(0, 16) !== (task.plannerDate || '').slice(0, 16) ? task.deadline : '';
        eventDeadlineInput.value = realDeadline ? realDeadline.slice(0, 16) : '';
        eventDependencySelect.value = task.dependency || '';
        eventLocationInput.value = task.location || '';
        selectedLocationCoords = task.locationCoords || null;
        if (task.travelMode) {
            eventTravelModeContainer.style.display = 'block';
            eventTravelModeSelect.value = task.travelMode;
        } else {
            eventTravelModeContainer.style.display = 'none';
        }
        eventTitleInput.disabled = false;
        eventTaskSelect.value = '';
        eventTaskSelect.disabled = true;
    } else if (externalTask) {
        editingTaskId = null;
        pendingExternalTask = externalTask;
        eventModalTitle.textContent = tr('event.titleSchedule');
        eventTitleInput.value = externalTask.text || '';
        eventTimeSelect.value = presetTime || getDefaultTime();
        setDuration(externalTask.duration || getDefaultDurationMinutes());
        if (eventTypeSelect) eventTypeSelect.value = externalTask.isEvent ? 'event' : 'task';
        if (eventRecurrenceSelect) eventRecurrenceSelect.value = externalTask.recurrence || 'none';
        eventImportanceInput.value = externalTask.importance || externalTask.priority || 5;
        eventUrgencyInput.value = externalTask.urgency || externalTask.priority || 5;
        eventDeadlineInput.value = externalTask.deadline ? externalTask.deadline.slice(0, 16) : '';
        eventDependencySelect.value = externalTask.dependency || '';
        eventLocationInput.value = externalTask.location || '';
        selectedLocationCoords = externalTask.locationCoords || null;
        if (externalTask.travelMode) {
            eventTravelModeContainer.style.display = 'block';
            eventTravelModeSelect.value = externalTask.travelMode;
        } else {
            eventTravelModeContainer.style.display = 'none';
        }
        eventTitleInput.disabled = true;
        eventTaskSelect.value = '';
        eventTaskSelect.disabled = true;
    } else {
        editingTaskId = null;
        eventModalTitle.textContent = tr('event.titleAdd');
        eventTitleInput.value = '';
        eventTimeSelect.value = presetTime || getDefaultTime();
        setDuration(30);
        if (eventTypeSelect) eventTypeSelect.value = 'task';
        if (eventRecurrenceSelect) eventRecurrenceSelect.value = 'none';
        eventImportanceInput.value = 5;
        eventUrgencyInput.value = 5;
        eventDeadlineInput.value = '';
        eventDependencySelect.value = '';
        eventLocationInput.value = '';
        selectedLocationCoords = null;
        eventTravelModeContainer.style.display = 'none';
        eventTitleInput.disabled = false;
        eventTaskSelect.value = '';
        eventTaskSelect.disabled = false;
    }
    alarmPicker?.refresh();
    alarmPicker?.set((calendarEvent && !task ? calendarEvent : (task || externalTask))?.alarm);
    // Hide "pick a task" when there is nothing to pick.
    eventTaskSelect.closest('.event-more').querySelector('[for="event-task"]').hidden = eventTaskSelect.options.length <= 1;
    eventTaskSelect.hidden = eventTaskSelect.options.length <= 1;
    if (!eventTitleInput.disabled && !eventTitleInput.value) {
        setTimeout(() => eventTitleInput.focus(), 50);
    }
}

// What kind of item the form describes now: decides which default alarm "Usual" means.
function formAlarmKind() {
    if (editingCalendarEvent || eventTypeSelect?.value === 'event') return 'event';
    return eventTimeSelect?.value ? 'task' : 'flexible';
}

function closeModal() {
    eventModal.classList.remove('active');
    eventModal.style.display = 'none';
    document.body.classList.remove('modal-open');
    if (eventForm) eventForm.reset();
    showConflict(null);
    editingTaskId = null;
    editingCalendarEvent = null;
    pendingExternalTask = null;
    eventTitleInput.disabled = false;
    if (eventTaskSelect) eventTaskSelect.disabled = false;
}

function populateDependencyOptions() {
    if (!eventDependencySelect) return;
    const tasks = (window.TaskStore?.getAllTasks?.() || window.DataManager?.getTasks?.() || []).map(wrapTask);
    const current = eventDependencySelect.value;
    eventDependencySelect.innerHTML = '<option value="">—</option>';
    tasks.forEach(task => {
        const opt = document.createElement('option');
        opt.value = task.hash || task.id;
        opt.textContent = task.name || task.text;
        if (task.completed || opt.value === editingTaskId || opt.value === (pendingExternalTask?.id || '')) return;
        eventDependencySelect.appendChild(opt);
    });
    if (current) eventDependencySelect.value = current;
}

function getSpeechLang() {
    const lang = (window.I18n?.getLang?.() || document.documentElement.lang || 'en').toLowerCase();
    const map = { fr: 'fr-FR', de: 'de-DE', es: 'es-ES', en: 'en-US' };
    return map[lang] || `${lang}-${lang.toUpperCase()}`;
}

let plannerSpeechPollTimer = null;
let activePlannerRecognition = null;

async function startVoiceRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const isNative = Boolean(window.AttentionService?.isNative?.());
    if (!SpeechRecognition && !isNative) {
        window.DataManager?.showNotification?.(tr('planner.voiceError', { error: 'Speech recognition not supported in this browser' }), 'error');
        return;
    }

    const resetBtn = () => {
        if (plannerSpeechPollTimer) {
            clearInterval(plannerSpeechPollTimer);
            plannerSpeechPollTimer = null;
        }
        activePlannerRecognition = null;
        [recordBtn, eventVoiceBtn].forEach(btn => {
            if (!btn) return;
            btn.classList.remove('listening');
            const icon = btn.querySelector('i');
            if (icon) {
                icon.className = 'fas fa-microphone';
                icon.style.color = '';
            }
            const textSpan = btn.querySelector('.btn-text');
            if (textSpan) textSpan.textContent = tr('record-btn');
        });
    };

    if (recordBtn?.classList.contains('listening') || eventVoiceBtn?.classList.contains('listening')) {
        if (isNative) {
            const res = await window.AttentionService.invokeNative('native_stop_speech', {});
            resetBtn();
            if (res?.transcript) await handleVoiceCommand(res.transcript);
        } else if (activePlannerRecognition) {
            activePlannerRecognition.stop();
        }
        return;
    }

    [recordBtn, eventVoiceBtn].forEach(btn => {
        if (!btn) return;
        btn.classList.add('listening');
        const icon = btn.querySelector('i');
        if (icon) {
            icon.className = 'fas fa-microphone fa-beat';
            icon.style.color = '#ff3b30';
        }
        const textSpan = btn.querySelector('.btn-text');
        if (textSpan) textSpan.textContent = tr('planner.listening');
    });

    if (isNative) {
        await window.AttentionService.invokeNative('native_start_speech', { lang: getSpeechLang() });
        plannerSpeechPollTimer = setInterval(async () => {
            const res = await window.AttentionService.invokeNative('native_poll_speech', {});
            if (!res) return;
            if (res.transcript && recordBtn) {
                const textSpan = recordBtn.querySelector('.btn-text');
                if (textSpan) textSpan.textContent = res.transcript;
            }
            if (res.status === 'done') {
                resetBtn();
                if (res.transcript) await handleVoiceCommand(res.transcript);
            } else if (res.status === 'error') {
                resetBtn();
                const isDenied = res.error === 'mic-denied' || res.error === 'speech-denied' || res.error === 'not-allowed';
                const msg = isDenied
                    ? tr('planner.micDenied')
                    : tr('planner.voiceError', { error: res.error || 'unknown' });
                window.DataManager?.showNotification?.(msg, 'error');
            }
        }, 250);
        return;
    }

    const recognition = new SpeechRecognition();
    activePlannerRecognition = recognition;
    recognition.lang = getSpeechLang();
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = async (event) => {
        resetBtn();
        const transcript = event.results?.[0]?.[0]?.transcript;
        if (transcript) await handleVoiceCommand(transcript);
    };
    recognition.onerror = (e) => {
        resetBtn();
        const msg = e.error === 'not-allowed' || e.error === 'service-not-allowed'
            ? tr('planner.micDenied')
            : tr('planner.voiceError', { error: e.error || 'unknown' });
        window.DataManager?.showNotification?.(msg, 'error');
    };
    recognition.onend = resetBtn;
    recognition.start();
}

async function handleVoiceCommand(text) {
    // Works offline via the heuristic parser; upgrades to the configured AI provider automatically.
    if (!window.TaskParser) {
        console.warn('TaskParser not available');
        return;
    }
    const parsed = await window.TaskParser.parseSmart(text);
    const title = parsed?.name || text;
    const isModalOpen = eventModal?.classList.contains('active');
    const hasExplicitStart = Boolean(parsed?.plannerDate && parsed.plannerDate.length >= 16);

    // When spoken from the planner toolbar without a specific start time, add directly to the daily task stack
    // with a default deadline in the day (unless another deadline like "avant jeudi" was parsed).
    if (!isModalOpen && !hasExplicitStart) {
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const todayEnd = `${localDateString(currentDate)}T18:00`;
        const deadline = parsed?.deadline || todayEnd;
        const duration = parsed?.durationMinutes || parsed?.estimatedMinutes || window.TaskParser?.estimateTypicalDuration?.(title) || getDefaultDurationMinutes();
        const saved = addTaskToStore(createTask({
            name: title,
            text: title,
            user: window.UserContext?.getActiveUser?.() || 'main',
            plannerDate: null,
            deadline,
            durationMinutes: duration,
            duration,
            isFixed: false,
            isEvent: Boolean(parsed?.isEvent),
            recurrence: parsed?.recurrence || null,
            dependency: parsed?.dependency || null,
            location: parsed?.location || null,
            travelMode: parsed?.travelMode || null,
            alarm: parsed?.alarm || null,
            importance: parsed?.importance || 5,
            urgency: parsed?.urgency || undefined,
            needsBreakdown: Boolean(parsed?.needsBreakdown),
            originalTool: 'DayPlanner',
            source: 'voice-capture',
        }));
        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        if (saved) {
            window.DataManager?.showNotification?.(tr('capture.added', { name: title, details: `${duration} min` }), 'success');
        }
        return;
    }

    const presetTime = hasExplicitStart
        ? parsed.plannerDate.slice(11, 16)
        : (isModalOpen && eventTimeSelect?.value ? eventTimeSelect.value : getDefaultTime());
    const duration = parsed?.durationMinutes || parsed?.estimatedMinutes || (isModalOpen && Number(eventDurationInput?.value)) || window.TaskParser?.estimateTypicalDuration?.(title) || getDefaultDurationMinutes();

    // Open the event modal (if not already open) prefilled with transcription and parsed fields so the user can review and edit!
    if (!isModalOpen) {
        openModal(null, presetTime);
    } else if (eventTimeSelect) {
        eventTimeSelect.value = presetTime;
    }
    if (eventTitleInput) {
        eventTitleInput.value = title;
        eventTitleInput.focus();
    }
    setDuration(duration);
    if (eventTypeSelect) eventTypeSelect.value = parsed?.isEvent ? 'event' : 'task';
    alarmPicker?.refresh();
    if (parsed?.alarm) alarmPicker?.set(parsed.alarm);
    if (eventRecurrenceSelect) eventRecurrenceSelect.value = parsed?.recurrence || 'none';
    if (parsed?.importance && eventImportanceInput) eventImportanceInput.value = parsed.importance;
    if (parsed?.urgency && eventUrgencyInput) eventUrgencyInput.value = parsed.urgency;
    if (parsed?.deadline && eventDeadlineInput) eventDeadlineInput.value = parsed.deadline.slice(0, 16);
    if (parsed?.dependency && eventDependencySelect) eventDependencySelect.value = parsed.dependency;
    if (parsed?.location && eventLocationInput) eventLocationInput.value = parsed.location;
    if (parsed?.travelMode && eventTravelModeSelect) {
        eventTravelModeSelect.value = parsed.travelMode;
        if (eventTravelModeContainer) eventTravelModeContainer.style.display = 'block';
    }
    if (parsed?.isEvent || parsed?.recurrence || parsed?.dependency || parsed?.deadline || parsed?.location || parsed?.travelMode) {
        const moreDetails = eventModal?.querySelector('.event-more');
        if (moreDetails) moreDetails.open = true;
    }

    const minutes = parseTimeToMinutes(eventTimeSelect.value);
    if (minutes !== null) {
        const conflict = findConflict(minutes, duration, editingTaskId);
        if (conflict) showConflict(conflict.message, conflict.free);
        else showConflict(null);
    }
}

function getCalendarEventIgnoreIds(calEv) {
    if (!calEv) return [];
    return [
        calEv.calendarInstanceId,
        calEv.id,
        calEv.uid,
        calEv.calendarUid,
        calEv.start ? `cal-${calEv.start}` : null,
        calEv.instanceStart ? `cal-${calEv.instanceStart}` : null,
    ].filter(Boolean);
}

function getAutoPinnedTaskIds(excludeId) {
    const all = window.TaskStore?.getAllTasks?.() || [];
    return all
        .filter(t => t && t.autoPinned && !t.isFixed && (t.hash || t.id) !== excludeId)
        .map(t => t.hash || t.id)
        .filter(Boolean);
}

function unpinOverlappingAutoPinnedTasks(startMinutes, durationMinutes, excludeId) {
    const dateStr = localDateString(currentDate);
    const endMinutes = startMinutes + durationMinutes;
    const all = window.TaskStore?.getAllTasks?.() || [];
    all.forEach(t => {
        const id = t?.hash || t?.id;
        if (!t || !t.autoPinned || t.isFixed || id === excludeId) return;
        if (!t.plannerDate || !t.plannerDate.startsWith(dateStr)) return;
        const tStart = parseTimeToMinutes(t.plannerDate.slice(11, 16));
        if (tStart === null) return;
        const tEnd = tStart + (Number(t.durationMinutes || t.duration) || getDefaultDurationMinutes());
        if (startMinutes < tEnd && endMinutes > tStart) {
            updateTaskInStore(id, { plannerDate: null, autoPinned: false });
        }
    });
}

function getItemIgnoreIds(item) {
    if (!item) return [];
    const task = item.task || (!item.kind && item);
    const calEv = item.calendarEvent;
    const ownId = task?.hash || task?.id || null;
    return [
        task?.hash,
        task?.id,
        task?.routineId,
        item.calendarId,
        ...getCalendarEventIgnoreIds(calEv),
        ...getAutoPinnedTaskIds(ownId),
    ].filter(Boolean);
}

// When [start, start+duration) collides with a routine, a calendar event or
// another pinned task on the planner's day: { message, free }; else null.
function findConflict(newStartMinutes, newDurationMinutes, ignoreId) {
    const scheduler = window.UnifiedScheduler;
    if (!scheduler?.findConflicts) return null;
    const dateStr = localDateString(currentDate);
    const ignore = Array.isArray(ignoreId) ? ignoreId.filter(Boolean) : (ignoreId ? [ignoreId] : []);
    const clashes = scheduler.findConflicts({ dateStr, startMinutes: newStartMinutes, durationMinutes: newDurationMinutes, ignore });
    if (!clashes.length) return null;
    const names = clashes.map(c => `“${c.name}” (${minutesToTime(c.start)}–${minutesToTime(c.end)})`).join(', ');
    const free = scheduler.findNextFreeSlot({ dateStr, fromMinutes: newStartMinutes, durationMinutes: newDurationMinutes, ignore });
    const hint = Number.isFinite(free) ? ` ${tr('conflict.nextFree', { time: minutesToTime(free) })}` : '';
    return { message: `${tr('conflict.taken', { names })}${hint}`, free };
}

function describeConflict(newStartMinutes, newDurationMinutes, ignoreId) {
    return findConflict(newStartMinutes, newDurationMinutes, ignoreId)?.message || null;
}

function moveOrUpdateCalendarEvent(calEv, updates = {}) {
    if (!calEv) return null;
    const key = calEv.calendarInstanceId || calEv.id || calEv.uid || calEv.calendarUid;
    if (window.CalendarTool?.updateEvent) {
        const res = window.CalendarTool.updateEvent(key || calEv, updates);
        if (res) {
            if (res.gcalEventId && window.GoogleCalendarSync?.isConnected?.()) {
                window.GoogleCalendarSync.updateEvent(res).catch(err => console.warn('GCal event update skipped:', err.message));
            }
            return res;
        }
    }
    try {
        const list = JSON.parse(localStorage.getItem('adhd-calendar-events') || '[]');
        const idx = list.findIndex(ev =>
            (key && [ev.calendarInstanceId, ev.id, ev.uid, ev.calendarUid].includes(key))
            || (ev.title === calEv.title && (ev.start || '').slice(0, 16) === (calEv.start || '').slice(0, 16))
        );
        if (idx === -1) return null;
        const target = list[idx];
        if (!target.instanceStart && target.start) target.instanceStart = target.start;
        Object.assign(target, updates, { localOverride: true, updatedAt: new Date().toISOString() });
        localStorage.setItem('adhd-calendar-events', JSON.stringify(list));
        window.EventBus?.dispatchEvent(new Event('calendarEventsUpdated'));
        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        if (target.gcalEventId && window.GoogleCalendarSync?.isConnected?.()) {
            window.GoogleCalendarSync.updateEvent(target).catch(err => console.warn('GCal event update skipped:', err.message));
        }
        return target;
    } catch {
        return null;
    }
}

function deleteCalendarEvent(calEv) {
    if (!calEv) return;
    if (calEv.gcalEventId && window.GoogleCalendarSync?.isConnected?.()) {
        window.GoogleCalendarSync.deleteEvent(calEv).catch(err => console.warn('GCal event delete skipped:', err.message));
    }
    const key = calEv.calendarInstanceId || calEv.id || calEv.uid || calEv.calendarUid;
    if (window.CalendarTool?.deleteEvent) {
        window.CalendarTool.deleteEvent(key || calEv);
    } else {
        try {
            const list = JSON.parse(localStorage.getItem('adhd-calendar-events') || '[]');
            const next = list.filter(ev =>
                !(key && [ev.calendarInstanceId, ev.id, ev.uid, ev.calendarUid].includes(key))
                && !(ev.title === calEv.title && (ev.start || '').slice(0, 16) === (calEv.start || '').slice(0, 16))
            );
            localStorage.setItem('adhd-calendar-events', JSON.stringify(next));
            const delRaw = JSON.parse(localStorage.getItem('adhd-deleted-tasks') || '[]');
            const deletedAt = new Date().toISOString();
            getCalendarEventIgnoreIds(calEv).forEach(id => {
                delRaw.push({ id, deletedAt });
                delRaw.push({ id: `cal:${id}`, deletedAt });
            });
            localStorage.setItem('adhd-deleted-tasks', JSON.stringify(delRaw.slice(-1000)));
        } catch { /* ignore */ }
    }
    if (window.TaskStore?.getAllTasks && window.TaskStore?.deleteTasks) {
        const title = (calEv.title || calEv.rawTitle || '').trim();
        const startPrefix = (calEv.start || '').slice(0, 16);
        const matching = window.TaskStore.getAllTasks()
            .filter(t => (t.isCalendarEvent || t.source === 'calendar-import' || t.source === 'calendar')
                && (t.name === title || t.text === title)
                && (!startPrefix || (t.plannerDate || '').slice(0, 16) === startPrefix || (t.plannerDate || '').slice(0, 16) === (calEv.instanceStart || '').slice(0, 16)))
            .map(t => t.hash || t.id)
            .filter(Boolean);
        if (matching.length) window.TaskStore.deleteTasks(matching);
    }
    window.DataManager?.showNotification?.(tr('plan.deleted', { n: 1 }), 'info');
    window.EventBus?.dispatchEvent(new Event('calendarEventsUpdated'));
    window.EventBus?.dispatchEvent(new Event('dataChanged'));
    window.dispatchEvent(new Event('scheduleNeedsRefresh'));
}

function moveRoutineStartTime(routineId, newTimeStr) {
    if (!routineId || !newTimeStr) return false;
    try {
        const list = JSON.parse(localStorage.getItem('adhd-tool-routines') || '[]');
        const found = list.find(r => r && String(r.id) === String(routineId));
        if (!found) return false;
        found.startTime = newTimeStr;
        localStorage.setItem('adhd-tool-routines', JSON.stringify(list));
        window.dispatchEvent(new Event('routinesChanged'));
        window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        return true;
    } catch {
        return false;
    }
}

function selectEventDiv(eventDiv) {
    timeBlocksContainer?.querySelectorAll('.timeline-lane .event.is-selected').forEach(el => {
        if (el !== eventDiv) el.classList.remove('is-selected');
    });
    if (eventDiv) eventDiv.classList.add('is-selected');
}

function commitItemMove(item, newStartMinutes, durationMinutes) {
    const dateStr = localDateString(currentDate);
    const newStartTime = minutesToTime(newStartMinutes);
    const newEndTime = minutesToTime(newStartMinutes + durationMinutes);
    const ownId = item.task?.hash || item.task?.id || null;
    unpinOverlappingAutoPinnedTasks(newStartMinutes, durationMinutes, ownId);
    if (item.kind === 'routine' && item.task?.routineId) {
        moveRoutineStartTime(item.task.routineId, newStartTime);
        return;
    }
    if (item.task) {
        updateTaskInStore(ownId, {
            plannerDate: `${dateStr}T${newStartTime}`,
            durationMinutes,
            duration: durationMinutes,
            isFixed: true,
            autoPinned: false,
        });
        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        return;
    }
    if (item.calendarEvent) {
        moveOrUpdateCalendarEvent(item.calendarEvent, {
            start: `${dateStr}T${newStartTime}`,
            end: `${dateStr}T${newEndTime}`,
        });
    }
}

function commitItemDuration(item, newDurationMinutes) {
    const startMins = item.start;
    const conflict = findConflict(startMins, newDurationMinutes, getItemIgnoreIds(item));
    if (conflict) {
        window.DataManager?.showNotification?.(conflict.message, 'error');
        return false;
    }
    const ownId = item.task?.hash || item.task?.id || null;
    unpinOverlappingAutoPinnedTasks(startMins, newDurationMinutes, ownId);
    const dateStr = localDateString(currentDate);
    if (item.task) {
        const startStr = minutesToTime(startMins);
        updateTaskInStore(item.task.hash || item.task.id, {
            plannerDate: item.task.plannerDate || `${dateStr}T${startStr}`,
            duration: newDurationMinutes,
            durationMinutes: newDurationMinutes,
        });
        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        return true;
    }
    if (item.calendarEvent) {
        moveOrUpdateCalendarEvent(item.calendarEvent, {
            start: `${dateStr}T${minutesToTime(startMins)}`,
            end: `${dateStr}T${minutesToTime(startMins + newDurationMinutes)}`,
        });
        return true;
    }
    return false;
}

function startMove(e, item, eventDiv) {
    closeContextMenu();
    selectEventDiv(eventDiv);
    const startY = e.clientY;
    const origStart = item.start;
    const origEnd = item.end;
    const duration = Math.max(5, origEnd - origStart);
    const { startMinutes: dayStart } = getDayBounds();
    const minuteHeight = getMinuteHeight();
    const ignoreIds = getItemIgnoreIds(item);
    const timeSpan = eventDiv.querySelector('.event-time');
    let moved = false;
    let currentStart = origStart;

    const applyPosition = (mins) => {
        eventDiv.style.top = `calc(${mins - dayStart} * var(--minute-height))`;
        eventDiv.dataset.start = String(mins);
        eventDiv.dataset.end = String(mins + duration);
        item.start = mins;
        item.end = mins + duration;
        if (timeSpan) {
            timeSpan.textContent = `${clockLabel(mins)} – ${clockLabel(mins + duration)}`;
        }
        relabelTimeline();
    };

    function onMove(ev) {
        const dy = ev.clientY - startY;
        if (!moved && Math.abs(dy) < 4) return;
        if (!moved) {
            moved = true;
            eventDiv.classList.add('is-dragging');
        }
        ev.preventDefault();
        const deltaMins = Math.round(dy / minuteHeight / 5) * 5;
        currentStart = Math.max(dayStart, Math.min(1440 - duration, origStart + deltaMins));
        applyPosition(currentStart);
        const conflict = findConflict(currentStart, duration, ignoreIds);
        eventDiv.classList.toggle('is-conflict', Boolean(conflict));
    }

    function onUp() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        eventDiv.classList.remove('is-dragging', 'is-conflict');
        if (!moved) return;
        eventDiv.dataset.justDragged = '1';
        setTimeout(() => { delete eventDiv.dataset.justDragged; }, 80);
        if (currentStart === origStart) {
            applyPosition(origStart);
            return;
        }
        const conflict = findConflict(currentStart, duration, ignoreIds);
        if (conflict) {
            applyPosition(origStart);
            window.DataManager?.showNotification?.(conflict.message, 'error');
            return;
        }
        commitItemMove(item, currentStart, duration);
    }

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
}

function startResize(e, itemOrTask, eventDiv) {
    e.preventDefault();
    closeContextMenu();
    selectEventDiv(eventDiv);
    const item = (itemOrTask && (itemOrTask.task || itemOrTask.calendarEvent || itemOrTask.kind))
        ? itemOrTask
        : { kind: 'fixed', task: itemOrTask, start: parseTimeToMinutes(itemOrTask?.plannerDate?.slice(11, 16)) ?? 0, end: (parseTimeToMinutes(itemOrTask?.plannerDate?.slice(11, 16)) ?? 0) + (itemOrTask?.duration || getDefaultDurationMinutes()) };
    const startY = e.clientY;
    const startMins = item.start;
    const startDuration = Math.max(5, (item.end - item.start) || item.task?.duration || getDefaultDurationMinutes());
    const minuteHeight = getMinuteHeight();
    const ignoreIds = getItemIgnoreIds(item);
    const timeSpan = eventDiv.querySelector('.event-time');
    const minutesFor = ev => Math.max(5, startDuration + Math.round((ev.clientY - startY) / minuteHeight / 5) * 5);
    function onMove(ev) {
        const mins = minutesFor(ev);
        eventDiv.style.height = `calc(${mins} * var(--minute-height))`;
        eventDiv.dataset.end = String(startMins + mins);
        item.end = startMins + mins;
        if (timeSpan) {
            timeSpan.textContent = `${clockLabel(startMins)} – ${clockLabel(startMins + mins)}`;
        }
        relabelTimeline();
    }
    function onUp(ev) {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        const minutes = minutesFor(ev);
        const conflict = startMins !== null ? describeConflict(startMins, minutes, ignoreIds) : null;
        if (conflict) {
            window.DataManager?.showNotification?.(conflict, 'error');
            eventDiv.style.height = `calc(${startDuration} * var(--minute-height))`;
            eventDiv.dataset.end = String(startMins + startDuration);
            item.end = startMins + startDuration;
            if (timeSpan) {
                timeSpan.textContent = `${clockLabel(startMins)} – ${clockLabel(startMins + startDuration)}`;
            }
            relabelTimeline();
            return;
        }
        commitItemDuration(item, minutes);
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
}

function closeContextMenu() {
    if (activeContextMenu) {
        activeContextMenu.remove();
        activeContextMenu = null;
    }
}

function openContextMenu(e, item, eventDiv) {
    e.preventDefault();
    e.stopPropagation();
    closeContextMenu();
    selectEventDiv(eventDiv);

    const menu = document.createElement('div');
    menu.id = 'planner-context-menu';
    menu.className = 'planner-context-menu';
    menu.setAttribute('role', 'menu');

    const duration = Math.max(5, item.end - item.start);
    const header = document.createElement('div');
    header.className = 'planner-context-header';
    const titleEl = document.createElement('div');
    titleEl.className = 'planner-context-title';
    titleEl.textContent = item.title;
    const timeEl = document.createElement('div');
    timeEl.className = 'planner-context-subtitle';
    timeEl.textContent = `${clockLabel(item.start)} – ${clockLabel(item.end)} (${duration} min)`;
    header.append(titleEl, timeEl);
    menu.appendChild(header);

    // Quick time shift section (-30m, -15m, +15m, +30m) keeping the same duration
    if (!item.task?._continuation) {
        const shiftSection = document.createElement('div');
        shiftSection.className = 'planner-context-section';
        const shiftLabel = document.createElement('span');
        shiftLabel.className = 'planner-context-label';
        shiftLabel.textContent = tr('plan.context.shift');
        const shiftRow = document.createElement('div');
        shiftRow.className = 'planner-context-chips';
        const { startMinutes: dayStart } = getDayBounds();
        [-30, -15, 15, 30].forEach(delta => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'planner-context-chip';
            btn.dataset.shift = String(delta);
            btn.textContent = delta > 0 ? `+${delta}m` : `${delta}m`;
            btn.addEventListener('click', () => {
                const nextStart = Math.max(dayStart, Math.min(1440 - duration, item.start + delta));
                const conflict = findConflict(nextStart, duration, getItemIgnoreIds(item));
                if (conflict) {
                    window.DataManager?.showNotification?.(conflict.message, 'error');
                    return;
                }
                closeContextMenu();
                commitItemMove(item, nextStart, duration);
            });
            shiftRow.appendChild(btn);
        });
        shiftSection.append(shiftLabel, shiftRow);
        menu.appendChild(shiftSection);
    }

    // Quick duration selector chips (15, 30, 45, 60, 90 min) for tasks and calendar events
    if (item.kind !== 'routine' && !item.task?._continuation) {
        const durSection = document.createElement('div');
        durSection.className = 'planner-context-section';
        const durLabel = document.createElement('span');
        durLabel.className = 'planner-context-label';
        durLabel.textContent = tr('plan.context.duration');
        const durRow = document.createElement('div');
        durRow.className = 'planner-context-chips';
        [15, 30, 45, 60, 90].forEach(mins => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `planner-context-chip${mins === duration ? ' active' : ''}`;
            btn.dataset.duration = String(mins);
            btn.textContent = `${mins}m`;
            btn.addEventListener('click', () => {
                if (commitItemDuration(item, mins)) {
                    closeContextMenu();
                }
            });
            durRow.appendChild(btn);
        });
        durSection.append(durLabel, durRow);
        menu.appendChild(durSection);
    }

    // Schedule mode / parameters
    const actionsList = document.createElement('div');
    actionsList.className = 'planner-context-actions';

    const addAction = (icon, label, className, onClick, actionName) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `planner-context-item ${className || ''}`.trim();
        if (actionName) btn.dataset.action = actionName;
        btn.setAttribute('role', 'menuitem');
        btn.innerHTML = `<i class="fas ${icon}"></i> <span></span>`;
        btn.querySelector('span').textContent = label;
        btn.addEventListener('click', () => {
            closeContextMenu();
            onClick();
        });
        actionsList.appendChild(btn);
    };

    if (item.kind === 'routine') {
        addAction('fa-sliders-h', tr('plan.context.edit'), '', () => {
            window.switchTool?.('routine');
            if (item.task?.routineId) window.RoutinePlayer?.edit?.(item.task.routineId);
        }, 'edit');
    } else if (item.task) {
        const taskId = item.task.hash || item.task.id;
        addAction('fa-sliders-h', tr('plan.context.edit'), '', () => {
            openModal(item.task);
        }, 'edit');
        addAction('fa-check', tr('plan.done'), '', () => {
            if (!taskId) return;
            if (window.TaskStore?.markComplete) window.TaskStore.markComplete(taskId);
            window.DataManager?.showNotification?.(tr('now.toast.done', { name: item.title }), 'success');
            window.EventBus?.dispatchEvent(new Event('dataChanged'));
            window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        }, 'done');
        if (item.kind === 'flexible') {
            addAction('fa-thumbtack', tr('plan.context.fixed'), '', () => {
                const dateStr = localDateString(currentDate);
                updateTaskInStore(taskId, {
                    plannerDate: `${dateStr}T${minutesToTime(item.start)}`,
                    isFixed: true,
                    autoPinned: false,
                });
                window.EventBus?.dispatchEvent(new Event('dataChanged'));
                window.dispatchEvent(new Event('scheduleNeedsRefresh'));
            }, 'toggle-fixed');
        } else {
            addAction('fa-layer-group', tr('plan.context.unschedule'), '', () => {
                const dateStr = localDateString(currentDate);
                updateTaskInStore(taskId, {
                    plannerDate: null,
                    deadline: item.task.deadline || `${dateStr}T18:00`,
                    isFixed: false,
                    autoPinned: false,
                });
                window.EventBus?.dispatchEvent(new Event('dataChanged'));
                window.dispatchEvent(new Event('scheduleNeedsRefresh'));
            }, 'unschedule');
        }
        addAction('fa-sitemap', tr('plan.split'), '', () => {
            window.EventBus?.dispatchEvent(new CustomEvent('ef-receiveTaskFor-TaskBreakdown', {
                detail: { text: item.title, id: taskId, duration },
            }));
            window.switchTool?.('breakdown');
        }, 'split');
        addAction('fa-trash-alt', tr('plan.context.delete'), 'is-danger', () => {
            if (!taskId) return;
            if (window.TaskStore?.deleteTasks) window.TaskStore.deleteTasks([taskId]);
            else window.DataManager?.deleteTask?.(taskId);
            window.DataManager?.showNotification?.(tr('plan.deleted', { n: 1 }), 'info');
            window.EventBus?.dispatchEvent(new Event('dataChanged'));
            window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        }, 'delete');
    } else if (item.calendarEvent) {
        const calEv = item.calendarEvent;
        addAction('fa-sliders-h', tr('plan.context.edit'), '', () => {
            openModal(null, null, null, calEv);
        }, 'edit');
        const isPassive = Boolean(calEv.notATask || calEv.isFixed === false);
        addAction(
            isPassive ? 'fa-lock' : 'fa-unlock',
            isPassive ? tr('plan.context.blocking') : tr('plan.context.passive'),
            '',
            () => {
                moveOrUpdateCalendarEvent(calEv, {
                    notATask: !isPassive,
                    isFixed: isPassive,
                });
            },
            'toggle-passive'
        );
        addAction('fa-trash-alt', tr('plan.context.delete'), 'is-danger', () => {
            deleteCalendarEvent(calEv);
        }, 'delete');
    }

    menu.appendChild(actionsList);
    document.body.appendChild(menu);
    activeContextMenu = menu;

    const rect = menu.getBoundingClientRect();
    const x = Math.max(8, Math.min(window.innerWidth - rect.width - 8, e.clientX));
    const y = Math.max(8, Math.min(window.innerHeight - rect.height - 8, e.clientY));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
}

function renderPlanner() {
    closeContextMenu();
    renderDayPlanner({
        currentDate,
        dateDisplay,
        timeBlocksContainer,
        openModal,
        startResize,
        startMove,
        openContextMenu,
        deleteCalendarEvent,
    });
}

// Zoom = pixels per minute (--minute-height). Pinch on phones, trackpad pinch
// or Ctrl+scroll on desktop. Remembered between visits.
const ZOOM_KEY = 'adhd-planner-zoom';
const ZOOM_MIN = 0.5;   // 30 px per hour: most of a day on one phone screen
const ZOOM_MAX = 5;     // 300 px per hour
let relabelFrame = null;

function readZoom() {
    const saved = parseFloat(localStorage.getItem(ZOOM_KEY));
    return Number.isFinite(saved) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, saved)) : 2;
}

function applyZoom(minuteHeight = readZoom()) {
    document.documentElement.style.setProperty('--minute-height', `${minuteHeight}px`);
}

// Change the zoom and keep `anchorMinute` under the same screen point (offsetPx from the list top).
function setZoom(minuteHeight, anchorMinute, offsetPx) {
    const mh = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, minuteHeight));
    applyZoom(mh);
    const { startMinutes } = getDayBounds();
    timeBlocksContainer.scrollTop = timelineOffset() + (anchorMinute - startMinutes) * mh - offsetPx;
    try { localStorage.setItem(ZOOM_KEY, String(Math.round(mh * 100) / 100)); } catch { /* storage full */ }
    if (!relabelFrame) {
        relabelFrame = requestAnimationFrame(() => { relabelFrame = null; relabelTimeline(); });
    }
}

// Minute of the day at a screen Y (the timeline element knows its own position).
function minuteAtClientY(clientY) {
    const timeline = timeBlocksContainer.querySelector('.timeline');
    const top = timeline ? timeline.getBoundingClientRect().top : timeBlocksContainer.getBoundingClientRect().top;
    return getDayBounds().startMinutes + (clientY - top) / getMinuteHeight();
}

// Top margin of the timeline inside the scrolling list.
function timelineOffset() {
    return timeBlocksContainer.querySelector('.timeline')?.offsetTop || 0;
}

function setupZoomGestures() {
    let pinch = null;
    const distance = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const middleY = t => (t[0].clientY + t[1].clientY) / 2;
    timeBlocksContainer.addEventListener('touchstart', e => {
        if (e.touches.length !== 2) return;
        const y = middleY(e.touches);
        pinch = { d0: distance(e.touches), mh0: getMinuteHeight(), minute: minuteAtClientY(y) };
    }, { passive: true });
    timeBlocksContainer.addEventListener('touchmove', e => {
        if (!pinch || e.touches.length !== 2) return;
        e.preventDefault(); // our zoom, not the page zoom
        const y = middleY(e.touches);
        const rect = timeBlocksContainer.getBoundingClientRect();
        setZoom(pinch.mh0 * distance(e.touches) / pinch.d0, pinch.minute, y - rect.top);
    }, { passive: false });
    const endPinch = e => { if (e.touches.length < 2) pinch = null; };
    timeBlocksContainer.addEventListener('touchend', endPinch);
    timeBlocksContainer.addEventListener('touchcancel', endPinch);

    // Trackpad pinch arrives as wheel events with ctrlKey.
    timeBlocksContainer.addEventListener('wheel', e => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const rect = timeBlocksContainer.getBoundingClientRect();
        // Small steps for trackpads, capped for mouse wheels (one notch ≈ 18 %).
        const delta = Math.max(-50, Math.min(50, e.deltaY));
        setZoom(getMinuteHeight() * Math.exp(-delta * 0.004), minuteAtClientY(e.clientY), e.clientY - rect.top);
    }, { passive: false });
}

function scrollToCurrent() {
    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const { startMinutes, endMinutes } = getDayBounds();
    const containerHeight = timeBlocksContainer.clientHeight;
    // Hidden planner (other tool open): try again when it is shown.
    if (!containerHeight) return;
    // Put "now" about a quarter down the view, whatever the zoom.
    const boundedMinutes = Math.min(Math.max(currentMinutes, startMinutes), endMinutes);
    const target = timelineOffset() + (boundedMinutes - startMinutes) * getMinuteHeight() - containerHeight * 0.25;
    timeBlocksContainer.scrollTo({
        top: Math.max(0, Math.min(timeBlocksContainer.scrollHeight - containerHeight, target)),
        behavior: 'instant',
    });
}

function realisticOfflinePlanDay() {
    const dateStr = localDateString(currentDate);
    const { startMinutes: dayStart, endMinutes: dayEnd } = getDayBounds();
    const cfg = window.ConfigManager?.getConfig?.() || {};
    const pauseMins = Number.isFinite(cfg.bufferDurationMinutes) ? cfg.bufferDurationMinutes : 5;
    const rawTasks = window.TaskStore?.getPendingTasks?.() || window.DataManager?.getTasks?.() || [];
    const pending = rawTasks
        .filter(t => !t.completed && !t.isCompleted && !t.isArchived && (!t.plannerDate || t.autoPinned))
        .slice()
        .sort((a, b) => {
            const da = a.deadline ? Date.parse(a.deadline) : Infinity;
            const db = b.deadline ? Date.parse(b.deadline) : Infinity;
            const ta = Number.isFinite(da) ? da : Infinity;
            const tb = Number.isFinite(db) ? db : Infinity;
            if (ta !== tb) return ta - tb;
            return ((b.importance || 5) * (b.urgency || 5)) - ((a.importance || 5) * (a.urgency || 5));
        });
    if (!pending.length) {
        return { ok: false, message: tr('plan.aiNoTasks') };
    }
    const now = new Date();
    const isToday = dateStr === localDateString(now);
    let cursor = isToday
        ? Math.max(dayStart, Math.ceil((now.getHours() * 60 + now.getMinutes() + 5) / 5) * 5)
        : dayStart;
    let placed = 0;
    let dropped = 0;
    for (const task of pending) {
        const name = task.name || task.text || 'Task';
        const duration = Math.max(5, Number(task.durationMinutes || task.duration)
            || window.TaskParser?.estimateTypicalDuration?.(name)
            || getDefaultDurationMinutes());
        const id = task.hash || task.id;
        let startMins = cursor;
        if (window.UnifiedScheduler?.findNextFreeSlot) {
            const free = window.UnifiedScheduler.findNextFreeSlot({
                dateStr,
                fromMinutes: cursor,
                durationMinutes: duration,
                ignore: id ? [id] : [],
            });
            startMins = Number.isFinite(free) ? free : null;
        }
        if (startMins === null || startMins + duration > dayEnd) {
            dropped += 1;
            continue;
        }
        const plannerDate = `${dateStr}T${minutesToTime(startMins)}`;
        updateTaskInStore(id, {
            plannerDate,
            durationMinutes: duration,
            duration,
            isFixed: true,
            autoPinned: false,
        });
        cursor = Math.ceil((startMins + duration + pauseMins) / 5) * 5;
        placed += 1;
    }
    window.EventBus?.dispatchEvent(new Event('dataChanged'));
    window.dispatchEvent(new Event('scheduleNeedsRefresh'));
    if (!placed) {
        return { ok: false, message: tr('plan.aiNoSlots') };
    }
    return {
        ok: true,
        placed,
        moved: 0,
        dropped,
        message: tr('plan.aiPlanned', { count: placed }),
    };
}

async function autoPlanDay() {
    try {
        aiPlanBtn.disabled = true;
        let result = await planDayWithAI(currentDate, {
            tr,
            dayBounds: getDayBounds(),
            defaultDurationMinutes: getDefaultDurationMinutes(),
        });
        if (!result.ok && result.reason === 'noProvider') {
            result = realisticOfflinePlanDay();
        }
        if (!result.ok) {
            window.DataManager?.showNotification?.(result.message, 'error');
            return;
        }
        const parts = [result.message];
        if (result.moved) parts.push(tr('plan.aiMoved', { n: result.moved }));
        if (result.dropped) parts.push(tr('plan.aiDroppedCount', { n: result.dropped }));
        window.DataManager?.showNotification?.(parts.join(' '), result.dropped ? 'warning' : 'success');
        renderPlanner();
    } finally {
        aiPlanBtn.disabled = false;
    }
}

function parseTimeToMinutes(timeStr) {
    if (!timeStr || typeof timeStr !== 'string') return null;
    const [h, m] = timeStr.split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
}

function minutesToTime(minutes) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function handleReceivedTaskForDayPlanner(event) {
    const task = event.detail;
    if (!task || !task.text) {
        console.warn('Day Planner received invalid task:', task);
        return;
    }
    const timeStr = getDefaultTime();
    openModal(null, timeStr, task);
}

function initDayPlanner() {
    const container = document.querySelector('.day-planner-container');
    if (!container) return;

    dateDisplay = document.getElementById('current-date');
    timeBlocksContainer = document.getElementById('time-blocks');
    addEventBtn = document.getElementById('add-event-btn');
    clearBtn = document.getElementById('clear-events-btn');
    aiPlanBtn = document.getElementById('ai-plan-day-btn');
    recordBtn = document.getElementById('record-event-btn');
    generateScheduleBtn = document.getElementById('generate-schedule-btn');
    eventModal = document.getElementById('event-modal');
    closeButton = eventModal.querySelector('.close-button');
    eventForm = document.getElementById('event-form');
    eventTitleInput = document.getElementById('event-title');
    eventTimeSelect = document.getElementById('event-time');
    eventTaskSelect = document.getElementById('event-task');
    eventDurationInput = document.getElementById('event-duration');
    eventImportanceInput = document.getElementById('event-importance');
    eventUrgencyInput = document.getElementById('event-urgency');
    eventDeadlineInput = document.getElementById('event-deadline');
    eventDependencySelect = document.getElementById('event-dependency');
    eventLocationInput = document.getElementById('event-location');
    eventLocationSuggestions = document.getElementById('event-location-suggestions');
    eventTravelModeContainer = document.getElementById('event-travel-mode-container');
    eventTravelModeSelect = document.getElementById('event-travel-mode');
    eventTypeSelect = document.getElementById('event-type');
    eventRecurrenceSelect = document.getElementById('event-recurrence');
    eventVoiceBtn = document.getElementById('event-voice-btn');
    eventModalTitle = document.getElementById('event-modal-title');

    if (!eventModal || !eventForm) {
        console.warn('Day Planner modal elements missing; skipping initialization');
        return;
    }

    if (eventLocationInput) {
        eventLocationInput.addEventListener('input', () => {
            const query = eventLocationInput.value.trim();
            if (query.length < 3) {
                eventLocationSuggestions.style.display = 'none';
                selectedLocationCoords = null;
                return;
            }
            clearTimeout(locationDebounce);
            locationDebounce = setTimeout(async () => {
                const results = await geocode(query);
                if (results && results.length > 0 && eventLocationInput.value.trim() === query) {
                    eventLocationSuggestions.innerHTML = '';
                    results.forEach(res => {
                        const li = document.createElement('li');
                        li.textContent = res.displayName;
                        li.style.padding = '8px';
                        li.style.cursor = 'pointer';
                        li.addEventListener('click', () => {
                            eventLocationInput.value = res.displayName;
                            selectedLocationCoords = res;
                            eventLocationSuggestions.style.display = 'none';
                        });
                        eventLocationSuggestions.appendChild(li);
                    });
                    eventLocationSuggestions.style.display = 'block';
                } else {
                    eventLocationSuggestions.style.display = 'none';
                }
            }, 500);
        });

        // Hide suggestions on click outside
        document.addEventListener('click', (e) => {
            if (e.target !== eventLocationInput && e.target !== eventLocationSuggestions) {
                eventLocationSuggestions.style.display = 'none';
            }
        });
    }

    if (eventTravelModeSelect) {
        eventTravelModeSelect.addEventListener('change', async () => {
            if (editingTaskId) {
                const task = getTaskFromStore(editingTaskId);
                if (task && task.locationCoords && task.startLocationCoords) {
                    const route = await getRoute(task.startLocationCoords, task.locationCoords, eventTravelModeSelect.value);
                    if (route) {
                        updateTaskInStore(editingTaskId, { travelMode: route.mode, durationMinutes: route.minutes, duration: route.minutes });
                        window.EventBus?.dispatchEvent(new Event('dataChanged'));
                        window.dispatchEvent(new Event('scheduleNeedsRefresh'));
                    }
                }
            }
        });
    }

    addEventBtn.addEventListener('click', () => openModal(null, getDefaultTime()));
    if (recordBtn) {
        recordBtn.addEventListener('click', startVoiceRecognition);
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition || window.AttentionService?.isNative?.();
        if (!SR) recordBtn.disabled = true;
    }
    if (eventVoiceBtn) {
        eventVoiceBtn.addEventListener('click', startVoiceRecognition);
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition || window.AttentionService?.isNative?.();
        if (!SR) eventVoiceBtn.disabled = true;
    }
    closeButton.addEventListener('click', closeModal);
    eventModal.querySelector('.event-cancel')?.addEventListener('click', closeModal);
    window.addEventListener('click', e => {
        if (e.target === eventModal) closeModal();
        if (activeContextMenu && !activeContextMenu.contains(e.target)) closeContextMenu();
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            if (activeContextMenu) closeContextMenu();
            if (eventModal.classList.contains('active')) closeModal();
        }
    });
    timeBlocksContainer.addEventListener('scroll', () => {
        if (activeContextMenu) closeContextMenu();
    }, { passive: true });
    eventModal.querySelectorAll('.event-chip[data-minutes]').forEach(chip => {
        chip.addEventListener('click', () => { setDuration(Number(chip.dataset.minutes)); showConflict(null); });
    });
    eventDurationInput.addEventListener('input', () => setDuration(eventDurationInput.value));
    eventTimeSelect.addEventListener('input', () => showConflict(null));
    const startNowBtn = eventModal.querySelector('#event-start-now-btn');
    if (startNowBtn) {
        startNowBtn.addEventListener('click', () => {
            const now = new Date();
            const hh = String(now.getHours()).padStart(2, '0');
            const mm = String(now.getMinutes()).padStart(2, '0');
            eventTimeSelect.value = `${hh}:${mm}`;
            const dur = parseInt(eventDurationInput.value, 10) || getDefaultDurationMinutes();
            const startMins = now.getHours() * 60 + now.getMinutes();
            const ignoreIds = editingCalendarEvent ? getCalendarEventIgnoreIds(editingCalendarEvent) : editingTaskId;
            const conflict = findConflict(startMins, dur, ignoreIds);
            if (conflict) {
                showConflict(conflict.message, conflict.free);
            } else {
                showConflict(null);
            }
        });
    }
    eventModal.querySelector('#event-remove-btn')?.addEventListener('click', () => {
        if (editingCalendarEvent) {
            deleteCalendarEvent(editingCalendarEvent);
            closeModal();
            return;
        }
        if (!editingTaskId) return;
        if (window.TaskStore?.deleteTasks) window.TaskStore.deleteTasks([editingTaskId]);
        else window.DataManager?.deleteTask?.(editingTaskId);
        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        closeModal();
    });
    eventModal.querySelector('#event-done-btn')?.addEventListener('click', () => {
        if (!editingTaskId) return;
        const t = getTaskFromStore(editingTaskId);
        const name = (t?.name || t?.text || '').replace(/\[(FIX|FLEX)\]\s*/gi, '').trim();
        if (window.TaskStore?.markComplete) window.TaskStore.markComplete(editingTaskId);
        else updateTaskInStore(editingTaskId, { completed: true });
        if (name) window.DataManager?.showNotification?.(tr('now.toast.done', { name }), 'success');
        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        window.dispatchEvent(new Event('scheduleNeedsRefresh'));
        closeModal();
    });

    // Tap on free space in the timeline: new event at that time (5-minute steps).
    timeBlocksContainer.addEventListener('click', e => {
        if (e.target.closest('.event') || !e.target.closest('.timeline')) return;
        const { startMinutes, endMinutes } = getDayBounds();
        let minutes = Math.round(minuteAtClientY(e.clientY) / 5) * 5;
        minutes = Math.min(Math.max(startMinutes, minutes), Math.max(startMinutes, endMinutes - 5));
        openModal(null, minutesToTime(minutes));
    });

    // Drag & drop a task from the stack onto a specific time on the timeline
    timeBlocksContainer.addEventListener('dragover', e => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        timeBlocksContainer.classList.add('drag-over');
    });
    timeBlocksContainer.addEventListener('dragleave', e => {
        if (!timeBlocksContainer.contains(e.relatedTarget)) {
            timeBlocksContainer.classList.remove('drag-over');
        }
    });
    timeBlocksContainer.addEventListener('drop', e => {
        e.preventDefault();
        timeBlocksContainer.classList.remove('drag-over');
        const taskId = e.dataTransfer?.getData('text/plain') || window.__draggingStackTask?.id;
        const droppedTask = (taskId && getTaskFromStore(taskId)) || window.__draggingStackTask?.task;
        if (!droppedTask) return;
        const { startMinutes, endMinutes } = getDayBounds();
        let minutes = Math.round(minuteAtClientY(e.clientY) / 5) * 5;
        minutes = Math.min(Math.max(startMinutes, minutes), Math.max(startMinutes, endMinutes - 5));
        const presetTime = minutesToTime(minutes);
        openModal(droppedTask, presetTime);
        const dur = parseInt(eventDurationInput.value, 10) || getDefaultDurationMinutes();
        const conflict = findConflict(minutes, dur, droppedTask.hash || droppedTask.id);
        if (conflict) showConflict(conflict.message, conflict.free);
    });
    setupZoomGestures();

    const alarmHost = eventModal.querySelector('#event-alarm');
    if (alarmHost && window.AlarmPicker) {
        alarmPicker = window.AlarmPicker.mount(alarmHost, { label: 'alarm.label', getKind: formAlarmKind });
        [eventTypeSelect, eventTimeSelect].forEach(el => el?.addEventListener('change', () => alarmPicker.refresh()));
    }

    eventTaskSelect.addEventListener('change', () => {
        const id = eventTaskSelect.value;
        if (id) {
            const task = getTaskFromStore(id);
            eventTitleInput.value = task?.name || task?.text || '';
            eventTitleInput.disabled = true;
            setDuration(task?.durationMinutes || task?.duration || getDefaultDurationMinutes());
            alarmPicker?.set(task?.alarm);
        } else {
            eventTitleInput.disabled = false;
            eventTitleInput.value = '';
        }
    });

    eventForm.addEventListener('submit', e => {
        e.preventDefault();
        const time = eventTimeSelect.value;
        if (!eventTitleInput.value.trim() && !eventTaskSelect.value) {
            eventTitleInput.focus();
            eventTitleInput.classList.add('invalid');
            setTimeout(() => eventTitleInput.classList.remove('invalid'), 1200);
            return;
        }
        if (time && !/^\d{2}:\d{2}$/.test(time)) {
            eventTimeSelect.focus();
            return;
        }
        const hasTime = Boolean(time && /^\d{2}:\d{2}$/.test(time));
        const duration = parseInt(eventDurationInput.value, 10) || getDefaultDurationMinutes();
        const plannerDateTime = hasTime ? `${localDateString(currentDate)}T${time}` : null;
        const importance = parseInt(eventImportanceInput.value, 10) || 5;
        const urgency = parseInt(eventUrgencyInput.value, 10) || 5;
        const deadlineVal = eventDeadlineInput.value ? new Date(eventDeadlineInput.value) : null;
        const deadline = deadlineVal
            ? new Date(deadlineVal.getTime() - (deadlineVal.getTimezoneOffset() * 60000)).toISOString().slice(0, 16)
            : (!hasTime ? `${localDateString(currentDate)}T18:00` : null);
        const dependency = eventDependencySelect?.value || null;
        const locationStr = eventLocationInput ? eventLocationInput.value.trim() : '';
        const isEvent = eventTypeSelect ? eventTypeSelect.value === 'event' : false;
        const recurrence = (eventRecurrenceSelect && eventRecurrenceSelect.value !== 'none') ? eventRecurrenceSelect.value : null;

        const startMins = hasTime ? parseTimeToMinutes(time) : null;
        const taskIdToIgnore = editingCalendarEvent
            ? getCalendarEventIgnoreIds(editingCalendarEvent)
            : (editingTaskId || (pendingExternalTask ? pendingExternalTask.id : (eventTaskSelect.value || null)));
        const conflict = startMins !== null ? findConflict(startMins, duration, taskIdToIgnore) : null;
        if (conflict) {
            showConflict(conflict.message, conflict.free);
            return;
        }

        const alarm = alarmPicker ? alarmPicker.get() : undefined;
        if (editingCalendarEvent) {
            const title = eventTitleInput.value.trim();
            const dateStr = localDateString(currentDate);
            const startTimeStr = hasTime ? time : (editingCalendarEvent.start?.slice(11, 16) || '09:00');
            const sMins = parseTimeToMinutes(startTimeStr) ?? 540;
            const endTimeStr = minutesToTime(Math.min(1439, sMins + duration));
            const updates = {
                title,
                rawTitle: title,
                start: `${dateStr}T${startTimeStr}`,
                end: `${dateStr}T${endTimeStr}`,
                location: locationStr,
                isFixed: hasTime,
            };
            const was = editingCalendarEvent;
            const onlyAlarm = eventFormStart === JSON.stringify(updates);
            // Changing only the alarm is not an edit of the event: Google keeps control of it.
            const res = onlyAlarm ? null : moveOrUpdateCalendarEvent(was, updates);
            if (alarm !== undefined && JSON.stringify(alarm) !== JSON.stringify(was.alarm || null)) {
                const target = res || was;
                window.CalendarTool?.updateEvent?.(target.calendarInstanceId || target.id || target.uid, { alarm });
            }
            closeModal();
            return;
        }

        let savedTask = null;
        if (editingTaskId) {
            const title = eventTitleInput.value.trim();
            savedTask = updateTaskInStore(editingTaskId, { name: title, text: title, plannerDate: plannerDateTime, deadline, durationMinutes: duration, duration, isFixed: hasTime, autoPinned: false, importance, urgency, dependency, isEvent, recurrence, location: locationStr, locationCoords: selectedLocationCoords, alarm });
        } else if (pendingExternalTask) {
            const title = eventTitleInput.value.trim() || pendingExternalTask.text;
            savedTask = addTaskToStore(createTask({
                name: title,
                text: title,
                originalTool: pendingExternalTask.originalTool || 'TaskManager',
                priority: pendingExternalTask.priority || 'medium',
                importance: pendingExternalTask.importance ?? importance,
                urgency: pendingExternalTask.urgency ?? urgency,
                category: pendingExternalTask.category || 'other',
                plannerDate: plannerDateTime,
                deadline,
                durationMinutes: duration,
                duration,
                dependency,
                isEvent,
                recurrence,
                location: locationStr,
                locationCoords: selectedLocationCoords,
                alarm,
                isFixed: hasTime,
            }));
        } else {
            const selectedTaskId = eventTaskSelect.value;
            if (selectedTaskId) {
                savedTask = updateTaskInStore(selectedTaskId, { plannerDate: plannerDateTime, deadline, durationMinutes: duration, duration, isFixed: hasTime, importance, urgency, dependency, isEvent, recurrence, location: locationStr, locationCoords: selectedLocationCoords, alarm });
            } else {
                const title = eventTitleInput.value.trim();
                if (!title) return;
                savedTask = addTaskToStore(createTask({
                    name: title,
                    text: title,
                    originalTool: 'DayPlanner',
                    plannerDate: plannerDateTime,
                    deadline,
                    durationMinutes: duration,
                    duration,
                    isFixed: hasTime,
                    dependency,
                    isEvent,
                    recurrence,
                    importance,
                    urgency,
                    location: locationStr,
                    locationCoords: selectedLocationCoords,
                    alarm,
                }));
            }
        }

        // Auto-compute travel time if necessary
        if (savedTask && savedTask.locationCoords) {
            const scheduler = window.UnifiedScheduler;
            if (scheduler) {
                const blocks = scheduler.getBusyBlocks(localDateString(currentDate));
                const precedingBlocks = blocks.filter(b => b.end <= startMins && b.id !== savedTask.id);
                if (precedingBlocks.length > 0) {
                    const prevBlock = precedingBlocks[precedingBlocks.length - 1];
                    let prevCoords = null;
                    if (prevBlock.kind === 'task' || prevBlock.kind === 'event') {
                        const t = getTaskFromStore(prevBlock.id);
                        if (t && t.locationCoords) prevCoords = t.locationCoords;
                    }
                    if (prevCoords && (prevCoords.lat !== savedTask.locationCoords.lat || prevCoords.lon !== savedTask.locationCoords.lon)) {
                        getRoute(prevCoords, savedTask.locationCoords).then(route => {
                            if (!route) return;
                            const travelStartMins = startMins - route.minutes;
                            const dateStr = localDateString(currentDate);
                            const place = String(savedTask.location || '').split(',')[0].trim();
                            // The travel block obeys the same rule as everything else: never double-book.
                            const clashes = travelStartMins < 0 ? [{}] : scheduler.findConflicts({
                                dateStr, startMinutes: travelStartMins, durationMinutes: route.minutes, ignore: [savedTask.hash],
                            });
                            if (clashes.length) {
                                window.DataManager?.showNotification?.(tr('event.travelNoRoom', { min: route.minutes, place }), 'error');
                                return;
                            }
                            addTaskToStore(createTask({
                                name: tr('event.travelTo', { place }),
                                text: tr('event.travelTo', { place }),
                                plannerDate: `${dateStr}T${minutesToTime(travelStartMins)}`,
                                durationMinutes: route.minutes,
                                duration: route.minutes,
                                deadline: null,
                                isFixed: true,
                                originalTool: 'DayPlanner',
                                travelMode: route.mode,
                                startLocationCoords: prevCoords,
                                locationCoords: savedTask.locationCoords,
                            }));
                            window.EventBus?.dispatchEvent(new Event('dataChanged'));
                            window.dispatchEvent(new Event('scheduleNeedsRefresh'));
                        });
                    }
                }
            }
        }

        window.EventBus?.dispatchEvent(new Event('dataChanged'));
        closeModal();
    });

    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            if (!confirm('Clear all events for this day? This will unschedule them from the planner.')) return;
            const plannerDateStr = localDateString(currentDate);
            const todaysTasks = (window.TaskStore?.getAllTasks ? window.TaskStore.getAllTasks() : window.DataManager.getTasks())
                .map(wrapTask)
                .filter(task => task.plannerDate && task.plannerDate.startsWith(plannerDateStr));
            todaysTasks.forEach(task => {
                updateTaskInStore(task.hash || task.id, { plannerDate: null, deadline: task.deadline && !task.deadline.startsWith(plannerDateStr) ? task.deadline : null, isFixed: false });
            });
        });
    }

    if (generateScheduleBtn) {
        generateScheduleBtn.addEventListener('click', () => {
            const scheduler = window.UnifiedScheduler || window.TaskScheduler;
            if (!scheduler?.getTodaySchedule) {
                alert('Scheduler not available yet.');
                return;
            }
            const schedule = scheduler.getTodaySchedule(new Date());
            const todayStr = localDateString(currentDate);
            const cfg = window.ConfigManager?.getConfig?.() || {};
            const fixedTag = cfg.fixedTag || '[FIX]';
            const flexTag = cfg.flexibleTag || '[FLEX]';
            schedule.forEach(slot => {
                // Routine blocks and calendar events already own their time.
                if (slot.task.source === 'routine' || slot.task.source === 'calendar') return;
                const startMinutes = slot.scheduledStart ?? slot.startMinutes;
                const hours = String(Math.floor(startMinutes / 60)).padStart(2, '0');
                const minutes = String(startMinutes % 60).padStart(2, '0');
                const plannerDate = `${todayStr}T${hours}:${minutes}`;
                const duration = Math.max(5, (slot.scheduledEnd ?? slot.endMinutes) - (slot.scheduledStart ?? slot.startMinutes));
                const deadline = slot.task.deadline || null;
                const name = slot.task.name || slot.task.text || 'Task';
                const isFlexTagged = name.includes(flexTag);
                const isFixed = isFlexTagged ? false : (slot.task.isFixed || name.includes(fixedTag));
                if (slot.task.hash) {
                    updateTaskInStore(slot.task.hash, { plannerDate, deadline, durationMinutes: duration, duration, isFixed, autoPinned: false });
                } else {
                    addTaskToStore({
                        name,
                        text: name,
                        plannerDate,
                        deadline,
                        duration,
                        durationMinutes: duration,
                        isFixed,
                        importance: slot.task.importance ?? 5,
                        urgency: slot.task.urgency ?? 5,
                        originalTool: slot.task.source || 'scheduler',
                    });
                }
            });
            window.EventBus?.dispatchEvent(new Event('dataChanged'));
            renderPlanner();
        });
    }

    if (aiPlanBtn) {
        aiPlanBtn.addEventListener('click', autoPlanDay);
    }

    applyZoom();

    window.EventBus.addEventListener('dataChanged', () => {
        const prev = timeBlocksContainer.scrollTop;
        renderPlanner();
        timeBlocksContainer.scrollTop = prev;
    });

    window.EventBus.addEventListener('calendarEventsUpdated', () => {
        const prev = timeBlocksContainer.scrollTop;
        renderPlanner();
        timeBlocksContainer.scrollTop = prev;
    });

    window.EventBus.addEventListener('ef-receiveTaskFor-DayPlanner', handleReceivedTaskForDayPlanner);

    const toggleRoutineTasksBtn = document.getElementById('planner-toggle-routine-tasks');
    if (toggleRoutineTasksBtn) {
        toggleRoutineTasksBtn.addEventListener('click', () => {
            const cfg = window.ConfigManager?.getConfig?.() || {};
            const dayOfWeek = currentDate.getDay();
            const preselected = Array.isArray(cfg.routineTasksDays) ? cfg.routineTasksDays : [1, 2, 3, 4, 5];
            const currentEffective = window.__plannerShowRoutineTasksOverride !== undefined
                ? window.__plannerShowRoutineTasksOverride
                : ((cfg.plannerShowRoutineTasks !== false) && preselected.includes(dayOfWeek));
            window.__plannerShowRoutineTasksOverride = !currentEffective;
            rerender();
        });
    }

    const rerender = () => {
        const prev = timeBlocksContainer.scrollTop;
        if (toggleRoutineTasksBtn) {
            const cfg = window.ConfigManager?.getConfig?.() || {};
            const dayOfWeek = currentDate.getDay();
            const preselected = Array.isArray(cfg.routineTasksDays) ? cfg.routineTasksDays : [1, 2, 3, 4, 5];
            const isShowing = window.__plannerShowRoutineTasksOverride !== undefined
                ? window.__plannerShowRoutineTasksOverride
                : ((cfg.plannerShowRoutineTasks !== false) && preselected.includes(dayOfWeek));
            toggleRoutineTasksBtn.classList.toggle('active', isShowing);
        }
        renderPlanner();
        timeBlocksContainer.scrollTop = prev;
    };
    window.addEventListener('scheduleNeedsRefresh', rerender);
    window.addEventListener('routinesChanged', rerender);
    window.addEventListener('configUpdated', rerender);
    window.addEventListener('languageChanged', rerender);
    setInterval(rerender, 60000);

    renderPlanner();
    scrollToCurrent();
    window.DayPlanner = { scrollToCurrent, rerender };
    window.addEventListener('toolChanged', (e) => {
        closeContextMenu();
        if (e.detail?.tool === 'planner') requestAnimationFrame(scrollToCurrent);
    });
}

document.addEventListener('DOMContentLoaded', () => {
    if (window.dayPlannerInited) return;
    window.dayPlannerInited = true;
    initDayPlanner();
});
