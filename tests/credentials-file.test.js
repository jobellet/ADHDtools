import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const code = readFileSync('services/credentials-sync.js', 'utf8');

function makeSandbox(initial = {}) {
  const store = new Map(Object.entries(initial));
  const sandbox = {
    JSON, Object, Array, Uint8Array, TextEncoder, TextDecoder, Date, Error, Promise, String,
    btoa: globalThis.btoa, atob: globalThis.atob, crypto: globalThis.crypto,
    CustomEvent: class { constructor(t) { this.type = t; } },
    document: { readyState: 'complete', getElementById: () => null, addEventListener() {} },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      get length() { return store.size; },
      key: i => Array.from(store.keys())[i],
    },
    dispatchEvent() {},
  };
  sandbox.window = sandbox;
  runInNewContext(code, sandbox);
  return { cs: sandbox.CredentialsSync, store };
}

for (const pass of ['', 'correct horse battery']) {
  test(`credentials file round-trip (${pass ? 'locked' : 'one click'})`, async () => {
    const a = makeSandbox({ geminiApiKey: 'k1', gcalClientId: 'cid', other: 'x' });
    const text = await a.cs.buildFile(pass);
    assert.equal(text.includes('k1'), !pass);
    const b = makeSandbox();
    const count = await b.cs.openFile(b.cs.parseFile(text), pass);
    assert.equal(count, 2);
    assert.equal(b.store.get('geminiApiKey'), 'k1');
    assert.equal(b.store.has('other'), false);
  });
}

test('rejects foreign files', () => {
  const { cs } = makeSandbox();
  assert.throws(() => cs.parseFile('{"a":1}'));
  assert.throws(() => cs.parseFile('nope'));
});
