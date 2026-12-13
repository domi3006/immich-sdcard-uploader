export default function Login({ provider }) {
  return (
    <section className="card" id="view-login">
      <h2>Anmeldung</h2>
      <p className="hint">Bitte melde dich an, um Bilder in dein Immich hochzuladen.</p>
      <a id="btn-login" className="button primary" href="auth/login">🔐 Anmelden mit <span id="provider">{provider || 'SSO'}</span></a>
    </section>
  );
}
