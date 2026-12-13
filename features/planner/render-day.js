import { getCalendarEvents, getDayBounds, getPlannerTasksForDay, localDateString } from './planner-utils.js';

// One continuous timeline: y = (minute - dayStart) × --minute-height.
// Positions use calc(… * var(--minute-height)), so zooming only changes that
// variable; relabelTimeline() then re-picks which time labels fit.
//
//   .timeline
//     .timeline-grid     faint hour lines
//     .timeline-gutter   time labels: start/end of every item first, then hours
//     .timeline-lane     the items (overlapping items share the width)
//     .current-time-indicator

const LABEL_MIN_GAP_PX = 18;   // two labels never closer than this
const TIME_IN_BLOCK_MIN_PX = 38; // show "08:35–08:50" inside a block when it is at least this tall

let lastRender = null; // { dayStart, dayEnd, items, timeline }

const locale = () => document.documentElement.lang || undefined;

export function clockLabel(minutes) {
    const d = new Date(2000, 0, 1, Math.floor(minutes / 60) % 24, minutes % 60);
    return d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
}

function toMinutes(hhmm) {
    if (!hhmm) return null;
    const [h, m] = hhmm.split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

export function getMinuteHeight() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--minute-height')) || 2;
}

// Side-by-side columns for overlapping items (greedy, per overlapping cluster).
function assignColumns(items) {
    const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
    let cluster = [];
    let clusterEnd = -1;
    const flush = () => {
        const columns = [];
        cluster.forEach(item => {
            let col = columns.findIndex(end => end <= item.start);
            if (col === -1) { col = columns.length; columns.push(0); }
            columns[col] = item.end;
            item.col = col;
        });
        cluster.forEach(item => { item.cols = columns.length; });
    };
    sorted.forEach(item => {
        if (cluster.length && item.start >= clusterEnd) {
            flush();
            cluster = [];
            clusterEnd = -1;
        }
        cluster.push(item);
        clusterEnd = Math.max(clusterEnd, item.end);
    });
    if (cluster.length) flush();
    return sorted;
}

function collectItems(currentDate, dayStart, dayEnd) {
    const items = [];
    getCalendarEvents(currentDate).forEach(ev => {
        const start = toMinutes(ev.start);
        if (start === null) return;
        const end = toMinutes(ev.end) ?? start + 60;
        items.push({
            kind: 'calendar',
            title: ev.title,
            start,
            end: Math.max(end, start + 5),
            calendarEvent: ev.rawEvent || ev,
            calendarId: ev.id,
        });
    });
    // Tasks marked "notATask" are skipped by the scheduler so other tasks can run during them,
    // but still show on the timeline as calendar blocks.
    const dayStr = localDateString(currentDate);
    const allTasks = window.TaskStore?.getAllTasks?.() || [];
    allTasks
        .filter(t => !t.completed && t.notATask && t.plannerDate && t.plannerDate.startsWith(dayStr))
        .forEach(task => {
            const start = toMinutes(task.plannerDate.slice(11, 16));
            if (start === null) return;
            const duration = Number(task.duration ?? task.durationMinutes ?? 60);
            const title = task.text || task.name || '';
            if (!items.some(i => i.title === title && i.start === start)) {
                items.push({ kind: 'calendar', title, start, end: Math.max(start + duration, start + 5), task });
            }
        });
    // Calendar events come from above; the schedule adds tasks and routines.
    getPlannerTasksForDay(currentDate)
        .filter(task => task.source !== 'calendar')
        .forEach(task => {
            const start = toMinutes(task.plannerDate?.slice(11, 16));
            if (start === null) return;
            const duration = Number(task.duration ?? task.durationMinutes ?? 60);
            const kind = task.source === 'routine' ? 'routine' : (task.autoPinned || !task.isFixed ? 'flexible' : 'fixed');
            items.push({ kind, title: task.text || task.name || '', start, end: start + duration, task });
        });
    return items
        .filter(item => item.end > dayStart)
        .map(item => ({ ...item, start: Math.max(item.start, dayStart), end: Math.max(item.end, Math.max(item.start, dayStart) + 5) }))
        .filter(item => item.end > item.start);
}

export function renderDayPlanner({ currentDate, dateDisplay, timeBlocksContainer, openModal, startResize, startMove, openContextMenu, deleteCalendarEvent }) {
    if (!window.DataManager) return;

    dateDisplay.textContent = currentDate.toLocaleDateString(locale(), {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });

    const { startMinutes: dayStart, endMinutes: dayEnd } = getDayBounds();
    // Anything saved past the day's end must still be drawn, so the timeline
    // grows to fit it instead of cutting it out of the view.
    const items = assignColumns(collectItems(currentDate, dayStart, dayEnd));
    const timelineEnd = Math.max(dayEnd, ...items.map(item => item.end), dayStart);
    const at = minutes => `calc(${minutes - dayStart} * var(--minute-height))`;
    const span = minutes => `calc(${minutes} * var(--minute-height))`;

    timeBlocksContainer.innerHTML = '';
    const timeline = document.createElement('div');
    timeline.className = 'timeline';
    timeline.style.height = span(timelineEnd - dayStart);
    timeline.dataset.date = localDateString(currentDate);
    const grid = document.createElement('div');
    grid.className = 'timeline-grid';
    const gutter = document.createElement('div');
    gutter.className = 'timeline-gutter';
    const lane = document.createElement('div');
    lane.className = 'timeline-lane';
    timeline.append(grid, gutter, lane);

    for (let m = Math.ceil(dayStart / 60) * 60; m < dayEnd; m += 60) {
        const line = document.createElement('div');
        line.className = 'timeline-hour-line';
        line.style.top = at(m);
        grid.appendChild(line);
    }

    const cfg = (typeof window !== 'undefined' && window.ConfigManager) ? window.ConfigManager.getConfig() : {};
    const dayOfWeek = currentDate.getDay();
    const preselectedDays = Array.isArray(cfg.routineTasksDays) ? cfg.routineTasksDays : [1, 2, 3, 4, 5];
    const isPreselectedDay = preselectedDays.includes(dayOfWeek);
    const showByDefault = (cfg.plannerShowRoutineTasks !== false) && isPreselectedDay;
    const showRoutineTasks = typeof window !== 'undefined' && window.__plannerShowRoutineTasksOverride !== undefined
        ? window.__plannerShowRoutineTasksOverride
        : showByDefault;

    items.forEach(item => {
        const el = document.createElement('div');
        el.className = {
            calendar: 'event calendar-event',
            routine: 'event routine-event',
            flexible: 'event flexible-event',
            fixed: 'event fixed-event',
        }[item.kind];
        const isRoutineStep = item.kind === 'calendar' && (item.calendarEvent?.source === 'routine-event' || Boolean(item.calendarEvent?.routineId));
        if (isRoutineStep) el.classList.add('routine-step-event');
        el.style.top = at(item.start);
        el.style.height = span(item.end - item.start);
        el.style.left = `calc(${(100 / item.cols) * item.col}% + 2px)`;
        el.style.width = `calc(${100 / item.cols}% - 4px)`;
        el.dataset.start = String(item.start);
        el.dataset.end = String(item.end);
        el.dataset.title = item.title;
        el.dataset.kind = item.kind;

        const title = document.createElement('span');
        title.className = 'event-title';
        title.textContent = (item.kind === 'routine' || isRoutineStep) ? `↻ ${item.title}` : item.title;
        const time = document.createElement('span');
        time.className = 'event-time';
        time.textContent = `${clockLabel(item.start)} – ${clockLabel(item.end)}`;
        el.append(title, time);
        el.title = `${item.title} · ${time.textContent}`;

        if (startMove && !item.task?._continuation) {
            el.addEventListener('pointerdown', e => {
                if (e.button !== undefined && e.button !== 0) return;
                if (e.target.closest('button, .event-resizer')) return;
                startMove(e, item, el);
            });
        }
        if (openContextMenu) {
            el.addEventListener('contextmenu', e => {
                openContextMenu(e, item, el);
            });
        }

        if (item.kind === 'routine') {
            if (showRoutineTasks && item.task?.showTasksInDayView !== false) {
                let steps = item.task?.steps;
                if ((!steps || steps.length === 0) && item.task?.routineId) {
                    try {
                        const allRoutines = JSON.parse(localStorage.getItem('adhd-tool-routines') || '[]');
                        const found = allRoutines.find(r => r.id === item.task.routineId);
                        if (found?.tasks) steps = found.tasks;
                    } catch (_) {}
                }
                if (steps && steps.length > 0) {
                    const stepsList = document.createElement('div');
                    stepsList.className = 'routine-steps-list';
                    let stepStart = item.start;
                    steps.forEach(step => {
                        const row = document.createElement('div');
                        row.className = 'routine-step-row';
                        const stepTime = document.createElement('span');
                        stepTime.className = 'routine-step-time';
                        stepTime.textContent = clockLabel(stepStart);
                        const stepName = document.createElement('span');
                        stepName.className = 'routine-step-name';
                        stepName.textContent = step.name;
                        const stepDur = document.createElement('span');
                        stepDur.className = 'routine-step-dur';
                        stepDur.textContent = `${step.duration || 5}m`;
                        row.append(stepTime, stepName, stepDur);
                        stepsList.appendChild(row);
                        stepStart += Number(step.duration || 5);
                    });
                    el.appendChild(stepsList);
                }
            }

            el.addEventListener('click', () => {
                if (el.dataset.justDragged === '1') return;
                window.switchTool?.('routine');
                if (item.task?.routineId) window.RoutinePlayer?.edit?.(item.task.routineId);
            });
        } else if (item.task) {
            el.classList.add('task-event');
            el.dataset.taskId = item.task.hash || item.task.id || '';
            el.addEventListener('click', () => {
                if (el.dataset.justDragged === '1') return;
                openModal(item.task);
            });
            const doneBtn = document.createElement('button');
            doneBtn.type = 'button';
            doneBtn.className = 'event-done-btn';
            const doneLabel = window.I18n ? window.I18n.t('plan.done') : 'Mark as done';
            doneBtn.title = doneLabel;
            doneBtn.setAttribute('aria-label', `${doneLabel}: ${item.title}`);
            doneBtn.innerHTML = '<i class="fas fa-check"></i>';
            doneBtn.addEventListener('click', e => {
                e.stopPropagation();
                const id = item.task.hash || item.task.id;
                if (!id) return;
                if (window.TaskStore?.markComplete) window.TaskStore.markComplete(id);
                if (window.I18n) {
                    window.DataManager?.showNotification?.(window.I18n.t('now.toast.done', { name: item.title }), 'success');
                }
                window.EventBus?.dispatchEvent(new Event('dataChanged'));
                window.dispatchEvent(new Event('scheduleNeedsRefresh'));
            });
            el.appendChild(doneBtn);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'event-delete-btn';
            const delLabel = window.I18n ? window.I18n.t('plan.delete') : 'Delete';
            delBtn.title = delLabel;
            delBtn.setAttribute('aria-label', `${delLabel}: ${item.title}`);
            delBtn.innerHTML = '<i class="fas fa-trash-alt"></i>';
            delBtn.addEventListener('click', e => {
                e.stopPropagation();
                const id = item.task.hash || item.task.id;
                if (!id) return;
                if (window.TaskStore?.deleteTasks) window.TaskStore.deleteTasks([id]);
                else window.DataManager?.deleteTask?.(id);
                if (window.I18n) {
                    window.DataManager?.showNotification?.(window.I18n.t('plan.deleted', { n: 1 }), 'info');
                }
                window.EventBus?.dispatchEvent(new Event('dataChanged'));
                window.dispatchEvent(new Event('scheduleNeedsRefresh'));
            });
            el.appendChild(delBtn);
            if (!item.task._continuation) {
                const resizer = document.createElement('div');
                resizer.className = 'event-resizer';
                resizer.addEventListener('pointerdown', e => {
                    e.stopPropagation();
                    startResize(e, item, el);
                });
                el.appendChild(resizer);
            }
        } else if (item.calendarEvent) {
            el.dataset.eventId = item.calendarId || item.calendarEvent.id || '';
            el.addEventListener('click', () => {
                if (el.dataset.justDragged === '1') return;
                openModal(null, null, null, item.calendarEvent);
            });
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'event-delete-btn';
            const delLabel = window.I18n ? window.I18n.t('plan.delete') : 'Delete';
            delBtn.title = delLabel;
            delBtn.setAttribute('aria-label', `${delLabel}: ${item.title}`);
            delBtn.innerHTML = '<i class="fas fa-trash-alt"></i>';
            delBtn.addEventListener('click', e => {
                e.stopPropagation();
                if (deleteCalendarEvent) {
                    deleteCalendarEvent(item.calendarEvent);
                } else {
                    window.CalendarTool?.deleteEvent?.(item.calendarId || item.calendarEvent.id || item.calendarEvent);
                }
            });
            el.appendChild(delBtn);

            const resizer = document.createElement('div');
            resizer.className = 'event-resizer';
            resizer.addEventListener('pointerdown', e => {
                e.stopPropagation();
                startResize(e, item, el);
            });
            el.appendChild(resizer);
        }
        lane.appendChild(el);
    });

    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const isToday = now.toDateString() === currentDate.toDateString();
    if (isToday && nowMinutes >= dayStart && nowMinutes < dayEnd) {
        const indicator = document.createElement('div');
        indicator.className = 'current-time-indicator';
        indicator.style.top = at(nowMinutes);
        timeline.appendChild(indicator);
    }

    timeBlocksContainer.appendChild(timeline);
    lastRender = { dayStart, dayEnd, items, gutter, nowMinutes: isToday ? nowMinutes : null };
    relabelTimeline();
}

// Pick the time labels that fit at the current zoom: item starts first, then
// item ends, then whole hours; never closer than LABEL_MIN_GAP_PX.
export function relabelTimeline() {
    if (!lastRender) return;
    const { dayStart, dayEnd, items, gutter, nowMinutes } = lastRender;
    const mh = getMinuteHeight();
    // Priority: item starts, then item ends, then whole hours.
    const candidates = [];
    const seen = new Set();
    const add = (m, strong, rank) => {
        if (seen.has(m)) return;
        seen.add(m);
        candidates.push({ m, strong, rank });
    };
    items.forEach(item => add(item.start, true, 0));
    items.forEach(item => add(item.end, true, 1));
    // Hours: fewer when zoomed out (every 1, 2, 3 or 6 hours).
    const hourStep = [1, 2, 3, 6].find(step => step * 60 * mh >= 44) || 6;
    for (let m = Math.ceil(dayStart / 60) * 60; m <= dayEnd; m += 60) {
        if ((m / 60) % hourStep === 0) add(m, false, 2);
    }
    const taken = nowMinutes === null ? [] : [nowMinutes];
    const placed = [];
    candidates.sort((a, b) => a.rank - b.rank).forEach(c => {
        if (taken.some(m => Math.abs(m - c.m) * mh < LABEL_MIN_GAP_PX)) return;
        taken.push(c.m);
        placed.push(c);
    });

    gutter.innerHTML = '';
    placed.sort((a, b) => a.m - b.m).forEach(({ m, strong }) => {
        const label = document.createElement('span');
        label.className = `timeline-label${strong ? ' is-event' : ''}`;
        label.style.top = `calc(${m - dayStart} * var(--minute-height))`;
        label.textContent = clockLabel(m);
        gutter.appendChild(label);
    });
    if (nowMinutes !== null) {
        const now = document.createElement('span');
        now.className = 'timeline-label is-now';
        now.style.top = `calc(${nowMinutes - dayStart} * var(--minute-height))`;
        now.textContent = clockLabel(nowMinutes);
        gutter.appendChild(now);
    }

    // Short blocks show only their title.
    gutter.parentElement?.querySelectorAll('.timeline-lane .event').forEach(el => {
        const minutes = Number(el.dataset.end) - Number(el.dataset.start);
        el.classList.toggle('is-compact', minutes * mh < TIME_IN_BLOCK_MIN_PX);
    });
}

