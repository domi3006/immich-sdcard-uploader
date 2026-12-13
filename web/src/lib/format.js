/** Formatierungs- und Datumshilfen (rein, ohne DOM). */

const UNITS = ['KB', 'MB', 'GB', 'TB'];
const DASH = /-/g;

export const pad = (n) => String(n).padStart(2, '0');

export function fmtSize(b) {
  if (b < 1024) return `${b} B`;
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < UNITS.length - 1);
  return `${b.toFixed(b < 10 ? 1 : 0).replace('.', ',')} ${UNITS[i]}`;
}

export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const dayDots = (key) => key.replace(DASH, '.');

const dayFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
export const fmtDay = (d) => dayFmt.format(d);
export const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/**
 * Zeitstempel für Immich: Kamera-Uhrzeit "schwebend" (ohne Zeitzone, als Z markiert).
 * So speichert Immich auch EXIF-Zeiten ohne Zeitzone – damit stehen Bilder mit und ohne
 * EXIF-Datum in der Zeitleiste korrekt nebeneinander (in echtem Immich v3 geprüft).
 */
export function floatingIso(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.000Z`;
}
