/**
 * Ablaufsteuerung ohne React: Karte einlesen, Prüfsummen abgleichen, hochladen, Alben befüllen.
 * Die Oberfläche liest den Zustand über die Stores in store.js.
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

/** Antwort von app/config (Immich-Version, Album-Präfix …). */
export const immichConfig = createStore(null);

let cancelled = false;
let analysisRun = null; // laufende Analyse (Promise) oder null
let quickCheckOk = true; // Schnellabgleich (Name + Größe) möglich? Sonst Prüfsummen wie bisher
const activeXhrs = new Set();

// ------------------------------------------------------------------ Hilfen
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

export const albumPrefix = (cfg) => (cfg?.albumPrefix || cameraName() || 'kamera').trim();

export function selectedDays() {
  return session.days.filter((d) => d.shots.some((s) => s.selected)).map((d) => d.day);
}

export function autoAlbumName(prefix) {
  const ds = selectedDays();
  if (!ds.length) return '';
  return ds.length === 1 ? `${prefix}-${dayDots(ds[0])}` : `${prefix}-${dayDots(ds[0])}-${dayDots(ds[ds.length - 1])}`;
}

// ------------------------------------------------------------------ Einlesen
/** Verwirft die aktuelle Auswahl. picked = true: neue Auswahl folgt sofort (Übersicht bleibt offen). */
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
  if (!picked) setPhase('Bereit', 0, 1);
  sessionChanged();
}

/** Übernimmt gefundene Dateien [{file, path}] als neue Auswahl. */
export async function accept(found, groups = { photo: true, raw: true, video: true }, { scanMs = 0 } = {}) {
  reset(true);
  clearLog();
  const seen = new Set();
  const videoThumbs = new Map();
  const items = [];
  let ignored = 0;
  for (const f of found) {
    const clip = videoThumbClip(f.path);
    if (clip) { videoThumbs.set(clip, f.file); continue; } // Sony-Videovorschau: nur zur Anzeige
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
  if (scanMs) logLine(`${found.length} Datei(en) in ${(scanMs / 1000).toFixed(1)} s gefunden.`);
  if (ignored) logLine(`${ignored} Datei(en) ignoriert (anderer Typ / Vorschaubild / leer).`);
  if (analysisRun) await analysisRun; // alte Analyse bricht wegen neuer Generation ab
  if (!items.length) {
    setPhase('Keine passenden Dateien gefunden.', 0, 1);
    return;
  }
  const myGen = session.gen;
  busy.set(true);
  const t0 = performance.now();
  try {
    setPhase(`Aufnahmedaten lesen … 0/${items.length}`, 0, items.length);
    const { noExif, reads } = await readAllMeta(items, {
      readMeta,
      shouldStop: () => myGen !== session.gen,
      onProgress: (done, total) => setPhase(`Aufnahmedaten lesen … ${done}/${total}`, done, total),
    });
    if (myGen === session.gen) {
      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      logLine(`Aufnahmedaten in ${sec} s gelesen (${reads} von ${items.length} Dateien geöffnet).`);
      if (noExif) logLine(`${noExif} Bild(er) ohne EXIF-Aufnahmedatum – es wird das Dateidatum verwendet.`, 'warn');
    }
  } finally { busy.set(false); }
  if (myGen !== session.gen) return;
  buildShots();
  sessionChanged();
  analyze();
}

const photoFirst = (a, b) => (a.group === 'photo' ? -1 : 1) - (b.group === 'photo' ? -1 : 1);

/** RAW+JPG mit gleichem Namen im gleichen Ordner bilden eine „Aufnahme“. */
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
    const withExif = s.items.find((x) => !x.dateFromFile); // Datum der Aufnahme: EXIF bevorzugt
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
  // Reihenfolge für Prüfsummen/Upload: chronologisch
  session.items = shots.flatMap((s) => s.items);
}

// ------------------------------------------------------------------ Auswahl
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

// ------------------------------------------------------------------ Prüfsummen & Abgleich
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
      if (r.isTrashed) logLine(`${it.file.name}: liegt im Immich-Papierkorb`, 'warn');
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
  if (!sel) setPhase('Nichts ausgewählt', 0, 1);
  else setPhase(todo ? 'Bereit zum Hochladen' : 'Alles schon in Immich ✓', 1, 1);
}

/**
 * Schnellabgleich: fragt Immich nach Assets mit gleichem Dateinamen und gleicher Größe im
 * Zeitraum der Aufnahmen. Die Dateien müssen dafür NICHT gelesen werden. Nicht gefundene
 * Dateien gelten als neu – hat Immich sie doch schon (z. B. umbenannt), meldet der Upload
 * sie als Duplikat. Liefert false, wenn der Schnellabgleich nicht verfügbar ist.
 */
async function quickCheck(todo, indexOf, myGen) {
  setPhase(`Abgleich mit Immich (Dateiname + Größe) … ${todo.length} Dateien`, 0, 1);
  let res;
  try {
    res = await postJson('app/known', {
      ranges: searchRanges(todo),
      files: todo.map((it) => ({ id: String(indexOf.get(it)), name: it.file.name, size: it.file.size })),
    });
  } catch (e) {
    if (e.login || e.needsSettings) throw e;
    quickCheckOk = false;
    logLine(`Schnellabgleich nicht möglich (${e.message}) – Prüfsummen werden berechnet.`, 'warn');
    return false;
  }
  if (myGen !== session.gen) return true; // inzwischen neue Auswahl – Ergebnis verwerfen
  const results = res.results || [];
  let trashed = 0;
  for (const r of results) {
    const it = session.items[Number(r.id)];
    if (!it) continue;
    it.state = 'duplicate';
    it.assetId = r.assetId;
    if (r.isTrashed) { trashed++; logLine(`${it.file.name}: liegt im Immich-Papierkorb`, 'warn'); }
  }
  for (const it of todo) it.checked = true;
  if (res.complete === false) logLine('Sehr viele Assets im Zeitraum – nicht alle verglichen; Duplikate erkennt Immich beim Upload.', 'warn');
  logLine(`Abgleich: ${results.length} von ${todo.length} Dateien schon in Immich${trashed ? ` (${trashed} im Papierkorb)` : ''}.`);
  sessionChanged(new Set(todo.map((x) => x.shot)));
  return true;
}

/**
 * Gleicht die AUSGEWÄHLTEN Dateien mit Immich ab (im Hintergrund): zuerst per Schnellabgleich,
 * nur wenn der nicht verfügbar ist über Prüfsummen (dafür muss jede Datei komplett gelesen werden).
 */
export function analyze() {
  if (analysisRun) return analysisRun;
  const myGen = session.gen;
  // Erst nach der Zuweisung starten: sonst könnte ein sofort fertiger Durchlauf
  // `analysisRun = null` setzen, bevor `analysisRun` überhaupt zugewiesen ist.
  analysisRun = Promise.resolve().then(async () => {
    analyzing.set(true);
    try {
      const indexOf = new Map(session.items.map((it, i) => [it, i])); // js-index-maps
      for (;;) {
        const todo = session.items.filter((x) => x.shot.selected && !x.checked);
        if (!todo.length) break;
        if (quickCheckOk && await quickCheck(todo, indexOf, myGen)) {
          if (cancelled || myGen !== session.gen) throw new Error('Abgebrochen');
          continue;
        }
        const total = todo.length;
        let batch = [];
        for (let i = 0; i < total; i++) {
          if (cancelled || myGen !== session.gen) throw new Error('Abgebrochen');
          const it = todo[i];
          if (!it.shot.selected) continue; // inzwischen abgewählt
          setPhase(`Abgleich mit Immich … ${i + 1}/${total}`, i, total);
          setCurrent(it.path);
          if (!it.checksum) it.checksum = await checksum(it.file);
          if (myGen !== session.gen) throw new Error('Abgebrochen');
          batch.push(it);
          if (batch.length >= CHECK_BATCH || it.file.size > BIG_FILE) { await checkBatch(batch, indexOf); batch = []; }
        }
        if (batch.length) await checkBatch(batch, indexOf);
      }
      setCurrent('');
    } catch (e) {
      if (myGen !== session.gen || cancelled) return;
      setPhase(`Fehler: ${e.message}`, 0, 1);
      logLine(`Abgleich fehlgeschlagen: ${e.message}`, 'err');
      analysisRun = false; // Fehlerphase stehen lassen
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
    // Dateidatum als Kamera-Uhrzeit. Immich nimmt es, wenn das Bild kein EXIF-Datum hat;
    // vorhandene EXIF-Daten haben in Immich immer Vorrang.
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
      try { json = JSON.parse(xhr.responseText); } catch { /* kein JSON */ }
      if (xhr.status === 200 || xhr.status === 201) resolve(json || {});
      else {
        const err = new Error(json?.message || json?.error || `HTTP ${xhr.status}`);
        err.status = xhr.status;
        reject(err);
      }
    };
    xhr.onerror = () => { activeXhrs.delete(xhr); reject(new Error('Netzwerkfehler')); };
    xhr.onabort = () => { activeXhrs.delete(xhr); reject(new Error('Abgebrochen')); };
    xhr.send(fd);
  });
}

/** Automatischer Albumname eines Aufnahmetags. */
export const dayAlbumName = (prefix, day) => `${prefix}-${dayDots(day)}`;

/**
 * Asset-IDs für Alben: je Aufnahme nur EINE Datei. Bei RAW+JPG ist das das JPG – es ist das
 * Titelbild des Stapels in Immich, das ARW ist über den Stapel erreichbar. Fehlt das JPG
 * (z. B. Upload fehlgeschlagen), kommt das ARW ins Album.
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
 * Liefert [{name, ids}] für die ausgewählten Bilder.
 * album = {mode, name, prefix, dayNames: Map(Tag -> eigener Name; '' = kein Album für den Tag)}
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
 * RAW+JPG derselben Aufnahme in Immich stapeln (Titelbild: JPG). Nur Aufnahmen, von denen in
 * diesem Durchlauf etwas hochgeladen wurde – bereits vorhandene Stapel bleiben unangetastet.
 */
async function stackPairs(uploadedNow) {
  const shots = new Set();
  for (const it of uploadedNow) if (it.state === 'done' && it.shot.items.length > 1) shots.add(it.shot);
  let stacked = 0;
  for (const s of shots) {
    if (cancelled) return;
    if (!s.items.every((x) => x.assetId)) continue; // ein Teil ist fehlgeschlagen
    setPhase(`Stapeln … ${stacked + 1}/${shots.size}`);
    try {
      await postJson('app/stack', { assetIds: s.items.map((x) => x.assetId) });
      stacked++;
    } catch (e) {
      logLine(`Stapel ${s.title}: ${e.message}`, 'warn');
      if (e.status === 502 && /Recht/.test(e.message)) return; // fehlendes Recht: nicht für jedes Paar wiederholen
    }
  }
  if (stacked) logLine(`${stacked} RAW+JPG-Paar${stacked === 1 ? '' : 'e'} in Immich gestapelt`, 'ok');
}

let wakeLock = null;
async function requestWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* egal */ }
}
function releaseWakeLock() {
  try { wakeLock?.release(); } catch { /* egal */ }
  wakeLock = null;
}
export const wakeLockLost = () => busy.get() && !wakeLock;
export { requestWakeLock };

/** Startet den Upload. album = {mode, name, prefix}. Liefert die Anzahl Fehler. */
export async function startUpload(album) {
  if (busy.get()) return 0;
  busy.set(true);
  cancelled = false;
  await requestWakeLock();
  let failed = 0;
  try {
    if (analysisRun) await analysisRun;
    if (session.items.some((x) => x.shot.selected && !x.checked)) await analyze();
    if (cancelled) throw new Error('Abgebrochen');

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
      setPhase(`Hochladen … ${ok + dup + failed}/${todo.length} · ${fmtSize(sent)} / ${fmtSize(totalBytes)}${rate ? ` · ${fmtSize(rate)}/s` : ''}`,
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
            if (res.status === 'duplicate') { it.state = 'duplicate'; dup++; logLine(`${it.file.name}: schon vorhanden`); }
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
            logLine(`${it.file.name}: ${e.message} – neuer Versuch ${attempt + 1}/${MAX_RETRIES}`, 'warn');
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
        setPhase(`Album „${a.name}“ wird befüllt …`);
        try {
          const r = await postJson('app/album', { name: a.name, assetIds: a.ids });
          logLine(`Album „${a.name}“: ${r.added} neu hinzugefügt`, 'ok');
        } catch (e) { logLine(`Album „${a.name}“: ${e.message}`, 'err'); }
      }
    }
    const msg = cancelled ? 'Abgebrochen' : failed ? 'Fertig mit Fehlern' : 'Fertig ✓';
    setPhase(`${msg}: ${ok} hochgeladen, ${dup} doppelt, ${failed} Fehler`, totalBytes, totalBytes);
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

// Für automatisierte Tests
export function exposeForTests() {
  window.__sdUploader = {
    accept,
    get items() { return session.items; },
    get shots() { return session.shots; },
    get days() { return session.days; },
    get busy() { return busy.get() || !!analysisRun; },
  };
}
