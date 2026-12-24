// alarm-picker.js — the one control that sets when an item rings: a list of common choices, with the
// details only under "Custom…". Used by the event form (planner), the routine editor and Settings.
// The model and the rules are in core/alarms.js.
(function () {
  const t = (key, vars) => (window.I18n ? window.I18n.t(key, vars) : key);
  const NONE = { beforeMinutes: [], atStart: false, atEnd: false, sound: null, evenInQuietHours: false };
  const PRESETS = {
    none: NONE,
    before: { ...NONE, beforeMinutes: [10] },
    start: { ...NONE, atStart: true },
    end: { ...NONE, atEnd: true },
    startEnd: { ...NONE, atStart: true, atEnd: true },
  };
  let count = 0;

  // "10 min before, at the start" — one line that says when it rings.
  function describe(alarm) {
    const a = window.TaskAlarms?.normalizeAlarm(alarm);
    if (!a || window.TaskAlarms.isSilentAlarm(a)) return t('alarm.none');
    const parts = a.beforeMinutes.map(min => t('alarm.beforeMin', { min }));
    if (a.atStart && a.atEnd) parts.push(t('alarm.startEnd'));
    else if (a.atStart) parts.push(t('alarm.start'));
    else if (a.atEnd) parts.push(t('alarm.end'));
    return parts.join(', ') + (a.evenInQuietHours ? ` (${t('alarm.quietToo')})` : '');
  }

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // mount(container, { label, getKind, onChange }) → { get(), set(alarm), refresh() }
  // getKind() → 'task' | 'flexible' | 'event' | 'routine': adds the choice "Usual (…)" = null.
  function mount(container, { label = '', getKind = null, onChange = null } = {}) {
    count += 1;
    const id = `alarm-picker-${count}`;
    container.classList.add('alarm-picker');
    container.innerHTML = `
      <label class="alarm-picker-label" for="${id}"></label>
      <select id="${id}" class="alarm-picker-select"></select>
      <div class="alarm-picker-custom" hidden>
        <label class="alarm-picker-row"><input type="checkbox" data-f="before"> <span data-t="alarm.customBefore"></span>
          <input type="number" data-f="minutes" min="1" max="1440" step="1" value="10" inputmode="numeric"> <span data-t="alarm.minutes"></span></label>
        <label class="alarm-picker-row"><input type="checkbox" data-f="start"> <span data-t="alarm.start"></span></label>
        <label class="alarm-picker-row"><input type="checkbox" data-f="end"> <span data-t="alarm.end"></span></label>
        <label class="alarm-picker-row"><span data-t="alarm.sound"></span>
          <select data-f="sound">
            <option value="" data-t="alarm.soundUsual"></option>
            <option value="alarm" data-t="alarm.soundAlarm"></option>
            <option value="notification" data-t="alarm.soundNotification"></option>
            <option value="silent" data-t="alarm.soundSilent"></option>
          </select></label>
        <label class="alarm-picker-row"><input type="checkbox" data-f="quiet"> <span data-t="alarm.evenQuiet"></span></label>
      </div>`;
    const select = container.querySelector('select');
    const custom = container.querySelector('.alarm-picker-custom');
    const field = name => custom.querySelector(`[data-f="${name}"]`);
    let own = null; // a setting that is not one of the common choices: shown as one line of text
    let extraBefore = []; // more than one "before" (set by an assistant): kept, not shown one by one

    function usual() {
      const settings = window.TaskAlarms?.alarmSettings(window.ConfigManager?.getConfig?.() || {});
      return settings?.defaults[getKind()] || null;
    }

    function readCustom() {
      const before = field('before').checked ? [Math.max(1, parseInt(field('minutes').value, 10) || 10), ...extraBefore] : [];
      return window.TaskAlarms.normalizeAlarm({
        beforeMinutes: before,
        atStart: field('start').checked,
        atEnd: field('end').checked,
        sound: field('sound').value || null,
        evenInQuietHours: field('quiet').checked,
      });
    }

    function fillCustom(alarm) {
      const [first, ...rest] = alarm.beforeMinutes;
      extraBefore = rest;
      field('before').checked = Boolean(first);
      field('minutes').value = first || 10;
      field('start').checked = alarm.atStart;
      field('end').checked = alarm.atEnd;
      field('sound').value = alarm.sound || '';
      field('quiet').checked = alarm.evenInQuietHours;
    }

    function get() {
      if (select.value === 'usual') return null;
      if (select.value === 'own') return own;
      return select.value === 'custom' ? readCustom() : { ...PRESETS[select.value] };
    }

    function set(raw) {
      const alarm = window.TaskAlarms?.normalizeAlarm(raw) || null;
      const preset = alarm && Object.keys(PRESETS).find(key => same(PRESETS[key], alarm));
      own = alarm && !preset ? alarm : null;
      refresh();
      select.value = !alarm ? (getKind ? 'usual' : 'none') : (preset || 'own');
      fillCustom(alarm || PRESETS.before);
      custom.hidden = true;
    }

    // Texts: after a language change, or when the item becomes another kind (e.g. an event).
    function refresh() {
      const value = select.value;
      container.querySelector('.alarm-picker-label').textContent = typeof label === 'function' ? label() : t(label);
      container.querySelectorAll('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
      const options = [
        ...(getKind ? [['usual', t('alarm.usual', { what: describe(usual()) })]] : []),
        ...Object.keys(PRESETS).map(key => [key, describe(PRESETS[key])]),
        ...(own ? [['own', describe(own)]] : []),
        ['custom', t('alarm.custom')],
      ];
      select.replaceChildren(...options.map(([val, text]) => new Option(text, val)));
      select.value = value || (getKind ? 'usual' : 'none');
    }

    select.addEventListener('change', () => {
      custom.hidden = select.value !== 'custom';
      onChange?.(get());
    });
    custom.addEventListener('change', () => onChange?.(get()));
    window.addEventListener('languageChanged', refresh);
    refresh();
    return { get, set, refresh };
  }

  window.AlarmPicker = { mount, describe };
})();
