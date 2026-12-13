const MODES = [
  ['perday', 'Ein Album pro Aufnahmetag'],
  ['single', 'Ein Album für die ganze Auswahl'],
  ['none', 'Kein Album'],
];

export default function AlbumOptions({ mode, onMode, name, edited, onName, onAuto, dayAlbums, disabled }) {
  let hint;
  if (mode === 'perday') {
    const names = dayAlbums.filter(Boolean);
    const list = names.length ? `Alben: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` … (+${names.length - 4})` : ''}. ` : '';
    hint = `${list}Namen direkt am jeweiligen Tag ändern – leeres Feld = kein Album für diesen Tag.`;
  } else if (mode === 'single') {
    hint = edited ? 'Eigener Name – „↺ auto“ setzt den automatischen Namen zurück.' : 'Automatischer Name – zum Ändern einfach überschreiben.';
  } else {
    hint = 'Die Bilder werden nur in die Zeitleiste hochgeladen.';
  }
  return (
    <div className="album-box">
      <label className="field">Album
        <select id="album-mode" value={mode} onChange={(e) => onMode(e.target.value)} disabled={disabled}>
          {MODES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </label>
      <label className="field" id="album-name-wrap" hidden={mode !== 'single'}>Albumname
        <span className="row">
          <input type="text" id="album" autoComplete="off" placeholder="kamera-JJJJ.MM.TT" value={name} onChange={(e) => onName(e.target.value)} disabled={disabled} />
          <button type="button" id="album-auto" className="chip" title="Automatischen Namen verwenden" onClick={onAuto} disabled={disabled}>↺ auto</button>
        </span>
      </label>
      <p className="hint small" id="album-hint">{hint}</p>
    </div>
  );
}
