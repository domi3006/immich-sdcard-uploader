// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/** File types, Sony card layout and reading folders. */

export const GROUPS = {
  photo: ['jpg', 'jpeg', 'heic', 'heif', 'png'],
  raw: ['arw', 'srf', 'sr2', 'dng', 'cr2', 'cr3', 'nef', 'raf', 'orf', 'rw2', 'pef'],
  video: ['mp4', 'mts', 'm2ts', 'mov', 'avi'],
};
const EXT2GROUP = new Map(Object.entries(GROUPS).flatMap(([g, exts]) => exts.map((e) => [e, g])));
// Sony stores previews/management data that must NOT be uploaded
const SKIP_DIRS = new Set(['THMBNL', 'AVF_INFO', 'SONY', 'CLPINF', 'PLAYLIST', 'BACKUP', 'CLIPINF', '.Trashes',
  '.Spotlight-V100', 'System Volume Information', 'LOST.DIR']);
const EXT_RE = /\.([^.]+)$/;
const BASE_RE = /\.[^./]+$/;
// Sony video preview: PRIVATE/M4ROOT/THMBNL/C0001T01.JPG belongs to PRIVATE/M4ROOT/CLIP/C0001.MP4
const VIDEO_THUMB_RE = /^(.+)T01\.JPE?G$/i;
const THUMB_DIR = 'THMBNL';

export function groupOf(name) {
  const m = EXT_RE.exec(name);
  return m ? EXT2GROUP.get(m[1].toLowerCase()) : undefined;
}

export function pathSkipped(path) {
  return path.split('/').some((seg) => SKIP_DIRS.has(seg) || (seg.length > 1 && seg[0] === '.'));
}

export const baseName = (name) => name.replace(BASE_RE, '');

/** Is this a Sony video preview? Returns the clip name (e.g. "C0001") or null. */
export function videoThumbClip(path) {
  const segs = path.split('/');
  if (segs.length < 2 || segs[segs.length - 2].toUpperCase() !== THUMB_DIR) return null;
  const m = VIDEO_THUMB_RE.exec(segs[segs.length - 1]);
  return m ? m[1].toUpperCase() : null;
}

const GETFILE_CONCURRENCY = 8;

/**
 * Walks a folder (File System Access API). Sony preview folders only for video previews.
 * The file objects are fetched in parallel per folder: on Android every getFile() is a separate
 * access to the card; one after another this adds up to minutes with thousands of files.
 * onFound(count) reports the progress.
 */
export async function walkDir(dirHandle, prefix, out, onFound = () => {}) {
  const files = [];
  const dirs = [];
  for await (const entry of dirHandle.values()) {
    const p = `${prefix}/${entry.name}`;
    if (entry.kind === 'directory') {
      if (entry.name.toUpperCase() === THUMB_DIR) dirs.push([entry, p, true]);
      else if (!pathSkipped(entry.name)) dirs.push([entry, p, false]);
    } else if (groupOf(entry.name)) {
      files.push([entry, p]);
    }
  }
  await addFiles(files, out, onFound);
  for (const [entry, p, thumbs] of dirs) {
    if (thumbs) await collectThumbs(entry, p, out, onFound);
    else await walkDir(entry, p, out, onFound);
  }
}

async function collectThumbs(dirHandle, prefix, out, onFound) {
  const files = [];
  for await (const entry of dirHandle.values()) {
    const p = `${prefix}/${entry.name}`;
    if (entry.kind === 'file' && videoThumbClip(p)) files.push([entry, p]);
  }
  await addFiles(files, out, onFound);
}

async function addFiles(files, out, onFound) {
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const [entry, path] = files[next++];
      out.push({ file: await entry.getFile(), path });
      if (out.length % 50 === 0) onFound(out.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(GETFILE_CONCURRENCY, files.length) }, worker));
  onFound(out.length);
}
