import { memo } from 'react';

// Statisches SVG außerhalb der Komponente (rendering-hoist-jsx)
const logoutIcon = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" />
  </svg>
);

function Header({ me, view, conn, onSettings }) {
  const user = me?.mode === 'oidc' ? me.user : null;
  const name = user ? `Angemeldet als ${user.name || user.email}${user.email && user.name ? ` (${user.email})` : ''}` : '';
  return (
    <header>
      <div className="topbar">
        <h1>SD-Karte → Immich</h1>
        <div id="userbar" className="userbar" hidden={!user}>
          <button id="btn-settings" type="button" className="icon" title="Einstellungen" aria-label="Einstellungen" onClick={() => onSettings(false)}>⚙️</button>
          <a id="btn-logout" className="icon" href="auth/logout" title="Abmelden" aria-label="Abmelden">{logoutIcon}</a>
        </div>
      </div>
      <div id="username" className="username" hidden={!user}>{name}</div>
      <div id="conn" className={`conn ${conn.cls}`} hidden={view === 'login'}>{conn.text}</div>
    </header>
  );
}

export default memo(Header);
