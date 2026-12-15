// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { memo, useEffect, useRef, useState } from 'react';
import { fmtTime } from '../lib/format.js';
import { cachedThumb, watchThumb } from '../lib/thumbs.js';

const BADGE = { dup: 'in Immich', done: '✓ uploaded', error: 'error' };

/**
 * One shot (e.g. JPG+ARW). Memoized: only re-renders when the selection or status of this
 * shot changes (rerender-memo) – important with thousands of tiles.
 */
function Tile({ shot, selected, status, onToggle }) {
  const ref = useRef(null);
  const [thumb, setThumb] = useState(() => cachedThumb(shot));
  const loaded = thumb !== undefined;

  useEffect(() => (loaded ? undefined : watchThumb(ref.current, shot, setThumb)), [shot, loaded]);

  const video = shot.items[0].group === 'video';
  return (
    <button
      ref={ref}
      type="button"
      className={selected ? 'tile' : 'tile off'}
      data-state={status}
      title={shot.title}
      onClick={() => onToggle(shot)}
    >
      <div className="thumb">
        {thumb
          ? <img src={thumb.url} className={thumb.cls || undefined} alt="" decoding="async" />
          : <span className="ph">{video ? '🎬' : '🖼️'}</span>}
      </div>
      {video && thumb ? <span className="vid">🎬</span> : null}
      <span className="sel-mark" />
      <span className="badge">{BADGE[status] || ''}</span>
      <span className="cap"><b>{fmtTime(shot.date) + (shot.dateFromFile ? '*' : '')}</b><i>{shot.label}</i></span>
    </button>
  );
}

export default memo(Tile);
