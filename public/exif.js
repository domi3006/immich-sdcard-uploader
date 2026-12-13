/*
 * Minimaler EXIF/TIFF-Leser für JPG und TIFF-basierte RAWs (ARW, DNG, NEF, CR2 …).
 * Liest nur den Dateianfang und liefert:
 *   date        – Aufnahmezeit (DateTimeOriginal > CreateDate > DateTime) als lokale Date, sonst null
 *   model, make – Kamera
 *   orientation – EXIF-Ausrichtung (1, 3, 6, 8 …)
 *   thumb       – {offset, length} des kleinsten eingebetteten JPEG-Vorschaubilds oder null
 */
(function (root) {
  'use strict';

  const HEAD = 512 * 1024;

  function parseExifDate(s) {
    const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s || '').trim());
    if (!m) return null;
    const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
    if (y < 1971 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const dt = new Date(y, mo - 1, d, h, mi, se); // Kamerazeit = lokale Zeit
    return isNaN(dt) ? null : dt;
  }

  function readTiff(view, start, out) {
    if (start + 8 > view.byteLength) return;
    const bo = view.getUint16(start);
    const le = bo === 0x4949;
    if (!le && bo !== 0x4d4d) return;
    const u16 = (o) => view.getUint16(o, le);
    const u32 = (o) => view.getUint32(o, le);
    if (u16(start + 2) !== 42) return;

    const ascii = (entry) => {
      const count = u32(entry + 4);
      const off = count <= 4 ? entry + 8 : start + u32(entry + 8);
      if (off + count > view.byteLength) return null;
      let s = '';
      for (let i = 0; i < count; i++) {
        const c = view.getUint8(off + i);
        if (c === 0) break;
        s += String.fromCharCode(c);
      }
      return s.trim();
    };
    const value = (entry) => {
      const type = u16(entry + 2);
      if (type === 3) return u16(entry + 8);
      return u32(entry + 8);
    };

    const tags = {};
    const thumbs = [];
    const readIfd = (rel, ifdName) => {
      const p = start + rel;
      if (!rel || p + 2 > view.byteLength) return 0;
      const n = u16(p);
      if (n > 1000 || p + 2 + n * 12 > view.byteLength) return 0;
      let tOff = 0, tLen = 0;
      for (let i = 0; i < n; i++) {
        const e = p + 2 + i * 12;
        const tag = u16(e);
        switch (tag) {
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
      return nextPos + 4 <= view.byteLength ? u32(nextPos) : 0;
    };

    const ifd1 = readIfd(u32(start + 4), 'ifd0');
    if (ifd1) readIfd(ifd1, 'ifd1');
    if (tags.exifIfd) readIfd(tags.exifIfd, 'exif');

    out.make = tags.make || null;
    out.model = tags.model || null;
    out.orientation = tags.orientation || 1;
    out.date = parseExifDate(tags.dateTimeOriginal) || parseExifDate(tags.createDate) || parseExifDate(tags.dateTime);
    const usable = thumbs.filter((t) => t.length > 500).sort((a, b) => a.length - b.length);
    out.thumb = usable[0] || null;
  }

  async function readMeta(file) {
    const out = { date: null, make: null, model: null, orientation: 1, thumb: null };
    try {
      const buf = await file.slice(0, Math.min(file.size, HEAD)).arrayBuffer();
      const view = new DataView(buf);
      if (view.byteLength < 12) return out;
      if (view.getUint16(0) === 0xffd8) {
        // JPEG: Marker durchgehen bis APP1/Exif
        let p = 2;
        while (p + 4 < view.byteLength) {
          if (view.getUint8(p) !== 0xff) break;
          const marker = view.getUint8(p + 1);
          const len = view.getUint16(p + 2);
          if (marker === 0xe1 && view.getUint32(p + 4) === 0x45786966 /* Exif */) {
            readTiff(view, p + 10, out);
            break;
          }
          if (marker === 0xda || marker === 0xd9) break; // Bilddaten beginnen
          p += 2 + len;
        }
      } else {
        readTiff(view, 0, out); // TIFF-basierte RAWs
      }
      if (out.thumb && out.thumb.offset + out.thumb.length > file.size) out.thumb = null;
    } catch { /* unlesbar -> Standardwerte */ }
    return out;
  }

  root.ExifLite = { readMeta, parseExifDate };
})(typeof self !== 'undefined' ? self : this);
