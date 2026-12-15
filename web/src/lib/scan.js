// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/**
 * Fast reading of the capture dates.
 *
 * On Android the SD card sits behind the Storage Access Framework: every file access is a detour
 * through several processes and costs noticeable time – regardless of the amount of data. With
 * thousands of files the waiting time per access therefore determines the duration, not the
 * bandwidth. Hence:
 *  - read several files at the same time (the waiting times overlap),
 *  - for RAW+JPG read only ONE file of the shot: both carry the same capture time; the second
 *    file is only read if the first one has no EXIF date.
 */

export const META_CONCURRENCY = 8;

/** Applies fn to all entries, at most `limit` at a time. The order of the results is kept. */
export async function mapLimit(list, limit, fn, shouldStop = () => false) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length && !shouldStop()) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

const EXT_STRIP = /\.[^./]+$/;
/** Key of a shot: same folder + same name without extension (videos separate). */
export const shotKey = (it) => it.path.replace(EXT_STRIP, '').toLowerCase() + (it.group === 'video' ? '#v' : '');

const NO_META = () => ({ date: null, make: null, model: null, orientation: 1, thumb: null });

/**
 * Sets it.meta, it.date and it.dateFromFile for all items.
 * opts: { readMeta(file), concurrency, onProgress(done, total), shouldStop() }
 * Returns { noExif, reads } (pictures without EXIF date, files actually read).
 */
export async function readAllMeta(items, { readMeta, concurrency = META_CONCURRENCY, onProgress = () => {}, shouldStop = () => false }) {
  const total = items.length;
  let done = 0;
  let reads = 0;
  const tick = (n = 1) => { done += n; onProgress(done, total); };

  // build shots; read the JPG of each shot first (small header, contains the preview image)
  const groups = new Map();
  for (const it of items) {
    if (it.group === 'video') { it.meta = NO_META(); continue; }
    const k = shotKey(it);
    const g = groups.get(k);
    if (g) g.push(it); else groups.set(k, [it]);
  }
  tick(total - [...groups.values()].reduce((s, g) => s + g.length, 0));
  const read = async (it) => { reads++; it.meta = await readMeta(it.file); tick(); };
  const lists = [...groups.values()];
  for (const g of lists) g.sort((a, b) => (a.group === 'photo' ? 0 : 1) - (b.group === 'photo' ? 0 : 1));

  await mapLimit(lists, concurrency, (g) => read(g[0]), shouldStop);
  // partner (e.g. ARW of the JPG): take over the date; only read it itself without an EXIF date
  const rest = [];
  for (const g of lists) {
    const first = g[0];
    for (const it of g.slice(1)) {
      if (first.meta?.date) {
        // do not take over the preview image – its bytes belong to the other file
        it.meta = { ...first.meta, thumb: null };
        tick();
      } else rest.push(it);
    }
  }
  await mapLimit(rest, concurrency, read, shouldStop);
  if (shouldStop()) return { noExif: 0, reads };

  let noExif = 0;
  for (const it of items) {
    if (!it.meta) it.meta = NO_META();
    if (it.meta.date) {
      it.date = it.meta.date;
      it.dateFromFile = false;
    } else {
      // no EXIF date: use the creation/modification date of the file
      it.date = new Date(it.file.lastModified || Date.now());
      it.dateFromFile = true;
      if (it.group !== 'video') noExif++;
    }
  }
  return { noExif, reads };
}
