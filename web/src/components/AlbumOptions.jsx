// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
const MODES = [
  ['perday', 'One album per capture day'],
  ['single', 'One album for the whole selection'],
  ['none', 'No album'],
];

export default function AlbumOptions({ mode, onMode, name, edited, onName, onAuto, dayAlbums, disabled }) {
  let hint;
  if (mode === 'perday') {
    const names = dayAlbums.filter(Boolean);
    const list = names.length ? `Albums: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` … (+${names.length - 4})` : ''}. ` : '';
    hint = `${list}Change the names right at each day – empty field = no album for that day.`;
  } else if (mode === 'single') {
    hint = edited ? 'Custom name – “↺ auto” restores the automatic name.' : 'Automatic name – just overwrite it to change it.';
  } else {
    hint = 'The pictures are only uploaded to the timeline.';
  }
  return (
    <div className="album-box">
      <label className="field">Album
        <select id="album-mode" value={mode} onChange={(e) => onMode(e.target.value)} disabled={disabled}>
          {MODES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </label>
      <label className="field" id="album-name-wrap" hidden={mode !== 'single'}>Album name
        <span className="row">
          <input type="text" id="album" autoComplete="off" placeholder="camera-YYYY.MM.DD" value={name} onChange={(e) => onName(e.target.value)} disabled={disabled} />
          <button type="button" id="album-auto" className="chip" title="Use automatic name" onClick={onAuto} disabled={disabled}>↺ auto</button>
        </span>
      </label>
      <p className="hint small" id="album-hint">{hint}</p>
    </div>
  );
}
