// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
'use strict';
/*
 * Sets up a fresh, real Immich: admin (alice) + second user (bob),
 * one API key each. Output as JSON: {alice: key, bob: key}
 */
const IMMICH = process.env.IMMICH || 'http://localhost:2283';

async function api(method, p, body, token) {
  const r = await fetch(IMMICH + '/api' + p, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}

async function keyFor(email, password) {
  const { accessToken } = await api('POST', '/auth/login', { email, password });
  return (await api('POST', '/api-keys', { name: 'sd-uploader', permissions: ['all'] }, accessToken)).secret;
}

(async () => {
  let up = false;
  const waitSec = Number(process.env.IMMICH_WAIT || 600);
  for (let i = 0; i < waitSec / 2 && !up; i++) {
    try { up = (await fetch(IMMICH + '/api/server/ping')).ok; } catch { /* startet */ }
    if (!up) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!up) throw new Error(`Immich is not reachable after ${waitSec} s`);
  await api('POST', '/auth/admin-sign-up', { email: 'alice@example.com', password: 'Alice-Pass1', name: 'Alice Immich' });
  const { accessToken } = await api('POST', '/auth/login', { email: 'alice@example.com', password: 'Alice-Pass1' });
  await api('POST', '/admin/users', { email: 'bob@example.com', password: 'Bob-Pass1', name: 'Bob Immich', shouldChangePassword: false }, accessToken);
  const out = { alice: await keyFor('alice@example.com', 'Alice-Pass1'), bob: await keyFor('bob@example.com', 'Bob-Pass1') };
  process.stdout.write(JSON.stringify(out));
})().catch((e) => { console.error(e.message); process.exit(1); });
