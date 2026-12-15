// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/*
 * Minimal EXIF/TIFF reader for JPG and TIFF-based RAWs (ARW, DNG, NEF, CR2 …).
 * Reads only the beginning of the file and returns:
 *   date        – capture time (DateTimeOriginal > CreateDate > DateTime) as a local Date, else null
 *   model, make – camera
 *   orientation – EXIF orientation (1, 3, 6, 8 …)
 *   thumb       – {offset, length} of the smallest embedded JPEG preview or null
 *
 * Speed: at first only 72 KB are read – a JPEG APP1 segment is at most 64 KB, and Sony ARW files
 * also have their headers at the beginning. Only if a pointer goes beyond that, up to 512 KB
 * are read once more.
 */

const FIRST_READ = 72 * 1024;
const MAX_READ = 512 * 1024;
const EXIF_DATE = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;
const EXIF_MAGIC = 0x45786966; // "Exif"

export function parseExifDate(s) {
  const m = EXIF_DATE.exec(String(s || '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  if (y < 1971 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d, h, mi, se); // camera time = local time
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** Reads a TIFF header from `start`. Returns true if data beyond the buffer would be needed. */
function readTiff(view, start, out) {
  const size = view.byteLength;
  if (start + 8 > size) return true;
  const bo = view.getUint16(start);
  const le = bo === 0x4949;
  if (!le && bo !== 0x4d4d) return false;
  const u16 = (o) => view.getUint16(o, le);
  const u32 = (o) => view.getUint32(o, le);
  if (u16(start + 2) !== 42) return false;
  let needMore = false;

  const ascii = (entry) => {
    const count = u32(entry + 4);
    const off = count <= 4 ? entry + 8 : start + u32(entry + 8);
    if (off + count > size) { needMore = true; return null; }
    let s = '';
    for (let i = 0; i < count; i++) {
      const c = view.getUint8(off + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s.trim();
  };
  const value = (entry) => (u16(entry + 2) === 3 ? u16(entry + 8) : u32(entry + 8));

  const tags = {};
  const thumbs = [];
  const readIfd = (rel, ifdName) => {
    if (!rel) return 0;
    const p = start + rel;
    if (p + 2 > size) { needMore = true; return 0; }
    const n = u16(p);
    if (n > 1000) return 0;
    if (p + 2 + n * 12 > size) { needMore = true; return 0; }
    let tOff = 0;
    let tLen = 0;
    for (let i = 0; i < n; i++) {
      const e = p + 2 + i * 12;
      switch (u16(e)) {
        case 0x010f: tags.make = tags.make || ascii(e); break;
        case 0x0110: tags.model = tags.model || ascii(e); break;
        case 0x0112: if (ifdName === 'ifd0') tags.orientation = value(e); break;
        case 0x0132: tags.dateTime = tags.dateTime || ascii(e); break;
        case 0x9003: tags.dateTimeOriginal = ascii(e); break;
        case 0x9004: tags.createDate = ascii(e); break;
        case 0x8769: tags.exifIfd = value(e); break;
        case 0x0201: tOff = value(e); break;
        case 0x0202: tLen = value(e); break;
        default: break;
      }
    }
    if (tOff && tLen) thumbs.push({ offset: start + tOff, length: tLen });
    const nextPos = p + 2 + n * 12;
    return nextPos + 4 <= size ? u32(nextPos) : 0;
  };

  const ifd1 = readIfd(u32(start + 4), 'ifd0');
  if (ifd1) readIfd(ifd1, 'ifd1');
  if (tags.exifIfd) readIfd(tags.exifIfd, 'exif');

  out.make = tags.make || null;
  out.model = tags.model || null;
  out.orientation = tags.orientation || 1;
  out.date = parseExifDate(tags.dateTimeOriginal) || parseExifDate(tags.createDate) || parseExifDate(tags.dateTime);
  let best = null;
  for (const t of thumbs) if (t.length > 500 && (!best || t.length < best.length)) best = t;
  out.thumb = best;
  return needMore;
}

function parse(view, out) {
  if (view.byteLength < 12) return false;
  if (view.getUint16(0) !== 0xffd8) return readTiff(view, 0, out); // TIFF-based RAWs
  // JPEG: walk the markers up to APP1/Exif
  let p = 2;
  while (p + 4 < view.byteLength) {
    if (view.getUint8(p) !== 0xff) return false;
    const marker = view.getUint8(p + 1);
    const len = view.getUint16(p + 2);
    if (marker === 0xe1 && p + 10 <= view.byteLength && view.getUint32(p + 4) === EXIF_MAGIC) {
      if (p + 2 + len > view.byteLength) return true;
      return readTiff(view, p + 10, out);
    }
    if (marker === 0xda || marker === 0xd9) return false; // image data starts
    p += 2 + len;
  }
  return p < MAX_READ;
}

export async function readMeta(file) {
  const blank = () => ({ date: null, make: null, model: null, orientation: 1, thumb: null });
  let out = blank();
  try {
    let len = Math.min(file.size, FIRST_READ);
    let needMore = parse(new DataView(await file.slice(0, len).arrayBuffer()), out);
    if (needMore && file.size > len) {
      out = blank();
      len = Math.min(file.size, MAX_READ);
      needMore = parse(new DataView(await file.slice(0, len).arrayBuffer()), out);
    }
    if (out.thumb && out.thumb.offset + out.thumb.length > file.size) out.thumb = null;
  } catch {
    /* unreadable -> defaults */
  }
  return out;
}
