// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/** Formatting and date helpers (pure, without DOM). */

const UNITS = ['KB', 'MB', 'GB', 'TB'];
const DASH = /-/g;

export const pad = (n) => String(n).padStart(2, '0');

export function fmtSize(b) {
  if (b < 1024) return `${b} B`;
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < UNITS.length - 1);
  return `${b.toFixed(b < 10 ? 1 : 0)} ${UNITS[i]}`;
}

export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const dayDots = (key) => key.replace(DASH, '.');

const dayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
export const fmtDay = (d) => dayFmt.format(d);
export const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/**
 * Timestamp for Immich: "floating" camera time (without time zone, marked as Z).
 * Immich stores EXIF times without a time zone the same way – so pictures with and without an
 * EXIF date line up correctly in the timeline (verified with a real Immich v3).
 */
export function floatingIso(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.000Z`;
}
