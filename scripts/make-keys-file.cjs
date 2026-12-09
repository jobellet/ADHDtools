#!/usr/bin/env node
// make-keys-file.cjs — `npm run keys:file`
// Writes a .adhdkeys file (services/credentials-sync.js, format v3) with the "Desktop app" Google
// client already on this computer (~/.config/adhd-tools-mcp/credentials.json, made by
// `npm run mcp:auth`). Load the file in the Android, iOS or desktop app: Settings → Credentials file →
// Load credentials file. The browser's "Web application" Client ID can be added with --web <id>.
// The refresh token is never copied: each device signs in once.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function credentialsPath(env = process.env) {
  return env.ADHD_MCP_CREDENTIALS
    || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'adhd-tools-mcp', 'credentials.json');
}

function buildKeysFile({ nativeId, nativeSecret, webId, now = new Date() }) {
  const google = {};
  if (nativeId && nativeSecret) google.native = { clientId: nativeId, clientSecret: nativeSecret };
  if (webId) google.web = { clientId: webId };
  if (!google.native && !google.web) throw new Error('No Google client to write.');
  return JSON.stringify({ app: 'ADHDtools', version: '3', createdAt: now.toISOString(), credentials: { keys: {}, google } }, null, 2);
}

function main() {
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
  const now = new Date();
  const out = path.resolve(arg('out') || `adhd-keys-${now.toISOString().slice(0, 10)}.adhdkeys`);
  fs.writeFileSync(out, buildKeysFile({ nativeId, nativeSecret, webId, now }), { mode: 0o600 });
  console.log(`Saved ${out}\n`
    + `  Desktop app client: ${nativeId}\n`
    + `  Web client:         ${webId || '(none — add one with --web <id> to use the same file in a browser)'}\n\n`
    + 'Send it to your phone (Drive, cable, Signal…), then in the app: More → Settings → Credentials file →\n'
    + 'Load credentials file, and Connect & Sync. The file is not locked: keep it private, delete it after use.');
}

if (require.main === module) main();
module.exports = { buildKeysFile, credentialsPath };
