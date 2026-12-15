// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { progress, useStore } from '../lib/store.js';

/** Subscribes only to the (throttled) progress – the overview does not re-render. */
export default function ProgressBox() {
  const p = useStore(progress);
  return (
    <div className="progress-wrap">
      <div className="phase" id="phase">{p.phase}</div>
      <progress id="prog" max={p.max} value={p.value} />
      <div className="current" id="current">{p.current}</div>
    </div>
  );
}
