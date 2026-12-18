// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
'use strict';
/*
 * Integration test against a REAL Immich: preview by capture day, partial import, date without EXIF,
 * automatic/manual album names, album per day. Login via mock OIDC, Android Chrome emulation.
 * Environment: APP_URL, IMMICH (from the host), KEYS (JSON from immich-setup.js), CARD (folder from make-card.py)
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
    console.log('  phase at timeout:', await page.textContent('#phase'), '| current:', await page.textContent('#current'));
    throw e;
  }
};
const dayBox = (page, day) => page.locator(`.day[data-day="${day}"]`);

(async () => {
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP oidc 127.0.0.1'] });
  // phone in the German time zone
  const ctx = await browser.newContext({ ...devices['Pixel 7'], timezoneId: 'Europe/Berlin', locale: 'en-GB' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('  PAGE ERROR', e.message); failures++; });
  const ver = await (await fetch(IMMICH + '/api/server/version')).json();
  const immichVersion = `${ver.major}.${ver.minor}.${ver.patch}`;
  console.log(`\n=== Test against real Immich ${immichVersion} ===`);

  // ---------------------------------------------------------- login + settings
  await page.goto(APP_URL + '/');
  await page.click('#btn-login');
  await page.fill('#username', 'alice');
  await page.click('#submit');
  await page.waitForSelector('#view-settings:not([hidden])');
  await page.fill('#set-url', 'http://immich-server:2283');
  await page.fill('#set-key', KEYS.alice);
  await page.click('#btn-save');
  await page.waitForFunction(() => /Saved|failed/.test(document.getElementById('settings-msg').textContent));
  const msg = await page.textContent('#settings-msg');
  check(msg.includes(`Saved – Immich ${immichVersion}`), 'real Immich connected in the settings: ' + msg);
  await page.click('#btn-settings-back');
  await page.waitForSelector('#conn.ok');

  // ---------------------------------------------------------- 1. preview by day, deselect day 3
  await openCard(page);
  await waitPhase(page, /Ready to upload|already in Immich|Error/);
  const dayKeys = await page.$$eval('.day', (els) => els.map((e) => e.dataset.day));
  check(JSON.stringify(dayKeys) === JSON.stringify(['2025-07-14', '2025-07-15', '2025-07-16']), 'three capture days detected: ' + dayKeys.join(', '));
  check((await page.textContent('#s-found')) === '8', 'eight files found (thumbnail skipped): ' + (await page.textContent('#s-found')));
  check((await page.textContent('#s-sel')) === '8', 'default: everything selected');
  const info1 = await dayBox(page, '2025-07-14').locator('.day-info').textContent();
  check(/2 photos/.test(info1), 'RAW+JPG are counted as one shot: ' + info1);
  check(await page.inputValue('#album-mode') === 'perday', 'default: one album per capture day');
  check(await dayBox(page, '2025-07-14').locator('.day-album-name').inputValue() === 'a6000-2025.07.14', 'album name per day from the camera model: a6000-2025.07.14');
  await page.selectOption('#album-mode', 'single');
  check(await page.inputValue('#album') === 'a6000-2025.07.14-2025.07.16', 'one album for everything: automatic name ' + (await page.inputValue('#album')));

  await dayBox(page, '2025-07-16').locator('.day-cb').uncheck();
  check((await page.textContent('#s-sel')) === '5', 'day 3 deselected -> 5 files selected');
  check(await page.inputValue('#album') === 'a6000-2025.07.14-2025.07.15', 'album name follows the selection: ' + (await page.inputValue('#album')));

  // thumbnails & single tile
  await dayBox(page, '2025-07-14').locator('.day-toggle').click();
  await page.waitForSelector('.day[data-day="2025-07-14"] .tile img', { timeout: 10000 });
  const tiles = await dayBox(page, '2025-07-14').locator('.tile').count();
  check(tiles === 2, `day 1 shows 2 tiles (pair + single picture): ${tiles}`);
  check(await dayBox(page, '2025-07-14').locator('.tile img.rot6').count() === 1, 'portrait preview is rotated (EXIF orientation)');
  await page.selectOption('#album-mode', 'perday');
  // renew the README picture only on request (otherwise the working tree stays clean after test runs)
  if (process.env.SCREENSHOT === '1') await page.screenshot({ path: path.join(__dirname, '..', 'docs', 'screen-preview.png'), fullPage: true });
  await page.selectOption('#album-mode', 'single');

  await page.click('#btn-upload');
  await waitPhase(page, /Done|Cancelled/);
  check(/5 uploaded, 0 duplicates, 0 errors/.test(await page.textContent('#phase')), 'partial import: ' + (await page.textContent('#phase')));

  // wait for the metadata extraction in Immich
  let assets = [];
  for (let i = 0; i < 40; i++) {
    assets = await allAssets();
    if (assets.length >= 5 && assets.every((a) => a.exifInfo && a.exifInfo.dateTimeOriginal)) break;
    await sleep(1500);
  }
  const byName = Object.fromEntries(assets.map((a) => [a.originalFileName, a]));
  check(Object.keys(byName).sort().join(',') === 'DSC00001.ARW,DSC00001.JPG,DSC00002.JPG,DSC00003.JPG,DSC00004.JPG', 'only the selected files in Immich: ' + Object.keys(byName).sort().join(','));
  const d3 = byName['DSC00003.JPG'];
  check(d3 && d3.localDateTime.startsWith('2025-07-15T18:00:00'), `picture without EXIF date gets the file date 2025-07-15 18:00 (Immich: ${d3 && d3.localDateTime})`);
  const d1 = byName['DSC00001.JPG'];
  check(d1 && d1.localDateTime.startsWith('2025-07-14T10:30:15'), `picture with EXIF keeps the EXIF date 2025-07-14 10:30:15 (Immich: ${d1 && d1.localDateTime})`);
  const d4 = byName['DSC00004.JPG'];
  check(d3 && d4 && new Date(d3.localDateTime) < new Date(d4.localDateTime), 'order in the timeline is correct (18:00 without EXIF before 19:10 with EXIF)');
  const stacks = await immich('GET', '/stacks');
  const pair = stacks.find((x) => x.primaryAssetId === d1.id);
  const pairNames = pair ? pair.assets.map((a) => a.originalFileName).sort().join('+') : '-';
  check(stacks.length === 1 && pairNames === 'DSC00001.ARW+DSC00001.JPG', `JPG+ARW stacked in Immich, JPG as cover (${pairNames})`);
  let al = await albums();
  const a1 = al.find((a) => a.albumName === 'a6000-2025.07.14-2025.07.15');
  check(a1 && a1.assetCount === 4, `album "a6000-2025.07.14-2025.07.15" with 4 shots (RAW+JPG only as JPG) (${a1 && a1.assetCount})`);
  const a1Names = a1 ? (await immich('POST', '/search/metadata', { albumIds: [a1.id], size: 100 })).assets.items.map((x) => x.originalFileName).sort() : [];
  check(a1Names.includes('DSC00001.JPG') && !a1Names.includes('DSC00001.ARW'), `only the JPG of the stack in the album, not the ARW (${a1Names.join(', ')})`);

  // ---------------------------------------------------------- 2. same card: "Only new" + album per day
  // Immich reads file size/EXIF in the background after the upload; only then does the quick check find the files
  for (let i = 0; i < 60 && !(await allAssets()).every((a) => a.exifInfo?.fileSizeInByte); i++) await new Promise((r) => { setTimeout(r, 1000); });
  await page.click('#btn-reset');
  await openCard(page);
  await waitPhase(page, /Ready to upload|already in Immich|Error/);
  check(/already in Immich/.test(await dayBox(page, '2025-07-14').locator('.day-info').textContent()), 'already imported days are marked');
  const log2 = await page.textContent('#log');
  check(/Matching: 5 of 8 files already in Immich/.test(log2) && !/Quick check not possible/.test(log2),
    'quick check (file name + size) detects the 5 imported files in the real Immich');
  await page.click('#sel-new');
  check((await page.textContent('#s-sel')) === '3' && (await page.textContent('#s-new')) === '3', '"Only new" selects only day 3 (video + photo + ARW only)');
  // the video tile shows the camera's preview (PRIVATE/M4ROOT/THMBNL/C0001T01.JPG)
  await dayBox(page, '2025-07-16').locator('.day-toggle').click();
  await page.waitForSelector('.day[data-day="2025-07-16"] .tile img', { timeout: 10000 });
  const rawTile = dayBox(page, '2025-07-16').locator('.tile', { hasText: 'ARW' });
  check(await rawTile.count() === 1 && (await rawTile.locator('.cap i').textContent()) === 'ARW', 'ARW only as its own tile');
  await rawTile.locator('img').waitFor({ timeout: 10000 });
  check(await rawTile.locator('img').count() === 1, 'ARW only shows the preview embedded in the RAW file');
  check(await dayBox(page, '2025-07-16').locator('.tile img.sdthumb').count() === 1, 'video tile uses the Sony preview from the SD card (THMBNL)');
  await page.selectOption('#album-mode', 'perday');
  check((await page.textContent('#album-hint')).includes('a6000-2025.07.16'), 'album per day preview: ' + (await page.textContent('#album-hint')));
  // add day 2 (already imported), but clear its album field -> no album for that day
  await dayBox(page, '2025-07-15').locator('.day-cb').check();
  const day2Album = dayBox(page, '2025-07-15').locator('.day-album-name');
  check(await day2Album.inputValue() === 'a6000-2025.07.15', 'day 2: automatic album name prefilled');
  await day2Album.fill('');
  check(await dayBox(page, '2025-07-15').locator('.day-album-auto').count() === 1, 'cleared field shows ↺ to reset');
  await dayBox(page, '2025-07-15').locator('.day-album-auto').click();
  check(await day2Album.inputValue() === 'a6000-2025.07.15', '↺ restores the automatic name');
  await day2Album.fill('');
  check(!(await page.textContent('#album-hint')).includes('a6000-2025.07.15'), 'cleared day is missing from the album list: ' + (await page.textContent('#album-hint')));
  // custom name only for this day
  await dayBox(page, '2025-07-16').locator('.day-album-name').fill('Baltic Sea trip');
  check((await page.textContent('#album-hint')).includes('Baltic Sea trip'), 'custom album name of the day applied: ' + (await page.textContent('#album-hint')));
  await page.click('#btn-upload');
  await waitPhase(page, /Done|Cancelled/);
  check(/3 uploaded, 0 duplicates, 0 errors/.test(await page.textContent('#phase')), 'video + photo + ARW uploaded: ' + (await page.textContent('#phase')));
  al = await albums();
  const a2 = al.find((a) => a.albumName === 'Baltic Sea trip');
  check(a2 && a2.assetCount === 3, `album per day with the custom name "Baltic Sea trip" with 3 files (${a2 && a2.assetCount})`);
  check(!al.some((a) => a.albumName === 'a6000-2025.07.16'), 'no additional automatic album for the renamed day');
  check(!al.some((a) => a.albumName === 'a6000-2025.07.15' || a.albumName === ''), 'cleared album field: no album is created for day 2');
  check(!al.some((a) => a.albumName === 'a6000-2025.07.14'), 'no album for deselected days');
  const mp4 = (await allAssets()).find((a) => a.originalFileName === 'C0001.MP4');
  check(mp4 && mp4.type === 'VIDEO', 'video detected as VIDEO in Immich');
  const rawOnly = (await allAssets()).find((a) => a.originalFileName === 'DSC00006.ARW');
  check(!!rawOnly, 'ARW only (without JPG) uploaded');
  check(rawOnly && rawOnly.localDateTime.startsWith('2025-07-16T12:10:00'), `ARW only with the EXIF date from the RAW file (${rawOnly && rawOnly.localDateTime})`);
  const stacks2 = await immich('GET', '/stacks');
  check(stacks2.length === 1, `ARW only is not stacked, only the pair (${stacks2.length} stacks)`);

  // ---------------------------------------------------------- 3. custom album name for an already imported day
  await page.click('#btn-reset');
  await openCard(page);
  await waitPhase(page, /Ready to upload|already in Immich|Error/);
  await page.click('#sel-none');
  check(await page.isDisabled('#btn-upload'), 'without a selection "Upload" is disabled');
  await dayBox(page, '2025-07-14').locator('.day-cb').check();
  await page.selectOption('#album-mode', 'single');
  await page.fill('#album', 'Baltic Sea holiday');
  await page.waitForFunction(() => !document.getElementById('btn-upload').disabled);
  await page.click('#btn-upload');
  await waitPhase(page, /Done|Cancelled/);
  al = await albums();
  const a3 = al.find((a) => a.albumName === 'Baltic Sea holiday');
  check(a3 && a3.assetCount === 2, `custom album name "Baltic Sea holiday" with the 2 shots of day 1 (${a3 && a3.assetCount})`);
  check((await allAssets()).length === 8, 'no duplicate uploads in Immich');
  check((await allAssets(KEYS.bob)).length === 0, 'Bob\'s Immich account is untouched');

  await browser.close();
  console.log(failures ? `\n✘ ${failures} check(s) failed` : '\n✔ All checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
