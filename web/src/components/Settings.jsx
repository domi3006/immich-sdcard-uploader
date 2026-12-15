// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { api, postJson } from '../lib/api.js';

const KEY_SAVED = '•••••• saved – leave empty to keep';
const KEY_NEW = 'In Immich: Account Settings → API Keys';
const WELCOME = { text: 'Welcome! Please enter your Immich server and API key first.', cls: 'warn' };

export default function Settings({ me, first, onSaved, onDeleted, onBack }) {
  const st = me?.settings || {};
  // Take the form values from the saved settings only once (rerender-lazy-state-init)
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
    setMsg({ text: 'Testing connection …', cls: '' });
    try {
      const r = await postJson('app/settings', {
        immichUrl: url.trim(), apiKey: key.trim(), albumPrefix: prefix.trim(), insecureTls: insecure,
      }, 'PUT');
      const warn = (r.warnings || []).join(' · ');
      setMsg({
        text: `✓ Saved – Immich ${r.version}${r.user ? ` · ${r.user}` : ''}${warn ? ` – Note: ${warn}` : ''}`,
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
    if (!window.confirm('Really delete the Immich URL, API key and album settings of your account?')) return;
    try {
      await api('app/settings', { method: 'DELETE' });
      setUrl(me?.defaultImmichUrl || '');
      setKey('');
      setPrefix('');
      setInsecure(false);
      setSaved(false);
      onDeleted();
      setMsg({ text: 'Your data has been deleted.', cls: 'ok' });
    } catch (e) {
      setMsg({ text: e.message, cls: 'err' });
    }
  }

  const showBack = saved || (!first && configured);
  return (
    <section className="card" id="view-settings">
      <h2>Settings</h2>
      <p className="hint small" id="settings-intro">Enter your own Immich server. The API key is stored encrypted on the server and never sent back to the browser.</p>
      <form id="settings-form" autoComplete="off" onSubmit={submit}>
        <label className="field">Immich server URL
          <input type="url" id="set-url" placeholder="https://immich.example.com" required inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="field">API key
          <input type="password" id="set-key" placeholder={hasKey ? KEY_SAVED : KEY_NEW} required={!hasKey} autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <p className="hint small">Required permissions: asset.upload, asset.read, user.read, album.read, album.create, albumAsset.create, stack.create, asset.update (or “All”).</p>
        <label className="field">Album prefix (optional)
          <input type="text" id="set-album" placeholder="empty = camera model, e.g. a6000" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
        </label>
        <p className="hint small">Automatic album names: <b>prefix-YYYY.MM.DD</b>, e.g. “a6000-2025.07.14”.</p>
        <label className="check" id="set-insecure-wrap" hidden={!me?.allowInsecureTls}>
          <input type="checkbox" id="set-insecure" checked={insecure} onChange={(e) => setInsecure(e.target.checked)} /> Accept self-signed HTTPS certificate
        </label>
        <div id="settings-msg" className={`msg ${msg?.cls || ''}`} hidden={!msg}>{msg?.text}</div>
        <button type="submit" id="btn-save" className="primary" disabled={saving}>Test connection &amp; save</button>
      </form>
      <button type="button" id="btn-settings-back" className="secondary" hidden={!showBack} onClick={onBack}>
        {saved ? 'Continue to upload' : 'Back'}
      </button>
      <button type="button" id="btn-delete" className="link danger" hidden={!st.immichUrl && !hasKey} onClick={remove}>Delete my saved data</button>
    </section>
  );
}
