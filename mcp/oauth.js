// oauth.js — optional self-hosted OAuth 2.1 (RFC 9728 + RFC 8414 + PKCE S256 + DCR)
// Enabled only when ADHD_MCP_PUBLIC_URL is set on the HTTP server. Zero dependencies.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALL_SCOPES = ['read', 'tasks:write', 'routines:write', 'events:write', 'write'];

function b64u(buf) {
  return Buffer.from(buf).toString('base64url');
}

function unb64u(str) {
  return Buffer.from(String(str), 'base64url').toString('utf8');
}

function safeEq(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

function htmlEscape(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function createOAuthHandler({ publicUrl, secret, tokenTtlSeconds = 86400 } = {}) {
  const issuer = String(publicUrl || '').replace(/\/+$/, '');
  if (!issuer || !secret || secret.length < 24) return null;
  const resourceUri = `${issuer}/mcp`;
  const signingKey = createHash('sha256').update(`adhd-oauth:${secret}`).digest();

  const clients = new Map(); // client_id -> { redirect_uris }
  const codes = new Map(); // code -> { clientId, redirectUri, challenge, resource, scopes, expiresAt }

  function signToken(payload) {
    const body = b64u(JSON.stringify(payload));
    const sig = b64u(createHmac('sha256', signingKey).update(body).digest());
    return `${body}.${sig}`;
  }

  function verifyToken(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const [body, sig] = token.split('.');
    const expected = b64u(createHmac('sha256', signingKey).update(body).digest());
    if (!safeEq(sig, expected)) return null;
    try {
      const payload = JSON.parse(unb64u(body));
      if (!payload || typeof payload !== 'object') return null;
      if (payload.exp && Date.now() > payload.exp * 1000) return null;
      if (payload.aud && payload.aud !== resourceUri && payload.aud !== issuer) return null;
      return { scopes: Array.isArray(payload.scopes) ? payload.scopes : ['read'] };
    } catch {
      return null;
    }
  }

  function allowedRedirect(clientId, redirectUri) {
    try {
      const u = new URL(redirectUri);
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))) {
        return false;
      }
      const reg = clients.get(clientId);
      if (reg?.redirect_uris?.length) return reg.redirect_uris.includes(redirectUri);
      return true;
    } catch {
      return false;
    }
  }

  function wwwAuthenticate() {
    return `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`;
  }

  async function readText(req) {
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > 64_000) throw new Error('Payload too large');
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function handle(req, res, url) {
    const p = url.pathname;
    if ((p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        resource: resourceUri,
        authorization_servers: [issuer],
        scopes_supported: ALL_SCOPES,
        bearer_methods_supported: ['header'],
      }));
      return true;
    }

    if ((p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/oauth/token`,
        registration_endpoint: `${issuer}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        scopes_supported: ALL_SCOPES,
      }));
      return true;
    }

    if (p === '/oauth/register' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readText(req)); } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_client_metadata' }));
        return true;
      }
      const redirectUris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.filter(u => typeof u === 'string') : [];
      if (!redirectUris.length) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_redirect_uri' }));
        return true;
      }
      if (clients.size > 200) clients.clear();
      const clientId = `adhd_${b64u(randomBytes(12))}`;
      clients.set(clientId, { redirect_uris: redirectUris, client_name: String(body.client_name || 'AI Client') });
      res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        client_id: clientId,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: 'none',
      }));
      return true;
    }

    if (p === '/oauth/authorize' && req.method === 'GET') {
      const clientId = url.searchParams.get('client_id') || '';
      const redirectUri = url.searchParams.get('redirect_uri') || '';
      const state = url.searchParams.get('state') || '';
      const challenge = url.searchParams.get('code_challenge') || '';
      const method = url.searchParams.get('code_challenge_method') || '';
      const resource = url.searchParams.get('resource') || resourceUri;
      const scope = url.searchParams.get('scope') || 'read tasks:write routines:write events:write';
      if (!clientId || !allowedRedirect(clientId, redirectUri) || !challenge || method !== 'S256') {
        res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Invalid OAuth authorize parameters (requires client_id, valid redirect_uri, PKCE S256).');
        return true;
      }
      const requested = new Set(scope.split(/\s+/).filter(Boolean));
      const boxes = ['read', 'tasks:write', 'routines:write', 'events:write']
        .map(s => `<label style="display:block;margin:6px 0"><input type="checkbox" name="scope" value="${s}" ${requested.has(s) || requested.has('write') || s === 'read' ? 'checked' : ''}> <code>${s}</code></label>`)
        .join('');
      const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;max-width:440px;margin:40px auto;padding:16px">
<h2>Authorize AI Assistant</h2>
<p>Client <code>${htmlEscape(clientId)}</code> wants access to your ADHD Tools Hub.</p>
<form method="POST" action="/oauth/authorize">
<input type="hidden" name="client_id" value="${htmlEscape(clientId)}">
<input type="hidden" name="redirect_uri" value="${htmlEscape(redirectUri)}">
<input type="hidden" name="state" value="${htmlEscape(state)}">
<input type="hidden" name="code_challenge" value="${htmlEscape(challenge)}">
<input type="hidden" name="resource" value="${htmlEscape(resource)}">
<fieldset style="margin:12px 0"><legend>Permissions</legend>${boxes}</fieldset>
<label style="display:block;margin:12px 0">Server secret (<code>ADHD_MCP_TOKEN</code>):<br>
<input type="password" name="secret" required style="width:100%;padding:8px;margin-top:4px"></label>
<button type="submit" style="padding:10px 16px;font-weight:600">Approve</button>
</form></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      return true;
    }

    if (p === '/oauth/authorize' && req.method === 'POST') {
      const form = new URLSearchParams(await readText(req));
      const clientId = form.get('client_id') || '';
      const redirectUri = form.get('redirect_uri') || '';
      const state = form.get('state') || '';
      const challenge = form.get('code_challenge') || '';
      const resource = form.get('resource') || resourceUri;
      const provided = form.get('secret') || '';
      const chosenScopes = form.getAll('scope').filter(s => ALL_SCOPES.includes(s));
      if (!allowedRedirect(clientId, redirectUri) || !challenge) {
        res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Invalid authorization request.');
        return true;
      }
      if (!safeEq(provided, secret)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Invalid server secret.');
        return true;
      }
      const code = b64u(randomBytes(24));
      codes.set(code, {
        clientId,
        redirectUri,
        challenge,
        resource,
        scopes: chosenScopes.length ? chosenScopes : ['read'],
        expiresAt: Date.now() + 5 * 60_000,
      });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      if (state) target.searchParams.set('state', state);
      res.writeHead(302, { Location: target.toString() }).end();
      return true;
    }

    if (p === '/oauth/token' && req.method === 'POST') {
      const form = new URLSearchParams(await readText(req));
      const grantType = form.get('grant_type');
      const code = form.get('code') || '';
      const redirectUri = form.get('redirect_uri') || '';
      const verifier = form.get('code_verifier') || '';
      const resource = form.get('resource') || '';
      if (grantType !== 'authorization_code') {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unsupported_grant_type' }));
        return true;
      }
      const entry = codes.get(code);
      codes.delete(code);
      if (!entry || Date.now() > entry.expiresAt || entry.redirectUri !== redirectUri) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
        return true;
      }
      const computed = b64u(createHash('sha256').update(verifier).digest());
      if (!safeEq(computed, entry.challenge)) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant', error_description: 'PKCE verification failed' }));
        return true;
      }
      if (resource && resource !== resourceUri && resource !== issuer) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_target' }));
        return true;
      }
      const exp = Math.floor(Date.now() / 1000) + tokenTtlSeconds;
      const accessToken = signToken({ aud: resource || entry.resource || resourceUri, scopes: entry.scopes, exp });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: tokenTtlSeconds,
        scope: entry.scopes.join(' '),
      }));
      return true;
    }

    return false;
  }

  return { handle, verifyToken, wwwAuthenticate, resourceUri, issuer };
}
