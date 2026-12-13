/* Web Worker: berechnet SHA-1 von Dateien, ohne die Oberfläche zu blockieren. */
import { Sha1 } from '../lib/sha1.js';

const CHUNK = 4 * 1024 * 1024;
const SUBTLE_MAX = 256 * 1024 * 1024;
const toHex = (d) => Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');

async function hashFile(file) {
  // Schneller Weg (nur HTTPS): native Implementierung für normal große Dateien
  if (self.crypto?.subtle && file.size <= SUBTLE_MAX) {
    return toHex(new Uint8Array(await self.crypto.subtle.digest('SHA-1', await file.arrayBuffer())));
  }
  const h = new Sha1();
  for (let off = 0; off < file.size; off += CHUNK) {
    h.update(new Uint8Array(await file.slice(off, Math.min(off + CHUNK, file.size)).arrayBuffer()));
  }
  return h.hex();
}

self.onmessage = async (ev) => {
  const { id, file } = ev.data;
  try {
    self.postMessage({ id, checksum: await hashFile(file) });
  } catch (e) {
    self.postMessage({ id, error: String(e?.message || e) });
  }
};
