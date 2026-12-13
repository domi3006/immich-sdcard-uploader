import { log, useStore } from '../lib/store.js';

export default function LogCard() {
  const lines = useStore(log);
  return (
    <section className="card" id="step-log" hidden={!lines.length}>
      <h2>Protokoll</h2>
      <ul id="log">
        {lines.map((l) => <li key={l.id} className={l.cls || undefined}>{l.text}</li>)}
      </ul>
    </section>
  );
}
