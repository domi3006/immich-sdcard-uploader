'use strict';
/**
 * Sitzungen (HMAC-signierte Cookies) und OpenID-Connect-Login (z. B. authentik).
 * Authorization Code Flow mit PKCE, vertraulicher Client (client_secret).
 *
 * Das ID-Token wird direkt per TLS vom Token-Endpunkt geholt; laut OIDC Core 3.1.3.7
 * darf dann die TLS-Prüfung die Signaturprüfung ersetzen. iss/aud/exp/nonce werden geprüft.
 */
const crypto = require('node:crypto');
const { httpJson, httpForm } = require('./http');

const b64u = (b) => Buffer.from(b).toString('base64url');

class Sessions {
  constructor(secret, { secure, days }) {
    this.macKey = crypto.createHash('sha256').update('sdu-mac:' + secret).digest();
    this.secure = secure;
    this.maxAge = Math.round(days * 86400);
  }

  sign(obj) {
    const payload = b64u(JSON.stringify(obj));
    const mac = crypto.createHmac('sha256', this.macKey).update(payload).digest('base64url');
    return payload + '.' + mac;
  }

  verify(token) {
    if (!token || typeof token !== 'string') return null;
    const [payload, mac] = token.split('.');
    if (!payload || !mac) return null;
    const expect = crypto.createHmac('sha256', this.macKey).update(payload).digest();
    const got = Buffer.from(mac, 'base64url');
    if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
    try {
      const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!obj.exp || obj.exp < Date.now() / 1000) return null;
      return obj;
    } catch { return null; }
  }

  cookie(name, value, maxAge) {
    return [
      `${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`,
      ...(this.secure ? ['Secure'] : []),
    ].join('; ');
  }

  clear(name) { return this.cookie(name, '', 0); }

  create(user) {
    const exp = Math.floor(Date.now() / 1000) + this.maxAge;
    return this.cookie('sdu_session', this.sign({ ...user, exp }), this.maxAge);
  }

  read(req) {
    return this.verify(parseCookies(req).sdu_session);
  }
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

class OidcClient {
  constructor(opts) {
    this.issuer = opts.issuer.replace(/\/+$/, '');
    this.clientId = opts.clientId;
    this.clientSecret = opts.clientSecret;
    this.redirectUri = opts.redirectUri;
    this.postLogoutUri = opts.postLogoutUri;
    this.scopes = opts.scopes || 'openid profile email';
    this.allowedGroups = opts.allowedGroups || [];
    this.meta = null;
    this.metaAt = 0;
  }

  async discover() {
    if (this.meta && Date.now() - this.metaAt < 3600e3) return this.meta;
    const r = await httpJson('GET', this.issuer + '/.well-known/openid-configuration');
    if (r.status !== 200 || !r.json || !r.json.authorization_endpoint) {
      throw new Error(`OIDC-Discovery fehlgeschlagen (HTTP ${r.status})`);
    }
    this.meta = r.json;
    this.metaAt = Date.now();
    return this.meta;
  }

  /** Startet den Login: liefert Redirect-URL und den Inhalt des kurzlebigen State-Cookies. */
  async begin(returnTo) {
    const m = await this.discover();
    const state = b64u(crypto.randomBytes(24));
    const nonce = b64u(crypto.randomBytes(24));
    const verifier = b64u(crypto.randomBytes(48));
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const u = new URL(m.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      scope: this.scopes,
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();
    return { url: u.toString(), flow: { state, nonce, verifier, returnTo, exp: Math.floor(Date.now() / 1000) + 600 } };
  }

  /** Verarbeitet den Callback und liefert {sub, name, email, groups}. */
  async finish(params, flow) {
    if (params.get('error')) throw new Error(`Anmeldung abgelehnt: ${params.get('error_description') || params.get('error')}`);
    if (!flow || !params.get('state') || params.get('state') !== flow.state) throw new Error('Ungültiger Anmeldestatus (state) – bitte erneut anmelden');
    const code = params.get('code');
    if (!code) throw new Error('Kein Autorisierungscode erhalten');

    const m = await this.discover();
    const tok = await httpForm(m.token_endpoint, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code_verifier: flow.verifier,
    });
    if (tok.status !== 200 || !tok.json || !tok.json.id_token) {
      throw new Error(`Token-Abruf fehlgeschlagen (HTTP ${tok.status}${tok.json && tok.json.error ? ': ' + tok.json.error : ''})`);
    }
    const claims = decodeJwt(tok.json.id_token);
    const now = Date.now() / 1000;
    const iss = String(claims.iss || '').replace(/\/+$/, '');
    const expectIss = String(m.issuer || this.issuer).replace(/\/+$/, '');
    if (iss !== expectIss) throw new Error('ID-Token: falscher Aussteller (iss)');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(this.clientId)) throw new Error('ID-Token: falsche Zielgruppe (aud)');
    if (!claims.exp || claims.exp < now - 60) throw new Error('ID-Token abgelaufen');
    if (claims.nonce !== flow.nonce) throw new Error('ID-Token: nonce passt nicht');
    if (!claims.sub) throw new Error('ID-Token ohne sub');

    let info = claims;
    if (m.userinfo_endpoint && tok.json.access_token) {
      const ui = await httpJson('GET', m.userinfo_endpoint, undefined, { authorization: `Bearer ${tok.json.access_token}` });
      if (ui.status === 200 && ui.json && ui.json.sub === claims.sub) info = { ...claims, ...ui.json };
    }
    const groups = Array.isArray(info.groups) ? info.groups.map(String) : [];
    if (this.allowedGroups.length && !groups.some((g) => this.allowedGroups.includes(g))) {
      throw new Error('Kein Zugriff: Benutzer ist in keiner der erlaubten Gruppen');
    }
    return {
      sub: String(claims.sub),
      name: info.name || info.preferred_username || info.nickname || info.email || 'Benutzer',
      email: info.email || '',
      idToken: tok.json.id_token,
    };
  }

  async logoutUrl(idTokenHint) {
    try {
      const m = await this.discover();
      if (!m.end_session_endpoint) return null;
      const u = new URL(m.end_session_endpoint);
      const p = { client_id: this.clientId, post_logout_redirect_uri: this.postLogoutUri };
      if (idTokenHint) p.id_token_hint = idTokenHint;
      u.search = new URLSearchParams(p).toString();
      return u.toString();
    } catch { return null; }
  }
}

function decodeJwt(jwt) {
  const parts = String(jwt).split('.');
  if (parts.length !== 3) throw new Error('ID-Token hat kein JWT-Format');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

module.exports = { Sessions, OidcClient, parseCookies };
