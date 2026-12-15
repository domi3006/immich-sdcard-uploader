// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
// node --test: fast reading (parallelism, RAW+JPG read only once)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapLimit, readAllMeta } from './scan.js';

const LATENCY = 5; // ms per access – simulates the SD card behind Android
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** Card with `n` shots: RAW+JPG, ARW only, JPG only, JPG without EXIF date (+ ARW), video. */
function card(n) {
  const items = [];
  const f = (name, date) => ({ name, lastModified: Date.UTC(2025, 0, 1), date });
  for (let i = 0; i < n; i++) {
    const d = new Date(2025, 6, 14, 10, 0, i);
    const base = `DCIM/100MSDCF/DSC${String(i).padStart(5, '0')}`;
    const kind = i % 5;
    if (kind === 0 || kind === 1) {
      items.push({ path: `${base}.JPG`, group: 'photo', file: f('x.JPG', d) });
      items.push({ path: `${base}.ARW`, group: 'raw', file: f('x.ARW', d) });
    } else if (kind === 2) items.push({ path: `${base}.ARW`, group: 'raw', file: f('x.ARW', d) });
    else if (kind === 3) {
      items.push({ path: `${base}.JPG`, group: 'photo', file: f('x.JPG', null) }); // EXIF removed
      items.push({ path: `${base}.ARW`, group: 'raw', file: f('x.ARW', d) });
    } else items.push({ path: `PRIVATE/M4ROOT/CLIP/C${i}.MP4`, group: 'video', file: f('x.MP4', null) });
  }
  return items;
}

function fakeReader() {
  const stats = { reads: 0, active: 0, maxActive: 0 };
  const readMeta = async (file) => {
    stats.reads++;
    stats.active++;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    await sleep(LATENCY);
    stats.active--;
    return { date: file.date, make: 'SONY', model: 'ILCE-6000', orientation: 1, thumb: file.date ? { offset: 100, length: 9000, of: file.name } : null };
  };
  return { readMeta, stats };
}

test('mapLimit: keeps the order, at most limit at a time', async () => {
  let active = 0;
  let max = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
    active++; max = Math.max(max, active); await sleep(3); active--; return x * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.equal(max, 3);
});

test('RAW+JPG: only the JPG is read, the ARW takes over the date without the other preview', async () => {
  const items = card(10);
  const { readMeta, stats } = fakeReader();
  const res = await readAllMeta(items, { readMeta });
  // 10 shots: 4×RAW+JPG (1 access), 2×ARW only (1), 2×JPG without date + ARW (2), 2×video (0)
  assert.equal(stats.reads, 4 + 2 + 4);
  assert.equal(res.reads, stats.reads);
  const arw = items.find((x) => x.path.endsWith('00000.ARW'));
  assert.equal(arw.dateFromFile, false);
  assert.equal(arw.date.getSeconds(), 0);
  assert.equal(arw.meta.thumb, null);
  assert.equal(arw.meta.model, 'ILCE-6000');
  const jpg = items.find((x) => x.path.endsWith('00000.JPG'));
  assert.equal(jpg.meta.thumb.of, 'x.JPG');
  // JPG without EXIF: file date; its ARW was read itself and has the capture date
  const noExif = items.find((x) => x.path.endsWith('00003.JPG'));
  assert.equal(noExif.dateFromFile, true);
  assert.equal(items.find((x) => x.path.endsWith('00003.ARW')).dateFromFile, false);
  assert.equal(res.noExif, 2);
  const video = items.find((x) => x.group === 'video');
  assert.equal(video.dateFromFile, true);
  for (const it of items) assert.ok(it.date instanceof Date);
});

test('parallel: 2500 files need only a fraction of the access time', async () => {
  const items = card(1500); // 2400 files
  const { readMeta, stats } = fakeReader();
  let last = 0;
  const t0 = performance.now();
  await readAllMeta(items, { readMeta, onProgress: (d, t) => { assert.ok(d >= last && d <= t); last = d; } });
  const ms = performance.now() - t0;
  const sequentialMs = items.filter((x) => x.group !== 'video').length * LATENCY; // previously: every file one after another
  assert.equal(last, items.length);
  assert.equal(stats.maxActive, 8);
  assert.equal(stats.reads, 1500); // instead of 2100 picture files
  assert.ok(ms < sequentialMs / 5, `${ms.toFixed(0)} ms statt ~${sequentialMs} ms`);
  console.log(`# ${items.length} Dateien: ${stats.reads} Zugriffe, ${ms.toFixed(0)} ms (vorher ~${sequentialMs} ms)`);
});

test('cancel: no further accesses after shouldStop', async () => {
  const items = card(200);
  const { readMeta, stats } = fakeReader();
  let stop = false;
  setTimeout(() => { stop = true; }, 2 * LATENCY);
  await readAllMeta(items, { readMeta, shouldStop: () => stop });
  assert.ok(stats.reads < 60, `${stats.reads} Zugriffe`);
});
