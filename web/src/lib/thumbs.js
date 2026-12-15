// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/**
 * Thumbnails for the tiles – straight from the SD card, without decoding the pictures:
 *  - Photos (JPG/ARW): the JPEG preview embedded in the EXIF data by the camera
 *    (only read as a byte range of the file, a few KB).
 *  - Videos: Sony stores a preview per clip at PRIVATE/M4ROOT/THMBNL/<clip>T01.JPG.
 *  - Only if none of these exists: downscale via createImageBitmap (slow, JPG/PNG only).
 * Loading starts only when the tile becomes visible; at most 3 at a time.
 */
const MAX_PARALLEL = 3;
const DECODABLE = /\.(jpe?g|png)$/i;
const DECODE_MAX = 40 * 1024 * 1024;

const cache = new Map(); // shot -> {url, cls} | null
const queue = [];
const waiting = new Map(); // element -> {shot, cb}
let active = 0;
let observer = null;

function getObserver() {
  if (!observer) {
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        observer.unobserve(e.target);
        const job = waiting.get(e.target);
        waiting.delete(e.target);
        if (job) { queue.push(job); pump(); }
      }
    }, { rootMargin: '200px' });
  }
  return observer;
}

function pump() {
  while (active < MAX_PARALLEL && queue.length) {
    const { shot, cb } = queue.shift();
    if (cache.has(shot)) { cb(cache.get(shot)); continue; }
    active++;
    load(shot)
      .catch(() => null)
      .then((t) => { cache.set(shot, t); cb(t); })
      .finally(() => { active--; pump(); });
  }
}

async function load(shot) {
  const video = shot.items.find((x) => x.thumbFile);
  if (video) return { url: URL.createObjectURL(video.thumbFile), cls: 'sdthumb' };
  const emb = shot.items.find((x) => x.meta?.thumb);
  if (emb) {
    const { offset, length } = emb.meta.thumb;
    const blob = emb.file.slice(offset, offset + length, 'image/jpeg');
    // embedded previews are not rotated -> EXIF orientation via CSS class
    return { url: URL.createObjectURL(blob), cls: `rot${emb.meta.orientation || 1}` };
  }
  const it = shot.items.find((x) => DECODABLE.test(x.file.name));
  if (!it || it.file.size > DECODE_MAX || !window.createImageBitmap) return null;
  const bmp = await createImageBitmap(it.file, { resizeWidth: 240, resizeQuality: 'low' });
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  const blob = await new Promise((r) => { c.toBlob(r, 'image/jpeg', 0.7); });
  return blob ? { url: URL.createObjectURL(blob), cls: '' } : null;
}

/** Already loaded thumbnail (for tiles shown again) or undefined. */
export const cachedThumb = (shot) => cache.get(shot);

/** Loads the thumbnail as soon as `el` becomes visible. Returns an unsubscribe function. */
export function watchThumb(el, shot, cb) {
  if (cache.has(shot)) { cb(cache.get(shot)); return () => {}; }
  waiting.set(el, { shot, cb });
  getObserver().observe(el);
  return () => {
    waiting.delete(el);
    observer?.unobserve(el);
    const i = queue.findIndex((j) => j.cb === cb);
    if (i >= 0) queue.splice(i, 1);
  };
}

export function resetThumbs() {
  for (const t of cache.values()) if (t) URL.revokeObjectURL(t.url);
  cache.clear();
  queue.length = 0;
}
