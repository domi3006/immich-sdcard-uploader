/** Dateitypen, Sony-Kartenstruktur und Einlesen von Ordnern. */

export const GROUPS = {
  photo: ['jpg', 'jpeg', 'heic', 'heif', 'png'],
  raw: ['arw', 'srf', 'sr2', 'dng', 'cr2', 'cr3', 'nef', 'raf', 'orf', 'rw2', 'pef'],
  video: ['mp4', 'mts', 'm2ts', 'mov', 'avi'],
};
const EXT2GROUP = new Map(Object.entries(GROUPS).flatMap(([g, exts]) => exts.map((e) => [e, g])));
// Sony legt Vorschaubilder/Verwaltungsdaten ab, die NICHT hochgeladen werden sollen
const SKIP_DIRS = new Set(['THMBNL', 'AVF_INFO', 'SONY', 'CLPINF', 'PLAYLIST', 'BACKUP', 'CLIPINF', '.Trashes',
  '.Spotlight-V100', 'System Volume Information', 'LOST.DIR']);
const EXT_RE = /\.([^.]+)$/;
const BASE_RE = /\.[^./]+$/;
// Sony-Videovorschau: PRIVATE/M4ROOT/THMBNL/C0001T01.JPG gehört zu PRIVATE/M4ROOT/CLIP/C0001.MP4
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

/** Ist das eine Sony-Videovorschau? Liefert den Clip-Namen (z. B. "C0001") oder null. */
export function videoThumbClip(path) {
  const segs = path.split('/');
  if (segs.length < 2 || segs[segs.length - 2].toUpperCase() !== THUMB_DIR) return null;
  const m = VIDEO_THUMB_RE.exec(segs[segs.length - 1]);
  return m ? m[1].toUpperCase() : null;
}

/** Durchläuft einen Ordner (File System Access API). Sony-Vorschauordner nur nach Videovorschauen. */
export async function walkDir(dirHandle, prefix, out) {
  for await (const entry of dirHandle.values()) {
    const p = `${prefix}/${entry.name}`;
    if (entry.kind === 'directory') {
      if (entry.name.toUpperCase() === THUMB_DIR) await collectThumbs(entry, p, out);
      else if (!pathSkipped(entry.name)) await walkDir(entry, p, out);
    } else if (groupOf(entry.name)) {
      out.push({ file: await entry.getFile(), path: p });
    }
  }
}

async function collectThumbs(dirHandle, prefix, out) {
  for await (const entry of dirHandle.values()) {
    const p = `${prefix}/${entry.name}`;
    if (entry.kind === 'file' && videoThumbClip(p)) out.push({ file: await entry.getFile(), path: p });
  }
}
