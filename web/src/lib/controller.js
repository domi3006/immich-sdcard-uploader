// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/**
 * Flow control without React: read the card, match with Immich, upload, fill albums.
 * The user interface reads the state through the stores in store.js.
 */
import { api, postJson } from './api.js';
import { readMeta } from './exif.js';
import { baseName, groupOf, pathSkipped, videoThumbClip } from './files.js';
import { dayDots, dayKey, floatingIso, fmtSize } from './format.js';
import { checksum } from './hash.js';
import { searchRanges } from './ranges.js';
import { readAllMeta, shotKey } from './scan.js';
import {
  analyzing, busy, clearLog, createStore, logLine, progress, session, sessionChanged, setCurrent, setPhase,
} from './store.js';
import { resetThumbs } from './thumbs.js';

const CONCURRENCY = 2;
const MAX_RETRIES = 3;
const CHECK_BATCH = 100;
const BIG_FILE = 50e6;

/** Response of app/config (Immich version, album prefix …). */
export const immichConfig = createStore(null);

let cancelled = false;
let analysisRun = null; // running analysis (promise) or null
let quickCheckOk = true; // quick check (name + size) possible? Otherwise checksums as before
const activeXhrs = new Set();

// ------------------------------------------------------------------ Helpers
const isTodo = (x) => x.state === 'pending' || x.state === 'error';

export function shotState(s) {
  let allDup = true;
  let allDone = true;
  let anyErr = false;
  let allChecked = true;
  for (const x of s.items) {
    if (x.state !== 'duplicate') allDup = false;
    if (x.state !== 'done' && x.state !== 'duplicate') allDone = false;
    if (x.state === 'error') anyErr = true;
    if (!x.checked) allChecked = false;
  }
  if (allDup) return 'dup';
  if (allDone) return 'done';
  if (anyErr) return 'error';
  return allChecked ? 'new' : 'unknown';
}

export function cameraName() {
  const it = session.items.find((x) => x.meta?.model);
  if (!it) return '';
  const m = it.meta.model.trim();
  const sony = /^ILCE-?(\w+)$/i.exec(m);
  return sony ? `a${sony[1].toLowerCase()}` : m.replace(/\s+/g, '-');
}

export const albumPrefix = (cfg) => (cfg?.albumPrefix || cameraName() || 'camera').trim();

export function selectedDays() {
  return session.days.filter((d) => d.shots.some((s) => s.selected)).map((d) => d.day);
}

export function autoAlbumName(prefix) {
  const ds = selectedDays();
  if (!ds.length) return '';
  return ds.length === 1 ? `${prefix}-${dayDots(ds[0])}` : `${prefix}-${dayDots(ds[0])}-${dayDots(ds[ds.length - 1])}`;
}

// ------------------------------------------------------------------ Reading
/** Discards the current selection. picked = true: a new selection follows right away (the overview stays open). */
export function reset(picked = false) {
  if (busy.get()) return;
  resetThumbs();
  session.gen++;
  quickCheckOk = true;
  session.picked = picked;
  session.items = [];
  session.shots = [];
  session.days = [];
  session.dayOf = new Map();
  if (!picked) setPhase('Ready', 0, 1);
  sessionChanged();
}

/** Takes the found files [{file, path}] as the new selection. */
export async function accept(found, groups = { photo: true, raw: true, video: true }, { scanMs = 0 } = {}) {
  reset(true);
  clearLog();
  const seen = new Set();
  const videoThumbs = new Map();
  const items = [];
  let ignored = 0;
  for (const f of found) {
    const clip = videoThumbClip(f.path);
    if (clip) { videoThumbs.set(clip, f.file); continue; } // Sony video preview: display only
    const g = groupOf(f.file.name);
    if (!g || !groups[g] || pathSkipped(f.path) || f.file.size === 0) { ignored++; continue; }
    const key = `${f.path}|${f.file.size}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ file: f.file, path: f.path, group: g, checksum: null, checked: false, state: 'pending' });
  }
  for (const it of items) {
    if (it.group === 'video') it.thumbFile = videoThumbs.get(baseName(it.file.name).toUpperCase()) || null;
  }
  session.items = items;
  sessionChanged();
  if (scanMs) logLine(`${found.length} file(s) found in ${(scanMs / 1000).toFixed(1)} s.`);
  if (ignored) logLine(`${ignored} file(s) ignored (other type / preview image / empty).`);
  if (analysisRun) await analysisRun; // the old analysis stops because of the new generation
  if (!items.length) {
    setPhase('No matching files found.', 0, 1);
    return;
  }
  const myGen = session.gen;
  busy.set(true);
  const t0 = performance.now();
  try {
    setPhase(`Reading capture dates … 0/${items.length}`, 0, items.length);
    const { noExif, reads } = await readAllMeta(items, {
      readMeta,
      shouldStop: () => myGen !== session.gen,
      onProgress: (done, total) => setPhase(`Reading capture dates … ${done}/${total}`, done, total),
    });
    if (myGen === session.gen) {
      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      logLine(`Capture dates read in ${sec} s (${reads} of ${items.length} files opened).`);
      if (noExif) logLine(`${noExif} picture(s) without EXIF capture date – the file date is used.`, 'warn');
    }
  } finally { busy.set(false); }
  if (myGen !== session.gen) return;
  buildShots();
  sessionChanged();
  analyze();
}

const photoFirst = (a, b) => (a.group === 'photo' ? -1 : 1) - (b.group === 'photo' ? -1 : 1);

/** RAW+JPG with the same name in the same folder form one “shot”. */
function buildShots() {
  const map = new Map();
  for (const it of session.items) {
    const key = shotKey(it);
    let s = map.get(key);
    if (!s) { s = { key, items: [], selected: true }; map.set(key, s); }
    s.items.push(it);
    it.shot = s;
  }
  const shots = [...map.values()];
  for (const s of shots) {
    const withExif = s.items.find((x) => !x.dateFromFile); // date of the shot: EXIF preferred
    s.date = (withExif || s.items[0]).date;
    s.dateFromFile = !withExif;
    s.day = dayKey(s.date);
    s.items.sort(photoFirst);
    s.label = s.items.map((x) => x.file.name.split('.').pop().toUpperCase()).join('+');
    s.title = s.items.map((x) => x.file.name).join(' + ');
  }
  shots.sort((a, b) => a.date - b.date || a.key.localeCompare(b.key));
  const dayOf = new Map();
  for (const s of shots) {
    let d = dayOf.get(s.day);
    if (!d) { d = { day: s.day, date: s.date, shots: [], rev: 0 }; dayOf.set(s.day, d); }
    d.shots.push(s);
  }
  session.shots = shots;
  session.days = [...dayOf.values()];
  session.dayOf = dayOf;
  // order for checksums/upload: chronological
  session.items = shots.flatMap((s) => s.items);
}

// ------------------------------------------------------------------ Selection
export function setSelected(shotsToChange, value) {
  const touched = [];
  for (const s of shotsToChange) {
    const v = typeof value === 'function' ? value(s) : value;
    if (s.selected !== v) { s.selected = v; touched.push(s); }
  }
  if (!touched.length) return;
  sessionChanged(touched);
  if (!analysisRun) analyze();
  else updateIdlePhase();
}

export const selectAll = () => setSelected(session.shots, true);
export const selectNone = () => setSelected(session.shots, false);
export const selectNew = () => setSelected(session.shots, (s) => shotState(s) !== 'dup');

// ------------------------------------------------------------------ Checksums & matching
async function checkBatch(batch, indexOf) {
  const res = await postJson('app/check', {
    assets: batch.map((it) => ({ id: String(indexOf.get(it)), checksum: it.checksum })),
  });
  for (const r of res.results || []) {
    const it = session.items[Number(r.id)];
    if (!it) continue;
    it.checked = true;
    if (r.action === 'reject') {
      it.state = 'duplicate';
      it.assetId = r.assetId;
      if (r.isTrashed) logLine(`${it.file.name}: is in the Immich trash`, 'warn');
    }
  }
  for (const it of batch) it.checked = true;
  sessionChanged(new Set(batch.map((x) => x.shot)));
}

function updateIdlePhase() {
  if (analysisRun || busy.get()) return;
  let sel = 0;
  let todo = 0;
  for (const x of session.items) {
    if (!x.shot?.selected) continue;
    sel++;
    if (isTodo(x)) todo++;
  }
  if (!sel) setPhase('Nothing selected', 0, 1);
  else setPhase(todo ? 'Ready to upload' : 'Everything already in Immich ✓', 1, 1);
}

/**
 * Quick check: asks Immich for assets with the same file name and size within the time range
 * of the shots. The files do NOT have to be read for this. Files not found count as new – if
 * Immich has them after all (e.g. renamed), the upload reports them as duplicates. Returns
 * false if the quick check is not available.
 */
async function quickCheck(todo, indexOf, myGen) {
  setPhase(`Matching with Immich (file name + size) … ${todo.length} files`, 0, 1);
  let res;
  try {
    res = await postJson('app/known', {
      ranges: searchRanges(todo),
      files: todo.map((it) => ({ id: String(indexOf.get(it)), name: it.file.name, size: it.file.size })),
    });
  } catch (e) {
    if (e.login || e.needsSettings) throw e;
    quickCheckOk = false;
    logLine(`Quick check not possible (${e.message}) – computing checksums.`, 'warn');
    return false;
  }
  if (myGen !== session.gen) return true; // new selection in the meantime – discard the result
  const results = res.results || [];
  let trashed = 0;
  for (const r of results) {
    const it = session.items[Number(r.id)];
    if (!it) continue;
    it.state = 'duplicate';
    it.assetId = r.assetId;
    if (r.isTrashed) { trashed++; logLine(`${it.file.name}: is in the Immich trash`, 'warn'); }
  }
  for (const it of todo) it.checked = true;
  if (res.complete === false) logLine('Very many assets in the time range – not all compared; Immich detects duplicates on upload.', 'warn');
  logLine(`Matching: ${results.length} of ${todo.length} files already in Immich${trashed ? ` (${trashed} in the trash)` : ''}.`);
  sessionChanged(new Set(todo.map((x) => x.shot)));
  return true;
}

/**
 * Matches the SELECTED files with Immich (in the background): first with the quick check,
 * only if that is not available with checksums (which requires reading every file completely).
 */
export function analyze() {
  if (analysisRun) return analysisRun;
  const myGen = session.gen;
  // Only start after the assignment: otherwise a run that finishes immediately could set
  // `analysisRun = null` before `analysisRun` has been assigned at all.
  analysisRun = Promise.resolve().then(async () => {
    analyzing.set(true);
    try {
      const indexOf = new Map(session.items.map((it, i) => [it, i])); // js-index-maps
      for (;;) {
        const todo = session.items.filter((x) => x.shot.selected && !x.checked);
        if (!todo.length) break;
        if (quickCheckOk && await quickCheck(todo, indexOf, myGen)) {
          if (cancelled || myGen !== session.gen) throw new Error('Cancelled');
          continue;
        }
        const total = todo.length;
        let batch = [];
        for (let i = 0; i < total; i++) {
          if (cancelled || myGen !== session.gen) throw new Error('Cancelled');
          const it = todo[i];
          if (!it.shot.selected) continue; // deselected in the meantime
          setPhase(`Matching with Immich … ${i + 1}/${total}`, i, total);
          setCurrent(it.path);
          if (!it.checksum) it.checksum = await checksum(it.file);
          if (myGen !== session.gen) throw new Error('Cancelled');
          batch.push(it);
          if (batch.length >= CHECK_BATCH || it.file.size > BIG_FILE) { await checkBatch(batch, indexOf); batch = []; }
        }
        if (batch.length) await checkBatch(batch, indexOf);
      }
      setCurrent('');
    } catch (e) {
      if (myGen !== session.gen || cancelled) return;
      setPhase(`Error: ${e.message}`, 0, 1);
      logLine(`Matching failed: ${e.message}`, 'err');
      analysisRun = false; // keep the error phase
    } finally {
      const failed = analysisRun === false;
      analysisRun = null;
      analyzing.set(false);
      if (myGen === session.gen && !failed) updateIdlePhase();
    }
  });
  return analysisRun;
}

// ------------------------------------------------------------------ Upload
function uploadOne(it, cfg, onProgress) {
  return new Promise((resolve, reject) => {
    const f = it.file;
    const fd = new FormData();
    // File date as camera time. Immich uses it if the picture has no EXIF date;
    // existing EXIF data always takes precedence in Immich.
    const ts = floatingIso(new Date(f.lastModified || Date.now()));
    if (cfg?.legacyFields) {
      fd.append('deviceAssetId', `${f.name}-${f.size}-${f.lastModified}`.replace(/\s+/g, ''));
      fd.append('deviceId', cfg.deviceId || 'sd-uploader');
    }
    fd.append('fileCreatedAt', ts);
    fd.append('fileModifiedAt', ts);
    fd.append('isFavorite', 'false');
    fd.append('assetData', f, f.name);

    const xhr = new XMLHttpRequest();
    activeXhrs.add(xhr);
    xhr.open('POST', 'app/upload');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      activeXhrs.delete(xhr);
      let json = null;
      try { json = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status === 200 || xhr.status === 201) resolve(json || {});
      else {
        const err = new Error(json?.message || json?.error || `HTTP ${xhr.status}`);
        err.status = xhr.status;
        reject(err);
      }
    };
    xhr.onerror = () => { activeXhrs.delete(xhr); reject(new Error('Network error')); };
    xhr.onabort = () => { activeXhrs.delete(xhr); reject(new Error('Cancelled')); };
    xhr.send(fd);
  });
}

/** Automatic album name of a capture day. */
export const dayAlbumName = (prefix, day) => `${prefix}-${dayDots(day)}`;

/**
 * Asset IDs for albums: only ONE file per shot. For RAW+JPG that is the JPG – it is the cover
 * of the stack in Immich, the ARW is reachable through the stack. If the JPG is missing
 * (e.g. upload failed), the ARW goes into the album.
 */
function albumIds(shots) {
  const ids = [];
  for (const s of shots) {
    if (!s.selected) continue;
    const it = s.items.find((x) => x.assetId && (x.state === 'done' || x.state === 'duplicate'));
    if (it) ids.push(it.assetId);
  }
  return ids;
}

/**
 * Returns [{name, ids}] for the selected pictures.
 * album = {mode, name, prefix, dayNames: Map(day -> custom name; '' = no album for the day)}
 */
function albumPlan({ mode, name, prefix, dayNames }) {
  if (mode === 'none') return [];
  if (mode === 'single') {
    const ids = albumIds(session.shots);
    return name && ids.length ? [{ name, ids }] : [];
  }
  return session.days
    .map((d) => ({ name: (dayNames?.get(d.day) ?? dayAlbumName(prefix, d.day)).trim(), ids: albumIds(d.shots) }))
    .filter((a) => a.name && a.ids.length);
}

/**
 * Stack RAW+JPG of the same shot in Immich (cover: JPG). Only shots of which something was
 * uploaded in this run – existing stacks stay untouched.
 */
async function stackPairs(uploadedNow) {
  const shots = new Set();
  for (const it of uploadedNow) if (it.state === 'done' && it.shot.items.length > 1) shots.add(it.shot);
  let stacked = 0;
  for (const s of shots) {
    if (cancelled) return;
    if (!s.items.every((x) => x.assetId)) continue; // one part failed
    setPhase(`Stacking … ${stacked + 1}/${shots.size}`);
    try {
      await postJson('app/stack', { assetIds: s.items.map((x) => x.assetId) });
      stacked++;
    } catch (e) {
      logLine(`Stack ${s.title}: ${e.message}`, 'warn');
      if (e.status === 502 && /permission/.test(e.message)) return; // missing permission: do not repeat for every pair
    }
  }
  if (stacked) logLine(`${stacked} RAW+JPG pair${stacked === 1 ? '' : 's'} stacked in Immich`, 'ok');
}

let wakeLock = null;
async function requestWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* ignore */ }
}
function releaseWakeLock() {
  try { wakeLock?.release(); } catch { /* ignore */ }
  wakeLock = null;
}
export { requestWakeLock };

/** Starts the upload. album = {mode, name, prefix}. Returns the number of errors. */
export async function startUpload(album) {
  if (busy.get()) return 0;
  busy.set(true);
  cancelled = false;
  await requestWakeLock();
  let failed = 0;
  try {
    if (analysisRun) await analysisRun;
    if (session.items.some((x) => x.shot.selected && !x.checked)) await analyze();
    if (cancelled) throw new Error('Cancelled');

    const cfg = immichConfig.get();
    const todo = session.items.filter((x) => x.shot.selected && isTodo(x));
    const totalBytes = todo.reduce((s, x) => s + x.file.size, 0) || 1;
    const inflight = new Map();
    let doneBytes = 0;
    let ok = 0;
    let dup = 0;
    let idx = 0;
    const t0 = Date.now();

    const render = () => {
      let sent = doneBytes;
      for (const v of inflight.values()) sent += v;
      const sec = (Date.now() - t0) / 1000;
      const rate = sec > 1 ? sent / sec : 0;
      setPhase(`Uploading … ${ok + dup + failed}/${todo.length} · ${fmtSize(sent)} / ${fmtSize(totalBytes)}${rate ? ` · ${fmtSize(rate)}/s` : ''}`,
        sent, totalBytes);
    };

    const workerLoop = async () => {
      while (!cancelled) {
        const it = todo[idx++];
        if (!it) return;
        setCurrent(it.path);
        for (let attempt = 1; ; attempt++) {
          try {
            const res = await uploadOne(it, cfg, (p) => { inflight.set(it, p * it.file.size); render(); });
            it.assetId = res.id;
            if (res.status === 'duplicate') { it.state = 'duplicate'; dup++; logLine(`${it.file.name}: already exists`); }
            else { it.state = 'done'; ok++; logLine(`${it.file.name} ✓`, 'ok'); }
            break;
          } catch (e) {
            inflight.delete(it);
            const fatal = cancelled || (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429);
            if (fatal || attempt >= MAX_RETRIES) {
              it.state = 'error';
              it.error = e.message;
              failed++;
              if (!cancelled) logLine(`${it.file.name}: ${e.message}`, 'err');
              break;
            }
            logLine(`${it.file.name}: ${e.message} – retry ${attempt + 1}/${MAX_RETRIES}`, 'warn');
            await new Promise((r) => { setTimeout(r, 1500 * attempt); });
          }
        }
        inflight.delete(it);
        doneBytes += it.file.size;
        sessionChanged([it.shot]);
        render();
      }
    };

    render();
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, workerLoop));

    if (!cancelled) await stackPairs(todo);
    if (!cancelled) {
      for (const a of albumPlan(album)) {
        setPhase(`Filling album “${a.name}” …`);
        try {
          const r = await postJson('app/album', { name: a.name, assetIds: a.ids });
          logLine(`Album “${a.name}”: ${r.added} newly added`, 'ok');
        } catch (e) { logLine(`Album “${a.name}”: ${e.message}`, 'err'); }
      }
    }
    const msg = cancelled ? 'Cancelled' : failed ? 'Done with errors' : 'Done ✓';
    setPhase(`${msg}: ${ok} uploaded, ${dup} duplicates, ${failed} errors`, totalBytes, totalBytes);
    navigator.vibrate?.(200);
  } catch (e) {
    setPhase(e.message, 0, 1);
  } finally {
    setCurrent('');
    progress.flush();
    cancelled = false;
    busy.set(false);
    releaseWakeLock();
    sessionChanged();
  }
  return failed;
}

export function cancelUpload() {
  cancelled = true;
  for (const x of activeXhrs) x.abort();
}

export async function loadImmichConfig() {
  const cfg = await api('app/config');
  immichConfig.set(cfg);
  return cfg;
}

// For automated tests
export function exposeForTests() {
  window.__sdUploader = {
    accept,
    get items() { return session.items; },
    get shots() { return session.shots; },
    get days() { return session.days; },
    get busy() { return busy.get() || !!analysisRun; },
  };
}
