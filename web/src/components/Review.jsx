import { startTransition, useCallback, useState } from 'react';
import {
  albumPrefix, autoAlbumName, cancelUpload, dayAlbumName, immichConfig, reset, selectAll, selectNew, selectNone, selectedDays, startUpload,
} from '../lib/controller.js';
import { fmtSize } from '../lib/format.js';
import { analyzing, busy, session, useSessionVersion, useStore } from '../lib/store.js';
import AlbumOptions from './AlbumOptions.jsx';
import DayGroup from './DayGroup.jsx';
import ProgressBox from './ProgressBox.jsx';

const guard = (fn) => () => { if (!busy.get()) fn(); };
const onAll = guard(selectAll);
const onNone = guard(selectNone);
const onNew = guard(selectNew);
const onReset = guard(() => reset(false));

/** Kennzahlen der Auswahl in einem Durchlauf (js-combine-iterations). */
function selectionStats() {
  let sel = 0;
  let todo = 0;
  let dup = 0;
  let bytes = 0;
  let unknown = false;
  let anyAsset = false;
  for (const x of session.items) {
    if (!x.shot?.selected) continue;
    sel++;
    if (x.state === 'pending' || x.state === 'error') { todo++; bytes += x.file.size; }
    if (x.state === 'duplicate') dup++;
    if (!x.checked && x.state === 'pending') unknown = true;
    if (x.assetId) anyAsset = true;
  }
  return { sel, todo, dup, bytes, unknown, anyAsset };
}

export default function Review({ albumMode, setAlbumMode }) {
  useSessionVersion();
  const isBusy = useStore(busy);
  const isAnalyzing = useStore(analyzing);
  const cfg = useStore(immichConfig);

  // Aufgeklappte Tage: nur Abweichungen vom Standard merken (Standard: nur bei genau einem Tag offen)
  const [openOverrides, setOpenOverrides] = useState(() => new Map());
  const [customName, setCustomName] = useState(null);
  // Eigene Albumnamen pro Tag (nur Abweichungen vom automatischen Namen)
  const [dayNames, setDayNames] = useState(() => new Map());
  const [lastFailed, setLastFailed] = useState(0);

  const days = session.days;
  const defaultOpen = days.length === 1;
  const isOpen = (d) => openOverrides.get(d) ?? defaultOpen;
  const allOpen = days.length > 0 && days.every((d) => isOpen(d.day));

  const toggleOpen = useCallback((day) => {
    // Aufklappen großer Tage ist nicht dringend → blockiert keine Eingaben (rerender-transitions)
    startTransition(() => {
      setOpenOverrides((m) => {
        const next = new Map(m);
        next.set(day, !(m.get(day) ?? (session.days.length === 1)));
        return next;
      });
    });
  }, []);

  // Stabil für memoisierte Tage (rerender-functional-setstate); null = automatischer Name
  const setDayName = useCallback((day, value) => {
    setDayNames((m) => {
      const next = new Map(m);
      if (value === null) next.delete(day);
      else next.set(day, value);
      return next;
    });
  }, []);

  const toggleAll = () => {
    const open = !allOpen;
    startTransition(() => setOpenOverrides(new Map(days.map((d) => [d.day, open]))));
  };

  // Abgeleitete Werte direkt beim Rendern (rerender-derived-state-no-effect)
  const st = selectionStats();
  const prefix = albumPrefix(cfg);
  const selDays = selectedDays();
  const autoName = autoAlbumName(prefix);
  const albumName = customName ?? autoName;
  const perDay = albumMode === 'perday';
  const dayAlbumOf = (day) => dayNames.get(day) ?? dayAlbumName(prefix, day);

  let uploadDisabled;
  if (isBusy) uploadDisabled = true;
  else if (isAnalyzing) uploadDisabled = !st.sel;
  else uploadDisabled = !st.todo && !(albumMode !== 'none' && st.anyAsset);

  async function upload() {
    const failed = await startUpload({ mode: albumMode, name: albumName.trim(), prefix, dayNames });
    setLastFailed(failed);
  }

  return (
    <section className={isBusy ? 'card locked' : 'card'} id="step-review">
      <h2>2. Auswählen &amp; hochladen</h2>
      <div className="stats">
        <div><span id="s-sel">{st.sel}</span><small>ausgewählt</small></div>
        <div><span id="s-new">{st.unknown ? '…' : st.todo}</span><small>neu</small></div>
        <div><span id="s-dup">{st.dup}</span><small>schon in Immich</small></div>
        <div><span id="s-size">{fmtSize(st.bytes)}</span><small>hochzuladen</small></div>
      </div>
      <p className="hint small"><span id="s-found">{session.items.length}</span> Dateien auf der Karte gefunden, nach Aufnahmetagen gruppiert.
        Standardmäßig ist alles ausgewählt – Tage oder einzelne Bilder abwählen, um nur einen Teil zu importieren.</p>

      <div className="sel-tools">
        <button type="button" id="sel-all" className="chip" onClick={onAll}>Alle</button>
        <button type="button" id="sel-none" className="chip" onClick={onNone}>Keine</button>
        <button type="button" id="sel-new" className="chip" onClick={onNew}>Nur neue</button>
        <button type="button" id="sel-expand" className="chip" onClick={toggleAll}>{allOpen ? 'Alle Tage zuklappen' : 'Alle Tage aufklappen'}</button>
      </div>
      <div id="days" className="days">
        {days.map((d) => (
          <DayGroup
            key={d.day}
            day={d}
            rev={d.rev}
            open={isOpen(d.day)}
            onToggleOpen={toggleOpen}
            albumName={perDay ? dayAlbumOf(d.day) : null}
            albumCustom={dayNames.has(d.day)}
            onAlbumName={setDayName}
            locked={isBusy}
          />
        ))}
      </div>

      <AlbumOptions
        mode={albumMode}
        onMode={setAlbumMode}
        name={albumName}
        edited={customName !== null}
        onName={setCustomName}
        onAuto={() => setCustomName(null)}
        dayAlbums={perDay ? selDays.map(dayAlbumOf) : []}
        disabled={isBusy}
      />

      <ProgressBox />

      <div className="actions">
        <button type="button" id="btn-upload" className="primary" disabled={uploadDisabled} onClick={upload}>
          {lastFailed ? '🔁 Fehlgeschlagene erneut versuchen' : '⬆️ Hochladen'}
        </button>
        <button type="button" id="btn-cancel" className="secondary" hidden={!isBusy} onClick={cancelUpload}>Abbrechen</button>
        <button type="button" id="btn-reset" className="link" disabled={isBusy} onClick={onReset}>Neue Auswahl</button>
      </div>
      <p className="hint small">Bildschirm bitte anlassen und den Tab im Vordergrund halten, bis der Upload fertig ist.</p>
    </section>
  );
}
