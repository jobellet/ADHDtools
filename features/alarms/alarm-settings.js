// alarm-settings.js — Settings → Alarms: what rings by default, and the quiet hours.
// Every change applies at once. Stored in the app config (`alarmDefaults`, `quietHours`).
document.addEventListener('DOMContentLoaded', () => {
  const host = document.getElementById('alarm-defaults');
  if (!host || !window.AlarmPicker || !window.TaskAlarms || !window.ConfigManager) return;
  const current = () => window.TaskAlarms.alarmSettings(window.ConfigManager.getConfig());
  const quiet = {
    enabled: document.getElementById('setting-quiet-enabled'),
    from: document.getElementById('setting-quiet-from'),
    to: document.getElementById('setting-quiet-to'),
  };

  const pickers = {};
  ['task', 'event', 'routine', 'flexible'].forEach(kind => {
    const row = document.createElement('div');
    row.dataset.kind = kind;
    host.appendChild(row);
    pickers[kind] = window.AlarmPicker.mount(row, {
      label: `alarm.kind.${kind}`,
      onChange: alarm => window.ConfigManager.updateConfig({ alarmDefaults: { ...current().defaults, [kind]: alarm } }),
    });
  });

  function show() {
    const settings = current();
    Object.entries(pickers).forEach(([kind, picker]) => picker.set(settings.defaults[kind]));
    quiet.enabled.checked = settings.quietHours.enabled;
    quiet.from.value = settings.quietHours.from;
    quiet.to.value = settings.quietHours.to;
    quiet.from.disabled = !settings.quietHours.enabled;
    quiet.to.disabled = !settings.quietHours.enabled;
  }

  Object.values(quiet).forEach(input => input.addEventListener('change', () => {
    window.ConfigManager.updateConfig({
      quietHours: { enabled: quiet.enabled.checked, from: quiet.from.value, to: quiet.to.value },
    });
  }));
  // Also when an assistant or another device changed them.
  window.addEventListener('configUpdated', show);
  window.addEventListener('cloudSyncApplied', show);
  show();
});
