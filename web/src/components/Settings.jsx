import { useState } from 'react';
import { api, postJson } from '../lib/api.js';

const KEY_SAVED = '•••••• gespeichert – leer lassen zum Behalten';
const KEY_NEW = 'In Immich: Kontoeinstellungen → API-Schlüssel';
const WELCOME = { text: 'Willkommen! Bitte zuerst deinen Immich-Server und API-Key eintragen.', cls: 'warn' };

export default function Settings({ me, first, onSaved, onDeleted, onBack }) {
  const st = me?.settings || {};
  // Formularwerte nur einmal aus den gespeicherten Einstellungen übernehmen (rerender-lazy-state-init)
  const [url, setUrl] = useState(() => st.immichUrl || me?.defaultImmichUrl || '');
  const [key, setKey] = useState('');
  const [prefix, setPrefix] = useState(() => st.albumPrefix || '');
  const [insecure, setInsecure] = useState(() => !!st.insecureTls);
  const [msg, setMsg] = useState(() => (first ? WELCOME : null));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const hasKey = !!st.hasApiKey;
  const configured = !!me?.configured;

  async function submit(ev) {
    ev.preventDefault();
    setSaving(true);
    setMsg({ text: 'Teste Verbindung …', cls: '' });
    try {
      const r = await postJson('app/settings', {
        immichUrl: url.trim(), apiKey: key.trim(), albumPrefix: prefix.trim(), insecureTls: insecure,
      }, 'PUT');
      const warn = (r.warnings || []).join(' · ');
      setMsg({
        text: `✓ Gespeichert – Immich ${r.version}${r.user ? ` · ${r.user}` : ''}${warn ? ` – Hinweis: ${warn}` : ''}`,
        cls: warn ? 'warn' : 'ok',
      });
      setKey('');
      setSaved(true);
      onSaved(r.settings);
    } catch (e) {
      setMsg({ text: e.message, cls: 'err' });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    // eslint-disable-next-line no-alert
    if (!window.confirm('Immich-URL, API-Key und Album für dein Konto wirklich löschen?')) return;
    try {
      await api('app/settings', { method: 'DELETE' });
      setUrl(me?.defaultImmichUrl || '');
      setKey('');
      setPrefix('');
      setInsecure(false);
      setSaved(false);
      onDeleted();
      setMsg({ text: 'Deine Daten wurden gelöscht.', cls: 'ok' });
    } catch (e) {
      setMsg({ text: e.message, cls: 'err' });
    }
  }

  const showBack = saved || (!first && configured);
  return (
    <section className="card" id="view-settings">
      <h2>Einstellungen</h2>
      <p className="hint small" id="settings-intro">Hinterlege deinen eigenen Immich-Server. Der API-Key wird verschlüsselt auf dem Server gespeichert und nie an den Browser zurückgegeben.</p>
      <form id="settings-form" autoComplete="off" onSubmit={submit}>
        <label className="field">Immich-Server-URL
          <input type="url" id="set-url" placeholder="https://immich.example.com" required inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="field">API-Key
          <input type="password" id="set-key" placeholder={hasKey ? KEY_SAVED : KEY_NEW} required={!hasKey} autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <p className="hint small">Benötigte Rechte: asset.upload, asset.read, user.read, album.read, album.create, albumAsset.create, stack.create, asset.update (oder „Alle“).</p>
        <label className="field">Album-Präfix (optional)
          <input type="text" id="set-album" placeholder="leer = Kameramodell, z. B. a6000" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
        </label>
        <p className="hint small">Automatische Albumnamen: <b>Präfix-JJJJ.MM.TT</b>, z. B. „a6000-2025.07.14“.</p>
        <label className="check" id="set-insecure-wrap" hidden={!me?.allowInsecureTls}>
          <input type="checkbox" id="set-insecure" checked={insecure} onChange={(e) => setInsecure(e.target.checked)} /> Selbstsigniertes HTTPS-Zertifikat akzeptieren
        </label>
        <div id="settings-msg" className={`msg ${msg?.cls || ''}`} hidden={!msg}>{msg?.text}</div>
        <button type="submit" id="btn-save" className="primary" disabled={saving}>Verbindung testen &amp; speichern</button>
      </form>
      <button type="button" id="btn-settings-back" className="secondary" hidden={!showBack} onClick={onBack}>
        {saved ? 'Weiter zum Upload' : 'Zurück'}
      </button>
      <button type="button" id="btn-delete" className="link danger" hidden={!st.immichUrl && !hasKey} onClick={remove}>Meine gespeicherten Daten löschen</button>
    </section>
  );
}
