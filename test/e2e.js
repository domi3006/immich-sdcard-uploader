// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
'use strict';
/*
 * End-to-end test: Android Chrome (Pixel 7 emulation) against the uploader container + mock Immich.
 * Usage: node e2e.js   (environment: APP_URL, LAN_URL, MOCK_URL, MOCK_MAJOR, APP_PASSWORD)
 */
const { chromium, devices } = require('playwright');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const APP_URL = process.env.APP_URL || 'http://localhost:3000/';
const LAN_URL = process.env.LAN_URL; // non-secure context (like a phone on Wi-Fi via http)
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

// ------------------------------------------------------------ simulated SD card (Sony a6000)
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
  console.log(`\n=== Mock-Immich v${MAJOR}.x, App ${APP_URL}${PW ? ' (with password)' : ''} ===`);

  // ---------------------------------------------------------- 0. Auth
  if (PW) {
    const r = await fetch(APP_URL + 'app/config');
    check(r.status === 401, `without password -> 401 (got ${r.status})`);
  }

  // ---------------------------------------------------------- 1. SHA-1 implementation
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    const sizes = [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 1 << 20];
    let allOk = true;
    for (const n of sizes) {
      const b = crypto.randomBytes(n);
      const js = await page.evaluate((arr) => {
        const h = new window.Sha1();
        const u = new Uint8Array(arr);
        // feed it in uneven chunks
        let o = 0, s = 7;
        while (o < u.length) { h.update(u.subarray(o, o + s)); o += s; s = s * 3 + 1; }
        return h.hex();
      }, [...b]);
      if (js !== sha1(b)) { allOk = false; console.log('   mismatch at', n); }
    }
    check(allOk, 'JS SHA-1 matches Node crypto (including block boundaries)');
    check((await page.textContent('#conn')).includes(`Immich ${MAJOR}.`), 'connection status shows the Immich version: ' + (await page.textContent('#conn')));
    await ctx.close();
  }

  // ---------------------------------------------------------- 2. file selection (Android file dialog) + upload
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    const ua = await page.evaluate(() => navigator.userAgent);
    check(/Android/.test(ua), 'Android Chrome emulation active');
    await page.setInputFiles('#in-files', [...dcim, junk]);
    let ph = await waitPhase(page, /Ready to upload|Error/);
    check(/Ready/.test(ph), 'analysis finished: ' + ph);
    check(await page.textContent('#s-found') === '5', '5 files detected (txt ignored)');
    check(await page.textContent('#s-new') === '5', '5 new');
    check(await page.inputValue('#album-mode') === 'perday', 'default: one album per capture day');
    const dayAlbums = await page.$$eval('.day-album-name', (els) => els.map((e) => e.value));
    const dayCount = await page.locator('.day').count();
    check(dayAlbums.length === dayCount && dayAlbums.every((n) => /^camera-2026\.07\.\d\d$/.test(n)),
      `every day has an automatic album name with ALBUM_PREFIX: ${dayAlbums.join(', ')}`);
    await page.click('#btn-upload');
    ph = await waitPhase(page, /Done|Cancelled/);
    check(/5 uploaded, 0 duplicates, 0 errors/.test(ph), 'upload: ' + ph);
    const st = await mock('/__state');
    check(st.assets.length === 5, `mock Immich has 5 assets (${st.assets.length})`);
    const names = st.assets.map((a) => a.filename).sort();
    check(JSON.stringify(names) === JSON.stringify(['DSC00001.ARW', 'DSC00001.JPG', 'DSC00002.ARW', 'DSC00002.JPG', 'DSC00003.JPG']), 'file names correct');
    const okChecksums = dcim.every((f) => st.assets.some((a) => a.checksum === sha1(fs.readFileSync(f))));
    check(okChecksums, 'file contents arrived unchanged (SHA-1)');
    const f0 = st.assets[0].fields;
    check(MAJOR < 3 ? !!(f0.deviceAssetId && f0.deviceId) : !('deviceAssetId' in f0), `version-dependent fields correct (${Object.keys(f0).join(',')})`);
    const byId = Object.fromEntries(st.assets.map((a) => [a.id, a.filename]));
    const stackNames = st.stacks.map((x) => x.assetIds.map((id) => byId[id]).join('+')).sort();
    check(JSON.stringify(stackNames) === JSON.stringify(['DSC00001.JPG+DSC00001.ARW', 'DSC00002.JPG+DSC00002.ARW']),
      `RAW+JPG pairs stacked in Immich, JPG as cover: ${stackNames.join(', ')}`);
    const albumNames = st.albums.map((a) => a.albumName).sort();
    const total = st.albums.reduce((n, a) => n + a.assetIds.length, 0);
    const inAlbums = st.albums.flatMap((a) => a.assetIds.map((id) => byId[id])).sort();
    check(JSON.stringify(albumNames) === JSON.stringify([...dayAlbums].sort()) && total === 3,
      `one album per day created (${albumNames.join(', ')}), 3 shots in total`);
    check(JSON.stringify(inAlbums) === JSON.stringify(['DSC00001.JPG', 'DSC00002.JPG', 'DSC00003.JPG']),
      `RAW+JPG: only the JPG (cover of the stack) in the album: ${inAlbums.join(', ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------- 3. same card again -> all duplicates
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    await page.setInputFiles('#in-files', dcim);
    const ph = await waitPhase(page, /Ready|already in Immich|Error/);
    check(/Everything already in Immich/.test(ph), 'second run detects everything as existing: ' + ph);
    check(await page.textContent('#s-dup') === '5', '5 marked as duplicates');
    const uploads = (await mock('/__state')).requests.filter((r) => r.path === '/api/assets' && r.method === 'POST').length;
    check(uploads === 5, 'no repeated uploads sent');
    const reqs = (await mock('/__state')).requests;
    check(reqs.some((r) => r.path === '/api/search/metadata') && !reqs.slice(-20).some((r) => r.path === '/api/assets/bulk-upload-check'),
      'quick check via file name + size (no checksums needed)');
    await ctx.close();
  }

  // ---------------------------------------------------------- 4. whole SD card via folder dialog (File System Access API)
  {
    const { ctx, page } = await newPage(browser, APP_URL);
    check(await page.isVisible('#btn-dir'), 'folder button visible (secure context)');
    check(!(await page.isVisible('#btn-dirinput')), 'only ONE folder button visible');
    // bring the files of the "SD card" into the browser and simulate directory handles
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
    let ph = await waitPhase(page, /Ready to upload|already in Immich|Error/, 300000);
    check(await page.textContent('#s-found') === '6', `6 files found (thumbnail/txt skipped): ${await page.textContent('#s-found')}`);
    check(await page.textContent('#s-new') === '1' && await page.textContent('#s-dup') === '5', 'only the video is new');
    await page.click('#btn-upload');
    ph = await waitPhase(page, /Done|Cancelled/, 300000);
    check(/1 uploaded, 0 duplicates, 0 errors/.test(ph), 'large video (300 MB) uploaded: ' + ph);
    const st = await mock('/__state');
    const v = st.assets.find((a) => a.filename === 'C0001.MP4');
    check(v && v.size === fs.statSync(bigVideo).size && v.checksum === sha1(fs.readFileSync(bigVideo)), 'video arrived complete and unchanged');
    check(!st.assets.some((a) => /T01\.JPG$/.test(a.filename)), 'Sony preview (THMBNL) not uploaded');
    await ctx.close();
  }

  // ---------------------------------------------------------- 5. non-secure context (http via LAN IP, like on the phone)
  if (LAN_URL) {
    const { ctx, page } = await newPage(browser, LAN_URL);
    const sec = await page.evaluate(() => ({ s: window.isSecureContext, subtle: !!(window.crypto && window.crypto.subtle) }));
    check(sec.s === false && sec.subtle === false, `LAN access is not a secure context, no crypto.subtle (${JSON.stringify(sec)})`);
    check(!(await page.isVisible('#btn-dir')), 'File System Access button hidden');
    check(await page.isVisible('#btn-files'), 'file selection visible as fallback');
    // metadata search not available -> fallback to checksums (JS SHA-1, since there is no crypto.subtle)
    await mock('/__config', { method: 'POST', body: JSON.stringify({ search: false }) });
    const extra = mk('DCIM/101MSDCF/DSC00100.JPG', 250_000);
    await page.setInputFiles('#in-files', [extra, dcim[0]]);
    let ph = await waitPhase(page, /Ready to upload|Error/);
    check(await page.textContent('#s-new') === '1' && await page.textContent('#s-dup') === '1', 'JS SHA-1 in the worker detects the duplicate correctly');
    check(/Quick check not possible/.test(await page.textContent('#log')), 'fallback to checksums is reported');
    await page.selectOption('#album-mode', 'single');
    await page.fill('#album', 'Holiday');
    await page.click('#btn-upload');
    ph = await waitPhase(page, /Done|Cancelled/);
    check(/1 uploaded/.test(ph), 'upload without HTTPS works: ' + ph);
    const st = await mock('/__state');
    const al = st.albums.find((a) => a.albumName === 'Holiday');
    check(al && al.assetIds.length === 2, 'new album "Holiday" with new + existing picture');
    await ctx.close();
  }

  // ---------------------------------------------------------- 6. error case: Immich rejects
  {
    const r = await fetch(APP_URL + 'app/upload', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x', ...(PW ? { authorization: 'Basic ' + Buffer.from('x:' + PW).toString('base64') } : {}) },
      body: '--x\r\nContent-Disposition: form-data; name="foo"\r\n\r\nbar\r\n--x--\r\n',
    });
    check(r.status === 400, `invalid upload is answered with an Immich error (HTTP ${r.status})`);
  }

  await browser.close();
  fs.rmSync(card, { recursive: true, force: true });
  console.log(failures ? `\n✘ ${failures} check(s) failed` : '\n✔ All checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
