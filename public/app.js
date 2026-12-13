/* SD-Karte → Immich – Client-Logik (läuft komplett im Browser, keine Installation). */
(function () {
  'use strict';

  // ------------------------------------------------------------ Dateitypen
  const GROUPS = {
    photo: ['jpg', 'jpeg', 'heic', 'heif', 'png'],
    raw: ['arw', 'srf', 'sr2', 'dng', 'cr2', 'cr3', 'nef', 'raf', 'orf', 'rw2', 'pef'],
    video: ['mp4', 'mts', 'm2ts', 'mov', 'avi'],
  };
  const EXT2GROUP = {};
  for (const g of Object.keys(GROUPS)) for (const e of GROUPS[g]) EXT2GROUP[e] = g;
  // Sony legt Vorschaubilder/Verwaltungsdaten ab, die NICHT hochgeladen werden sollen
  const SKIP_DIRS = new Set(['THMBNL', 'AVF_INFO', 'SONY', 'CLPINF', 'PLAYLIST', 'BACKUP', 'CLIPINF', '.Trashes', '.Spotlight-V100', 'System Volume Information', 'LOST.DIR']);

  const CONCURRENCY = 2;
  const MAX_RETRIES = 3;
  const CHECK_BATCH = 200;

  // ------------------------------------------------------------ DOM
  const $ = (id) => document.getElementById(id);
  const el = {
    conn: $('conn'), btnDir: $('btn-dir'), btnDirInput: $('btn-dirinput'), btnFiles: $('btn-files'),
    inFiles: $('in-files'), inDir: $('in-dir'), pickHint: $('pick-hint'),
    review: $('step-review'), select: $('step-select'), logCard: $('step-log'), log: $('log'),
    sFound: $('s-found'), sNew: $('s-new'), sDup: $('s-dup'), sSize: $('s-size'),
    album: $('album'), phase: $('phase'), prog: $('prog'), current: $('current'),
    btnUpload: $('btn-upload'), btnCancel: $('btn-cancel'), btnReset: $('btn-reset'),
    tPhoto: $('t-photo'), tRaw: $('t-raw'), tVideo: $('t-video'),
  };

  // ------------------------------------------------------------ Zustand
  let config = null;
  let items = []; // {file, path, group, checksum, state, assetId, error}
  let busy = false;
  let cancelled = false;
  let wakeLock = null;
  const activeXhrs = new Set();

  // ------------------------------------------------------------ Hilfen
  function fmtSize(b) {
    if (b < 1024) return b + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
    return b.toFixed(b < 10 ? 1 : 0).replace('.', ',') + ' ' + u[i];
  }
  function logLine(text, cls) {
    el.logCard.hidden = false;
    const li = document.createElement('li');
    li.textContent = text;
    if (cls) li.className = cls;
    el.log.prepend(li);
  }
  function setPhase(text, value, max) {
    el.phase.textContent = text;
    if (max !== undefined) el.prog.max = Math.max(max, 1);
    if (value !== undefined) el.prog.value = value;
  }
  async function api(path, opts = {}) {
    const r = await fetch(path, { credentials: 'same-origin', ...opts });
    let json = null;
    try { json = await r.json(); } catch { /* ignore */ }
    if (r.status === 401 && json && json.login) { showView('login'); throw new Error('Sitzung abgelaufen – bitte neu anmelden'); }
    if (r.status === 409 && json && json.needsSettings) { openSettings(); throw new Error(json.error); }
    if (!r.ok) throw new Error((json && (json.error || json.message)) || `HTTP ${r.status}`);
    return json;
  }
  function enabledGroups() {
    return { photo: el.tPhoto.checked, raw: el.tRaw.checked, video: el.tVideo.checked };
  }
  function groupOf(name) {
    const m = /\.([^.]+)$/.exec(name);
    return m ? EXT2GROUP[m[1].toLowerCase()] : undefined;
  }
  function pathSkipped(path) {
    return path.split('/').some((seg) => SKIP_DIRS.has(seg) || (seg.startsWith('.') && seg.length > 1));
  }

  // ------------------------------------------------------------ Ansichten / Anmeldung / Einstellungen
  let me = null;
  const views = {
    login: [$('view-login')],
    settings: [$('view-settings')],
    main: [el.select],
  };
  function showView(name) {
    for (const v of ['view-login', 'view-settings', 'step-select', 'step-review', 'step-log']) $(v).hidden = true;
    const list = name === 'main' && items.length ? [el.review] : views[name];
    for (const n of list) n.hidden = false;
    if (name === 'main' && items.length && el.log.children.length) el.logCard.hidden = false;
    if (name === 'login') { el.conn.hidden = true; $('userbar').hidden = true; }
  }

  async function boot() {
    try {
      me = await api('app/me');
    } catch (e) {
      el.conn.className = 'conn err';
      el.conn.textContent = '✗ Server nicht erreichbar: ' + e.message;
      return;
    }
    if (me.mode === 'oidc') {
      $('provider').textContent = me.providerName || 'SSO';
      if (!me.user) { showView('login'); return; }
      $('userbar').hidden = false;
      $('username').hidden = false;
      $('username').textContent = 'Angemeldet als ' + (me.user.name || me.user.email) + (me.user.email && me.user.name ? ` (${me.user.email})` : '');
      if (!me.configured) {
        el.conn.className = 'conn pending';
        el.conn.textContent = 'Noch kein Immich-Server hinterlegt';
        openSettings(true);
        return;
      }
    } else {
      $('btn-settings').hidden = true;
    }
    showView('main');
    loadConfig();
  }

  async function loadConfig() {
    el.conn.hidden = false;
    el.conn.className = 'conn pending';
    el.conn.textContent = 'Verbinde mit Immich …';
    try {
      config = await api('app/config');
      el.conn.className = 'conn ok';
      el.conn.textContent = `✓ Immich ${config.immichVersion}` + (config.user ? ` · ${config.user}` : '');
      if (config.userWarning) logLine(config.userWarning, 'warn');
      if (config.defaultAlbum && !el.album.value) el.album.value = config.defaultAlbum;
    } catch (e) {
      el.conn.className = 'conn err';
      el.conn.textContent = '✗ ' + e.message;
    }
  }

  function settingsMsg(text, cls) {
    const m = $('settings-msg');
    m.hidden = !text;
    m.className = 'msg ' + (cls || '');
    m.textContent = text || '';
  }

  function openSettings(first) {
    if (busy) return;
    if (!me || me.mode !== 'oidc') return;
    const st = me.settings || {};
    $('set-url').value = st.immichUrl || me.defaultImmichUrl || '';
    $('set-key').value = '';
    $('set-key').placeholder = st.hasApiKey ? '•••••• gespeichert – leer lassen zum Behalten' : 'In Immich: Kontoeinstellungen → API-Schlüssel';
    $('set-key').required = !st.hasApiKey;
    $('set-album').value = st.defaultAlbum || '';
    $('set-insecure-wrap').hidden = !me.allowInsecureTls;
    $('set-insecure').checked = !!st.insecureTls;
    $('btn-settings-back').hidden = !!first || !me.configured;
    $('btn-delete').hidden = !st.immichUrl && !st.hasApiKey;
    settingsMsg(first ? 'Willkommen! Bitte zuerst deinen Immich-Server und API-Key eintragen.' : '', first ? 'warn' : '');
    showView('settings');
  }

  $('btn-settings').addEventListener('click', () => openSettings(false));
  $('btn-settings-back').addEventListener('click', () => { showView('main'); });
  $('settings-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('btn-save');
    btn.disabled = true;
    settingsMsg('Teste Verbindung …');
    try {
      const r = await api('app/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          immichUrl: $('set-url').value.trim(),
          apiKey: $('set-key').value.trim(),
          defaultAlbum: $('set-album').value.trim(),
          insecureTls: $('set-insecure').checked,
        }),
      });
      me.settings = r.settings;
      me.configured = true;
      el.album.value = r.settings.defaultAlbum || '';
      const warn = (r.warnings || []).join(' · ');
      settingsMsg(`✓ Gespeichert – Immich ${r.version}${r.user ? ' · ' + r.user : ''}${warn ? ' – Hinweis: ' + warn : ''}`, warn ? 'warn' : 'ok');
      $('set-key').value = '';
      $('set-key').required = false;
      $('set-key').placeholder = '•••••• gespeichert – leer lassen zum Behalten';
      $('btn-settings-back').hidden = false;
      $('btn-settings-back').textContent = 'Weiter zum Upload';
      $('btn-delete').hidden = false;
      loadConfig();
    } catch (e) {
      settingsMsg(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });
  $('btn-delete').addEventListener('click', async () => {
    if (!confirm('Immich-URL, API-Key und Album für dein Konto wirklich löschen?')) return;
    try {
      await api('app/settings', { method: 'DELETE' });
      me.settings = { immichUrl: '', hasApiKey: false, defaultAlbum: '', insecureTls: false };
      me.configured = false;
      config = null;
      el.conn.className = 'conn pending';
      el.conn.textContent = 'Noch kein Immich-Server hinterlegt';
      openSettings(true);
      settingsMsg('Deine Daten wurden gelöscht.', 'ok');
    } catch (e) { settingsMsg(e.message, 'err'); }
  });

  // ------------------------------------------------------------ Auswahl
  function setupPickers() {
    const hasDirPicker = typeof window.showDirectoryPicker === 'function';
    const hasDirInput = 'webkitdirectory' in el.inDir;
    if (hasDirPicker) el.btnDir.hidden = false;
    else if (hasDirInput) el.btnDirInput.hidden = false;

    if (!hasDirPicker && !window.isSecureContext) {
      el.pickHint.textContent = 'Tipp: Über HTTPS aufgerufen kann direkt die ganze SD-Karte gewählt werden. '
        + 'Ohne HTTPS: im Auswahldialog den USB-Speicher öffnen, DCIM/100MSDCF wählen und per „Alle auswählen“ markieren.';
    } else if (!hasDirPicker) {
      el.pickHint.textContent = 'Im Auswahldialog den USB-Speicher öffnen und die Dateien (z. B. DCIM/100MSDCF → „Alle auswählen“) markieren.';
    } else {
      el.pickHint.textContent = 'Beim Ordner-Dialog den USB-Speicher (SD-Karte) auswählen und den Zugriff erlauben.';
    }

    el.btnDir.addEventListener('click', async () => {
      try {
        const dir = await window.showDirectoryPicker({ id: 'sdcard', mode: 'read' });
        el.pickHint.textContent = 'Durchsuche Ordner …';
        const found = [];
        await walkDir(dir, dir.name, found);
        accept(found);
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        logLine('Ordnerauswahl fehlgeschlagen: ' + e.message, 'err');
      }
    });
    el.btnDirInput.addEventListener('click', () => el.inDir.click());
    el.btnFiles.addEventListener('click', () => el.inFiles.click());
    const fromInput = (input) => {
      const found = Array.from(input.files).map((f) => ({ file: f, path: f.webkitRelativePath || f.name }));
      input.value = '';
      if (found.length) accept(found);
    };
    el.inFiles.addEventListener('change', () => fromInput(el.inFiles));
    el.inDir.addEventListener('change', () => fromInput(el.inDir));
  }

  async function walkDir(dirHandle, prefix, out) {
    for await (const entry of dirHandle.values()) {
      const p = prefix + '/' + entry.name;
      if (entry.kind === 'directory') {
        if (!pathSkipped(entry.name)) await walkDir(entry, p, out);
      } else if (groupOf(entry.name)) {
        out.push({ file: await entry.getFile(), path: p });
      }
    }
  }

  function accept(found) {
    const groups = enabledGroups();
    const seen = new Set();
    items = [];
    let ignored = 0;
    for (const f of found) {
      const g = groupOf(f.file.name);
      if (!g || !groups[g] || pathSkipped(f.path) || f.file.size === 0) { ignored++; continue; }
      const key = f.path + '|' + f.file.size;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ file: f.file, path: f.path, group: g, checksum: null, state: 'pending' });
    }
    items.sort((a, b) => a.file.lastModified - b.file.lastModified || a.path.localeCompare(b.path));
    el.sFound.textContent = items.length;
    el.sNew.textContent = el.sDup.textContent = el.sSize.textContent = '–';
    el.review.hidden = false;
    el.select.hidden = true;
    el.log.innerHTML = '';
    el.logCard.hidden = true;
    if (ignored) logLine(`${ignored} Datei(en) ignoriert (anderer Typ / Vorschaubild / leer).`);
    if (!items.length) {
      setPhase('Keine passenden Dateien gefunden.', 0, 1);
      el.btnUpload.disabled = true;
      return;
    }
    analyze();
  }

  // ------------------------------------------------------------ Prüfsummen
  let worker = null;
  const pending = new Map();
  let nextId = 1;
  function hashInWorker(file) {
    if (!worker) {
      try {
        worker = new Worker('hash-worker.js');
        worker.onmessage = (ev) => {
          const p = pending.get(ev.data.id);
          if (!p) return;
          pending.delete(ev.data.id);
          ev.data.error ? p.reject(new Error(ev.data.error)) : p.resolve(ev.data.checksum);
        };
      } catch { worker = false; }
    }
    if (worker === false) return hashInPage(file);
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, file });
    });
  }
  async function hashInPage(file) {
    const h = new window.Sha1();
    const CH = 4 * 1024 * 1024;
    for (let off = 0; off < file.size; off += CH) {
      h.update(new Uint8Array(await file.slice(off, off + CH).arrayBuffer()));
    }
    return h.hex();
  }
  const cacheKey = (f) => `sha1:${f.name}|${f.size}|${f.lastModified}`;
  function cachedHash(f) { try { return localStorage.getItem(cacheKey(f)); } catch { return null; } }
  function storeHash(f, h) { try { localStorage.setItem(cacheKey(f), h); } catch { /* voll */ } }

  async function analyze() {
    busy = true; cancelled = false;
    el.btnUpload.disabled = true;
    el.btnCancel.hidden = false;
    try {
      const total = items.length;
      for (let i = 0; i < total; i++) {
        if (cancelled) throw new Error('Abgebrochen');
        const it = items[i];
        setPhase(`Prüfsummen berechnen … ${i + 1}/${total}`, i, total);
        el.current.textContent = it.path;
        it.checksum = cachedHash(it.file);
        if (!it.checksum) {
          it.checksum = await hashInWorker(it.file);
          storeHash(it.file, it.checksum);
        }
      }
      setPhase('Abgleich mit Immich …', 0, total);
      el.current.textContent = '';
      for (let i = 0; i < total; i += CHECK_BATCH) {
        const batch = items.slice(i, i + CHECK_BATCH);
        const res = await api('app/check', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ assets: batch.map((it, j) => ({ id: String(i + j), checksum: it.checksum })) }),
        });
        for (const r of res.results || []) {
          const it = items[Number(r.id)];
          if (!it) continue;
          if (r.action === 'reject') {
            it.state = 'duplicate';
            it.assetId = r.assetId;
            if (r.isTrashed) logLine(`${it.file.name}: liegt im Immich-Papierkorb`, 'warn');
          }
        }
        setPhase('Abgleich mit Immich …', Math.min(i + CHECK_BATCH, total), total);
      }
      updateStats();
      const todo = items.filter((x) => x.state === 'pending');
      setPhase(todo.length ? 'Bereit zum Hochladen' : 'Alles schon in Immich ✓', total, total);
      el.btnUpload.disabled = todo.length === 0 && !el.album.value.trim();
    } catch (e) {
      setPhase('Fehler: ' + e.message, 0, 1);
      logLine('Prüfung fehlgeschlagen: ' + e.message, 'err');
    } finally {
      busy = false;
      el.btnCancel.hidden = true;
    }
  }

  function updateStats() {
    const todo = items.filter((x) => x.state === 'pending' || x.state === 'error');
    el.sNew.textContent = todo.length;
    el.sDup.textContent = items.filter((x) => x.state === 'duplicate').length;
    el.sSize.textContent = fmtSize(todo.reduce((s, x) => s + x.file.size, 0));
  }

  // ------------------------------------------------------------ Upload
  function uploadOne(it, onProgress) {
    return new Promise((resolve, reject) => {
      const f = it.file;
      const fd = new FormData();
      const ts = new Date(f.lastModified || Date.now()).toISOString();
      if (config && config.legacyFields) {
        fd.append('deviceAssetId', `${f.name}-${f.size}-${f.lastModified}`.replace(/\s+/g, ''));
        fd.append('deviceId', config.deviceId || 'sd-uploader');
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
        try { json = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status === 200 || xhr.status === 201) resolve(json || {});
        else {
          const err = new Error((json && (json.message || json.error)) || `HTTP ${xhr.status}`);
          err.status = xhr.status;
          reject(err);
        }
      };
      xhr.onerror = () => { activeXhrs.delete(xhr); reject(new Error('Netzwerkfehler')); };
      xhr.onabort = () => { activeXhrs.delete(xhr); reject(new Error('Abgebrochen')); };
      xhr.send(fd);
    });
  }

  async function requestWakeLock() {
    try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* egal */ }
  }
  function releaseWakeLock() { try { wakeLock && wakeLock.release(); } catch { /* egal */ } wakeLock = null; }

  async function startUpload() {
    if (busy) return;
    busy = true; cancelled = false;
    el.btnUpload.disabled = true;
    el.btnCancel.hidden = false;
    el.btnReset.disabled = true;
    await requestWakeLock();

    const todo = items.filter((x) => x.state === 'pending' || x.state === 'error');
    const totalBytes = todo.reduce((s, x) => s + x.file.size, 0) || 1;
    const progress = new Map();
    let doneBytes = 0, ok = 0, dup = 0, failed = 0, idx = 0;
    const t0 = Date.now();

    const render = () => {
      let inflight = 0;
      for (const v of progress.values()) inflight += v;
      const sent = doneBytes + inflight;
      const sec = (Date.now() - t0) / 1000;
      const rate = sec > 1 ? sent / sec : 0;
      setPhase(`Hochladen … ${ok + dup + failed}/${todo.length} · ${fmtSize(sent)} / ${fmtSize(totalBytes)}`
        + (rate ? ` · ${fmtSize(rate)}/s` : ''), sent, totalBytes);
    };

    async function workerLoop() {
      while (!cancelled) {
        const it = todo[idx++];
        if (!it) return;
        el.current.textContent = it.path;
        for (let attempt = 1; ; attempt++) {
          try {
            const res = await uploadOne(it, (p) => { progress.set(it, p * it.file.size); render(); });
            it.assetId = res.id;
            if (res.status === 'duplicate') { it.state = 'duplicate'; dup++; logLine(`${it.file.name}: schon vorhanden`); }
            else { it.state = 'done'; ok++; logLine(`${it.file.name} ✓`, 'ok'); }
            break;
          } catch (e) {
            progress.delete(it);
            const fatal = cancelled || (e.status && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429);
            if (fatal || attempt >= MAX_RETRIES) {
              it.state = 'error'; it.error = e.message; failed++;
              if (!cancelled) logLine(`${it.file.name}: ${e.message}`, 'err');
              break;
            }
            logLine(`${it.file.name}: ${e.message} – neuer Versuch ${attempt + 1}/${MAX_RETRIES}`, 'warn');
            await new Promise((r) => setTimeout(r, 1500 * attempt));
          }
        }
        progress.delete(it);
        doneBytes += it.file.size;
        render();
      }
    }

    try {
      render();
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, workerLoop));

      const albumName = el.album.value.trim();
      if (albumName && !cancelled) {
        const ids = items.filter((x) => x.assetId && (x.state === 'done' || x.state === 'duplicate')).map((x) => x.assetId);
        if (ids.length) {
          setPhase(`Album „${albumName}“ wird befüllt …`);
          try {
            const r = await api('app/album', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ name: albumName, assetIds: ids }),
            });
            logLine(`Album „${albumName}“: ${r.added} neu hinzugefügt`, 'ok');
          } catch (e) { logLine('Album: ' + e.message, 'err'); }
        }
      }

      const msg = cancelled ? 'Abgebrochen' : failed ? `Fertig mit Fehlern` : 'Fertig ✓';
      setPhase(`${msg}: ${ok} hochgeladen, ${dup} doppelt, ${failed} Fehler`, totalBytes, totalBytes);
      el.current.textContent = '';
      el.btnUpload.textContent = failed ? '🔁 Fehlgeschlagene erneut versuchen' : '⬆️ Hochladen';
      el.btnUpload.disabled = failed === 0 && !cancelled;
      if (cancelled) el.btnUpload.disabled = false;
      updateStats();
      if (navigator.vibrate) navigator.vibrate(200);
    } finally {
      busy = false;
      el.btnCancel.hidden = true;
      el.btnReset.disabled = false;
      releaseWakeLock();
    }
  }

  // ------------------------------------------------------------ Events
  el.btnUpload.addEventListener('click', startUpload);
  el.btnCancel.addEventListener('click', () => {
    cancelled = true;
    for (const x of activeXhrs) x.abort();
  });
  el.btnReset.addEventListener('click', () => {
    if (busy) return;
    items = [];
    el.review.hidden = true;
    el.select.hidden = false;
    el.btnUpload.textContent = '⬆️ Hochladen';
    setPhase('Bereit', 0, 1);
  });
  el.album.addEventListener('input', () => {
    if (!busy && items.length) {
      const todo = items.some((x) => x.state === 'pending' || x.state === 'error');
      el.btnUpload.disabled = !todo && !el.album.value.trim();
    }
  });
  window.addEventListener('beforeunload', (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && busy && !wakeLock) requestWakeLock();
  });

  // Für automatisierte Tests
  window.__sdUploader = { accept, get items() { return items; }, get busy() { return busy; } };

  setupPickers();
  boot();
})();
