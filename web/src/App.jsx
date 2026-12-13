import { useCallback, useEffect, useState } from 'react';
import { api, setAuthHandler } from './lib/api.js';
import { loadImmichConfig } from './lib/controller.js';
import { busy, logLine, session, useSessionVersion, useStore } from './lib/store.js';
import Header from './components/Header.jsx';
import Login from './components/Login.jsx';
import Settings from './components/Settings.jsx';
import Picker from './components/Picker.jsx';
import Review from './components/Review.jsx';
import LogCard from './components/LogCard.jsx';

// Früh starten, nicht erst nach dem ersten Rendern (async-*: Wasserfall vermeiden)
const mePromise = api('app/me');

const CONN_NONE = { cls: 'pending', text: 'Noch kein Immich-Server hinterlegt' };

export default function App() {
  const [me, setMe] = useState(null);
  const [view, setView] = useState('loading'); // loading | login | settings | main
  const [settingsFirst, setSettingsFirst] = useState(false);
  const [conn, setConn] = useState({ cls: 'pending', text: 'Lade …' });
  // Albummodus bleibt bei „Neue Auswahl“ erhalten. Standard: ein Album pro Aufnahmetag
  const [albumMode, setAlbumMode] = useState('perday');

  const loadConfig = useCallback(async () => {
    setConn({ cls: 'pending', text: 'Verbinde mit Immich …' });
    try {
      const cfg = await loadImmichConfig();
      setConn({ cls: 'ok', text: `✓ Immich ${cfg.immichVersion}${cfg.user ? ` · ${cfg.user}` : ''}` });
      if (cfg.userWarning) logLine(cfg.userWarning, 'warn');
    } catch (e) {
      setConn({ cls: 'err', text: `✗ ${e.message}` });
    }
  }, []);

  const openSettings = useCallback((first) => {
    if (busy.get()) return;
    setSettingsFirst(!!first);
    setView('settings');
  }, []);

  useEffect(() => {
    setAuthHandler((e) => {
      if (e.login) setView('login');
      else if (e.needsSettings) openSettings(false);
    });
    let alive = true;
    mePromise.then((m) => {
      if (!alive) return;
      setMe(m);
      if (m.mode === 'oidc' && !m.user) { setView('login'); return; }
      if (m.mode === 'oidc' && !m.configured) { setConn(CONN_NONE); openSettings(true); return; }
      setView('main');
      loadConfig();
    }, (e) => {
      if (alive) setConn({ cls: 'err', text: `✗ Server nicht erreichbar: ${e.message}` });
    });
    return () => { alive = false; };
  }, [loadConfig, openSettings]);

  const onSaved = useCallback((settings) => {
    setMe((m) => ({ ...m, settings, configured: true }));
    loadConfig();
  }, [loadConfig]);

  const onDeleted = useCallback(() => {
    setMe((m) => ({ ...m, settings: { immichUrl: '', hasApiKey: false, albumPrefix: '', insecureTls: false }, configured: false }));
    setConn(CONN_NONE);
    setSettingsFirst(true);
  }, []);

  const showMain = useCallback(() => setView('main'), []);

  return (
    <>
      <Header me={me} view={view} conn={conn} onSettings={openSettings} />
      <main>
        {view === 'login' ? <Login provider={me?.providerName} /> : null}
        {view === 'settings' ? (
          <Settings me={me} first={settingsFirst} onSaved={onSaved} onDeleted={onDeleted} onBack={showMain} />
        ) : null}
        {view === 'main' ? <MainView albumMode={albumMode} setAlbumMode={setAlbumMode} /> : null}
      </main>
    </>
  );
}

function MainView({ albumMode, setAlbumMode }) {
  useSessionVersion();
  return (
    <>
      {session.picked
        ? <Review key={session.gen} albumMode={albumMode} setAlbumMode={setAlbumMode} />
        : <Picker />}
      <LogCard />
    </>
  );
}
