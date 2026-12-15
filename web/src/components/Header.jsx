// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { memo } from 'react';

// Static SVG outside the component (rendering-hoist-jsx)
const logoutIcon = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" />
  </svg>
);

function Header({ me, view, conn, onSettings }) {
  const user = me?.mode === 'oidc' ? me.user : null;
  const name = user ? `Signed in as ${user.name || user.email}${user.email && user.name ? ` (${user.email})` : ''}` : '';
  return (
    <header>
      <div className="topbar">
        <h1>SD card → Immich</h1>
        <div id="userbar" className="userbar" hidden={!user}>
          <button id="btn-settings" type="button" className="icon" title="Settings" aria-label="Settings" onClick={() => onSettings(false)}>⚙️</button>
          <a id="btn-logout" className="icon" href="auth/logout" title="Sign out" aria-label="Sign out">{logoutIcon}</a>
        </div>
      </div>
      <div id="username" className="username" hidden={!user}>{name}</div>
      <div id="conn" className={`conn ${conn.cls}`} hidden={view === 'login'}>{conn.text}</div>
    </header>
  );
}

export default memo(Header);
