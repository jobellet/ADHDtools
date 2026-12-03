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

  function getSensitiveKeys() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (isSensitiveKey(k)) keys.push(k);
    }
    return keys;
  }

  function collectCredentials() {
    const creds = {};
    getSensitiveKeys().forEach(k => { creds[k] = localStorage.getItem(k); });
    // Also include Google client ID and secret from GoogleAuth if available (e.g. desktop MCP)
    if (!creds['gcalClientId'] && window.GoogleAuth?.getClientId?.()) {
      creds['gcalClientId'] = window.GoogleAuth.getClientId();
    }
    if (!creds['gcalClientSecret'] && window.GoogleAuth?.getClientSecret?.()) {
      creds['gcalClientSecret'] = window.GoogleAuth.getClientSecret();
    }
    return creds;
  }

  function applyCredentials(creds) {
    let count = 0;
    Object.entries(creds).forEach(([k, v]) => {
      if (isSensitiveKey(k) && v != null) { localStorage.setItem(k, v); count++; }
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
  // v2 plain:     { app, version:'2', createdAt, credentials:{…} }
  // v1/v2 locked: { app, version, createdAt, payload:{ alg, salt, iv, data } }
  async function buildFile(passphrase) {
    const creds = collectCredentials();
    if (!Object.keys(creds).length) throw new Error('No credentials to export.');
    const head = { app: 'ADHDtools', version: '2', createdAt: new Date().toISOString() };
    if (passphrase) head.payload = await encryptPayload(JSON.stringify(creds), passphrase);
    else head.credentials = creds;
    return JSON.stringify(head, null, 2);
  }

  function parseFile(raw) {
    let bundle;
    try { bundle = JSON.parse(raw); } catch (e) { throw new Error('This is not an ADHD Tools credentials file.'); }
    if (!bundle || bundle.app !== 'ADHDtools' || !(bundle.payload || bundle.credentials)) {
      throw new Error('This is not an ADHD Tools credentials file.');
    }
    return bundle;
  }

  async function openFile(bundle, passphrase) {
    const creds = bundle.credentials || JSON.parse(await decryptPayload(bundle.payload, passphrase));
    const count = applyCredentials(creds);
    try { window.dispatchEvent(new CustomEvent('aiSettingsChanged')); } catch (e) { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent('capabilitiesChanged')); } catch (e) { /* ignore */ }
    return count;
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
        <p class="creds-hint">One file holds your API keys and Google Client ID. Save it here, open it in the app on any other device.</p>
        <div class="creds-export-actions">
          <button type="button" id="creds-dl-btn" class="btn btn-primary"><i class="fas fa-download"></i> Save credentials file</button>
          <button type="button" id="creds-load-btn" class="btn btn-secondary"><i class="fas fa-upload"></i> Load credentials file</button>
          <input type="file" id="creds-import-file" hidden>
        </div>
        <span id="creds-status" class="creds-status" aria-live="polite"></span>
        <div id="creds-unlock" class="setting-group" hidden>
          <label for="creds-import-pw">This file is locked. Passphrase</label>
          <div class="creds-pw-row">
            <input type="password" id="creds-import-pw" autocomplete="current-password">
            <button type="button" id="creds-unlock-btn" class="btn btn-primary">Unlock</button>
          </div>
        </div>
        <details class="creds-more">
          <summary>More options</summary>
          <div class="setting-group">
            <label for="creds-export-pw">Lock the file with a passphrase (optional)</label>
            <input type="password" id="creds-export-pw" placeholder="Leave empty for no passphrase" autocomplete="new-password">
            <p class="creds-hint">Without a passphrase anyone who gets the file can use your keys. Keep it private.</p>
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
    const keys = getSensitiveKeys();
    el.innerHTML = keys.length
      ? `<p class="creds-preview-label">Will save ${keys.length} credential${keys.length !== 1 ? 's' : ''}:</p><ul>${keys.map(k => `<li><code>${escHtml(k)}</code></li>`).join('')}</ul>`
      : `<span class="creds-empty">No credentials found yet.</span>`;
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
        setStatus(st, 'Opening…', 'info');
        const count = await openFile(bundle, pw);
        unlock.hidden = true; pending = null;
        setStatus(st, `${count} credential${count !== 1 ? 's' : ''} loaded. Reloading…`, 'ok');
        refreshPreview(container);
        setTimeout(() => { try { location.reload(); } catch (e) { /* ignore */ } }, 1200);
      } catch (e) {
        setStatus(st, e.name === 'OperationError' ? 'Wrong passphrase.' : e.message, 'err');
      }
    }

    $('#creds-dl-btn').addEventListener('click', async () => {
      try {
        setStatus(st, 'Saving…', 'info');
        const json = await buildFile($('#creds-export-pw').value);
        downloadText(`adhd-keys-${new Date().toISOString().slice(0, 10)}.adhdkeys`, json);
        setStatus(st, 'File saved. Keep it private.', 'ok');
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
            setStatus(st, 'Enter the passphrase to unlock this file.', 'info');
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
    applyCredentials,
    encryptPayload,
    decryptPayload,
    buildFile,
    parseFile,
    openFile,
    refresh() { const c = document.getElementById('credentials-sync-container'); if (c) refreshPreview(c); }
  };
})();
