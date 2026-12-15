// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
'use strict';
/**
 * Minimal OIDC provider for tests (authorization code + PKCE), behaves like authentik:
 * discovery, authorize (login form), token (checks client_secret, redirect_uri, PKCE),
 * userinfo (incl. groups), end session.
 */
const http = require('node:http');
const crypto = require('node:crypto');

const ISSUER = (process.env.ISSUER || 'http://oidc:9000/application/o/sd-uploader').replace(/\/$/, '');
const CLIENT_ID = process.env.CLIENT_ID || 'sdu-client';
const CLIENT_SECRET = process.env.CLIENT_SECRET || 'sdu-secret';
const PORT = parseInt(process.env.PORT || '9000', 10);
const base = new URL(ISSUER).pathname; // /application/o/sd-uploader

const USERS = {
  alice: { sub: 'u-alice-1', name: 'Alice Example', email: 'alice@example.com', groups: ['uploader'] },
  bob: { sub: 'u-bob-2', name: 'Bob Example', email: 'bob@example.com', groups: ['uploader', 'family'] },
  carol: { sub: 'u-carol-3', name: 'Carol NoAccess', email: 'carol@example.com', groups: ['guests'] },
};
const codes = new Map();
const tokens = new Map();
const b64u = (x) => Buffer.from(x).toString('base64url');
const jwt = (claims) => `${b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64u(JSON.stringify(claims))}.${crypto.createHmac('sha256', CLIENT_SECRET).update('x').digest('base64url')}`;
const send = (res, s, o) => { const b = JSON.stringify(o); res.writeHead(s, { 'content-type': 'application/json' }); res.end(b); };
const body = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString())); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/$/, '');

  if (p === base + '/.well-known/openid-configuration') {
    return send(res, 200, {
      issuer: ISSUER + '/',
      authorization_endpoint: ISSUER.replace(base, '') + '/application/o/authorize/',
      token_endpoint: ISSUER.replace(base, '') + '/application/o/token/',
      userinfo_endpoint: ISSUER.replace(base, '') + '/application/o/userinfo/',
      end_session_endpoint: ISSUER + '/end-session/',
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256', 'plain'],
    });
  }

  if (p === '/application/o/authorize') {
    const q = url.searchParams;
    if (q.get('client_id') !== CLIENT_ID) return send(res, 400, { error: 'invalid_client' });
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!DOCTYPE html><title>Mock-Login</title><form method="post" action="${req.url}">
        <input name="username" id="username"><button id="submit">Login</button></form>`);
    }
    const form = new URLSearchParams(await body(req));
    const user = USERS[form.get('username')];
    if (!user) { res.writeHead(401); return res.end('unknown user'); }
    const code = crypto.randomBytes(16).toString('hex');
    codes.set(code, { user, nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
    const r = new URL(q.get('redirect_uri'));
    r.searchParams.set('code', code);
    r.searchParams.set('state', q.get('state'));
    res.writeHead(302, { location: r.toString() });
    return res.end();
  }

  if (p === '/application/o/token' && req.method === 'POST') {
    const f = new URLSearchParams(await body(req));
    if (f.get('client_id') !== CLIENT_ID || f.get('client_secret') !== CLIENT_SECRET) return send(res, 401, { error: 'invalid_client' });
    const c = codes.get(f.get('code'));
    codes.delete(f.get('code'));
    if (!c) return send(res, 400, { error: 'invalid_grant' });
    if (c.redirect !== f.get('redirect_uri')) return send(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri' });
    if (crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== c.challenge) return send(res, 400, { error: 'invalid_grant', error_description: 'pkce' });
    const at = crypto.randomBytes(16).toString('hex');
    tokens.set(at, c.user);
    const now = Math.floor(Date.now() / 1000);
    return send(res, 200, {
      access_token: at, token_type: 'Bearer', expires_in: 300,
      id_token: jwt({ iss: ISSUER + '/', aud: CLIENT_ID, sub: c.user.sub, exp: now + 300, iat: now, nonce: c.nonce, email: c.user.email }),
    });
  }

  if (p === '/application/o/userinfo') {
    const u = tokens.get((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!u) return send(res, 401, { error: 'invalid_token' });
    return send(res, 200, { sub: u.sub, name: u.name, email: u.email, preferred_username: u.name, groups: u.groups });
  }

  if (p === base + '/end-session') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<title>Signed out</title><p id="loggedout">Signed out</p>');
  }
  send(res, 404, { error: 'not found' });
}).listen(PORT, () => console.log('mock oidc', ISSUER));
