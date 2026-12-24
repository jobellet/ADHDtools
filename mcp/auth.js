// auth.js — one-time Google sign-in for the MCP server (OAuth "installed app" flow with PKCE).
// Local machine (default): opens Google in your browser, receives the answer on
// http://127.0.0.1:<random port>, and saves a refresh token in ~/.config/adhd-tools-mcp/credentials.json (mode 600).
// Remote machine / agent VM without a local browser (--manual):
//   node mcp/server.js auth --manual [--client-file <google.json> | --keys-file <file.adhdkeys>]
//   node mcp/server.js auth --manual --start [--json] [--client-file ... | --keys-file ...]
//   node mcp/server.js auth --manual --finish            (reads the redirect URL from stdin)
// Local usage:
//   node mcp/server.js auth --client-id <ID> --client-secret <SECRET> [--print-env]
//   node mcp/server.js auth                              (reuses the saved ID and secret)
// The Client ID must be a "Desktop app" OAuth client in the SAME Google Cloud project as the
// Client ID saved in the web app: only then can both see the same private Drive app folder.
import { createServer } from 'node:http';
import { createDecipheriv, createHash, pbkdf2Sync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DRIVE_SCOPE, BACKUP_FILENAME, credentialsPath, saveCredentials, loadCredentials,
  createDriveStore, help, signInError,
} from './store.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const HELP_PAGE = help('when-you-sign-in-npm-run-mcpauth');
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const LOCAL_TIMEOUT_MS = 5 * 60_000;
const MANUAL_TTL_MS = 10 * 60_000;

function arg(args, name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const cmdArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try { spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* print only */ }
}

export function pendingAuthPath(env = process.env) {
  return join(dirname(credentialsPath(env)), 'auth-pending.json');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// Decrypt an AES-256-GCM + PBKDF2-SHA256 payload from a locked .adhdkeys file (services/credentials-sync.js format).
export function decryptKeysPayload(payload, passphrase) {
  if (!payload || typeof payload !== 'object' || !payload.salt || !payload.iv || !payload.data) {
    throw new Error(`This .adhdkeys file is corrupted. ${help('keys-file-error')}`);
  }
  const iter = Number(payload.iter) || 310000;
  const salt = Buffer.from(payload.salt, 'base64');
  const iv = Buffer.from(payload.iv, 'base64');
  const raw = Buffer.from(payload.data, 'base64');
  if (raw.length < 17) {
    throw new Error(`This .adhdkeys file is corrupted. ${help('keys-file-error')}`);
  }
  const ciphertext = raw.subarray(0, raw.length - 16);
  const authTag = raw.subarray(raw.length - 16);
  const key = pbkdf2Sync(String(passphrase), salt, iter, 32, 'sha256');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(`Could not unlock the .adhdkeys file: wrong passphrase or corrupted file. ${help('keys-file-error')}`);
  }
}

// Load { clientId, clientSecret } from a Google Cloud Console downloaded JSON file (client_secret_*.json).
export async function loadClientFromFile(filePath) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    throw new Error(`Could not read client file "${filePath}". Check the path and JSON format. ${help('keys-file-error')}`);
  }
  if (parsed?.web && !parsed?.installed) {
    throw new Error(`This file is a "Web application" client. The bridge needs a "Desktop app" client. ${help('redirect-uri-mismatch')}`);
  }
  const src = parsed?.installed || parsed;
  const clientId = String(src?.client_id || '').trim();
  const clientSecret = String(src?.client_secret || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error(`Client file "${filePath}" does not contain client_id and client_secret. ${help('keys-file-error')}`);
  }
  return { clientId, clientSecret };
}

// Load { clientId, clientSecret } from an ADHD Tools .adhdkeys file (v3 plain/locked or v1/v2).
export async function loadClientFromKeysFile(filePath, { passphrase = '', promptPassphrase } = {}) {
  let bundle;
  try {
    bundle = JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    throw new Error(`Could not read .adhdkeys file "${filePath}". ${help('keys-file-error')}`);
  }
  if (!bundle || bundle.app !== 'ADHDtools' || !(bundle.payload || bundle.credentials)) {
    throw new Error(`"${filePath}" is not an ADHD Tools .adhdkeys file. ${help('keys-file-error')}`);
  }
  let content;
  if (bundle.credentials) {
    content = bundle.credentials;
  } else {
    let pass = passphrase;
    if (!pass && promptPassphrase) pass = await promptPassphrase();
    if (!pass) {
      throw new Error(`This .adhdkeys file is locked and needs a passphrase. ${help('keys-file-error')}`);
    }
    try {
      content = JSON.parse(decryptKeysPayload(bundle.payload, pass));
    } catch (err) {
      if (err.message.includes('Fix:')) throw err;
      throw new Error(`Could not unlock the .adhdkeys file. ${help('keys-file-error')}`);
    }
  }
  let clientId = '';
  let clientSecret = '';
  if (String(bundle.version) === '3') {
    clientId = String(content?.google?.native?.clientId || '').trim();
    clientSecret = String(content?.google?.native?.clientSecret || '').trim();
  } else {
    clientId = String(content?.gcalNativeClientId || content?.gcalClientId || '').trim();
    clientSecret = String(content?.gcalNativeClientSecret || content?.gcalClientSecret || '').trim();
  }
  if (!clientId || !clientSecret) {
    throw new Error(`This .adhdkeys file has no "Desktop app" Google client (only a Web client?). Run "npm run keys:file -- --lock" on your computer. ${help('keys-file-error')}`);
  }
  return { clientId, clientSecret };
}

// Parse the pasted redirect URL in manual mode and strictly verify the anti-CSRF state.
// Never includes the pasted URL or authorization code in any error message.
export function parseManualRedirect(rawInput, expectedState) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error(`No redirect URL received. Copy the full address from your browser bar (starting with http://127.0.0.1:…) and paste it. ${help('manual-auth-state-mismatch')}`);
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Expected the full redirect URL from your browser address bar (starting with http://127.0.0.1:…), not a bare code, so the anti-CSRF state can be checked. ${help('manual-auth-state-mismatch')}`);
  }
  const error = url.searchParams.get('error');
  if (error) {
    throw new Error(error === 'access_denied'
      ? `access_denied. ${help('access-blocked-test-user')}`
      : `Google returned an error (${error}). ${help('when-you-sign-in-npm-run-mcpauth')}`);
  }
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (!state || !safeEqual(state, expectedState)) {
    throw new Error(`The anti-CSRF state in the pasted URL does not match this sign-in session. Make sure you copied the full URL from the latest sign-in link. ${help('manual-auth-state-mismatch')}`);
  }
  if (!code) {
    throw new Error(`No authorization code found in the pasted URL. Copy the full address from your browser bar after clicking Continue. ${help('manual-auth-state-mismatch')}`);
  }
  return { code };
}

function buildAuthUrl({ clientId, redirectUri, challenge, state }) {
  const url = new URL(AUTH_URL);
  Object.entries({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: DRIVE_SCOPE,
    access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256', state,
  }).forEach(([k, v]) => url.searchParams.set(k, v));
  return url.toString();
}

function readLineFromStream(input, { timeoutMs = 0, hidden = false, promptText = '', output = process.stderr } = {}) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const finish = (fn, val) => {
      if (timer) clearTimeout(timer);
      fn(val);
    };
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        input.pause?.();
        finish(reject, new Error(`timed out after ${Math.round(timeoutMs / 60_000)} minutes. ${help('manual-auth-expired')}`));
      }, timeoutMs);
      timer.unref?.();
    }
    if (promptText && input.isTTY) output.write(promptText);
    if (hidden && input.isTTY && typeof input.setRawMode === 'function') {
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
            finish(resolve, value);
            return;
          }
          if (c === '\u0003') {
            input.removeListener('data', onData);
            input.setRawMode(Boolean(wasRaw));
            input.pause();
            output.write('\n');
            finish(reject, new Error(`Sign-in cancelled. ${help('auth-timeout')}`));
            return;
          }
          if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
          else value += c;
        }
      };
      input.on('data', onData);
      return;
    }
    let buf = '';
    const onData = chunk => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        cleanup();
        finish(resolve, buf.slice(0, nl).replace(/\r$/, ''));
      }
    };
    const onEnd = () => {
      cleanup();
      finish(resolve, buf.replace(/\r?\n$/, ''));
    };
    const onError = err => {
      cleanup();
      finish(reject, err);
    };
    const cleanup = () => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.removeListener('error', onError);
      input.pause?.();
    };
    input.resume?.();
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
  });
}

async function savePendingAuth(pending, env) {
  const file = pendingAuthPath(env);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(pending, null, 2), { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {});
  return file;
}

async function loadPendingAuth(env) {
  const file = pendingAuthPath(env);
  if (!existsSync(file)) return null;
  return JSON.parse(await readFile(file, 'utf8'));
}

async function removePendingAuth(env) {
  const file = pendingAuthPath(env);
  if (existsSync(file)) await unlink(file).catch(() => {});
}

export async function runAuth(args, opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || fetch;
  const tokenUrl = opts.tokenUrl || TOKEN_URL;
  const stdin = opts.stdin || process.stdin;
  const stderr = opts.stderr || process.stderr;
  const stdout = opts.stdout || process.stdout;
  const now = opts.now || (() => Date.now());
  const manualTtlMs = opts.manualTtlMs || MANUAL_TTL_MS;
  const errOut = msg => stderr.write(`${msg}\n`);
  const fail = (msg, exitCode = 1) => {
    errOut(msg);
    if (opts.throwOnError) {
      const err = new Error(msg);
      err.exitCode = exitCode;
      throw err;
    }
    process.exit(exitCode);
  };

  const manual = args.includes('--manual');
  const isStart = args.includes('--start');
  const isFinish = args.includes('--finish');
  const asJson = args.includes('--json');

  if ((isStart || isFinish) && !manual) {
    return fail(`--start and --finish require --manual. ${help('auth-usage')}`, 2);
  }
  if (isStart && isFinish) {
    return fail(`Use either --start or --finish, not both. ${help('auth-usage')}`, 2);
  }
  if (manual && isFinish) {
    const pendingCheck = await loadPendingAuth(env).catch(() => null);
    if (!pendingCheck) {
      return fail(`No pending manual sign-in session found. Start one first with: node mcp/server.js auth --manual --start ${help('manual-auth-no-pending')}`, 1);
    }
  }

  // Signing in again (e.g. every 7 days in Testing): reuse the saved ID and secret.
  const saved = await loadCredentials(env).catch(() => null);
  let clientId = arg(args, 'client-id');
  let clientSecret = arg(args, 'client-secret');
  const clientFile = arg(args, 'client-file');
  const keysFile = arg(args, 'keys-file');
  let importedFromFile = false;

  if (clientFile) {
    try {
      const loaded = await loadClientFromFile(clientFile);
      clientId = clientId || loaded.clientId;
      clientSecret = clientSecret || loaded.clientSecret;
      importedFromFile = true;
    } catch (err) {
      return fail(err.message, 2);
    }
  } else if (keysFile) {
    try {
      const loaded = await loadClientFromKeysFile(keysFile, {
        passphrase: env.ADHD_KEYS_PASSPHRASE || '',
        promptPassphrase: () => readLineFromStream(stdin, {
          hidden: true,
          promptText: 'Passphrase to unlock .adhdkeys file: ',
          output: stderr,
        }),
      });
      clientId = clientId || loaded.clientId;
      clientSecret = clientSecret || loaded.clientSecret;
      importedFromFile = true;
    } catch (err) {
      return fail(err.message, 2);
    }
  }

  clientId = (clientId || env.GOOGLE_CLIENT_ID || saved?.client_id || '').trim();
  clientSecret = (clientSecret || env.GOOGLE_CLIENT_SECRET || saved?.client_secret || '').trim();

  if (!clientId || !clientSecret) {
    return fail(`Usage: npm run mcp:auth -- --client-id <ID> --client-secret <SECRET>\n`
      + `Or on a remote machine: node mcp/server.js auth --manual --keys-file <file.adhdkeys>\n${help('auth-usage')}`, 2);
  }
  if (!/\.apps\.googleusercontent\.com$/.test(clientId)) {
    return fail(`This does not look like a Client ID (it ends with .apps.googleusercontent.com). ${help('invalid-client')}`, 2);
  }

  // Persist the client pair (mode 600) when imported from a file or starting a 2-step manual flow,
  // so retries / --finish never need the file or passphrase again (preserving any existing refresh_token).
  if (importedFromFile || (manual && isStart)) {
    const partial = { ...(saved || {}), client_id: clientId, client_secret: clientSecret };
    await saveCredentials(partial, env);
    if (importedFromFile) {
      errOut(`Loaded Desktop client from ${clientFile || keysFile} (saved in ${credentialsPath(env)}, mode 600). You can delete the transfer file now.`);
    }
  }

  let exchange;

  if (manual && isStart) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(16).toString('hex');
    const port = randomInt(10000, 60000);
    const redirectUri = `http://127.0.0.1:${port}`;
    const createdAt = now();
    const expiresAt = createdAt + manualTtlMs;
    const authUrl = buildAuthUrl({ clientId, redirectUri, challenge, state });
    await savePendingAuth({ state, verifier, redirect_uri: redirectUri, createdAt, expiresAt }, env);
    if (asJson) {
      stdout.write(`${JSON.stringify({
        authUrl,
        expiresAt: new Date(expiresAt).toISOString(),
        instructions: 'Open authUrl in your browser, approve access, then copy the full http://127.0.0.1:... URL from the address bar (the connection error page is expected) and pipe it to: node mcp/server.js auth --manual --finish',
      }, null, 2)}\n`);
    } else {
      errOut(`\nOpen this link in your browser (on your phone or computer):\n\n${authUrl}\n`
        + `\nAfter clicking Continue, your browser will show "This site can't be reached" on 127.0.0.1 — that is expected.`
        + `\nCopy the FULL URL from your browser's address bar and finish within ${Math.round(manualTtlMs / 60_000)} minutes:`
        + `\n  printf '%s\\n' '<PASTE_FULL_URL>' | node mcp/server.js auth --manual --finish\n`);
    }
    return { status: 'pending', authUrl, expiresAt };
  }

  if (manual && isFinish) {
    const pending = await loadPendingAuth(env).catch(() => null);
    if (!pending) {
      return fail(`No pending manual sign-in session found. Start one first with: node mcp/server.js auth --manual --start ${help('manual-auth-no-pending')}`, 1);
    }
    if (now() > pending.expiresAt) {
      await removePendingAuth(env);
      return fail(`Manual sign-in session expired. Start a fresh one with: node mcp/server.js auth --manual --start ${help('manual-auth-expired')}`, 1);
    }
    let pasted;
    try {
      pasted = await readLineFromStream(stdin, {
        promptText: 'Paste the full http://127.0.0.1:… redirect URL from your browser: ',
        output: stderr,
      });
    } catch (err) {
      return fail(`Sign-in failed: ${err.message}`, 1);
    }
    let parsed;
    try {
      parsed = parseManualRedirect(pasted, pending.state);
    } catch (err) {
      // Keep auth-pending.json so the user can retry pasting the right URL without restarting --start.
      return fail(`Sign-in failed: ${err.message}`, 1);
    }
    await removePendingAuth(env);
    exchange = { code: parsed.code, redirectUri: pending.redirect_uri, verifier: pending.verifier };
  } else if (manual) {
    // Single-command interactive manual mode.
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(16).toString('hex');
    const port = randomInt(10000, 60000);
    const redirectUri = `http://127.0.0.1:${port}`;
    const authUrl = buildAuthUrl({ clientId, redirectUri, challenge, state });
    errOut(`\nOpen this link in your browser (on your phone or computer):\n\n${authUrl}\n`
      + `\nAfter clicking Continue, your browser will show "This site can't be reached" on 127.0.0.1 — that is expected.`
      + `\nCopy the FULL URL from your browser's address bar and paste it below (expires in ${Math.round(manualTtlMs / 60_000)} minutes).`
      + `\nProblems on the Google page? ${HELP_PAGE}\n`);
    let pasted;
    try {
      pasted = await readLineFromStream(stdin, {
        timeoutMs: manualTtlMs,
        promptText: 'Redirect URL: ',
        output: stderr,
      });
    } catch (err) {
      return fail(`Sign-in failed: ${err.message}`, 1);
    }
    let parsed;
    try {
      parsed = parseManualRedirect(pasted, state);
    } catch (err) {
      return fail(`Sign-in failed: ${err.message}`, 1);
    }
    exchange = { code: parsed.code, redirectUri, verifier };
  } else {
    // Default local loopback flow (unchanged behavior).
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(16).toString('hex');

    let localResult;
    try {
      localResult = await new Promise((resolve, reject) => {
        const server = createServer((req, res) => {
          const url = new URL(req.url, 'http://127.0.0.1');
          if (url.pathname !== '/') { res.writeHead(404).end(); return; }
          const ok = safeEqual(url.searchParams.get('state'), state) && Boolean(url.searchParams.get('code'));
          res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' })
            .end(ok ? '<p>Done. You can close this tab and go back to the terminal.</p>' : `<p>Sign-in failed: ${url.searchParams.get('error') || 'unknown'}.</p><p><a href="${HELP_PAGE.replace('Fix: ', '')}">How to fix it</a></p>`);
          const redirectUri = server.redirectUri;
          server.close();
          if (ok) resolve({ code: url.searchParams.get('code'), redirectUri });
          else {
            const error = url.searchParams.get('error') || 'sign-in failed';
            reject(new Error(error === 'access_denied' ? `access_denied. ${help('access-blocked-test-user')}` : error));
          }
        });
        server.listen(0, '127.0.0.1', () => {
          const redirectUri = `http://127.0.0.1:${server.address().port}`;
          const url = buildAuthUrl({ clientId, redirectUri, challenge, state });
          errOut(`\nOpen this link to let the assistant use the app's private Drive folder`
            + ` (if no page opens, copy it into your browser):\n\n${url}\n`
            + `\nWaiting up to 5 minutes. Problems on the Google page? ${HELP_PAGE}\n`);
          if (!opts.noOpenBrowser) openBrowser(url);
          server.redirectUri = redirectUri;
        });
        setTimeout(() => { server.close(); reject(new Error(`timed out after 5 minutes. ${help('auth-timeout')}`)); }, LOCAL_TIMEOUT_MS).unref();
      });
    } catch (err) {
      return fail(`Sign-in failed: ${err.message}`, 1);
    }
    exchange = { code: localResult.code, redirectUri: localResult.redirectUri, verifier };
  }

  const resp = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: exchange.code,
      redirect_uri: exchange.redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: exchange.verifier,
    }),
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const errCode = body.error || resp.status;
    if (manual && errCode === 'invalid_grant') {
      return fail(`The authorization code expired or was already used. Start a fresh sign-in with "node mcp/server.js auth --manual${isFinish ? ' --start' : ''}" (your client settings are already saved). ${help('manual-auth-expired')}`, 1);
    }
    return fail(`${signInError(errCode)}${body.error_description ? ` (${body.error_description})` : ''}`, 1);
  }
  if (!body.refresh_token) {
    return fail(`Google did not return a refresh token. ${help('no-refresh-token')}`, 1);
  }
  const creds = { client_id: clientId, client_secret: clientSecret, refresh_token: body.refresh_token };
  const file = await saveCredentials(creds, env);
  errOut(`Saved to ${file}`);

  if (!opts.skipDriveCheck) {
    const backup = await createDriveStore(creds, { fetchImpl }).readJson(BACKUP_FILENAME).catch(err => ({ error: err.message }));
    if (backup?.error) errOut(`Warning: could not read Drive: ${backup.error}`);
    else if (!backup) errOut(`Connected, but no app backup found yet. In the app: More → About → Sync Across Devices → Back up now. Same Google account? Same Google Cloud project? ${help('no-backup')}`);
    else errOut(`Connected. Found the app backup from ${backup.data?.metadata?.exportedAt || 'an unknown date'}.`);
  }

  if (args.includes('--print-env')) {
    stdout.write(`GOOGLE_CLIENT_ID=${clientId}\nGOOGLE_CLIENT_SECRET=${clientSecret}\nGOOGLE_REFRESH_TOKEN=${body.refresh_token}\n`);
  }
  return { status: 'connected', file };
}
