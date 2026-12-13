#!/usr/bin/env node
// make-keys-file.cjs — `npm run keys:file`
// Writes a .adhdkeys file (services/credentials-sync.js, format v3) with the "Desktop app" Google
// client already on this computer (~/.config/adhd-tools-mcp/credentials.json, made by
// `npm run mcp:auth`). Load the file in the Android, iOS or desktop app: Settings → Credentials file →
// Load credentials file. The browser's "Web application" Client ID can be added with --web <id>.
// The refresh token is never copied: each device signs in once.
// Pass --lock to encrypt the file with a passphrase (AES-256-GCM + PBKDF2-SHA256, 310,000 iterations),
// compatible with both the app (services/credentials-sync.js) and `node mcp/server.js auth --keys-file`.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ITER = 310000;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function credentialsPath(env = process.env) {
  return env.ADHD_MCP_CREDENTIALS
    || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'adhd-tools-mcp', 'credentials.json');
}

function encryptPayload(plain, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(passphrase, salt, ITER, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return {
    alg: 'AES-256-GCM+PBKDF2-SHA256',
    iter: ITER,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function buildKeysFile({ nativeId, nativeSecret, webId, passphrase = '', now = new Date() }) {
  const google = {};
  if (nativeId && nativeSecret) google.native = { clientId: nativeId, clientSecret: nativeSecret };
  if (webId) google.web = { clientId: webId };
  if (!google.native && !google.web) throw new Error('No Google client to write.');
  const content = { keys: {}, google };
  const head = { app: 'ADHDtools', version: '3', createdAt: now.toISOString() };
  if (passphrase) head.payload = encryptPayload(JSON.stringify(content), passphrase);
  else head.credentials = content;
  return JSON.stringify(head, null, 2);
}

function readHiddenLine(promptText) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const output = process.stderr;
    if (!input.isTTY) {
      let data = '';
      input.setEncoding('utf8');
      input.on('data', chunk => { data += chunk; });
      input.on('end', () => resolve(data.split(/\r?\n/)[0] || ''));
      input.on('error', reject);
      return;
    }
    output.write(promptText);
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    let value = '';
    const onData = ch => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          input.removeListener('data', onData);
          input.setRawMode(Boolean(wasRaw));
          input.pause();
          output.write('\n');
          resolve(value);
          return;
        }
        if (c === '\u0003') {
          input.removeListener('data', onData);
          input.setRawMode(Boolean(wasRaw));
          input.pause();
          output.write('\n');
          reject(new Error('Cancelled.'));
          return;
        }
        if (c === '\u007f' || c === '\b') {
          value = value.slice(0, -1);
        } else {
          value += c;
        }
      }
    };
    input.on('data', onData);
  });
}

async function main() {
  const file = credentialsPath();
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    console.error(`No Google "Desktop app" client found in ${file}.\n`
      + 'Create it once with: npm run mcp:auth -- --client-id <ID> --client-secret <SECRET>\n'
      + '(guide: docs/android.md → Connect Google).');
    process.exit(1);
  }
  const nativeId = String(saved.client_id || '').trim();
  const nativeSecret = String(saved.client_secret || '').trim();
  if (!nativeId.endsWith('.apps.googleusercontent.com') || !nativeSecret) {
    console.error(`${file} has no valid client_id / client_secret. Run npm run mcp:auth again.`);
    process.exit(1);
  }
  const webId = (arg('web') || '').trim();
  const lock = process.argv.includes('--lock');
  let passphrase = '';
  if (lock) {
    passphrase = process.env.ADHD_KEYS_PASSPHRASE || '';
    if (!passphrase) {
      try {
        passphrase = await readHiddenLine('Passphrase to lock the .adhdkeys file (use 4+ random words): ');
        if (process.stdin.isTTY) {
          const confirm = await readHiddenLine('Confirm passphrase: ');
          if (passphrase !== confirm) {
            console.error('Passphrases do not match.');
            process.exit(1);
          }
        }
      } catch (err) {
        console.error(err.message);
        process.exit(1);
      }
    }
    if (!passphrase) {
      console.error('Empty passphrase: pass a non-empty passphrase with --lock.');
      process.exit(1);
    }
  }
  const now = new Date();
  const out = path.resolve(arg('out') || `adhd-keys-${now.toISOString().slice(0, 10)}.adhdkeys`);
  fs.writeFileSync(out, buildKeysFile({ nativeId, nativeSecret, webId, passphrase, now }), { mode: 0o600 });
  console.log(`Saved ${out}${lock ? ' (encrypted with AES-256-GCM + PBKDF2-SHA256)' : ''}\n`
    + `  Desktop app client: ${nativeId}\n`
    + `  Web client:         ${webId || '(none — add one with --web <id> to use the same file in a browser)'}\n\n`
    + (lock
      ? 'Transfer this file to your phone or remote VM, and share the passphrase over a SEPARATE channel.\n'
        + 'On a remote VM: node mcp/server.js auth --manual --keys-file <file>.adhdkeys\n'
        + 'In the app:     More → Settings → Credentials file → Load credentials file.'
      : 'Send it to your phone (Drive, cable, Signal…), then in the app: More → Settings → Credentials file →\n'
        + 'Load credentials file, and Connect & Sync. The file is not locked: keep it private, delete it after use.\n'
        + 'Tip: pass --lock to encrypt the file with a passphrase before sending it to a remote machine.'));
}

if (require.main === module) main();
module.exports = { buildKeysFile, encryptPayload, credentialsPath };
