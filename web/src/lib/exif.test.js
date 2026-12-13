// node --test: EXIF-Leser (liest möglichst wenig von der Karte)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMeta } from './exif.js';

/** Baut einen Little-Endian-TIFF-Block mit IFD0 (Model, Orientation, Thumb) und Exif-IFD (DateTimeOriginal). */
function tiff({ exifAt = 0, total = 0 } = {}) {
  const buf = new Uint8Array(Math.max(total, 4096));
  const v = new DataView(buf.buffer);
  v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, 8, true);
  const model = 'ILCE-6000\0';
  const date = '2025:07:14 10:30:15\0';
  const exifIfd = exifAt || 512;
  // IFD0: 4 Einträge
  let p = 8;
  v.setUint16(p, 4, true); p += 2;
  const entry = (tag, type, count, val) => { v.setUint16(p, tag, true); v.setUint16(p + 2, type, true); v.setUint32(p + 4, count, true); v.setUint32(p + 8, val, true); p += 12; };
  entry(0x0110, 2, model.length, 200);
  entry(0x0112, 3, 1, 6);
  entry(0x8769, 4, 1, exifIfd);
  entry(0x0201, 4, 1, 1024); // Thumb-Offset
  v.setUint32(p, 0, true);
  for (let i = 0; i < model.length; i++) buf[200 + i] = model.charCodeAt(i);
  // Exif-IFD
  p = exifIfd;
  v.setUint16(p, 1, true); p += 2;
  entry(0x9003, 2, date.length, exifIfd + 40);
  for (let i = 0; i < date.length; i++) buf[exifIfd + 40 + i] = date.charCodeAt(i);
  return buf;
}

function spyFile(bytes) {
  const reads = [];
  const blob = new Blob([bytes]);
  return {
    reads,
    size: blob.size,
    slice(a, b, t) { reads.push(b - a); return blob.slice(a, b, t); },
  };
}

test('Header am Dateianfang: nur ein kleiner Lesezugriff', async () => {
  const f = spyFile(tiff({ total: 3 * 1024 * 1024 }));
  const m = await readMeta(f);
  assert.equal(m.model, 'ILCE-6000');
  assert.equal(m.orientation, 6);
  assert.equal(m.date.getHours(), 10);
  assert.deepEqual(f.reads, [72 * 1024]);
});

test('Exif-IFD weiter hinten: einmal nachlesen, Datum trotzdem gefunden', async () => {
  const f = spyFile(tiff({ exifAt: 200 * 1024, total: 3 * 1024 * 1024 }));
  const m = await readMeta(f);
  assert.equal(m.date?.getFullYear(), 2025);
  assert.deepEqual(f.reads, [72 * 1024, 512 * 1024]);
});

test('JPEG mit APP1/Exif', async () => {
  const t = tiff();
  const app1Len = 2 + 6 + t.length;
  const jpg = new Uint8Array(4 + app1Len + 2 + 1000);
  const v = new DataView(jpg.buffer);
  v.setUint16(0, 0xffd8); v.setUint16(2, 0xffe1); v.setUint16(4, app1Len);
  jpg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 6);
  jpg.set(t, 12);
  v.setUint16(4 + app1Len, 0xffda);
  const f = spyFile(jpg);
  const m = await readMeta(f);
  assert.equal(m.model, 'ILCE-6000');
  assert.equal(m.date.getMinutes(), 30);
  assert.equal(f.reads.length, 1);
});

test('Datei ohne EXIF', async () => {
  const m = await readMeta(spyFile(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
  assert.equal(m.date, null);
});
