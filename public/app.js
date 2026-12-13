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
  const CHECK_BATCH = 100;

  // ------------------------------------------------------------ DOM
  const $ = (id) => document.getElementById(id);
  const el = {
    conn: $('conn'), btnDir: $('btn-dir'), btnDirInput: $('btn-dirinput'), btnFiles: $('btn-files'),
    inFiles: $('in-files'), inDir: $('in-dir'), pickHint: $('pick-hint'),
    review: $('step-review'), select: $('step-select'), logCard: $('step-log'), log: $('log'),
    sFound: $('s-found'), sSel: $('s-sel'), sNew: $('s-new'), sDup: $('s-dup'), sSize: $('s-size'),
    days: $('days'), albumMode: $('album-mode'), album: $('album'), albumWrap: $('album-name-wrap'),
    albumHint: $('album-hint'), albumAuto: $('album-auto'),
    phase: $('phase'), prog: $('prog'), current: $('current'),
    btnUpload: $('btn-upload'), btnCancel: $('btn-cancel'), btnReset: $('btn-reset'),
    tPhoto: $('t-photo'), tRaw: $('t-raw'), tVideo: $('t-video'),
  };

  // ------------------------------------------------------------ Zustand
  let config = null;
  let items = []; // {file, path, group, date, dateFromFile, meta, shot, checksum, checked, state, assetId, error}
  let shots = []; // {key, items[], date, day, selected, tile}
  let days = []; // {day, date, shots[], el, built, expanded}
  let busy = false;
  let analyzing = false;
  let cancelled = false;
  let wakeLock = null;
  let albumEdited = false;
  let gen = 0; // erhöht sich bei jeder neuen Auswahl (bricht alte Hintergrundanalyse ab)
  const activeXhrs = new Set();

  // ------------------------------------------------------------ Hilfen
  const pad = (n) => String(n).padStart(2, '0');
  function fmtSize(b) {
    if (b < 1024) return b + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
    return b.toFixed(b < 10 ? 1 : 0).replace('.', ',') + ' ' + u[i];
  }
  const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dayDots = (key) => key.replace(/-/g, '.');
  const fmtDay = (d) => d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  /**
   * Zeitstempel für Immich: Kamera-Uhrzeit "schwebend" (ohne Zeitzone, als Z markiert).
   * So speichert Immich auch EXIF-Zeiten ohne Zeitzone – damit stehen Bilder mit und ohne
   * EXIF-Datum in der Zeitleiste korrekt nebeneinander (in echtem Immich v3 geprüft).
   */
  function floatingIso(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.000Z`;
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
      if (items.length) updateAlbumUi();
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
    $('set-album').value = st.albumPrefix || '';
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
          albumPrefix: $('set-album').value.trim(),
          insecureTls: $('set-insecure').checked,
        }),
      });
      me.settings = r.settings;
      me.configured = true;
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
      me.settings = { immichUrl: '', hasApiKey: false, albumPrefix: '', insecureTls: false };
      me.configured = false;
      config = null;
      el.conn.className = 'conn pending';
      el.conn.textContent = 'Noch kein Immich-Server hinterlegt';
      openSettings(true);
      settingsMsg('Deine Daten wurden gelöscht.', 'ok');
    } catch (e) { settingsMsg(e.message, 'err'); }
  });

  // ------------------------------------------------------------ Dateiauswahl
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

  async function accept(found) {
    const groups = enabledGroups();
    const seen = new Set();
    resetPreview();
    let ignored = 0;
    for (const f of found) {
      const g = groupOf(f.file.name);
      if (!g || !groups[g] || pathSkipped(f.path) || f.file.size === 0) { ignored++; continue; }
      const key = f.path + '|' + f.file.size;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ file: f.file, path: f.path, group: g, checksum: null, checked: false, state: 'pending' });
    }
    el.sFound.textContent = items.length;
    el.review.hidden = false;
    el.select.hidden = true;
    el.log.innerHTML = '';
    el.logCard.hidden = true;
    if (ignored) logLine(`${ignored} Datei(en) ignoriert (anderer Typ / Vorschaubild / leer).`);
    if (analyzing) await analyzing; // alte Analyse bricht wegen neuer Generation ab
    if (!items.length) {
      setPhase('Keine passenden Dateien gefunden.', 0, 1);
      el.btnUpload.disabled = true;
      return;
    }
    busy = true;
    try {
      await readAllMeta();
    } finally { busy = false; }
    buildShots();
    renderDays();
    updateAlbumUi();
    updateStats();
    analyze();
  }

  // ------------------------------------------------------------ Aufnahmedaten
  async function readAllMeta() {
    const total = items.length;
    let noExif = 0;
    for (let i = 0; i < total; i++) {
      const it = items[i];
      if (i % 10 === 0) setPhase(`Aufnahmedaten lesen … ${i + 1}/${total}`, i, total);
      it.meta = it.group === 'video' ? { date: null, thumb: null, orientation: 1 } : await window.ExifLite.readMeta(it.file);
      if (it.meta.date) {
        it.date = it.meta.date;
        it.dateFromFile = false;
      } else {
        // Kein EXIF-Datum: Erstellungs-/Änderungsdatum der Datei verwenden
        it.date = new Date(it.file.lastModified || Date.now());
        it.dateFromFile = true;
        if (it.group !== 'video') noExif++;
      }
    }
    if (noExif) logLine(`${noExif} Bild(er) ohne EXIF-Aufnahmedatum – es wird das Dateidatum verwendet.`, 'warn');
  }

  /** RAW+JPG mit gleichem Namen im gleichen Ordner bilden eine „Aufnahme“. */
  function buildShots() {
    const map = new Map();
    for (const it of items) {
      const key = it.path.replace(/\.[^./]+$/, '').toLowerCase() + (it.group === 'video' ? '#v' : '');
      if (!map.has(key)) map.set(key, { key, items: [], selected: true });
      const s = map.get(key);
      s.items.push(it);
      it.shot = s;
    }
    shots = [...map.values()];
    for (const s of shots) {
      // Datum der Aufnahme: EXIF bevorzugt
      const withExif = s.items.find((x) => !x.dateFromFile);
      s.date = (withExif || s.items[0]).date;
      s.dateFromFile = !withExif;
      s.day = dayKey(s.date);
      s.items.sort((a, b) => (a.group === 'photo' ? -1 : 1) - (b.group === 'photo' ? -1 : 1));
    }
    shots.sort((a, b) => a.date - b.date || a.key.localeCompare(b.key));
    const dm = new Map();
    for (const s of shots) {
      if (!dm.has(s.day)) dm.set(s.day, { day: s.day, date: s.date, shots: [], built: false, expanded: false });
      dm.get(s.day).shots.push(s);
    }
    days = [...dm.values()];
    if (days.length === 1) days[0].expanded = true;
    // Reihenfolge für Prüfsummen/Upload: chronologisch
    items = shots.flatMap((s) => s.items);
  }

  // ------------------------------------------------------------ Vorschau
  const shotState = (s) => {
    if (s.items.every((x) => x.state === 'duplicate')) return 'dup';
    if (s.items.every((x) => x.state === 'done' || x.state === 'duplicate')) return 'done';
    if (s.items.some((x) => x.state === 'error')) return 'error';
    if (s.items.every((x) => x.checked)) return 'new';
    return 'unknown';
  };

  function renderDays() {
    el.days.innerHTML = '';
    for (const d of days) {
      const box = document.createElement('div');
      box.className = 'day';
      box.dataset.day = d.day;
      box.innerHTML = `
        <div class="day-head">
          <label class="day-check"><input type="checkbox" class="day-cb"></label>
          <button type="button" class="day-toggle">
            <span class="day-title"></span>
            <span class="day-info"></span>
          </button>
        </div>
        <div class="grid" hidden></div>`;
      d.el = box;
      d.cb = box.querySelector('.day-cb');
      d.grid = box.querySelector('.grid');
      d.title = box.querySelector('.day-title');
      d.info = box.querySelector('.day-info');
      d.title.textContent = fmtDay(d.date);
      d.cb.addEventListener('change', () => {
        if (busy) { refreshDay(d); return; }
        for (const s of d.shots) s.selected = d.cb.checked;
        refreshDay(d);
        selectionChanged();
      });
      box.querySelector('.day-toggle').addEventListener('click', () => toggleDay(d));
      el.days.append(box);
      if (d.expanded) toggleDay(d, true);
      refreshDay(d);
    }
  }

  function toggleDay(d, force) {
    d.expanded = force !== undefined ? force : !d.expanded;
    if (d.expanded && !d.built) buildGrid(d);
    d.grid.hidden = !d.expanded;
    d.el.classList.toggle('open', d.expanded);
  }

  function buildGrid(d) {
    d.built = true;
    const frag = document.createDocumentFragment();
    for (const s of d.shots) {
      const t = document.createElement('button');
      t.type = 'button';
      t.className = 'tile';
      t.title = s.items.map((x) => x.file.name).join(' + ');
      const exts = s.items.map((x) => x.file.name.split('.').pop().toUpperCase());
      t.innerHTML = `<div class="thumb"><span class="ph">${s.items[0].group === 'video' ? '🎬' : '🖼️'}</span></div>
        <span class="sel-mark"></span><span class="badge"></span>
        <span class="cap"><b></b><i></i></span>`;
      t.querySelector('.cap b').textContent = fmtTime(s.date) + (s.dateFromFile ? '*' : '');
      t.querySelector('.cap i').textContent = exts.join('+');
      t.addEventListener('click', () => {
        if (busy) return;
        s.selected = !s.selected;
        refreshTile(s);
        refreshDay(d);
        selectionChanged();
      });
      s.tile = t;
      refreshTile(s);
      frag.append(t);
      thumbObserver.observe(t);
    }
    d.grid.append(frag);
  }

  function refreshTile(s) {
    if (!s.tile) return;
    const st = shotState(s);
    s.tile.classList.toggle('off', !s.selected);
    s.tile.dataset.state = st;
    s.tile.querySelector('.badge').textContent = st === 'dup' ? 'in Immich' : st === 'done' ? '✓ hochgeladen' : st === 'error' ? 'Fehler' : '';
  }

  function refreshDay(d) {
    const sel = d.shots.filter((s) => s.selected).length;
    d.cb.checked = sel === d.shots.length;
    d.cb.indeterminate = sel > 0 && sel < d.shots.length;
    const files = d.shots.flatMap((s) => s.items);
    const photos = d.shots.filter((s) => s.items[0].group !== 'video').length;
    const videos = d.shots.length - photos;
    const dup = d.shots.filter((s) => shotState(s) === 'dup').length;
    const unknown = files.some((x) => !x.checked && x.state === 'pending');
    const parts = [];
    if (photos) parts.push(`${photos} Foto${photos === 1 ? '' : 's'}`);
    if (videos) parts.push(`${videos} Video${videos === 1 ? '' : 's'}`);
    parts.push(fmtSize(files.reduce((a, x) => a + x.file.size, 0)));
    if (dup) parts.push(`${dup} schon in Immich`);
    else if (!unknown) parts.push('alles neu');
    if (sel !== d.shots.length) parts.push(`${sel} ausgewählt`);
    d.info.textContent = parts.join(' · ');
  }

  function refreshAll() {
    for (const s of shots) refreshTile(s);
    for (const d of days) refreshDay(d);
    updateStats();
  }

  function selectionChanged() {
    updateStats();
    updateAlbumUi();
    if (!analyzing) analyze();
  }

  // Vorschaubilder erst laden, wenn sie sichtbar werden
  const thumbQueue = [];
  let thumbActive = 0;
  const thumbObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbObserver.unobserve(e.target);
      const s = shots.find((x) => x.tile === e.target);
      if (s) { thumbQueue.push(s); pumpThumbs(); }
    }
  }, { rootMargin: '200px' });

  function pumpThumbs() {
    while (thumbActive < 3 && thumbQueue.length) {
      const s = thumbQueue.shift();
      thumbActive++;
      loadThumb(s).catch(() => {}).finally(() => { thumbActive--; pumpThumbs(); });
    }
  }

  async function loadThumb(s) {
    const it = s.items.find((x) => x.meta && x.meta.thumb) || s.items.find((x) => /\.(jpe?g|png)$/i.test(x.file.name));
    if (!it) return;
    let blob;
    if (it.meta && it.meta.thumb) {
      blob = it.file.slice(it.meta.thumb.offset, it.meta.thumb.offset + it.meta.thumb.length, 'image/jpeg');
    } else if (it.file.size < 40 * 1024 * 1024 && window.createImageBitmap) {
      const bmp = await createImageBitmap(it.file, { resizeWidth: 240, resizeQuality: 'low' });
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close && bmp.close();
      blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.7));
    }
    if (!blob) return;
    const img = new Image();
    img.decoding = 'async';
    img.alt = '';
    img.src = URL.createObjectURL(blob);
    // eingebettete Vorschaubilder sind nicht gedreht -> EXIF-Ausrichtung anwenden
    if (it.meta && it.meta.thumb) img.className = 'rot' + (it.meta.orientation || 1);
    const box = s.tile.querySelector('.thumb');
    box.innerHTML = '';
    box.append(img);
  }

  function resetPreview() {
    for (const s of shots) {
      const img = s.tile && s.tile.querySelector('img');
      if (img) URL.revokeObjectURL(img.src);
    }
    thumbQueue.length = 0;
    gen++;
    items = []; shots = []; days = [];
    albumEdited = false;
    el.days.innerHTML = '';
  }

  // ------------------------------------------------------------ Auswahl-Werkzeuge
  $('sel-all').addEventListener('click', () => { if (busy) return; shots.forEach((s) => { s.selected = true; }); refreshAll(); selectionChanged(); });
  $('sel-none').addEventListener('click', () => { if (busy) return; shots.forEach((s) => { s.selected = false; }); refreshAll(); selectionChanged(); });
  $('sel-new').addEventListener('click', () => {
    if (busy) return;
    shots.forEach((s) => { s.selected = shotState(s) !== 'dup'; });
    refreshAll(); selectionChanged();
  });
  $('sel-expand').addEventListener('click', () => {
    const open = !days.every((d) => d.expanded);
    days.forEach((d) => toggleDay(d, open));
    $('sel-expand').textContent = open ? 'Alle Tage zuklappen' : 'Alle Tage aufklappen';
  });

  // ------------------------------------------------------------ Album
  function cameraName() {
    const it = items.find((x) => x.meta && x.meta.model);
    if (!it) return '';
    const m = it.meta.model.trim();
    const sony = /^ILCE-?(\w+)$/i.exec(m);
    if (sony) return 'a' + sony[1].toLowerCase();
    return m.replace(/\s+/g, '-');
  }
  function albumPrefix() {
    return ((config && config.albumPrefix) || cameraName() || 'kamera').trim();
  }
  function selectedDays() {
    return days.filter((d) => d.shots.some((s) => s.selected)).map((d) => d.day);
  }
  function autoAlbumName() {
    const ds = selectedDays();
    if (!ds.length) return '';
    const p = albumPrefix();
    return ds.length === 1 ? `${p}-${dayDots(ds[0])}` : `${p}-${dayDots(ds[0])}-${dayDots(ds[ds.length - 1])}`;
  }
  function updateAlbumUi() {
    const mode = el.albumMode.value;
    el.albumWrap.hidden = mode !== 'single';
    if (mode === 'single' && !albumEdited) el.album.value = autoAlbumName();
    const ds = selectedDays();
    if (mode === 'perday') {
      const names = ds.map((d) => `${albumPrefix()}-${dayDots(d)}`);
      el.albumHint.textContent = names.length ? `Alben: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` … (+${names.length - 4})` : ''}` : '';
    } else if (mode === 'single') {
      el.albumHint.textContent = albumEdited ? 'Eigener Name – „↺ auto“ setzt den automatischen Namen zurück.' : 'Automatischer Name – zum Ändern einfach überschreiben.';
    } else {
      el.albumHint.textContent = 'Die Bilder werden nur in die Zeitleiste hochgeladen.';
    }
  }
  el.albumMode.addEventListener('change', updateAlbumUi);
  el.album.addEventListener('input', () => { albumEdited = true; updateAlbumUi(); });
  el.albumAuto.addEventListener('click', () => { albumEdited = false; updateAlbumUi(); });

  /** Liefert [{name, ids}] für die ausgewählten Bilder. */
  function albumPlan() {
    const mode = el.albumMode.value;
    const uploaded = (it) => it.shot.selected && it.assetId && (it.state === 'done' || it.state === 'duplicate');
    if (mode === 'none') return [];
    if (mode === 'single') {
      const name = el.album.value.trim();
      const ids = items.filter(uploaded).map((x) => x.assetId);
      return name && ids.length ? [{ name, ids }] : [];
    }
    return days.map((d) => ({
      name: `${albumPrefix()}-${dayDots(d.day)}`,
      ids: d.shots.flatMap((s) => s.items).filter(uploaded).map((x) => x.assetId),
    })).filter((a) => a.ids.length);
  }

  // ------------------------------------------------------------ Prüfsummen & Abgleich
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

  async function checkBatch(batch) {
    const res = await api('app/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assets: batch.map((it) => ({ id: String(items.indexOf(it)), checksum: it.checksum })) }),
    });
    for (const r of res.results || []) {
      const it = items[Number(r.id)];
      if (!it) continue;
      it.checked = true;
      if (r.action === 'reject') {
        it.state = 'duplicate';
        it.assetId = r.assetId;
        if (r.isTrashed) logLine(`${it.file.name}: liegt im Immich-Papierkorb`, 'warn');
      }
    }
    for (const it of batch) it.checked = true;
    const touched = new Set(batch.map((x) => x.shot));
    for (const s of touched) refreshTile(s);
    for (const d of days) if (d.shots.some((s) => touched.has(s))) refreshDay(d);
    updateStats();
  }

  /** Berechnet Prüfsummen der AUSGEWÄHLTEN Dateien und gleicht sie mit Immich ab (im Hintergrund). */
  async function analyze() {
    if (analyzing) return analyzing;
    const myGen = gen;
    // Erst nach der Zuweisung starten: sonst könnte ein sofort fertiger Durchlauf
    // `analyzing = false` setzen, bevor `analyzing` überhaupt zugewiesen ist.
    analyzing = Promise.resolve().then(async () => {
      updateUploadButton();
      try {
        for (;;) {
          const todo = items.filter((x) => x.shot.selected && !x.checked);
          if (!todo.length) break;
          const total = todo.length;
          let batch = [];
          for (let i = 0; i < total; i++) {
            if (cancelled || myGen !== gen) throw new Error('Abgebrochen');
            const it = todo[i];
            if (!it.shot.selected) continue; // inzwischen abgewählt
            setPhase(`Abgleich mit Immich … ${i + 1}/${total}`, i, total);
            el.current.textContent = it.path;
            if (!it.checksum) {
              it.checksum = cachedHash(it.file);
              if (!it.checksum) {
                it.checksum = await hashInWorker(it.file);
                storeHash(it.file, it.checksum);
              }
            }
            batch.push(it);
            if (batch.length >= CHECK_BATCH || it.file.size > 50e6) { await checkBatch(batch); batch = []; }
          }
          if (batch.length) await checkBatch(batch);
        }
        el.current.textContent = '';
        const sel = items.filter((x) => x.shot.selected);
        const todo = sel.filter((x) => x.state === 'pending' || x.state === 'error');
        if (!sel.length) setPhase('Nichts ausgewählt', 0, 1);
        else setPhase(todo.length ? 'Bereit zum Hochladen' : 'Alles schon in Immich ✓', 1, 1);
        updateUploadButton();
      } catch (e) {
        if (myGen !== gen || cancelled) return;
        setPhase('Fehler: ' + e.message, 0, 1);
        logLine('Abgleich fehlgeschlagen: ' + e.message, 'err');
      } finally {
        analyzing = false;
        if (myGen === gen) updateUploadButton();
      }
    });
    return analyzing;
  }

  function updateUploadButton() {
    if (busy) return;
    const sel = items.filter((x) => x.shot.selected);
    if (analyzing) { el.btnUpload.disabled = !sel.length; return; }
    const todo = sel.some((x) => x.state === 'pending' || x.state === 'error');
    const album = el.albumMode.value !== 'none' && sel.some((x) => x.assetId);
    el.btnUpload.disabled = !todo && !album;
  }

  function updateStats() {
    const sel = items.filter((x) => x.shot && x.shot.selected);
    const todo = sel.filter((x) => x.state === 'pending' || x.state === 'error');
    const unknown = sel.some((x) => !x.checked && x.state === 'pending');
    el.sSel.textContent = sel.length;
    el.sNew.textContent = unknown ? '…' : todo.length;
    el.sDup.textContent = sel.filter((x) => x.state === 'duplicate').length;
    el.sSize.textContent = fmtSize(todo.reduce((s, x) => s + x.file.size, 0));
    updateUploadButton();
  }

  // ------------------------------------------------------------ Upload
  function uploadOne(it, onProgress) {
    return new Promise((resolve, reject) => {
      const f = it.file;
      const fd = new FormData();
      // Dateidatum als Kamera-Uhrzeit. Immich nimmt es, wenn das Bild kein EXIF-Datum hat;
      // vorhandene EXIF-Daten haben in Immich immer Vorrang.
      const ts = floatingIso(new Date(f.lastModified || Date.now()));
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
    el.review.classList.add('locked');
    await requestWakeLock();

    try {
      if (analyzing) await analyzing;
      if (items.some((x) => x.shot.selected && !x.checked)) await analyze();
      if (cancelled) throw new Error('Abgebrochen');
      el.btnCancel.hidden = false;

      const todo = items.filter((x) => x.shot.selected && (x.state === 'pending' || x.state === 'error'));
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

      const workerLoop = async () => {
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
          refreshTile(it.shot);
          render();
        }
      };

      render();
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, workerLoop));

      if (!cancelled) {
        for (const a of albumPlan()) {
          setPhase(`Album „${a.name}“ wird befüllt …`);
          try {
            const r = await api('app/album', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ name: a.name, assetIds: a.ids }),
            });
            logLine(`Album „${a.name}“: ${r.added} neu hinzugefügt`, 'ok');
          } catch (e) { logLine(`Album „${a.name}“: ${e.message}`, 'err'); }
        }
      }

      const msg = cancelled ? 'Abgebrochen' : failed ? 'Fertig mit Fehlern' : 'Fertig ✓';
      setPhase(`${msg}: ${ok} hochgeladen, ${dup} doppelt, ${failed} Fehler`, totalBytes, totalBytes);
      el.btnUpload.textContent = failed ? '🔁 Fehlgeschlagene erneut versuchen' : '⬆️ Hochladen';
      if (navigator.vibrate) navigator.vibrate(200);
    } catch (e) {
      setPhase(e.message, 0, 1);
    } finally {
      el.current.textContent = '';
      busy = false;
      cancelled = false;
      el.btnCancel.hidden = true;
      el.btnReset.disabled = false;
      el.review.classList.remove('locked');
      releaseWakeLock();
      refreshAll();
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
    resetPreview();
    el.review.hidden = true;
    el.select.hidden = false;
    el.btnUpload.textContent = '⬆️ Hochladen';
    setPhase('Bereit', 0, 1);
  });
  window.addEventListener('beforeunload', (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && busy && !wakeLock) requestWakeLock();
  });

  // Für automatisierte Tests
  window.__sdUploader = {
    accept,
    get items() { return items; },
    get shots() { return shots; },
    get days() { return days; },
    get busy() { return busy || !!analyzing; },
  };

  setupPickers();
  boot();
})();
