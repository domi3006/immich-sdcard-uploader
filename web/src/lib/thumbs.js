/**
 * Vorschaubilder für die Kacheln – direkt von der SD-Karte, ohne die Bilder zu dekodieren:
 *  - Fotos (JPG/ARW): das von der Kamera im EXIF eingebettete JPEG-Vorschaubild
 *    (wird nur als Byte-Ausschnitt der Datei gelesen, wenige KB).
 *  - Videos: Sony legt pro Clip ein Vorschaubild unter PRIVATE/M4ROOT/THMBNL/<Clip>T01.JPG ab.
 *  - Nur wenn nichts davon existiert: verkleinern per createImageBitmap (langsam, nur JPG/PNG).
 * Geladen wird erst, wenn die Kachel sichtbar wird; höchstens 3 gleichzeitig.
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
    // eingebettete Vorschaubilder sind nicht gedreht -> EXIF-Ausrichtung per CSS-Klasse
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

/** Bereits geladenes Vorschaubild (für erneut eingeblendete Kacheln) oder undefined. */
export const cachedThumb = (shot) => cache.get(shot);

/** Lädt das Vorschaubild, sobald `el` sichtbar wird. Liefert eine Abmeldefunktion. */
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
