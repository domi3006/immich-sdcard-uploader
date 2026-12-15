// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
// node --test: walking folders (File System Access API, simulated)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { walkDir } from './files.js';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const stats = { active: 0, max: 0, calls: 0 };
const file = (name) => ({
  kind: 'file', name,
  async getFile() { stats.calls++; stats.active++; stats.max = Math.max(stats.max, stats.active); await sleep(2); stats.active--; return { name }; },
});
const dir = (name, entries) => ({ kind: 'directory', name, async *values() { yield* entries; } });

test('walkDir: finds media, fetches files in parallel, skips Sony management folders', async () => {
  const photos = Array.from({ length: 40 }, (_, i) => file(`DSC${i}.${i % 2 ? 'ARW' : 'JPG'}`));
  const card = dir('SD', [
    dir('DCIM', [dir('100MSDCF', [...photos, file('notes.txt')])]),
    dir('PRIVATE', [dir('M4ROOT', [
      dir('CLIP', [file('C0001.MP4')]),
      dir('THMBNL', [file('C0001T01.JPG'), file('other.JPG')]),
      dir('SONY', [file('x.JPG')]),
    ])]),
    dir('.Trashes', [file('y.JPG')]),
  ]);
  const out = [];
  let reported = 0;
  await walkDir(card, 'SD', out, (n) => { reported = n; });
  const paths = out.map((x) => x.path).sort();
  assert.equal(out.length, 42);
  assert.equal(reported, 42);
  assert.ok(paths.includes('SD/PRIVATE/M4ROOT/CLIP/C0001.MP4'));
  assert.ok(paths.includes('SD/PRIVATE/M4ROOT/THMBNL/C0001T01.JPG'));
  assert.ok(!paths.some((p) => /notes|other|SONY|Trashes/.test(p)));
  assert.equal(stats.calls, 42); // only matching files are opened
  assert.equal(stats.max, 8);
});
