// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import { accept } from '../lib/controller.js';
import { walkDir } from '../lib/files.js';
import { logLine } from '../lib/store.js';

// Determine the browser's capabilities once
const hasDirPicker = typeof window.showDirectoryPicker === 'function';
const hasDirInput = 'webkitdirectory' in document.createElement('input');
const pickHint = hasDirPicker
  ? 'In the folder dialog, select the USB storage (SD card) and allow access.'
  : !window.isSecureContext
    ? 'Tip: when opened via HTTPS, the whole SD card can be selected directly. Without HTTPS: open the USB storage in the file dialog, go to DCIM/100MSDCF and mark everything with “Select all”.'
    : 'Open the USB storage in the file dialog and mark the files (e.g. DCIM/100MSDCF → “Select all”).';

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
      setHint('Scanning folders …');
      const t0 = performance.now();
      const found = [];
      await walkDir(dir, dir.name, found, (n) => setHint(`Scanning folders … ${n} files found`));
      accept(found, groups, { scanMs: performance.now() - t0 });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      setHint(pickHint);
      logLine(`Folder selection failed: ${e.message}`, 'err');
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
      <h2>1. Select files</h2>
      <p className="hint">Connect the SD card to the phone with a USB OTG card reader.</p>
      <div className="types">
        <label><input type="checkbox" id="t-photo" checked={groups.photo} onChange={toggle('photo')} /> Photos (JPG/HEIC)</label>
        <label><input type="checkbox" id="t-raw" checked={groups.raw} onChange={toggle('raw')} /> RAW (ARW …)</label>
        <label><input type="checkbox" id="t-video" checked={groups.video} onChange={toggle('video')} /> Videos (MP4/MTS)</label>
      </div>
      <button type="button" id="btn-dir" className="primary" hidden={!hasDirPicker} onClick={pickDir}>📁 Choose SD card / folder</button>
      <button type="button" id="btn-dirinput" className="primary" hidden={hasDirPicker || !hasDirInput} onClick={() => dirRef.current.click()}>📁 Choose folder</button>
      <button type="button" id="btn-files" className="secondary" onClick={() => filesRef.current.click()}>🖼️ Choose individual files</button>
      <input type="file" id="in-files" multiple hidden ref={filesRef} onChange={fromInput} />
      <input type="file" id="in-dir" webkitdirectory="" multiple hidden ref={dirRef} onChange={fromInput} />
      <p className="hint small" id="pick-hint">{hint}</p>
    </section>
  );
}
