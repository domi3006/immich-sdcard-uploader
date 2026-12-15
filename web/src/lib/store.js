// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/**
 * Small external stores for useSyncExternalStore.
 *
 * The file list of an SD card can have thousands of entries. It therefore lives outside of
 * React (mutable objects + version counter); components only subscribe to derived, primitive
 * values, and memoized tiles only re-render when their state changes.
 */
import { useSyncExternalStore } from 'react';

export function createStore(initial, { throttleMs = 0 } = {}) {
  let state = initial;
  let timer = null;
  const listeners = new Set();
  const emit = () => { timer = null; for (const l of listeners) l(); };
  return {
    get: () => state,
    set(next) {
      state = typeof next === 'function' ? next(state) : next;
      if (!throttleMs) emit();
      else if (!timer) timer = setTimeout(emit, throttleMs);
    },
    flush() { if (timer) { clearTimeout(timer); emit(); } },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  };
}

const identity = (s) => s;
export function useStore(store, selector = identity) {
  return useSyncExternalStore(store.subscribe, () => selector(store.get()));
}

// ------------------------------------------------------------------ Session (current card selection)
/**
 * items: {file, path, group, meta, date, dateFromFile, checksum, checked, state, assetId, error, shot, thumbFile}
 * shots: {key, items[], date, day, dateFromFile, selected}
 * days:  {day, date, shots[], rev}
 */
export const session = {
  gen: 0,
  picked: false, // true once files have been chosen (overview instead of picker buttons)
  items: [],
  shots: [],
  days: [],
  dayOf: new Map(), // day key -> day
  version: createStore(0),
};

export function sessionChanged(shotsTouched) {
  if (shotsTouched) for (const s of shotsTouched) session.dayOf.get(s.day).rev++;
  session.version.set((v) => v + 1);
}
export const useSessionVersion = () => useStore(session.version);

// ------------------------------------------------------------------ Status/progress/log
// Progress changes very often during uploads → throttled (rerender-use-ref-transient-values).
export const progress = createStore({ phase: 'Ready', value: 0, max: 1, current: '' }, { throttleMs: 80 });
export function setPhase(phase, value, max) {
  progress.set((p) => ({
    ...p,
    phase,
    max: max !== undefined ? Math.max(max, 1) : p.max,
    value: value !== undefined ? value : p.value,
  }));
}
export const setCurrent = (current) => progress.set((p) => (p.current === current ? p : { ...p, current }));

export const busy = createStore(false);
export const analyzing = createStore(false);

let logId = 0;
export const log = createStore([]);
export const logLine = (text, cls = '') => log.set((l) => [{ id: ++logId, text, cls }, ...l]);
export const clearLog = () => log.set([]);
