// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { memo, useEffect, useRef } from 'react';
import { setSelected, shotState } from '../lib/controller.js';
import { fmtDay, fmtSize } from '../lib/format.js';
import { busy } from '../lib/store.js';
import Tile from './Tile.jsx';

// Stable handlers at module level: memoized tiles always get the same function
function toggleShot(shot) {
  if (busy.get()) return;
  setSelected([shot], !shot.selected);
}

function dayInfo(d, sel) {
  let photos = 0;
  let dup = 0;
  let size = 0;
  let unknown = false;
  for (const s of d.shots) {
    if (s.items[0].group !== 'video') photos++;
    if (shotState(s) === 'dup') dup++;
    for (const x of s.items) {
      size += x.file.size;
      if (!x.checked && x.state === 'pending') unknown = true;
    }
  }
  const videos = d.shots.length - photos;
  const parts = [];
  if (photos) parts.push(`${photos} photo${photos === 1 ? '' : 's'}`);
  if (videos) parts.push(`${videos} video${videos === 1 ? '' : 's'}`);
  parts.push(fmtSize(size));
  if (dup) parts.push(`${dup} already in Immich`);
  else if (!unknown) parts.push('all new');
  if (sel !== d.shots.length) parts.push(`${sel} selected`);
  return parts.join(' · ');
}

/**
 * One capture day. `rev` changes as soon as a shot of this day changes –
 * so memo() only re-renders the affected days.
 */
// eslint-disable-next-line no-unused-vars
function DayGroup({ day, rev, open, onToggleOpen, albumName, albumCustom, onAlbumName, locked }) {
  const cbRef = useRef(null);
  let sel = 0;
  for (const s of day.shots) if (s.selected) sel++;
  const all = sel === day.shots.length;
  const some = sel > 0 && !all;

  // indeterminate only exists as a DOM property
  useEffect(() => { cbRef.current.indeterminate = some; }, [some]);

  const onCheck = (e) => {
    if (busy.get()) return;
    setSelected(day.shots, e.target.checked);
  };

  return (
    <div className={open ? 'day open' : 'day'} data-day={day.day}>
      <div className="day-head">
        <label className="day-check"><input ref={cbRef} type="checkbox" className="day-cb" checked={all} onChange={onCheck} /></label>
        <button type="button" className="day-toggle" onClick={() => onToggleOpen(day.day)}>
          <span className="day-title">{fmtDay(day.date)}</span>
          <span className="day-info">{dayInfo(day, sel)}</span>
        </button>
      </div>
      {albumName !== null && sel > 0 ? (
        <div className="day-album">
          <span className="day-album-icon" aria-hidden="true">📁</span>
          <input
            type="text"
            className="day-album-name"
            aria-label={`Album for ${fmtDay(day.date)}`}
            placeholder="no album for this day"
            value={albumName}
            disabled={locked}
            onChange={(e) => onAlbumName(day.day, e.target.value)}
          />
          {albumCustom ? (
            <button type="button" className="chip day-album-auto" title="Use automatic name" disabled={locked} onClick={() => onAlbumName(day.day, null)}>↺</button>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <div className="grid">
          {day.shots.map((s) => (
            <Tile key={s.key} shot={s} selected={s.selected} status={shotState(s)} onToggle={toggleShot} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default memo(DayGroup);
