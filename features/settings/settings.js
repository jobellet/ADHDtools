document.addEventListener('DOMContentLoaded', () => {
  if (!window.ConfigManager) return;

  const config = window.ConfigManager.getConfig();

  const fields = {
    dayStart: document.getElementById('setting-day-start'),
    dayEnd: document.getElementById('setting-day-end'),
    icsRefreshSeconds: document.getElementById('setting-ics-refresh'),
    fixedTag: document.getElementById('setting-fixed-tag'),
    flexibleTag: document.getElementById('setting-flexible-tag'),
    defaultTaskMinutes: document.getElementById('setting-default-task-minutes'),
    routineBufferPercent: document.getElementById('setting-routine-buffer'),
    plannerShowRoutineTasks: document.getElementById('setting-planner-show-routine-tasks'),
    bufferDurationMinutes: document.getElementById('setting-task-buffer'),
    breakWindowMinutes: document.getElementById('setting-break-window'),
    showAllOptions: document.getElementById('setting-show-all-options'),
    includeCalendarInSchedule: document.getElementById('setting-include-calendar'),
    routineAutoRunDefault: document.getElementById('setting-routine-auto-run'),
    contextAutoSwitch: document.getElementById('setting-context-autoswitch'),
    desktopNotifications: document.getElementById('setting-desktop-notifications'),
    notificationStyle: document.getElementById('setting-notification-style'),
    keepScreenAwake: document.getElementById('setting-keep-screen-awake'),
    titleBarCountdown: document.getElementById('setting-title-countdown'),

    // Default focus session duration in minutes. Defined in the Settings panel as
    // "focus-duration-setting". This mirrors ConfigManager.focusDefaultMinutes.
    focusDefaultMinutes: document.getElementById('focus-duration-setting'),
  };

  function populateFields(values) {
    if (fields.dayStart) fields.dayStart.value = values.dayStart;
    if (fields.dayEnd) fields.dayEnd.value = values.dayEnd;
    if (fields.icsRefreshSeconds) fields.icsRefreshSeconds.value = values.icsRefreshSeconds;
    if (fields.fixedTag) fields.fixedTag.value = values.fixedTag;
    if (fields.flexibleTag) fields.flexibleTag.value = values.flexibleTag;
    if (fields.defaultTaskMinutes) fields.defaultTaskMinutes.value = values.defaultTaskMinutes;
    if (fields.routineBufferPercent) fields.routineBufferPercent.value = values.routineBufferPercent ?? 10;
    if (fields.plannerShowRoutineTasks) fields.plannerShowRoutineTasks.checked = values.plannerShowRoutineTasks !== false;
    if (fields.bufferDurationMinutes) fields.bufferDurationMinutes.value = values.bufferDurationMinutes ?? 5;
    if (fields.breakWindowMinutes) fields.breakWindowMinutes.value = values.breakWindowMinutes ?? 15;
    if (fields.showAllOptions) fields.showAllOptions.checked = Boolean(values.showAllOptions);
    if (fields.includeCalendarInSchedule) fields.includeCalendarInSchedule.checked = values.includeCalendarInSchedule;
    if (fields.routineAutoRunDefault) fields.routineAutoRunDefault.checked = values.routineAutoRunDefault;
    if (fields.contextAutoSwitch) fields.contextAutoSwitch.checked = values.contextAutoSwitch;
    if (fields.desktopNotifications) fields.desktopNotifications.checked = values.desktopNotifications ?? true;
    if (fields.notificationStyle) fields.notificationStyle.value = values.notificationStyle || 'intrusive';
    if (fields.keepScreenAwake) fields.keepScreenAwake.checked = values.keepScreenAwake ?? true;
    if (fields.titleBarCountdown) fields.titleBarCountdown.checked = values.titleBarCountdown ?? true;

    // Populate focus session duration if the field exists
    if (fields.focusDefaultMinutes) fields.focusDefaultMinutes.value = values.focusDefaultMinutes ?? window.ConfigManager.DEFAULT_CONFIG.focusDefaultMinutes;
  }

  populateFields(config);

  // 0 is a valid value for buffers, so don't use `|| default` for these.
  function numberOr(value, fallback) {
    const num = Number(value);
    return value !== '' && Number.isFinite(num) && num >= 0 ? num : fallback;
  }

  // "Show all options" applies right away, without pressing Save.
  fields.showAllOptions?.addEventListener('change', () => {
    window.ConfigManager.updateConfig({ showAllOptions: fields.showAllOptions.checked });
  });

  fields.desktopNotifications?.addEventListener('change', () => {
    window.ConfigManager.updateConfig({ desktopNotifications: fields.desktopNotifications.checked });
  });

  fields.notificationStyle?.addEventListener('change', () => {
    window.ConfigManager.updateConfig({ notificationStyle: fields.notificationStyle.value });
  });

  fields.keepScreenAwake?.addEventListener('change', () => {
    window.ConfigManager.updateConfig({ keepScreenAwake: fields.keepScreenAwake.checked });
  });

  fields.titleBarCountdown?.addEventListener('change', () => {
    window.ConfigManager.updateConfig({ titleBarCountdown: fields.titleBarCountdown.checked });
  });

  const enableNotificationsBtn = document.getElementById('setting-enable-notifications-btn');
  const notificationStatus = document.getElementById('setting-notification-status');
  if (enableNotificationsBtn) {
    enableNotificationsBtn.addEventListener('click', async () => {
      if (!window.AttentionService) return;
      const permission = await window.AttentionService.requestNotificationPermission();
      if (permission === 'granted' || window.AttentionService.isNative()) {
        const style = window.ConfigManager?.getConfig?.()?.notificationStyle || 'intrusive';
        if (style === 'intrusive') {
          window.AttentionService.triggerTaskAlarm?.({
            title: window.I18n?.t ? window.I18n.t('now.alarm.title') : 'Notification Test',
            body: window.I18n?.t ? window.I18n.t('now.alarm.finished', { name: 'Test' }) : 'Notifications are enabled and working.',
          });
        } else {
          window.AttentionService.notify('Notification Test', 'Notifications are enabled and working.', { tag: 'settings-test' });
        }
        if (notificationStatus) {
          notificationStatus.textContent = 'Tested successfully!';
          notificationStatus.style.color = 'var(--text-color)';
        }
      } else {
        if (notificationStatus) {
          notificationStatus.textContent = `Status: ${permission}`;
          notificationStatus.style.color = 'var(--danger-color)';
        }
      }
    });
  }

  const form = document.getElementById('settings-form');
  const status = document.getElementById('settings-status');
  const tasksTableBody = document.querySelector('#settings-task-table tbody');

  function renderTasksTable() {
    if (!tasksTableBody || !window.DataManager) return;
    const tasks = window.DataManager.getTasks();
    tasksTableBody.innerHTML = '';
    tasks.forEach(task => {
      const tr = document.createElement('tr');
      const dependsOnTask = task.dependsOn ? tasks.find(t => t.id === task.dependsOn) : null;
      const cells = [
        task.text || '',
        task.priority || 'medium',
        task.category || 'other',
        task.importance ?? '',
        task.urgency ?? '',
        dependsOnTask ? dependsOnTask.text : (task.dependsOn ? 'Unknown task' : ''),
        task.plannerDate ? task.plannerDate.replace('T', ' ') : '',
      ];
      cells.forEach(val => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });
      const actionsTd = document.createElement('td');
      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'btn btn-danger btn-sm';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', () => {
        if (confirm('Delete this task?')) {
          window.DataManager.deleteTask(task.id);
          renderTasksTable();
        }
      });
      actionsTd.appendChild(deleteBtn);
      tr.appendChild(actionsTd);
      tasksTableBody.appendChild(tr);
    });
  }

  renderTasksTable();

  function showStatus(message) {
    if (!status) return;
    status.textContent = message;
    status.classList.add('visible');
    setTimeout(() => status.classList.remove('visible'), 2500);
  }

  // Every change is saved at once: there is no Save button to forget.
  if (form) {
    const ours = new Set(Object.values(fields).filter(Boolean));
    form.addEventListener('submit', event => event.preventDefault()); // Enter in a field
    form.addEventListener('change', (event) => {
      if (!ours.has(event.target)) return;
      const updates = {
        dayStart: fields.dayStart?.value || window.ConfigManager.DEFAULT_CONFIG.dayStart,
        dayEnd: fields.dayEnd?.value || window.ConfigManager.DEFAULT_CONFIG.dayEnd,
        icsRefreshSeconds: Number(fields.icsRefreshSeconds?.value) || window.ConfigManager.DEFAULT_CONFIG.icsRefreshSeconds,
        fixedTag: fields.fixedTag?.value || window.ConfigManager.DEFAULT_CONFIG.fixedTag,
        flexibleTag: fields.flexibleTag?.value || window.ConfigManager.DEFAULT_CONFIG.flexibleTag,
        defaultTaskMinutes: Number(fields.defaultTaskMinutes?.value) || window.ConfigManager.DEFAULT_CONFIG.defaultTaskMinutes,
        routineBufferPercent: numberOr(fields.routineBufferPercent?.value, 10),
        plannerShowRoutineTasks: fields.plannerShowRoutineTasks?.checked !== false,
        bufferDurationMinutes: numberOr(fields.bufferDurationMinutes?.value, 5),
        breakWindowMinutes: numberOr(fields.breakWindowMinutes?.value, 15),
        showAllOptions: fields.showAllOptions?.checked || false,
        includeCalendarInSchedule: fields.includeCalendarInSchedule?.checked || false,
        routineAutoRunDefault: fields.routineAutoRunDefault?.checked || false,
        contextAutoSwitch: fields.contextAutoSwitch?.checked || false,
        desktopNotifications: fields.desktopNotifications?.checked ?? true,
        notificationStyle: fields.notificationStyle?.value || 'intrusive',
        keepScreenAwake: fields.keepScreenAwake?.checked ?? true,
        titleBarCountdown: fields.titleBarCountdown?.checked ?? true,

        // Persist the default focus session duration from the Settings panel
        focusDefaultMinutes: Number(fields.focusDefaultMinutes?.value) || window.ConfigManager.DEFAULT_CONFIG.focusDefaultMinutes,
      };

      const updated = window.ConfigManager.updateConfig(updates);
      populateFields(updated);
      showStatus(window.I18n?.t ? window.I18n.t('settings.saved') : 'Saved');
    });
  }

  window.addEventListener('configUpdated', (event) => {
    if (!event.detail) return;
    populateFields(event.detail);
  });

  if (window.DataManager?.EventBus) {
    window.DataManager.EventBus.addEventListener('dataChanged', renderTasksTable);
  }
});
