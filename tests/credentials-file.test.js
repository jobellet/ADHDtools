import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const code = readFileSync('services/credentials-sync.js', 'utf8');

function makeSandbox(initial = {}, { native = false, google = null } = {}) {
  const store = new Map(Object.entries(initial));
  const sandbox = {
    JSON, Object, Array, Uint8Array, TextEncoder, TextDecoder, Date, Error, Promise, String,
    btoa: globalThis.btoa, atob: globalThis.atob, crypto: globalThis.crypto,
    CustomEvent: class { constructor(t) { this.type = t; } },
    document: { readyState: 'complete', getElementById: () => null, addEventListener() {} },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
      get length() { return store.size; },
      key: i => Array.from(store.keys())[i],
    },
    dispatchEvent() {},
    AttentionService: { isNative: () => native },
    GoogleAuth: google,
  };
  sandbox.window = sandbox;
  runInNewContext(code, sandbox);
  return { cs: sandbox.CredentialsSync, store };
}

for (const pass of ['', 'correct horse battery']) {
  test(`credentials file round-trip (${pass ? 'locked' : 'one click'})`, async () => {
    const a = makeSandbox({ geminiApiKey: 'gemini-key-1', gcalClientId: 'cid', other: 'x' });
    const text = await a.cs.buildFile(pass);
    assert.equal(text.includes('gemini-key-1'), !pass);
    const b = makeSandbox();
    const { count, google } = await b.cs.openFile(b.cs.parseFile(text), pass);
    assert.equal(count, 2);
    assert.equal(google, 'web');
    assert.equal(b.store.get('gcalClientId'), 'cid');
    assert.equal(b.store.get('geminiApiKey'), 'gemini-key-1');
    assert.equal(b.store.has('other'), false);
  });
}

test('rejects foreign files', () => {
  const { cs } = makeSandbox();
  assert.throws(() => cs.parseFile('{"a":1}'));
  assert.throws(() => cs.parseFile('nope'));
});

const WEB = 'web.apps.googleusercontent.com';
const DESK = 'desk.apps.googleusercontent.com';

test('one file from the browser + the desktop app works in the browser and on Android', async () => {
  // Desktop app: active client is the web one; the Desktop client comes from the AI assistant setup.
  const desktop = makeSandbox({ gcalClientId: WEB, gcalRefreshToken: 'rt' }, {
    native: true, google: { getClientId: () => DESK, getClientSecret: () => 'GOCSPX-1' },
  });
  const text = await desktop.cs.buildFile('');
  assert.equal(text.includes('rt"'), false, 'refresh token never goes in the file');
  const g = JSON.parse(text).credentials.google;
  assert.deepEqual(g, { native: { clientId: DESK, clientSecret: 'GOCSPX-1' }, web: { clientId: WEB } });

  const phone = makeSandbox({}, { native: true });
  assert.equal((await phone.cs.openFile(phone.cs.parseFile(text))).google, 'native');
  assert.equal(phone.store.get('gcalClientId'), DESK);
  assert.equal(phone.store.get('gcalClientSecret'), 'GOCSPX-1');

  const browser = makeSandbox({ gcalClientSecret: 'stale' });
  assert.equal((await browser.cs.openFile(browser.cs.parseFile(text))).google, 'web');
  assert.equal(browser.store.get('gcalClientId'), WEB);
  assert.equal(browser.store.has('gcalClientSecret'), false, 'no mixed web ID + desktop secret');

  // The phone's browser saves the file again: it still carries the Desktop client.
  const again = JSON.parse(await browser.cs.buildFile('')).credentials.google;
  assert.equal(again.native.clientId, DESK);
});

test('an old file with only the browser Client ID does not break Android sign-in', async () => {
  const old = JSON.stringify({ app: 'ADHDtools', version: '2', credentials: { gcalClientId: WEB, geminiApiKey: 'k' } });
  const phone = makeSandbox({ gcalClientId: DESK, gcalClientSecret: 'GOCSPX-1' }, { native: true });
  const res = await phone.cs.openFile(phone.cs.parseFile(old));
  assert.equal(res.google, 'missing');
  assert.equal(res.count, 1);
  assert.equal(phone.store.get('gcalClientId'), DESK, 'working Desktop client is kept');
  assert.equal(phone.store.get('gcalClientSecret'), 'GOCSPX-1');
});

test('an old file with a Desktop client (ID + secret) still works on Android', async () => {
  const old = JSON.stringify({ app: 'ADHDtools', version: '2', credentials: { gcalClientId: DESK, gcalClientSecret: 'GOCSPX-1' } });
  const phone = makeSandbox({}, { native: true });
  assert.equal((await phone.cs.openFile(phone.cs.parseFile(old))).google, 'native');
  assert.equal(phone.store.get('gcalClientId'), DESK);
});

test('npm run keys:file writes a v3 file the Android app can load', async () => {
  const { createRequire } = await import('node:module');
  const { buildKeysFile } = createRequire(import.meta.url)('../scripts/make-keys-file.cjs');
  const text = buildKeysFile({ nativeId: DESK, nativeSecret: 'GOCSPX-1', webId: WEB });
  const phone = makeSandbox({}, { native: true });
  assert.equal((await phone.cs.openFile(phone.cs.parseFile(text))).google, 'native');
  assert.equal(phone.store.get('gcalClientSecret'), 'GOCSPX-1');
  assert.throws(() => buildKeysFile({}));
});

test('locked .adhdkeys round-trip between keys:file (--lock), browser WebCrypto, and mcp/auth.js', async () => {
  const { createRequire } = await import('node:module');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { buildKeysFile } = createRequire(import.meta.url)('../scripts/make-keys-file.cjs');
  const { loadClientFromKeysFile } = await import('../mcp/auth.js');

  const pass = 'solar mango velvet compass';
  const locked = buildKeysFile({ nativeId: DESK, nativeSecret: 'GOCSPX-secret-99', webId: WEB, passphrase: pass });
  assert.equal(locked.includes('GOCSPX-secret-99'), false, 'secret is encrypted');
  assert.equal(locked.includes(DESK), false, 'client ID is encrypted');

  // 1. Browser WebCrypto decrypts what Node keys:file encrypted.
  const phone = makeSandbox({}, { native: true });
  const res = await phone.cs.openFile(phone.cs.parseFile(locked), pass);
  assert.equal(res.google, 'native');
  assert.equal(phone.store.get('gcalClientId'), DESK);
  assert.equal(phone.store.get('gcalClientSecret'), 'GOCSPX-secret-99');

  // 2. mcp/auth.js decrypts both Node-encrypted and browser-encrypted .adhdkeys files.
  const dir = mkdtempSync(join(tmpdir(), 'adhd-keys-'));
  try {
    const nodeFile = join(dir, 'node.adhdkeys');
    writeFileSync(nodeFile, locked);
    const loaded1 = await loadClientFromKeysFile(nodeFile, { passphrase: pass });
    assert.deepEqual(loaded1, { clientId: DESK, clientSecret: 'GOCSPX-secret-99' });
    await assert.rejects(() => loadClientFromKeysFile(nodeFile, { passphrase: 'wrong' }), /keys-file-error/);

    const browserLocked = await phone.cs.buildFile(pass);
    const browserFile = join(dir, 'browser.adhdkeys');
    writeFileSync(browserFile, browserLocked);
    const loaded2 = await loadClientFromKeysFile(browserFile, { passphrase: pass });
    assert.deepEqual(loaded2, { clientId: DESK, clientSecret: 'GOCSPX-secret-99' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
