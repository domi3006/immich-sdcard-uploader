// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
export default function Login({ provider }) {
  return (
    <section className="card" id="view-login">
      <h2>Sign in</h2>
      <p className="hint">Please sign in to upload pictures to your Immich.</p>
      <a id="btn-login" className="button primary" href="auth/login">🔐 Sign in with <span id="provider">{provider || 'SSO'}</span></a>
    </section>
  );
}
