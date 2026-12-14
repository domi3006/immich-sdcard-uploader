import { useRef, useState } from 'react';
import { accept } from '../lib/controller.js';
import { walkDir } from '../lib/files.js';
import { logLine } from '../lib/store.js';

// Fähigkeiten des Browsers einmal bestimmen
const hasDirPicker = typeof window.showDirectoryPicker === 'function';
const hasDirInput = 'webkitdirectory' in document.createElement('input');
const pickHint = hasDirPicker
  ? 'Beim Ordner-Dialog den USB-Speicher (SD-Karte) auswählen und den Zugriff erlauben.'
  : !window.isSecureContext
    ? 'Tipp: Über HTTPS aufgerufen kann direkt die ganze SD-Karte gewählt werden. Ohne HTTPS: im Auswahldialog den USB-Speicher öffnen, DCIM/100MSDCF wählen und per „Alle auswählen“ markieren.'
    : 'Im Auswahldialog den USB-Speicher öffnen und die Dateien (z. B. DCIM/100MSDCF → „Alle auswählen“) markieren.';

export default function Picker() {
  const [groups, setGroups] = useState({ photo: true, raw: true, video: true });
  const [hint, setHint] = useState(pickHint);
  const filesRef = useRef(null);
  const dirRef = useRef(null);

  const toggle = (g) => (e) => {
    const v = e.target.checked;
    setGroups((cur) => ({ ...cur, [g]: v }));
  };

  async function pickDir() {
    try {
      const dir = await window.showDirectoryPicker({ id: 'sdcard', mode: 'read' });
      setHint('Durchsuche Ordner …');
      const t0 = performance.now();
      const found = [];
      await walkDir(dir, dir.name, found, (n) => setHint(`Durchsuche Ordner … ${n} Dateien gefunden`));
      accept(found, groups, { scanMs: performance.now() - t0 });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      setHint(pickHint);
      logLine(`Ordnerauswahl fehlgeschlagen: ${e.message}`, 'err');
    }
  }

  function fromInput(ev) {
    const input = ev.target;
    const found = Array.from(input.files, (f) => ({ file: f, path: f.webkitRelativePath || f.name }));
    input.value = '';
    if (found.length) accept(found, groups);
  }

  return (
    <section className="card" id="step-select">
      <h2>1. Dateien auswählen</h2>
      <p className="hint">SD-Karte per USB-OTG-Kartenleser ans Handy stecken.</p>
      <div className="types">
        <label><input type="checkbox" id="t-photo" checked={groups.photo} onChange={toggle('photo')} /> Fotos (JPG/HEIC)</label>
        <label><input type="checkbox" id="t-raw" checked={groups.raw} onChange={toggle('raw')} /> RAW (ARW …)</label>
        <label><input type="checkbox" id="t-video" checked={groups.video} onChange={toggle('video')} /> Videos (MP4/MTS)</label>
      </div>
      <button type="button" id="btn-dir" className="primary" hidden={!hasDirPicker} onClick={pickDir}>📁 SD-Karte / Ordner wählen</button>
      <button type="button" id="btn-dirinput" className="primary" hidden={hasDirPicker || !hasDirInput} onClick={() => dirRef.current.click()}>📁 Ordner wählen</button>
      <button type="button" id="btn-files" className="secondary" onClick={() => filesRef.current.click()}>🖼️ Einzelne Dateien wählen</button>
      <input type="file" id="in-files" multiple hidden ref={filesRef} onChange={fromInput} />
      <input type="file" id="in-dir" webkitdirectory="" multiple hidden ref={dirRef} onChange={fromInput} />
      <p className="hint small" id="pick-hint">{hint}</p>
    </section>
  );
}
