'use strict';
/*
 * End-to-End-Test: Android-Chrome (Pixel 7 Emulation) gegen Uploader-Container + Mock-Immich.
 * Aufruf: node e2e.js   (Umgebung: APP_URL, LAN_URL, MOCK_URL, MOCK_MAJOR, APP_PASSWORD)
 */
const { chromium, devices } = require('playwright');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const APP_URL = process.env.APP_URL || 'http://localhost:3000/';
const LAN_URL = process.env.LAN_URL; // nicht-sicherer Kontext (wie Handy im WLAN über http)
const MOCK_URL = process.env.MOCK_URL || 'http://localhost:2283';
const MAJOR = parseInt(process.env.MOCK_MAJOR || '3', 10);
const PW = process.env.APP_PASSWORD || '';

let failures = 0;
function check(cond, msg) {
  console.log(`${cond ? '  ✔' : '  ✘'} ${msg}`);
  if (!cond) failures++;
}
const mock = async (p, opts) => (await fetch(MOCK_URL + p, opts)).json();
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

// ------------------------------------------------------------ simulierte SD-Karte (Sony a6000)
const card = fs.mkdtempSync(path.join(os.tmpdir(), 'sdcard-'));
function mk(rel, size) {
  const f = path.join(card, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const b = crypto.randomBytes(size);
  if (rel.toUpperCase().endsWith('.JPG')) { b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; }
  fs.writeFileSync(f, b);
  const t = new Date('2026-07-1' + (rel.length % 9) + 'T10:00:00Z');
  fs.utimesSync(f, t, t);
  return f;
}
const dcim = [
  mk('DCIM/100MSDCF/DSC00001.JPG', 120_000),
  mk('DCIM/100MSDCF/DSC00001.ARW', 600_000),
  mk('DCIM/100MSDCF/DSC00002.JPG', 130_000),
  mk('DCIM/100MSDCF/DSC00002.ARW', 610_000),
  mk('DCIM/100MSDCF/DSC00003.JPG', 70_000),
];
const bigVideo = mk('PRIVATE/M4ROOT/CLIP/C0001.MP4', 300 * 1024 * 1024 + 12345); // > 256 MB -> chunked JS-SHA1
const thumb = mk('PRIVATE/M4ROOT/THMBNL/C0001T01.JPG', 5000);
const junk = mk('DCIM/100MSDCF/notes.txt', 100);

async function newPage(browser, url) {
  const ctx = await browser.newContext({
    ...devices['Pixel 7'],
    ...(PW ? { httpCredentials: { username: 'x', password: PW } } : {}),
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('  PAGE ERROR', e.message); failures++; });
  await page.goto(url);
  await page.waitForSelector('#conn.ok, #conn.err', { timeout: 15000 });
  return { ctx, page };
}
const phase = (page) => page.textContent('#phase');
async function waitPhase(page, re, timeout = 120000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('phase').textContent), re.source, { timeout });
  return phase(page);
}

(async () => {
  const browser = await chromium.launch();
  await mock('/__reset');
  console.log(`\n=== Mock-Immich v${MAJOR}.x, App ${APP_URL}${PW ? ' (mit Passwort)' : ''} ===`);

  // ---------------------------------------------------------- 0. Auth
  if (PW) {
    const r = await fetch(APP_URL + 'app/config');
    check(r.status === 401, `ohne Passwort -> 401 (bekommen ${r.status})`);
  }

  // ---------------------------------------------------------- 1. SHA-1-Implementierung
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    const sizes = [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 1 << 20];
    let allOk = true;
    for (const n of sizes) {
      const b = crypto.randomBytes(n);
      const js = await page.evaluate((arr) => {
        const h = new window.Sha1();
        const u = new Uint8Array(arr);
        // in ungleichmäßigen Stücken füttern
        let o = 0, s = 7;
        while (o < u.length) { h.update(u.subarray(o, o + s)); o += s; s = s * 3 + 1; }
        return h.hex();
      }, [...b]);
      if (js !== sha1(b)) { allOk = false; console.log('   Mismatch bei', n); }
    }
    check(allOk, 'JS-SHA-1 stimmt mit Node-crypto überein (inkl. Blockgrenzen)');
    check((await page.textContent('#conn')).includes(`Immich ${MAJOR}.`), 'Verbindungsstatus zeigt Immich-Version: ' + (await page.textContent('#conn')));
    await ctx.close();
  }

  // ---------------------------------------------------------- 2. Dateiauswahl (Android-Dateidialog) + Upload
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    const ua = await page.evaluate(() => navigator.userAgent);
    check(/Android/.test(ua), 'Android-Chrome-Emulation aktiv');
    await page.setInputFiles('#in-files', [...dcim, junk]);
    let ph = await waitPhase(page, /Bereit zum Hochladen|Ready to upload|Fehler|Error/);
    check(/Bereit|Ready/.test(ph), 'Analyse abgeschlossen: ' + ph);
    check(await page.textContent('#s-found') === '5', '5 Dateien erkannt (txt ignoriert)');
    check(await page.textContent('#s-new') === '5', '5 neu');
    check(await page.inputValue('#album-mode') === 'perday', 'Standard: ein Album pro Aufnahmetag');
    const dayAlbums = await page.$$eval('.day-album-name', (els) => els.map((e) => e.value));
    const dayCount = await page.locator('.day').count();
    check(dayAlbums.length === dayCount && dayAlbums.every((n) => /^(kamera|camera)-2026\.07\.\d\d$/.test(n)),
      `Jeder Tag hat einen automatischen Albumnamen mit ALBUM_PREFIX: ${dayAlbums.join(', ')}`);
    await page.click('#btn-upload');
    ph = await waitPhase(page, /Fertig|Abgebrochen|Done|Cancelled/);
    check(/5 (hochgeladen|uploaded), 0 (doppelt|duplicates), 0 (Fehler|errors)/.test(ph), 'Upload: ' + ph);
    const st = await mock('/__state');
    check(st.assets.length === 5, `Mock-Immich hat 5 Assets (${st.assets.length})`);
    const names = st.assets.map((a) => a.filename).sort();
    check(JSON.stringify(names) === JSON.stringify(['DSC00001.ARW', 'DSC00001.JPG', 'DSC00002.ARW', 'DSC00002.JPG', 'DSC00003.JPG']), 'Dateinamen korrekt');
    const okChecksums = dcim.every((f) => st.assets.some((a) => a.checksum === sha1(fs.readFileSync(f))));
    check(okChecksums, 'Dateiinhalte unverändert angekommen (SHA-1)');
    const f0 = st.assets[0].fields;
    check(MAJOR < 3 ? !!(f0.deviceAssetId && f0.deviceId) : !('deviceAssetId' in f0), `Versionsabhängige Felder korrekt (${Object.keys(f0).join(',')})`);
    const byId = Object.fromEntries(st.assets.map((a) => [a.id, a.filename]));
    const stackNames = st.stacks.map((x) => x.assetIds.map((id) => byId[id]).join('+')).sort();
    check(JSON.stringify(stackNames) === JSON.stringify(['DSC00001.JPG+DSC00001.ARW', 'DSC00002.JPG+DSC00002.ARW']),
      `RAW+JPG-Paare in Immich gestapelt, JPG als Titelbild: ${stackNames.join(', ')}`);
    const albumNames = st.albums.map((a) => a.albumName).sort();
    const total = st.albums.reduce((n, a) => n + a.assetIds.length, 0);
    const inAlbums = st.albums.flatMap((a) => a.assetIds.map((id) => byId[id])).sort();
    check(JSON.stringify(albumNames) === JSON.stringify([...dayAlbums].sort()) && total === 3,
      `Ein Album pro Tag angelegt (${albumNames.join(', ')}), zusammen 3 Aufnahmen`);
    check(JSON.stringify(inAlbums) === JSON.stringify(['DSC00001.JPG', 'DSC00002.JPG', 'DSC00003.JPG']),
      `RAW+JPG: nur das JPG (Titelbild des Stapels) im Album: ${inAlbums.join(', ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------- 3. Gleiche Karte nochmal -> alles Duplikate
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    await page.setInputFiles('#in-files', dcim);
    const ph = await waitPhase(page, /Bereit|Ready|schon in Immich|already in Immich|Fehler|Error/);
    check(/Alles schon in Immich|Everything already in Immich/.test(ph), 'Zweiter Durchlauf erkennt alles als vorhanden: ' + ph);
    check(await page.textContent('#s-dup') === '5', '5 als Duplikat markiert');
    const uploads = (await mock('/__state')).requests.filter((r) => r.path === '/api/assets' && r.method === 'POST').length;
    check(uploads === 5, 'Keine erneuten Uploads gesendet');
    const reqs = (await mock('/__state')).requests;
    check(reqs.some((r) => r.path === '/api/search/metadata') && !reqs.slice(-20).some((r) => r.path === '/api/assets/bulk-upload-check'),
      'Schnellabgleich über Dateiname + Größe (keine Prüfsummen nötig)');
    await ctx.close();
  }

  // ---------------------------------------------------------- 4. Ganze SD-Karte über Ordner-Dialog (File System Access API)
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    check(await page.isVisible('#btn-dir'), 'Ordner-Button sichtbar (sicherer Kontext)');
    check(!(await page.isVisible('#btn-dirinput')), 'nur EIN Ordner-Button sichtbar');
    // Dateien der "SD-Karte" in den Browser bringen und als Verzeichnis-Handles nachbilden
    const all = [...dcim, bigVideo, thumb, junk];
    await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'tmpin'; document.body.append(i); });
    await page.setInputFiles('#tmpin', all);
    const rels = all.map((f) => path.relative(card, f));
    await page.evaluate((rels) => {
      const files = Array.from(document.getElementById('tmpin').files);
      const root = { kind: 'directory', name: 'SDCARD', children: new Map() };
      files.forEach((file, i) => {
        const segs = rels[i].split('/');
        let d = root;
        for (const s of segs.slice(0, -1)) {
          if (!d.children.has(s)) d.children.set(s, { kind: 'directory', name: s, children: new Map() });
          d = d.children.get(s);
        }
        d.children.set(file.name, { kind: 'file', name: file.name, file });
      });
      const wrap = (n) => n.kind === 'file'
        ? { kind: 'file', name: n.name, getFile: async () => n.file }
        : { kind: 'directory', name: n.name, async *values() { for (const c of n.children.values()) yield wrap(c); } };
      window.showDirectoryPicker = async () => wrap(root);
    }, rels);
    await page.click('#btn-dir');
    let ph = await waitPhase(page, /Bereit zum Hochladen|Ready to upload|schon in Immich|already in Immich|Fehler|Error/, 300000);
    check(await page.textContent('#s-found') === '6', `6 Dateien gefunden (Thumbnail/txt übersprungen): ${await page.textContent('#s-found')}`);
    check(await page.textContent('#s-new') === '1' && await page.textContent('#s-dup') === '5', 'nur das Video ist neu');
    await page.click('#btn-upload');
    ph = await waitPhase(page, /Fertig|Abgebrochen|Done|Cancelled/, 300000);
    check(/1 (hochgeladen|uploaded), 0 (doppelt|duplicates), 0 (Fehler|errors)/.test(ph), 'Großes Video (300 MB) hochgeladen: ' + ph);
    const st = await mock('/__state');
    const v = st.assets.find((a) => a.filename === 'C0001.MP4');
    check(v && v.size === fs.statSync(bigVideo).size && v.checksum === sha1(fs.readFileSync(bigVideo)), 'Video vollständig und unverändert angekommen');
    check(!st.assets.some((a) => /T01\.JPG$/.test(a.filename)), 'Sony-Vorschaubild (THMBNL) nicht hochgeladen');
    await ctx.close();
  }

  // ---------------------------------------------------------- 5. Nicht-sicherer Kontext (http über LAN-IP, wie am Handy)
  if (LAN_URL) {
    const { ctx, page } = await newPage(browser, LAN_URL);
    const sec = await page.evaluate(() => ({ s: window.isSecureContext, subtle: !!(window.crypto && window.crypto.subtle) }));
    check(sec.s === false && sec.subtle === false, `LAN-Aufruf ist kein Secure Context, kein crypto.subtle (${JSON.stringify(sec)})`);
    check(!(await page.isVisible('#btn-dir')), 'File-System-Access-Button ausgeblendet');
    check(await page.isVisible('#btn-files'), 'Datei-Auswahl als Fallback sichtbar');
    // Metadaten-Suche nicht verfügbar -> Rückfall auf Prüfsummen (JS-SHA-1, da kein crypto.subtle)
    await mock('/__config', { method: 'POST', body: JSON.stringify({ search: false }) });
    const extra = mk('DCIM/101MSDCF/DSC00100.JPG', 250_000);
    await page.setInputFiles('#in-files', [extra, dcim[0]]);
    let ph = await waitPhase(page, /Bereit zum Hochladen|Ready to upload|Fehler|Error/);
    check(await page.textContent('#s-new') === '1' && await page.textContent('#s-dup') === '1', 'JS-SHA-1 im Worker erkennt Duplikat korrekt');
    check(/Schnellabgleich nicht möglich|Quick check not possible/.test(await page.textContent('#log')), 'Rückfall auf Prüfsummen wird gemeldet');
    await page.selectOption('#album-mode', 'single');
    await page.fill('#album', 'Urlaub');
    await page.click('#btn-upload');
    ph = await waitPhase(page, /Fertig|Abgebrochen|Done|Cancelled/);
    check(/1 (hochgeladen|uploaded)/.test(ph), 'Upload ohne HTTPS funktioniert: ' + ph);
    const st = await mock('/__state');
    const al = st.albums.find((a) => a.albumName === 'Urlaub');
    check(al && al.assetIds.length === 2, 'Neues Album „Urlaub“ mit neuem + vorhandenem Bild');
    await ctx.close();
  }

  // ---------------------------------------------------------- 6. Fehlerfall: Immich lehnt ab
  {
    const r = await fetch(APP_URL + 'app/upload', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x', ...(PW ? { authorization: 'Basic ' + Buffer.from('x:' + PW).toString('base64') } : {}) },
      body: '--x\r\nContent-Disposition: form-data; name="foo"\r\n\r\nbar\r\n--x--\r\n',
    });
    check(r.status === 400, `Ungültiger Upload wird mit Immich-Fehler beantwortet (HTTP ${r.status})`);
  }

  await browser.close();
  fs.rmSync(card, { recursive: true, force: true });
  console.log(failures ? `\n✘ ${failures} Prüfung(en) fehlgeschlagen` : '\n✔ Alle Prüfungen bestanden');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
