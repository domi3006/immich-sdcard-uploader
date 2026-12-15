'use strict';
/*
 * Integrationstest gegen ECHTES Immich: Vorschau nach Aufnahmetagen, Teilimport, Datum ohne EXIF,
 * automatische/manuelle Albumnamen, Album pro Tag. Login über Mock-OIDC, Android-Chrome-Emulation.
 * Umgebung: APP_URL, IMMICH (vom Host), KEYS (JSON aus immich-setup.js), CARD (Ordner aus make-card.py)
 */
const { chromium, devices } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const APP_URL = (process.env.APP_URL || 'http://localhost:3001').replace(/\/$/, '');
const IMMICH = process.env.IMMICH || 'http://localhost:2283';
const KEYS = JSON.parse(process.env.KEYS);
const CARD = process.env.CARD;

let failures = 0;
const check = (c, m) => { console.log(`${c ? '  ✔' : '  ✘'} ${m}`); if (!c) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function immich(method, p, body, key = KEYS.alice) {
  const r = await fetch(IMMICH + '/api' + p, { method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return r.json();
}
async function allAssets(key) {
  const r = await immich('POST', '/search/metadata', { withExif: true, size: 1000 }, key);
  return r.assets.items;
}
async function albums() { return immich('GET', '/albums'); }

function cardFiles(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) cardFiles(p, base, out); else out.push(path.relative(base, p));
  }
  return out;
}

async function openCard(page) {
  const rels = cardFiles(CARD);
  await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'tmpin'; i.hidden = true; document.body.append(i); });
  await page.setInputFiles('#tmpin', rels.map((r) => path.join(CARD, r)));
  await page.evaluate((rels) => {
    const files = Array.from(document.getElementById('tmpin').files);
    const root = { kind: 'directory', name: 'SDCARD', children: new Map() };
    files.forEach((file, i) => {
      let d = root;
      for (const s of rels[i].split('/').slice(0, -1)) {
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
  await page.waitForSelector('.day');
}
const waitPhase = async (page, re, timeout = 120000) => {
  try {
    await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('phase').textContent), re.source, { timeout });
  } catch (e) {
    console.log('  Phase beim Timeout:', await page.textContent('#phase'), '| aktuell:', await page.textContent('#current'));
    throw e;
  }
};
const dayBox = (page, day) => page.locator(`.day[data-day="${day}"]`);

(async () => {
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP oidc 127.0.0.1'] });
  // Handy in deutscher Zeitzone
  const ctx = await browser.newContext({ ...devices['Pixel 7'], timezoneId: 'Europe/Berlin', locale: 'de-DE' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('  PAGE ERROR', e.message); failures++; });
  console.log('\n=== Test gegen echtes Immich ' + (await (await fetch(IMMICH + '/api/server/version')).json()).major + '.x ===');

  // ---------------------------------------------------------- Login + Einstellungen
  await page.goto(APP_URL + '/');
  await page.click('#btn-login');
  await page.fill('#username', 'alice');
  await page.click('#submit');
  await page.waitForSelector('#view-settings:not([hidden])');
  await page.fill('#set-url', 'http://immich-server:2283');
  await page.fill('#set-key', KEYS.alice);
  await page.click('#btn-save');
  await page.waitForFunction(() => /Gespeichert|fehlgeschlagen|Saved|failed/.test(document.getElementById('settings-msg').textContent));
  const msg = await page.textContent('#settings-msg');
  check(/(Gespeichert|Saved) – Immich 3\./.test(msg), 'Echtes Immich in den Einstellungen verbunden: ' + msg);
  await page.click('#btn-settings-back');
  await page.waitForSelector('#conn.ok');

  // ---------------------------------------------------------- 1. Vorschau nach Tagen, Tag 3 abwählen
  await openCard(page);
  await waitPhase(page, /Bereit zum Hochladen|Ready to upload|schon in Immich|already in Immich|Fehler|Error/);
  const dayKeys = await page.$$eval('.day', (els) => els.map((e) => e.dataset.day));
  check(JSON.stringify(dayKeys) === JSON.stringify(['2025-07-14', '2025-07-15', '2025-07-16']), 'Drei Aufnahmetage erkannt: ' + dayKeys.join(', '));
  check((await page.textContent('#s-found')) === '8', 'Acht Dateien gefunden (Thumbnail übersprungen): ' + (await page.textContent('#s-found')));
  check((await page.textContent('#s-sel')) === '8', 'Standard: alles ausgewählt');
  const info1 = await dayBox(page, '2025-07-14').locator('.day-info').textContent();
  check(/2 (Fotos|photos)/.test(info1), 'RAW+JPG werden als eine Aufnahme gezählt: ' + info1);
  check(await page.inputValue('#album-mode') === 'perday', 'Standard: ein Album pro Aufnahmetag');
  check(await dayBox(page, '2025-07-14').locator('.day-album-name').inputValue() === 'a6000-2025.07.14', 'Albumname pro Tag aus Kameramodell: a6000-2025.07.14');
  await page.selectOption('#album-mode', 'single');
  check(await page.inputValue('#album') === 'a6000-2025.07.14-2025.07.16', 'Ein Album für alles: automatischer Name ' + (await page.inputValue('#album')));

  await dayBox(page, '2025-07-16').locator('.day-cb').uncheck();
  check((await page.textContent('#s-sel')) === '5', 'Tag 3 abgewählt -> 5 Dateien ausgewählt');
  check(await page.inputValue('#album') === 'a6000-2025.07.14-2025.07.15', 'Albumname passt sich der Auswahl an: ' + (await page.inputValue('#album')));

  // Thumbnails & einzelne Kachel
  await dayBox(page, '2025-07-14').locator('.day-toggle').click();
  await page.waitForSelector('.day[data-day="2025-07-14"] .tile img', { timeout: 10000 });
  const tiles = await dayBox(page, '2025-07-14').locator('.tile').count();
  check(tiles === 2, `Tag 1 zeigt 2 Kacheln (Paar + Einzelbild): ${tiles}`);
  check(await dayBox(page, '2025-07-14').locator('.tile img.rot6').count() === 1, 'Hochformat-Vorschau wird gedreht (EXIF-Ausrichtung)');
  await page.selectOption('#album-mode', 'perday');
  // Bild für die README nur auf Wunsch erneuern (sonst bleibt das Arbeitsverzeichnis nach Testläufen sauber)
  if (process.env.SCREENSHOT === '1') await page.screenshot({ path: path.join(__dirname, '..', 'docs', 'screen-preview.png'), fullPage: true });
  await page.selectOption('#album-mode', 'single');

  await page.click('#btn-upload');
  await waitPhase(page, /Fertig|Abgebrochen|Done|Cancelled/);
  check(/5 (hochgeladen|uploaded), 0 (doppelt|duplicates), 0 (Fehler|errors)/.test(await page.textContent('#phase')), 'Teilimport: ' + (await page.textContent('#phase')));

  // Warten auf Metadaten-Extraktion in Immich
  let assets = [];
  for (let i = 0; i < 40; i++) {
    assets = await allAssets();
    if (assets.length >= 5 && assets.every((a) => a.exifInfo && a.exifInfo.dateTimeOriginal)) break;
    await sleep(1500);
  }
  const byName = Object.fromEntries(assets.map((a) => [a.originalFileName, a]));
  check(Object.keys(byName).sort().join(',') === 'DSC00001.ARW,DSC00001.JPG,DSC00002.JPG,DSC00003.JPG,DSC00004.JPG', 'Nur die ausgewählten Dateien in Immich: ' + Object.keys(byName).sort().join(','));
  const d3 = byName['DSC00003.JPG'];
  check(d3 && d3.localDateTime.startsWith('2025-07-15T18:00:00'), `Bild ohne EXIF-Datum bekommt Dateidatum 15.07.2025 18:00 (Immich: ${d3 && d3.localDateTime})`);
  const d1 = byName['DSC00001.JPG'];
  check(d1 && d1.localDateTime.startsWith('2025-07-14T10:30:15'), `Bild mit EXIF behält EXIF-Datum 14.07.2025 10:30:15 (Immich: ${d1 && d1.localDateTime})`);
  const d4 = byName['DSC00004.JPG'];
  check(d3 && d4 && new Date(d3.localDateTime) < new Date(d4.localDateTime), 'Reihenfolge in der Zeitleiste stimmt (18:00 ohne EXIF vor 19:10 mit EXIF)');
  const stacks = await immich('GET', '/stacks');
  const pair = stacks.find((x) => x.primaryAssetId === d1.id);
  const pairNames = pair ? pair.assets.map((a) => a.originalFileName).sort().join('+') : '-';
  check(stacks.length === 1 && pairNames === 'DSC00001.ARW+DSC00001.JPG', `JPG+ARW in Immich gestapelt, JPG als Titelbild (${pairNames})`);
  let al = await albums();
  const a1 = al.find((a) => a.albumName === 'a6000-2025.07.14-2025.07.15');
  check(a1 && a1.assetCount === 4, `Album „a6000-2025.07.14-2025.07.15“ mit 4 Aufnahmen (RAW+JPG nur als JPG) (${a1 && a1.assetCount})`);
  const a1Names = a1 ? (await immich('POST', '/search/metadata', { albumIds: [a1.id], size: 100 })).assets.items.map((x) => x.originalFileName).sort() : [];
  check(a1Names.includes('DSC00001.JPG') && !a1Names.includes('DSC00001.ARW'), `Im Album nur das JPG des Stapels, nicht das ARW (${a1Names.join(', ')})`);

  // ---------------------------------------------------------- 2. Gleiche Karte: „Nur neue“ + Album pro Tag
  // Immich liest Dateigröße/EXIF nach dem Upload im Hintergrund; erst danach findet der Schnellabgleich die Dateien
  for (let i = 0; i < 60 && !(await allAssets()).every((a) => a.exifInfo?.fileSizeInByte); i++) await new Promise((r) => { setTimeout(r, 1000); });
  await page.click('#btn-reset');
  await openCard(page);
  await waitPhase(page, /Bereit zum Hochladen|Ready to upload|schon in Immich|already in Immich|Fehler|Error/);
  check(/schon in Immich|already in Immich/.test(await dayBox(page, '2025-07-14').locator('.day-info').textContent()), 'Bereits importierte Tage werden markiert');
  const log2 = await page.textContent('#log');
  check(/Abgleich: 5 von 8 Dateien schon in Immich|Matching: 5 of 8 files already in Immich/.test(log2) && !/Schnellabgleich nicht möglich|Quick check not possible/.test(log2),
    'Schnellabgleich (Dateiname + Größe) erkennt die 5 importierten Dateien im echten Immich');
  await page.click('#sel-new');
  check((await page.textContent('#s-sel')) === '3' && (await page.textContent('#s-new')) === '3', '„Nur neue“ wählt nur Tag 3 (Video + Foto + reines ARW)');
  // Video-Kachel zeigt das Vorschaubild der Kamera (PRIVATE/M4ROOT/THMBNL/C0001T01.JPG)
  await dayBox(page, '2025-07-16').locator('.day-toggle').click();
  await page.waitForSelector('.day[data-day="2025-07-16"] .tile img', { timeout: 10000 });
  const rawTile = dayBox(page, '2025-07-16').locator('.tile', { hasText: 'ARW' });
  check(await rawTile.count() === 1 && (await rawTile.locator('.cap i').textContent()) === 'ARW', 'Reines ARW als eigene Kachel');
  await rawTile.locator('img').waitFor({ timeout: 10000 });
  check(await rawTile.locator('img').count() === 1, 'Reines ARW zeigt das eingebettete Vorschaubild aus der RAW-Datei');
  check(await dayBox(page, '2025-07-16').locator('.tile img.sdthumb').count() === 1, 'Video-Kachel nutzt das Sony-Vorschaubild von der SD-Karte (THMBNL)');
  await page.selectOption('#album-mode', 'perday');
  check((await page.textContent('#album-hint')).includes('a6000-2025.07.16'), 'Album-pro-Tag-Vorschau: ' + (await page.textContent('#album-hint')));
  // Tag 2 (schon importiert) dazunehmen, aber sein Albumfeld leeren -> kein Album für diesen Tag
  await dayBox(page, '2025-07-15').locator('.day-cb').check();
  const day2Album = dayBox(page, '2025-07-15').locator('.day-album-name');
  check(await day2Album.inputValue() === 'a6000-2025.07.15', 'Tag 2: automatischer Albumname vorbelegt');
  await day2Album.fill('');
  check(await dayBox(page, '2025-07-15').locator('.day-album-auto').count() === 1, 'Geleertes Feld zeigt ↺ zum Zurücksetzen');
  await dayBox(page, '2025-07-15').locator('.day-album-auto').click();
  check(await day2Album.inputValue() === 'a6000-2025.07.15', '↺ stellt den automatischen Namen wieder her');
  await day2Album.fill('');
  check(!(await page.textContent('#album-hint')).includes('a6000-2025.07.15'), 'Geleerter Tag fehlt in der Albumliste: ' + (await page.textContent('#album-hint')));
  // eigener Name nur für diesen Tag
  await dayBox(page, '2025-07-16').locator('.day-album-name').fill('Ausflug Ostsee');
  check((await page.textContent('#album-hint')).includes('Ausflug Ostsee'), 'Eigener Albumname am Tag übernommen: ' + (await page.textContent('#album-hint')));
  await page.click('#btn-upload');
  await waitPhase(page, /Fertig|Abgebrochen|Done|Cancelled/);
  check(/3 (hochgeladen|uploaded), 0 (doppelt|duplicates), 0 (Fehler|errors)/.test(await page.textContent('#phase')), 'Video + Foto + ARW hochgeladen: ' + (await page.textContent('#phase')));
  al = await albums();
  const a2 = al.find((a) => a.albumName === 'Ausflug Ostsee');
  check(a2 && a2.assetCount === 3, `Album pro Tag mit eigenem Namen „Ausflug Ostsee“ mit 3 Dateien (${a2 && a2.assetCount})`);
  check(!al.some((a) => a.albumName === 'a6000-2025.07.16'), 'Kein zusätzliches Auto-Album für den umbenannten Tag');
  check(!al.some((a) => a.albumName === 'a6000-2025.07.15' || a.albumName === ''), 'Geleertes Albumfeld: für Tag 2 wird kein Album angelegt');
  check(!al.some((a) => a.albumName === 'a6000-2025.07.14'), 'Kein Album für abgewählte Tage');
  const mp4 = (await allAssets()).find((a) => a.originalFileName === 'C0001.MP4');
  check(mp4 && mp4.type === 'VIDEO', 'Video in Immich als VIDEO erkannt');
  const rawOnly = (await allAssets()).find((a) => a.originalFileName === 'DSC00006.ARW');
  check(!!rawOnly, 'Reines ARW (ohne JPG) hochgeladen');
  check(rawOnly && rawOnly.localDateTime.startsWith('2025-07-16T12:10:00'), `Reines ARW mit EXIF-Datum aus der RAW-Datei (${rawOnly && rawOnly.localDateTime})`);
  const stacks2 = await immich('GET', '/stacks');
  check(stacks2.length === 1, `Reines ARW wird nicht gestapelt, nur das Paar (${stacks2.length} Stapel)`);

  // ---------------------------------------------------------- 3. Eigener Albumname für bereits importierten Tag
  await page.click('#btn-reset');
  await openCard(page);
  await waitPhase(page, /Bereit zum Hochladen|Ready to upload|schon in Immich|already in Immich|Fehler|Error/);
  await page.click('#sel-none');
  check(await page.isDisabled('#btn-upload'), 'Ohne Auswahl ist „Hochladen“ gesperrt');
  await dayBox(page, '2025-07-14').locator('.day-cb').check();
  await page.selectOption('#album-mode', 'single');
  await page.fill('#album', 'Urlaub Ostsee');
  await page.waitForFunction(() => !document.getElementById('btn-upload').disabled);
  await page.click('#btn-upload');
  await waitPhase(page, /Fertig|Abgebrochen|Done|Cancelled/);
  al = await albums();
  const a3 = al.find((a) => a.albumName === 'Urlaub Ostsee');
  check(a3 && a3.assetCount === 2, `Eigener Albumname „Urlaub Ostsee“ mit den 2 Aufnahmen von Tag 1 (${a3 && a3.assetCount})`);
  check((await allAssets()).length === 8, 'Keine doppelten Uploads in Immich');
  check((await allAssets(KEYS.bob)).length === 0, 'Bobs Immich-Konto ist unberührt');

  await browser.close();
  console.log(failures ? `\n✘ ${failures} Prüfung(en) fehlgeschlagen` : '\n✔ Alle Prüfungen bestanden');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
