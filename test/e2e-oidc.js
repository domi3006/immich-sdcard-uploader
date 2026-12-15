'use strict';
/*
 * E2E-Test Mehrbenutzer/OIDC: Android-Chrome-Emulation, Login über Identitätsanbieter
 * (Mock-OIDC oder echtes authentik), Benutzereinstellungen, getrennte Immich-Server je Benutzer.
 *
 * Umgebung: APP_URL, IDP=mock|authentik, IDP_HOST (Hostname, der auf 127.0.0.1 gemappt wird),
 *           PASSWORD (nur authentik), COMPOSE_FILE, RESTART_CMD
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
  // authentik: Identifikations-Stage, dann Passwort-Stage (Web Components, Shadow DOM)
  await page.waitForSelector('input[name="uidField"]', { timeout: 60000 });
  await page.fill('input[name="uidField"]', user);
  await page.click('button[type="submit"]');
  await page.locator('input[name="uidField"]').waitFor({ state: 'detached', timeout: 30000 });
  const pw = page.locator('input[name="password"]');
  await pw.waitFor({ state: 'visible', timeout: 30000 });
  await pw.fill(PASSWORD);
  await pw.press('Enter');
}

/** Öffnet die App, meldet an und liefert die Seite nach dem Redirect zurück. */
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
  await page.waitForFunction(() => /Bereit zum Hochladen|Ready to upload|schon in Immich|already in Immich|Fehler|Error/.test(document.getElementById('phase').textContent), null, { timeout: 60000 });
  if (albumMode) await page.selectOption('#album-mode', albumMode);
  await page.click('#btn-upload');
  await page.waitForFunction(() => /Fertig|Abgebrochen|Done|Cancelled/.test(document.getElementById('phase').textContent), null, { timeout: 60000 });
  return page.textContent('#phase');
}

async function saveSettings(page, { url, key, album }) {
  await page.fill('#set-url', url);
  await page.fill('#set-key', key);
  if (album !== undefined) await page.fill('#set-album', album);
  await page.click('#btn-save');
  await page.waitForFunction(() => {
    const m = document.getElementById('settings-msg');
    return !m.hidden && /Gespeichert|fehlgeschlagen|Fehler|nicht erlaubt|ungültig|Ungültig|fehlt|Saved|failed|Error|not allowed|invalid|missing|rejected/i.test(m.textContent);
  }, null, { timeout: 30000 });
  return page.textContent('#settings-msg');
}

(async () => {
  browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${IDP_HOST} 127.0.0.1`] });
  console.log(`\n=== Mehrbenutzer-Test mit ${IDP === 'mock' ? 'Mock-OIDC' : 'echtem authentik'} ===`);

  // ---------------------------------------------------------- nicht angemeldet
  {
    const me = await j(APP_URL + '/app/me');
    check(me.mode === 'oidc' && me.user === null, 'ohne Anmeldung: /app/me liefert keinen Benutzer');
    const r = await fetch(APP_URL + '/app/config');
    check(r.status === 401, `ohne Anmeldung: /app/config -> 401 (${r.status})`);
    const up = await fetch(APP_URL + '/app/upload', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: '--x--' });
    check(up.status === 401, `ohne Anmeldung: Upload -> 401 (${up.status})`);
    const fake = await fetch(APP_URL + '/app/config', { headers: { cookie: 'sdu_session=eyJzdWIiOiJ4IiwiZXhwIjo5OTk5OTk5OTk5fQ.AAAA' } });
    check(fake.status === 401, 'gefälschtes Sitzungs-Cookie wird abgelehnt');
  }

  // ---------------------------------------------------------- Alice: erster Login -> Einstellungen
  const aliceFiles = mkFiles('ALC', 3);
  let aliceCookies;
  {
    const ctx = await newCtx();
    const page = await login(ctx, 'alice');
    await page.waitForSelector('#view-settings:not([hidden])');
    check(true, 'Alice: nach erstem Login erscheinen die Einstellungen');
    check((await page.textContent('#username')).includes('Alice'), 'Name aus dem Identitätsanbieter angezeigt: ' + (await page.textContent('#username')));
    check(await page.inputValue('#set-url') === 'http://immich_a:2283', 'Immich-URL mit IMMICH_URL vorausgefüllt');
    check(await page.isHidden('#step-select'), 'Upload-Bereich gesperrt, solange nichts eingerichtet ist');

    let msg = await saveSettings(page, { url: 'http://immich_a:2283', key: 'falscher-key' });
    check(/abgelehnt|rejected/.test(msg), 'falscher API-Key wird beim Speichern erkannt: ' + msg);
    msg = await saveSettings(page, { url: 'http://evil.example:80', key: 'key-alice' });
    check(/nicht erlaubt|not allowed/.test(msg), 'fremder Host durch ALLOWED_IMMICH_HOSTS blockiert: ' + msg);
    msg = await saveSettings(page, { url: 'http://immich_a:2283/api/', key: 'key-alice', album: 'Alice a6000' });
    check(/(Gespeichert|Saved) – Immich 3\.4\.0/.test(msg), 'gültige Einstellungen gespeichert: ' + msg);
    await page.click('#btn-settings-back');
    await page.waitForSelector('#conn.ok');
    check((await page.textContent('#conn')).includes('Immich 3.4.0'), 'Verbunden mit Alices Immich (v3)');
    const ph = await uploadFiles(page, aliceFiles);
    check((await page.inputValue('#album')).startsWith('Alice a6000-'), 'Album-Präfix aus Benutzereinstellungen: ' + (await page.inputValue('#album')));
    check(/3 (hochgeladen|uploaded), 0 (doppelt|duplicates), 0 (Fehler|errors)/.test(ph), 'Alice lädt hoch: ' + ph);

    // Einstellungen erneut öffnen: Key wird nicht an den Browser gegeben
    await page.click('#btn-settings');
    check(await page.inputValue('#set-key') === '' && (await page.getAttribute('#set-key', 'placeholder')).match(/gespeichert|saved/), 'API-Key wird nie zurück an den Browser geschickt');
    const meJson = await page.evaluate(async () => (await fetch('app/me')).text());
    check(!meJson.includes('key-alice'), '/app/me enthält keinen API-Key');
    // Album ändern ohne Key neu einzugeben
    const m2 = await saveSettings(page, { url: 'http://immich_a:2283', key: '', album: 'Alice Neu' });
    check(/Gespeichert|Saved/.test(m2), 'Einstellungen ändern ohne Key erneut einzugeben: ' + m2);
    aliceCookies = await ctx.cookies();
    await ctx.close();
  }
  {
    const cookie = aliceCookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const r = await fetch(APP_URL + '/app/settings', {
      method: 'DELETE', headers: { cookie, origin: 'https://evil.example' },
    });
    check(r.status === 403, `Cross-Site-Anfrage (fremder Origin) wird abgelehnt (${r.status})`);
    const st = await j(MOCK_A + '/__state');
    check(st.assets.length === 3 && aliceFiles.every((f) => st.assets.some((a) => a.checksum === sha1(fs.readFileSync(f)))), 'Alices Dateien sind in Immich A');
    check(st.albums.some((a) => a.albumName.startsWith('Alice a6000-') && a.assetIds.length === 3), 'Alices Album in Immich A');
  }

  // ---------------------------------------------------------- Bob: eigener Server (Immich v2)
  {
    const ctx = await newCtx();
    const page = await login(ctx, 'bob');
    await page.waitForSelector('#view-settings:not([hidden])');
    const msg = await saveSettings(page, { url: 'http://immich_b:2283', key: 'key-bob', album: '' });
    check(/(Gespeichert|Saved) – Immich 2\.4\.0/.test(msg), 'Bob speichert eigenen Server (v2): ' + msg);
    await page.click('#btn-settings-back');
    await page.waitForSelector('#conn.ok');
    const ph = await uploadFiles(page, [...mkFiles('BOB', 2), aliceFiles[0]], 'none');
    check(/3 (hochgeladen|uploaded)/.test(ph), 'Bob lädt hoch (auch Alices Bild – anderer Server, daher neu): ' + ph);
    const b = await j(MOCK_B + '/__state');
    const a = await j(MOCK_A + '/__state');
    check(b.assets.length === 3 && a.assets.length === 3, `Dateien landen getrennt je Benutzer (A=${a.assets.length}, B=${b.assets.length})`);
    check(b.assets.every((x) => x.fields.deviceAssetId && x.fields.deviceId), 'v2-Pflichtfelder für Bobs Server gesetzt');
    check(b.albums.length === 0, 'Bob wählt „Kein Album“ -> kein Album angelegt');
    await ctx.close();
  }

  // ---------------------------------------------------------- Carol: nicht in erlaubter Gruppe
  {
    const ctx = await newCtx();
    const page = await ctx.newPage();
    await page.goto(APP_URL + '/');
    await page.click('#btn-login');
    await idpLogin(page, 'carol');
    await page.waitForLoadState('networkidle');
    const txt = await page.textContent('body');
    check(/keiner der erlaubten Gruppen|none of the allowed groups/.test(txt), 'Carol (falsche Gruppe) wird abgewiesen');
    check((await ctx.cookies()).every((c) => c.name !== 'sdu_session'), 'Carol bekommt keine Sitzung');
    await ctx.close();
  }

  // ---------------------------------------------------------- Persistenz: Container-Neustart
  {
    dc('restart sd-uploader');
    for (let i = 0; i < 30; i++) { try { if ((await fetch(APP_URL + '/healthz')).ok) break; } catch { /* startet */ } await new Promise((r) => setTimeout(r, 500)); }
    const ctx = await newCtx();
    await ctx.addCookies(aliceCookies);
    const page = await ctx.newPage();
    await page.goto(APP_URL + '/');
    await page.waitForSelector('#conn.ok', { timeout: 15000 });
    check(await page.isVisible('#step-select'), 'Nach Neustart: Alice bleibt angemeldet und eingerichtet');
    const cfg = await page.evaluate(async () => (await fetch('app/config')).json());
    check(cfg.albumPrefix === 'Alice Neu', 'Geänderte Einstellungen sind gespeichert (Album-Präfix)');
    await page.setInputFiles('#in-files', aliceFiles);
    await page.waitForFunction(() => /schon in Immich|already in Immich|Bereit|Ready|Fehler|Error/.test(document.getElementById('phase').textContent));
    check(await page.textContent('#s-dup') === '3', 'Duplikate in Alices Immich erkannt');
    const users = dc('exec -T sd-uploader cat /data/users.json');
    check(!users.includes('key-alice') && !users.includes('key-bob') && users.includes('apiKeyEnc'), 'API-Keys liegen nur verschlüsselt in /data/users.json');

    // Abmelden
    await page.click('#btn-logout');
    await page.waitForLoadState('networkidle');
    check((await ctx.cookies()).every((c) => c.name !== 'sdu_session' || !c.value), 'Abmelden löscht die Sitzung');
    console.log('   (nach Abmelden auf: ' + page.url() + ')');
    await page.goto(APP_URL + '/');
    await page.waitForSelector('#view-login:not([hidden])');
    check(true, 'Nach Abmelden wird wieder die Anmeldung gezeigt');
    await ctx.close();
  }

  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failures ? `\n✘ ${failures} Prüfung(en) fehlgeschlagen` : '\n✔ Alle Prüfungen bestanden');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
