/* Web Worker: berechnet SHA-1 von Dateien, ohne die Oberfläche zu blockieren. */
'use strict';
importScripts('sha1.js');

const CHUNK = 4 * 1024 * 1024;
const SUBTLE_MAX = 256 * 1024 * 1024;

async function hashFile(file) {
  // Schneller Weg (nur HTTPS): native Implementierung für normal große Dateien
  if (self.crypto && self.crypto.subtle && file.size <= SUBTLE_MAX) {
    const buf = await file.arrayBuffer();
    const d = new Uint8Array(await self.crypto.subtle.digest('SHA-1', buf));
    return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const h = new self.Sha1();
  for (let off = 0; off < file.size; off += CHUNK) {
    const part = await file.slice(off, Math.min(off + CHUNK, file.size)).arrayBuffer();
    h.update(new Uint8Array(part));
  }
  return h.hex();
}

self.onmessage = async (ev) => {
  const { id, file } = ev.data;
  try {
    const checksum = await hashFile(file);
    self.postMessage({ id, checksum });
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};
