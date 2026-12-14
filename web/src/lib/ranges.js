import { dayKey } from './format.js';

/**
 * Zeiträume für die Metadaten-Suche: je Aufnahmetag ein Tag Puffer davor und danach
 * (Immich speichert die Zeit evtl. in UTC oder einer anderen Zeitzone als die Kamera).
 */
export function searchRanges(items) {
  const days = [...new Set(items.map((x) => x.shot?.day || dayKey(x.date)))].sort();
  const ranges = [];
  for (const d of days) {
    const [y, m, dd] = d.split('-').map(Number);
    const after = new Date(y, m - 1, dd - 1).getTime();
    const before = new Date(y, m - 1, dd + 2).getTime();
    const last = ranges[ranges.length - 1];
    if (last && after <= last[1]) last[1] = Math.max(last[1], before);
    else ranges.push([after, before]);
  }
  return ranges.map(([a, b]) => ({ after: new Date(a).toISOString(), before: new Date(b).toISOString() }));
}
