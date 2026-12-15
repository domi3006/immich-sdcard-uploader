// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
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

/** Key figures of the selection in a single pass (js-combine-iterations). */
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

  // Expanded days: only remember deviations from the default (default: open only if there is exactly one day)
  const [openOverrides, setOpenOverrides] = useState(() => new Map());
  const [customName, setCustomName] = useState(null);
  // Custom album names per day (only deviations from the automatic name)
  const [dayNames, setDayNames] = useState(() => new Map());
  const [lastFailed, setLastFailed] = useState(0);

  const days = session.days;
  const defaultOpen = days.length === 1;
  const isOpen = (d) => openOverrides.get(d) ?? defaultOpen;
  const allOpen = days.length > 0 && days.every((d) => isOpen(d.day));

  const toggleOpen = useCallback((day) => {
    // Expanding large days is not urgent → does not block input (rerender-transitions)
    startTransition(() => {
      setOpenOverrides((m) => {
        const next = new Map(m);
        next.set(day, !(m.get(day) ?? (session.days.length === 1)));
        return next;
      });
    });
  }, []);

  // Stable for memoized days (rerender-functional-setstate); null = automatic name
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

  // Derived values computed while rendering (rerender-derived-state-no-effect)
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
      <h2>2. Select &amp; upload</h2>
      <div className="stats">
        <div><span id="s-sel">{st.sel}</span><small>selected</small></div>
        <div><span id="s-new">{st.unknown ? '…' : st.todo}</span><small>new</small></div>
        <div><span id="s-dup">{st.dup}</span><small>already in Immich</small></div>
        <div><span id="s-size">{fmtSize(st.bytes)}</span><small>to upload</small></div>
      </div>
      <p className="hint small"><span id="s-found">{session.items.length}</span> files found on the card, grouped by capture day.
        Everything is selected by default – deselect days or single pictures to import only a part.</p>

      <div className="sel-tools">
        <button type="button" id="sel-all" className="chip" onClick={onAll}>All</button>
        <button type="button" id="sel-none" className="chip" onClick={onNone}>None</button>
        <button type="button" id="sel-new" className="chip" onClick={onNew}>Only new</button>
        <button type="button" id="sel-expand" className="chip" onClick={toggleAll}>{allOpen ? 'Collapse all days' : 'Expand all days'}</button>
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
          {lastFailed ? '🔁 Retry failed' : '⬆️ Upload'}
        </button>
        <button type="button" id="btn-cancel" className="secondary" hidden={!isBusy} onClick={cancelUpload}>Cancel</button>
        <button type="button" id="btn-reset" className="link" disabled={isBusy} onClick={onReset}>New selection</button>
      </div>
      <p className="hint small">Please keep the screen on and the tab in the foreground until the upload is finished.</p>
    </section>
  );
}
