/**
 * credentials-sync.js
 * Cross-device credential sync using AES-256-GCM + PBKDF2.
 *
 * Collects all sensitive keys from localStorage (API keys, OAuth Client ID, etc.),
 * encrypts them with a user-supplied passphrase, and lets the user:
 *   1. Save one .adhdkeys file with a single click (passphrase optional).
 *   2. Load that file on any device (asks for the passphrase only if locked).
 */
(function () {
  'use strict';

  // ── Sensitive key detection (mirrors data-manager.js) ──────────────────────
  function isSensitiveKey(key) {
    if (!key) return false;
    const lk = key.toLowerCase();
    return (
      lk.includes('apikey') ||
      lk.includes('clientid') ||
      lk.includes('clientsecret') ||
      lk.includes('refreshtoken') ||
      lk.startsWith('api-settings') ||
      lk.startsWith('adhd-ai-') ||
      lk === 'geminiapikey' ||
      lk === 'gcalclientid'
    );
  }

  // Refresh tokens belong to one device and one OAuth client: they never go in the file.
  function isFileKey(key) {
    return isSensitiveKey(key) && !key.toLowerCase().includes('refreshtoken');
  }

  function getSensitiveKeys() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (isFileKey(k)) keys.push(k);
    }
    return keys;
  }

  // ── Google OAuth clients ───────────────────────────────────────────────────
  // The browser signs in with a "Web application" client (ID only). The desktop, Android and iOS
  // apps need a "Desktop app" client (ID + secret). The app uses one active pair
  // (gcalClientId / gcalClientSecret), so the file keeps both clients apart and each app takes its own.
  // Every device also remembers both (keys below), so a file saved anywhere works everywhere.
  const ACTIVE_ID = 'gcalClientId';
  const ACTIVE_SECRET = 'gcalClientSecret';
  const WEB_ID = 'gcalWebClientId';
  const NATIVE_ID = 'gcalNativeClientId';
  const NATIVE_SECRET = 'gcalNativeClientSecret';
  const GOOGLE_KEYS = [ACTIVE_ID, ACTIVE_SECRET, WEB_ID, NATIVE_ID, NATIVE_SECRET];

  function isNativeApp() {
    return Boolean(window.AttentionService?.isNative?.());
  }

  function get(k) {
    try { return (localStorage.getItem(k) || '').trim(); } catch (e) { return ''; }
  }

  // Split old-style keys { gcalClientId, gcalClientSecret } into web / native.
  // An ID saved with a secret is a Desktop-app client; an ID alone is a web client.
  function classify(id, secret, google = {}) {
    if (!id) return google;
    if (secret && !google.native) google.native = { clientId: id, clientSecret: secret };
    else if (!secret && !google.web) google.web = { clientId: id };
    return google;
  }

  // The client this app uses now comes first (it may have been changed in Settings),
  // then the Desktop client of the AI assistant setup (desktop app), then the remembered ones.
  function collectGoogle() {
    const google = classify(get(ACTIVE_ID), get(ACTIVE_SECRET));
    if (!google.native && isNativeApp()) {
      const id = window.GoogleAuth?.getClientId?.() || '';
      const secret = window.GoogleAuth?.getClientSecret?.() || '';
      if (id && secret) google.native = { clientId: id, clientSecret: secret };
    }
    if (!google.native && get(NATIVE_ID) && get(NATIVE_SECRET)) google.native = { clientId: get(NATIVE_ID), clientSecret: get(NATIVE_SECRET) };
    if (!google.web && get(WEB_ID)) google.web = { clientId: get(WEB_ID) };
    return google;
  }

  function collectCredentials() {
    const creds = {};
    getSensitiveKeys().forEach(k => { if (!GOOGLE_KEYS.includes(k)) creds[k] = localStorage.getItem(k); });
    return creds;
  }

  // Remember both clients, then make the right one active for this app.
  // Returns 'native' | 'web' (the client that is now active), 'missing' (the file has none
  // for this app: the active client is left as it was) or '' (no Google client in the file).
  function applyGoogle(google) {
    if (!google || (!google.web && !google.native)) return '';
    if (google.web?.clientId) localStorage.setItem(WEB_ID, google.web.clientId);
    if (google.native?.clientId && google.native?.clientSecret) {
      localStorage.setItem(NATIVE_ID, google.native.clientId);
      localStorage.setItem(NATIVE_SECRET, google.native.clientSecret);
    }
    if (isNativeApp()) {
      if (!google.native?.clientId || !google.native?.clientSecret) return 'missing';
      localStorage.setItem(ACTIVE_ID, google.native.clientId);
      localStorage.setItem(ACTIVE_SECRET, google.native.clientSecret);
      return 'native';
    }
    if (!google.web?.clientId) return 'missing';
    localStorage.setItem(ACTIVE_ID, google.web.clientId);
    try { localStorage.removeItem(ACTIVE_SECRET); } catch (e) { /* ignore */ }
    return 'web';
  }

  function applyCredentials(creds) {
    let count = 0;
    Object.entries(creds).forEach(([k, v]) => {
      if (isFileKey(k) && !GOOGLE_KEYS.includes(k) && v != null) { localStorage.setItem(k, v); count++; }
    });
    return count;
  }

  // ── AES-256-GCM + PBKDF2 ───────────────────────────────────────────────────
  const ITER = 310000;

  async function deriveKey(passphrase, salt) {
    const raw = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' },
      raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }

  async function encryptPayload(plain, pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv   = crypto.getRandomValues(new Uint8Array(12));
    const key  = await deriveKey(pass, salt);
    const buf  = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
    const b64  = u => btoa(String.fromCharCode(...new Uint8Array(u)));
    return { alg: 'AES-256-GCM+PBKDF2-SHA256', iter: ITER, salt: b64(salt), iv: b64(iv), data: b64(buf) };
  }

  async function decryptPayload(p, pass) {
    const frB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    const key   = await deriveKey(pass, frB64(p.salt));
    const buf   = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: frB64(p.iv) }, key, frB64(p.data));
    return new TextDecoder().decode(buf);
  }

  // ── File format ────────────────────────────────────────────────────────────
  // v3 plain:     { app, version:'3', createdAt, credentials:{ keys:{…}, google:{ web?, native? } } }
  // v3 locked:    { app, version:'3', createdAt, payload } (payload = the same credentials, encrypted)
  // v1/v2:        credentials (or encrypted payload) = flat { key: value } incl. gcalClientId/Secret
  async function buildFile(passphrase) {
    const content = { keys: collectCredentials(), google: collectGoogle() };
    if (!Object.keys(content.keys).length && !content.google.web && !content.google.native) {
      throw new Error(t('creds.nothing', 'No credentials to save yet.'));
    }
    const head = { app: 'ADHDtools', version: '3', createdAt: new Date().toISOString() };
    if (passphrase) head.payload = await encryptPayload(JSON.stringify(content), passphrase);
    else head.credentials = content;
    return JSON.stringify(head, null, 2);
  }

  function parseFile(raw) {
    let bundle;
    try { bundle = JSON.parse(raw); } catch (e) { throw new Error(t('creds.notAFile', 'This is not an ADHD Tools credentials file.')); }
    if (!bundle || bundle.app !== 'ADHDtools' || !(bundle.payload || bundle.credentials)) {
      throw new Error(t('creds.notAFile', 'This is not an ADHD Tools credentials file.'));
    }
    return bundle;
  }

  // Normalize any version to { keys, google }.
  function readContent(bundle, decrypted) {
    const c = decrypted || bundle.credentials || {};
    if (String(bundle.version) === '3') return { keys: c.keys || {}, google: c.google || {} };
    const keys = { ...c };
    const google = classify((keys[ACTIVE_ID] || '').trim(), (keys[ACTIVE_SECRET] || '').trim());
    GOOGLE_KEYS.forEach(k => delete keys[k]);
    return { keys, google };
  }

  // Returns { count, google } — google as in applyGoogle().
  async function openFile(bundle, passphrase) {
    const decrypted = bundle.credentials ? null : JSON.parse(await decryptPayload(bundle.payload, passphrase));
    const { keys, google } = readContent(bundle, decrypted);
    const result = { count: applyCredentials(keys), google: applyGoogle(google) };
    if (result.google === 'native' || result.google === 'web') result.count++;
    try { window.dispatchEvent(new CustomEvent('aiSettingsChanged')); } catch (e) { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent('capabilitiesChanged')); } catch (e) { /* ignore */ }
    return result;
  }

  function t(key, fallback, vars = {}) {
    if (window.I18n?.t) return window.I18n.t(key, vars, fallback);
    return String(fallback).replace(/\{(\w+)\}/g, (m, n) => (n in vars ? vars[n] : m));
  }

  function downloadText(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }

  // ── UI ─────────────────────────────────────────────────────────────────────
  function renderUI(container) {
    container.innerHTML = `
      <div class="creds-sync-wrap">
        <p class="creds-hint">${escHtml(t('creds.hint', 'One file holds your API keys and your Google clients (browser and Android/desktop). Save it here, open it in the app on any other device: each app takes the client it needs.'))}</p>
        <div class="creds-export-actions">
          <button type="button" id="creds-dl-btn" class="btn btn-primary"><i class="fas fa-download"></i> ${escHtml(t('creds.save', 'Save credentials file'))}</button>
          <button type="button" id="creds-load-btn" class="btn btn-secondary"><i class="fas fa-upload"></i> ${escHtml(t('creds.load', 'Load credentials file'))}</button>
          <input type="file" id="creds-import-file" hidden>
        </div>
        <span id="creds-status" class="creds-status" aria-live="polite"></span>
        <div id="creds-unlock" class="setting-group" hidden>
          <label for="creds-import-pw">${escHtml(t('creds.lockedLabel', 'This file is locked. Passphrase'))}</label>
          <div class="creds-pw-row">
            <input type="password" id="creds-import-pw" autocomplete="current-password">
            <button type="button" id="creds-unlock-btn" class="btn btn-primary">${escHtml(t('creds.unlock', 'Unlock'))}</button>
          </div>
        </div>
        <details class="creds-more">
          <summary>${escHtml(t('creds.more', 'More options'))}</summary>
          <div class="setting-group">
            <label for="creds-export-pw">${escHtml(t('creds.lockLabel', 'Lock the file with a passphrase (optional)'))}</label>
            <input type="password" id="creds-export-pw" placeholder="${escHtml(t('creds.lockPlaceholder', 'Leave empty for no passphrase'))}" autocomplete="new-password">
            <p class="creds-hint">${escHtml(t('creds.lockHint', 'Without a passphrase anyone who gets the file can use your keys. Keep it private.'))}</p>
          </div>
          <div id="creds-key-preview" class="creds-key-preview"></div>
        </details>
      </div>`;
    bindEvents(container);
    refreshPreview(container);
  }

  function refreshPreview(container) {
    const el = container.querySelector('#creds-key-preview');
    if (!el) return;
    const keys = getSensitiveKeys().filter(k => !GOOGLE_KEYS.includes(k));
    const google = collectGoogle();
    if (google.web) keys.push(t('creds.googleWeb', 'Google: browser client'));
    if (google.native) keys.push(t('creds.googleNative', 'Google: Android / desktop client'));
    el.innerHTML = keys.length
      ? `<p class="creds-preview-label">${escHtml(t('creds.willSave', 'Will save {count} credential(s):', { count: keys.length }))}</p><ul>${keys.map(k => `<li><code>${escHtml(k)}</code></li>`).join('')}</ul>`
      : `<span class="creds-empty">${escHtml(t('creds.nothing', 'No credentials to save yet.'))}</span>`;
  }

  function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  function setStatus(el, msg, type) {
    if (!el) return;
    el.textContent = msg;
    el.className = `creds-status creds-status--${type}`;
  }

  function bindEvents(container) {
    const $ = s => container.querySelector(s);
    const st = $('#creds-status');
    const file = $('#creds-import-file');
    const unlock = $('#creds-unlock');
    let pending = null;

    async function finish(bundle, pw) {
      try {
        setStatus(st, t('creds.opening', 'Opening…'), 'info');
        const { count, google } = await openFile(bundle, pw);
        unlock.hidden = true; pending = null;
        refreshPreview(container);
        if (google === 'missing') {
          // Keep the page: the user must read why Google sign-in will not work here yet.
          const key = isNativeApp() ? 'creds.missingNative' : 'creds.missingWeb';
          const fallback = isNativeApp()
            ? 'This file has only the browser Google Client ID. This app needs the "Desktop app" client (ID + secret). On your computer, save the file from the desktop app or run "npm run keys:file", then load that file here. Other keys loaded: {count}.'
            : 'This file has only the "Desktop app" Google client. The browser needs a "Web application" Client ID: enter it in Settings → Calendar Notifications & Google Sync. Other keys loaded: {count}.';
          setStatus(st, t(key, fallback, { count }), 'err');
          return;
        }
        setStatus(st, t('creds.loaded', '{count} credential(s) loaded. Reloading…', { count }), 'ok');
        setTimeout(() => { try { location.reload(); } catch (e) { /* ignore */ } }, 1200);
      } catch (e) {
        setStatus(st, e.name === 'OperationError' ? t('creds.wrongPass', 'Wrong passphrase.') : e.message, 'err');
      }
    }

    $('#creds-dl-btn').addEventListener('click', async () => {
      try {
        setStatus(st, t('creds.saving', 'Saving…'), 'info');
        const json = await buildFile($('#creds-export-pw').value);
        const g = collectGoogle();
        downloadText(`adhd-keys-${new Date().toISOString().slice(0, 10)}.adhdkeys`, json);
        setStatus(st, g.native || !g.web
          ? t('creds.saved', 'File saved. Keep it private.')
          : t('creds.savedWebOnly', 'File saved. Keep it private. It has no "Desktop app" Google client, so Google sign-in will not work in the Android or desktop app with it: on your computer, run "npm run keys:file" instead.'), g.native || !g.web ? 'ok' : 'info');
      } catch (e) { setStatus(st, e.message, 'err'); }
    });

    $('#creds-load-btn').addEventListener('click', () => { file.value = ''; file.click(); });

    file.addEventListener('change', () => {
      const f = file.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = async e => {
        try {
          const bundle = parseFile(e.target.result);
          if (bundle.payload && !bundle.credentials) {
            pending = bundle; unlock.hidden = false;
            setStatus(st, t('creds.enterPass', 'Enter the passphrase to unlock this file.'), 'info');
            $('#creds-import-pw').focus();
          } else await finish(bundle);
        } catch (err) { setStatus(st, err.message, 'err'); }
      };
      r.readAsText(f);
    });

    $('#creds-unlock-btn').addEventListener('click', () => { if (pending) finish(pending, $('#creds-import-pw').value); });
    $('#creds-import-pw').addEventListener('keydown', ev => {
      if (ev.key === 'Enter' && pending) { ev.preventDefault(); finish(pending, ev.target.value); }
    });
  }

  // ── Boot ───────────────────────────────────────────────────────────────────
  function init() {
    const c = document.getElementById('credentials-sync-container');
    if (c) renderUI(c);
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();

  window.CredentialsSync = {
    collectCredentials,
    collectGoogle,
    applyGoogle,
    applyCredentials,
    encryptPayload,
    decryptPayload,
    buildFile,
    parseFile,
    openFile,
    refresh() { const c = document.getElementById('credentials-sync-container'); if (c) refreshPreview(c); }
  };
})();
