// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/** SHA-1 checksums in a web worker, with a versioned localStorage cache. */
import { Sha1 } from './sha1.js';

const CHUNK = 4 * 1024 * 1024;
// versioned key (client-localstorage-schema); v1 = SHA-1 hex
const PREFIX = 'sdu:v1:sha1:';
const LEGACY_PREFIX = 'sha1:';
const memo = new Map(); // js-cache-storage: read localStorage only once per file

let worker = null;
let nextId = 1;
const pending = new Map();

function getWorker() {
  if (worker === null) {
    try {
      worker = new Worker(new URL('../workers/hash.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (ev) => {
        const p = pending.get(ev.data.id);
        if (!p) return;
        pending.delete(ev.data.id);
        if (ev.data.error) p.reject(new Error(ev.data.error));
        else p.resolve(ev.data.checksum);
      };
    } catch {
      worker = false;
    }
  }
  return worker;
}

async function hashInPage(file) {
  const h = new Sha1();
  for (let off = 0; off < file.size; off += CHUNK) {
    h.update(new Uint8Array(await file.slice(off, off + CHUNK).arrayBuffer()));
  }
  return h.hex();
}

function hashInWorker(file) {
  const w = getWorker();
  if (!w) return hashInPage(file);
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    w.postMessage({ id, file });
  });
}

const fileKey = (f) => `${f.name}|${f.size}|${f.lastModified}`;

export function cachedHash(file) {
  const k = fileKey(file);
  if (memo.has(k)) return memo.get(k);
  let v = null;
  try {
    v = localStorage.getItem(PREFIX + k);
    if (!v) {
      // take over entries of the previous version
      v = localStorage.getItem(LEGACY_PREFIX + k);
      if (v) {
        localStorage.setItem(PREFIX + k, v);
        localStorage.removeItem(LEGACY_PREFIX + k);
      }
    }
  } catch { /* private mode or similar */ }
  memo.set(k, v);
  return v;
}

export async function checksum(file) {
  const hit = cachedHash(file);
  if (hit) return hit;
  const h = await hashInWorker(file);
  memo.set(fileKey(file), h);
  try { localStorage.setItem(PREFIX + fileKey(file), h); } catch { /* full */ }
  return h;
}
