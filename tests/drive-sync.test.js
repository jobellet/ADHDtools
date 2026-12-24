// Drive sync: this device never overwrites the backup of another device it could not read.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const code = readFileSync('services/drive-sync.js', 'utf8');

function setup({ downloadOk = true, mergeFails = false } = {}) {
  const uploads = [];
  const store = new Map([['driveLastBackupAt', '1']]);
  const reply = (ok, body) => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => '' });
  const sandbox = {
    console: { warn() {}, error() {}, log() {} },
    Date, JSON, Number, Object, URL, Blob, FormData, setTimeout, clearTimeout, setInterval, clearInterval,
    document: { addEventListener() {}, getElementById: () => null, visibilityState: 'visible' },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    addEventListener() {},
    dispatchEvent() {},
    Event: class {},
    CustomEvent: class {},
    GoogleAuth: { getClientId: () => 'client', getAccessToken: async () => 'token' },
    DataManager: {
      collectAllData: () => ({ metadata: {} }),
      mergeFromBackup: async () => {
        if (mergeFails) throw new Error('merge failed');
        return { updates: {}, added: 0, updated: 0 };
      },
    },
    fetch: async (url, opts = {}) => {
      if (opts.method === 'PATCH' || opts.method === 'POST') {
        uploads.push(String(url));
        return reply(true, { id: 'f', modifiedTime: new Date().toISOString() });
      }
      if (String(url).includes('alt=media')) return reply(downloadOk, { metadata: {} });
      return reply(true, { files: [{ id: 'f', modifiedTime: new Date().toISOString() }] });
    },
  };
  sandbox.window = sandbox;
  runInNewContext(code, sandbox);
  return { sync: sandbox.DriveSync, uploads };
}

describe('Drive sync: automatic backup', () => {
  it('pulls the newer backup, then uploads', async () => {
    const { sync, uploads } = setup();
    await sync.maybeAutoBackup();
    assert.equal(uploads.length, 1);
  });

  it('does not upload when the newer backup cannot be downloaded or merged', async () => {
    for (const failure of [{ downloadOk: false }, { mergeFails: true }]) {
      const { sync, uploads } = setup(failure);
      await sync.maybeAutoBackup();
      assert.equal(uploads.length, 0, JSON.stringify(failure));
    }
  });
});
