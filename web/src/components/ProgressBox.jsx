import { progress, useStore } from '../lib/store.js';

/** Abonniert nur den (gedrosselten) Fortschritt – die Übersicht rendert dabei nicht neu. */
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
