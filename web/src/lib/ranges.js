// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { dayKey } from './format.js';

/**
 * Time ranges for the metadata search: one day of buffer before and after each capture day
 * (Immich may store the time in UTC or in another time zone than the camera).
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
