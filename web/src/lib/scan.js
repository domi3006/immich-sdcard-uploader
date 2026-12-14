/**
 * Schnelles Einlesen der Aufnahmedaten.
 *
 * Auf Android liegt die SD-Karte hinter dem Storage Access Framework: jeder Dateizugriff ist ein
 * Umweg über mehrere Prozesse und kostet – unabhängig von der Datenmenge – spürbar Zeit. Bei
 * tausenden Dateien bestimmt deshalb die Wartezeit pro Zugriff die Dauer, nicht die Bandbreite.
 * Darum:
 *  - mehrere Dateien gleichzeitig lesen (die Wartezeiten überlappen sich),
 *  - bei RAW+JPG nur EINE Datei der Aufnahme lesen: Beide tragen dieselbe Aufnahmezeit; die
 *    zweite Datei wird nur gelesen, wenn die erste kein EXIF-Datum hat.
 */

export const META_CONCURRENCY = 8;

/** Wendet fn auf alle Einträge an, höchstens `limit` gleichzeitig. Reihenfolge der Ergebnisse bleibt. */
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
/** Schlüssel einer Aufnahme: gleicher Ordner + gleicher Name ohne Endung (Videos getrennt). */
export const shotKey = (it) => it.path.replace(EXT_STRIP, '').toLowerCase() + (it.group === 'video' ? '#v' : '');

const NO_META = () => ({ date: null, make: null, model: null, orientation: 1, thumb: null });

/**
 * Setzt it.meta, it.date und it.dateFromFile für alle items.
 * opts: { readMeta(file), concurrency, onProgress(done, total), shouldStop() }
 * Liefert { noExif, reads } (Bilder ohne EXIF-Datum, tatsächlich gelesene Dateien).
 */
export async function readAllMeta(items, { readMeta, concurrency = META_CONCURRENCY, onProgress = () => {}, shouldStop = () => false }) {
  const total = items.length;
  let done = 0;
  let reads = 0;
  const tick = (n = 1) => { done += n; onProgress(done, total); };

  // Aufnahmen bilden; je Aufnahme zuerst das JPG lesen (kleiner Header, enthält das Vorschaubild)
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
  // Partner (z. B. ARW zum JPG): Datum übernehmen; nur ohne EXIF-Datum selbst lesen
  const rest = [];
  for (const g of lists) {
    const first = g[0];
    for (const it of g.slice(1)) {
      if (first.meta?.date) {
        // eigenes Vorschaubild nicht übernehmen – die Bytes gehören zur anderen Datei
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
      // Kein EXIF-Datum: Erstellungs-/Änderungsdatum der Datei verwenden
      it.date = new Date(it.file.lastModified || Date.now());
      it.dateFromFile = true;
      if (it.group !== 'video') noExif++;
    }
  }
  return { noExif, reads };
}
