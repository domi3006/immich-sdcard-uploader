// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
'use strict';
/*
 * E2E test multi-user/OIDC: Android Chrome emulation, sign-in through an identity provider
 * (mock OIDC or real authentik), user settings, separate Immich servers per user.
 *
 * Environment: APP_URL, IDP=mock|authentik, IDP_HOST (host name mapped to 127.0.0.1),
 *              PASSWORD (authentik only), COMPOSE_FILE, RESTART_CMD
 */
const { chromium, devices } = require('playwright');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');

const APP_URL = (process.env.APP_URL || 'http://localhost:3001').replace(/\/$/, '');
const IDP = process.env.IDP || 'mock';
const IDP_HOST = process.env.IDP_HOST || 'oidc';
const PASSWORD = process.env.PASSWORD || '';
const COMPOSE = process.env.COMPOSE_FILE || 'docker-compose.oidc.yml';
const MOCK_A = 'http://localhost:2283';
const MOCK_B = 'http://localhost:2284';

let failures = 0;
const check = (c, m) => { console.log(`${c ? '  ✔' : '  ✘'} ${m}`); if (!c) failures++; };
const j = async (u, o) => (await fetch(u, o)).json();
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const dc = (args) => execSync(`docker compose -f ${COMPOSE} ${args}`, { encoding: 'utf8' });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oidc-card-'));
const mkFiles = (prefix, n) => Array.from({ length: n }, (_, i) => {
  const f = path.join(dir, `${prefix}${String(i + 1).padStart(5, '0')}.JPG`);
  fs.writeFileSync(f, crypto.randomBytes(50_000 + i * 1000));
  return f;
});

let browser;
async function newCtx() {
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  return ctx;
}

async function idpLogin(page, user) {
  if (IDP === 'mock') {
    await page.waitForSelector('#username');
    await page.fill('#username', user);
    await page.click('#submit');
    return;
  }
  // authentik: identification stage, then password stage (web components, shadow DOM)
  await page.waitForSelector('input[name="uidField"]', { timeout: 60000 });
  await page.fill('input[name="uidField"]', user);
  await page.click('button[type="submit"]');
  await page.locator('input[name="uidField"]').waitFor({ state: 'detached', timeout: 30000 });
  const pw = page.locator('input[name="password"]');
  await pw.waitFor({ state: 'visible', timeout: 30000 });
  await pw.fill(PASSWORD);
  await pw.press('Enter');
}

/** Opens the app, signs in and returns the page after the redirect. */
async function login(ctx, user) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('  PAGE ERROR', e.message); failures++; });
  await page.goto(APP_URL + '/');
  await page.waitForSelector('#view-login:not([hidden])');
  await page.click('#btn-login');
  await idpLogin(page, user);
  await page.waitForURL(APP_URL + '/', { timeout: 60000 });
  return page;
}

async function uploadFiles(page, files, albumMode) {
  await page.setInputFiles('#in-files', files);
  await page.waitForFunction(() => /Ready to upload|already in Immich|Error/.test(document.getElementById('phase').textContent), null, { timeout: 60000 });
  if (albumMode) await page.selectOption('#album-mode', albumMode);
  await page.click('#btn-upload');
  await page.waitForFunction(() => /Done|Cancelled/.test(document.getElementById('phase').textContent), null, { timeout: 60000 });
  return page.textContent('#phase');
}

async function saveSettings(page, { url, key, album }) {
  await page.fill('#set-url', url);
  await page.fill('#set-key', key);
  if (album !== undefined) await page.fill('#set-album', album);
  await page.click('#btn-save');
  await page.waitForFunction(() => {
    const m = document.getElementById('settings-msg');
    return !m.hidden && /Saved|failed|Error|not allowed|invalid|missing|rejected/i.test(m.textContent);
  }, null, { timeout: 30000 });
  return page.textContent('#settings-msg');
}

(async () => {
  browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${IDP_HOST} 127.0.0.1`] });
  console.log(`\n=== Multi-user test with ${IDP === 'mock' ? 'mock OIDC' : 'real authentik'} ===`);

  // ---------------------------------------------------------- not signed in
  {
    const me = await j(APP_URL + '/app/me');
    check(me.mode === 'oidc' && me.user === null, 'not signed in: /app/me returns no user');
    const r = await fetch(APP_URL + '/app/config');
    check(r.status === 401, `not signed in: /app/config -> 401 (${r.status})`);
    const up = await fetch(APP_URL + '/app/upload', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: '--x--' });
    check(up.status === 401, `not signed in: upload -> 401 (${up.status})`);
    const fake = await fetch(APP_URL + '/app/config', { headers: { cookie: 'sdu_session=eyJzdWIiOiJ4IiwiZXhwIjo5OTk5OTk5OTk5fQ.AAAA' } });
    check(fake.status === 401, 'forged session cookie is rejected');
  }

  // ---------------------------------------------------------- Alice: first sign-in -> settings
  const aliceFiles = mkFiles('ALC', 3);
  let aliceCookies;
  {
    const ctx = await newCtx();
    const page = await login(ctx, 'alice');
    await page.waitForSelector('#view-settings:not([hidden])');
    check(true, 'Alice: settings appear after the first sign-in');
    check((await page.textContent('#username')).includes('Alice'), 'name from the identity provider shown: ' + (await page.textContent('#username')));
    check(await page.inputValue('#set-url') === 'http://immich_a:2283', 'Immich URL prefilled with IMMICH_URL');
    check(await page.isHidden('#step-select'), 'upload area locked while nothing is set up');

    let msg = await saveSettings(page, { url: 'http://immich_a:2283', key: 'wrong-key' });
    check(/rejected/.test(msg), 'wrong API key is detected on save: ' + msg);
    msg = await saveSettings(page, { url: 'http://evil.example:80', key: 'key-alice' });
    check(/not allowed/.test(msg), 'foreign host blocked by ALLOWED_IMMICH_HOSTS: ' + msg);
    msg = await saveSettings(page, { url: 'http://immich_a:2283/api/', key: 'key-alice', album: 'Alice a6000' });
    check(/Saved – Immich 3\.4\.0/.test(msg), 'valid settings saved: ' + msg);
    await page.click('#btn-settings-back');
    await page.waitForSelector('#conn.ok');
    check((await page.textContent('#conn')).includes('Immich 3.4.0'), "connected to Alice's Immich (v3)");
    const ph = await uploadFiles(page, aliceFiles);
    check((await page.inputValue('#album')).startsWith('Alice a6000-'), 'album prefix from user settings: ' + (await page.inputValue('#album')));
    check(/3 uploaded, 0 duplicates, 0 errors/.test(ph), 'Alice uploads: ' + ph);

    // Open the settings again: the key is not handed to the browser
    await page.click('#btn-settings');
    check(await page.inputValue('#set-key') === '' && (await page.getAttribute('#set-key', 'placeholder')).match(/saved/), 'API key is never sent back to the browser');
    const meJson = await page.evaluate(async () => (await fetch('app/me')).text());
    check(!meJson.includes('key-alice'), '/app/me contains no API key');
    // Change the album without entering the key again
    const m2 = await saveSettings(page, { url: 'http://immich_a:2283', key: '', album: 'Alice New' });
    check(/Saved/.test(m2), 'settings changed without entering the key again: ' + m2);
    aliceCookies = await ctx.cookies();
    await ctx.close();
  }
  {
    const cookie = aliceCookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const r = await fetch(APP_URL + '/app/settings', {
      method: 'DELETE', headers: { cookie, origin: 'https://evil.example' },
    });
    check(r.status === 403, `cross-site request (foreign origin) is rejected (${r.status})`);
    const st = await j(MOCK_A + '/__state');
    check(st.assets.length === 3 && aliceFiles.every((f) => st.assets.some((a) => a.checksum === sha1(fs.readFileSync(f)))), "Alice's files are in Immich A");
    check(st.albums.some((a) => a.albumName.startsWith('Alice a6000-') && a.assetIds.length === 3), "Alice's album in Immich A");
  }

  // ---------------------------------------------------------- Bob: own server (Immich v2)
  {
    const ctx = await newCtx();
    const page = await login(ctx, 'bob');
    await page.waitForSelector('#view-settings:not([hidden])');
    const msg = await saveSettings(page, { url: 'http://immich_b:2283', key: 'key-bob', album: '' });
    check(/Saved – Immich 2\.4\.0/.test(msg), 'Bob saves his own server (v2): ' + msg);
    await page.click('#btn-settings-back');
    await page.waitForSelector('#conn.ok');
    const ph = await uploadFiles(page, [...mkFiles('BOB', 2), aliceFiles[0]], 'none');
    check(/3 uploaded/.test(ph), "Bob uploads (Alice's picture too – other server, so new): " + ph);
    const b = await j(MOCK_B + '/__state');
    const a = await j(MOCK_A + '/__state');
    check(b.assets.length === 3 && a.assets.length === 3, `files end up separated per user (A=${a.assets.length}, B=${b.assets.length})`);
    check(b.assets.every((x) => x.fields.deviceAssetId && x.fields.deviceId), "v2 required fields set for Bob's server");
    check(b.albums.length === 0, 'Bob picks "No album" -> no album created');
    await ctx.close();
  }

  // ---------------------------------------------------------- Carol: not in an allowed group
  {
    const ctx = await newCtx();
    const page = await ctx.newPage();
    await page.goto(APP_URL + '/');
    await page.click('#btn-login');
    await idpLogin(page, 'carol');
    await page.waitForLoadState('networkidle');
    const txt = await page.textContent('body');
    check(/none of the allowed groups/.test(txt), 'Carol (wrong group) is turned away');
    check((await ctx.cookies()).every((c) => c.name !== 'sdu_session'), 'Carol gets no session');
    await ctx.close();
  }

  // ---------------------------------------------------------- persistence: container restart
  {
    dc('restart sd-uploader');
    for (let i = 0; i < 30; i++) { try { if ((await fetch(APP_URL + '/healthz')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
    const ctx = await newCtx();
    await ctx.addCookies(aliceCookies);
    const page = await ctx.newPage();
    await page.goto(APP_URL + '/');
    await page.waitForSelector('#conn.ok', { timeout: 15000 });
    check(await page.isVisible('#step-select'), 'after restart: Alice stays signed in and set up');
    const cfg = await page.evaluate(async () => (await fetch('app/config')).json());
    check(cfg.albumPrefix === 'Alice New', 'changed settings are stored (album prefix)');
    await page.setInputFiles('#in-files', aliceFiles);
    await page.waitForFunction(() => /already in Immich|Ready|Error/.test(document.getElementById('phase').textContent));
    check(await page.textContent('#s-dup') === '3', "duplicates detected in Alice's Immich");
    const users = dc('exec -T sd-uploader cat /data/users.json');
    check(!users.includes('key-alice') && !users.includes('key-bob') && users.includes('apiKeyEnc'), 'API keys are stored only encrypted in /data/users.json');

    // Sign out
    await page.click('#btn-logout');
    await page.waitForLoadState('networkidle');
    check((await ctx.cookies()).every((c) => c.name !== 'sdu_session' || !c.value), 'signing out deletes the session');
    console.log('   (after signing out at: ' + page.url() + ')');
    await page.goto(APP_URL + '/');
    await page.waitForSelector('#view-login:not([hidden])');
    check(true, 'after signing out the sign-in is shown again');
    await ctx.close();
  }

  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failures ? `\n✘ ${failures} check(s) failed` : '\n✔ All checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
