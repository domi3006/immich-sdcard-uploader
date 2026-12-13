'use strict';
/**
 * Immich SD-Card Uploader – Web-/Proxy-Server ohne externe Abhängigkeiten.
 *
 * Betriebsarten:
 *  - OIDC (Mehrbenutzer, z. B. authentik): OIDC_ISSUER/OIDC_CLIENT_ID/OIDC_CLIENT_SECRET/PUBLIC_URL gesetzt.
 *    Jeder Benutzer hinterlegt in den Einstellungen seinen eigenen Immich-Server und API-Key.
 *  - Einzelbenutzer: IMMICH_URL + IMMICH_API_KEY aus der Umgebung (optional APP_PASSWORD).
 *
 * Der Immich-API-Key verlässt nie den Server; Uploads werden 1:1 an Immich durchgestreamt.
 */
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Store, loadSecret } = require('./store');
const { Sessions, OidcClient, parseCookies } = require('./auth');
const { rawRequest, collect, httpJson } = require('./http');

// ---------------------------------------------------------------- Konfiguration
const env = process.env;
const bool = (v) => /^(1|true|yes|on)$/i.test(v || '');
const normUrl = (u) => String(u || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');

const cfg = {
  port: parseInt(env.PORT || '3000', 10),
  publicDir: env.PUBLIC_DIR || path.join(__dirname, '..', 'public'),
  dataDir: env.DATA_DIR || path.join(__dirname, '..', 'data'),
  publicUrl: normUrl(env.PUBLIC_URL),
  deviceId: env.DEVICE_ID || 'sony-a6000-sd-uploader',
  tlsCert: env.TLS_CERT_FILE || '',
  tlsKey: env.TLS_KEY_FILE || '',
  sessionDays: parseFloat(env.SESSION_DAYS || '30'),
  // Einzelbenutzer
  immichUrl: normUrl(env.IMMICH_URL),
  apiKey: env.IMMICH_API_KEY || '',
  appPassword: env.APP_PASSWORD || '',
  albumPrefix: env.ALBUM_PREFIX || env.DEFAULT_ALBUM || '',
  insecureTls: bool(env.IMMICH_INSECURE_TLS),
  // Mehrbenutzer
  oidcIssuer: env.OIDC_ISSUER || '',
  oidcClientId: env.OIDC_CLIENT_ID || '',
  oidcClientSecret: env.OIDC_CLIENT_SECRET || '',
  oidcScopes: env.OIDC_SCOPES || 'openid profile email',
  oidcName: env.OIDC_PROVIDER_NAME || 'authentik',
  oidcGroups: (env.OIDC_ALLOWED_GROUPS || '').split(',').map((s) => s.trim()).filter(Boolean),
  allowedHosts: (env.ALLOWED_IMMICH_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  allowInsecureTlsSetting: bool(env.ALLOW_INSECURE_TLS_SETTING),
};

const MODE = cfg.oidcIssuer ? 'oidc' : 'single';
const log = (...a) => console.log(new Date().toISOString(), ...a);
function die(msg) { console.error('FEHLER: ' + msg); process.exit(1); }

let store = null;
let sessions = null;
let oidc = null;

if (MODE === 'oidc') {
  if (!cfg.oidcClientId || !cfg.oidcClientSecret) die('OIDC_CLIENT_ID und OIDC_CLIENT_SECRET müssen gesetzt sein.');
  if (!/^https?:\/\//.test(cfg.publicUrl)) die('PUBLIC_URL (z. B. https://sd.example.com) muss im OIDC-Modus gesetzt sein.');
  const secret = loadSecret(cfg.dataDir);
  store = new Store(cfg.dataDir, secret);
  sessions = new Sessions(secret, { secure: cfg.publicUrl.startsWith('https:'), days: cfg.sessionDays });
  oidc = new OidcClient({
    issuer: cfg.oidcIssuer,
    clientId: cfg.oidcClientId,
    clientSecret: cfg.oidcClientSecret,
    redirectUri: cfg.publicUrl + '/auth/callback',
    postLogoutUri: cfg.publicUrl + '/',
    scopes: cfg.oidcScopes,
    allowedGroups: cfg.oidcGroups,
  });
} else if (!cfg.immichUrl || !cfg.apiKey) {
  die('Entweder OIDC_ISSUER (Mehrbenutzer) oder IMMICH_URL + IMMICH_API_KEY (Einzelbenutzer) setzen.');
}

// ---------------------------------------------------------------- Immich-Zugriff
function immichJson(conn, method, apiPath, body) {
  return httpJson(method, conn.immichUrl + '/api' + apiPath, body, { 'x-api-key': conn.apiKey }, { insecureTls: conn.insecureTls });
}

const versionCache = new Map();
async function getServerVersion(conn) {
  const c = versionCache.get(conn.immichUrl);
  if (c && Date.now() - c.at < 5 * 60 * 1000) return c.v;
  let r = await immichJson(conn, 'GET', '/server/version');
  if (r.status === 404) r = await immichJson(conn, 'GET', '/server-info/version'); // sehr alte Versionen
  if (r.status === 401) throw new Error('API-Key wird von Immich abgelehnt');
  if (r.status !== 200 || !r.json || typeof r.json.major !== 'number') {
    throw new Error(`keine Immich-Antwort unter ${conn.immichUrl} (HTTP ${r.status})`);
  }
  const v = { major: r.json.major, minor: r.json.minor, patch: r.json.patch };
  versionCache.set(conn.immichUrl, { v, at: Date.now() });
  return v;
}

function validateImmichUrl(raw) {
  let u;
  try { u = new URL(normUrl(raw)); } catch { throw new Error('Ungültige URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('URL muss mit http:// oder https:// beginnen');
  if (u.username || u.password) throw new Error('URL darf keine Zugangsdaten enthalten');
  if (u.search || u.hash) throw new Error('URL darf keine Parameter enthalten');
  if (cfg.allowedHosts.length) {
    const h = u.hostname.toLowerCase();
    const hp = u.host.toLowerCase();
    if (!cfg.allowedHosts.includes(h) && !cfg.allowedHosts.includes(hp)) {
      throw new Error(`Server nicht erlaubt (erlaubt: ${cfg.allowedHosts.join(', ')})`);
    }
  }
  return normUrl(u.toString());
}

/** Prüft URL + Key gegen Immich. Liefert {version, user, warnings}. */
async function testConnection(conn) {
  const v = await getServerVersion(conn);
  const me = await immichJson(conn, 'GET', '/users/me');
  if (me.status === 401) throw new Error('API-Key wird von Immich abgelehnt');
  const warnings = [];
  if (me.status !== 200) warnings.push(`Benutzerinfo nicht lesbar (HTTP ${me.status}) – Recht „user.read“ fehlt?`);
  const chk = await immichJson(conn, 'POST', '/assets/bulk-upload-check', { assets: [] });
  if (chk.status === 401 || chk.status === 403) throw new Error('API-Key hat kein Upload-Recht („asset.upload“)');
  const al = await immichJson(conn, 'GET', '/albums');
  if (al.status !== 200) warnings.push('Alben nicht lesbar – Album-Funktion steht nicht zur Verfügung');
  return {
    version: `${v.major}.${v.minor}.${v.patch}`,
    user: me.status === 200 && me.json ? (me.json.name || me.json.email) : null,
    warnings,
  };
}

// ---------------------------------------------------------------- HTTP-Hilfen
function send(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function redirect(res, location, cookies = []) {
  res.writeHead(302, { location, 'cache-control': 'no-store', ...(cookies.length ? { 'set-cookie': cookies } : {}) });
  res.end();
}

function readJsonBody(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Anfrage zu groß')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('Ungültiges JSON')); }
    });
    req.on('error', reject);
  });
}

function htmlError(res, status, msg) {
  const esc = String(msg).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Anmeldung</title><body style="font-family:system-ui;background:#12151b;color:#e8eaef;padding:24px">
<h1 style="font-size:1.3rem">Anmeldung fehlgeschlagen</h1><p>${esc}</p><p><a style="color:#4f8cff" href="/auth/login">Erneut versuchen</a></p></body>`);
}

/** Schutz gegen Cross-Site-Requests für zustandsändernde Aufrufe. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // ältere Browser / gleiche Seite ohne Origin; SameSite=Lax schützt zusätzlich
  try {
    const o = new URL(origin);
    if (cfg.publicUrl && o.origin === new URL(cfg.publicUrl).origin) return true;
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return o.host === host;
  } catch { return false; }
}

function basicAuthOk(req) {
  if (!cfg.appPassword) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const decoded = Buffer.from(h.slice(6), 'base64').toString('utf8');
  const pw = decoded.slice(decoded.indexOf(':') + 1);
  const a = crypto.createHash('sha256').update(pw).digest();
  const b = crypto.createHash('sha256').update(cfg.appPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveStatic(req, res, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { res.writeHead(400); res.end(); return; }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(cfg.publicDir, rel));
  if (!file.startsWith(path.normalize(cfg.publicDir + path.sep))) { res.writeHead(403); res.end(); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end('Nicht gefunden'); return; }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'content-length': st.size,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      ...(path.extname(file) === '.html' ? { 'x-frame-options': 'DENY' } : {}),
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

// ---------------------------------------------------------------- Benutzer/Verbindung zur Anfrage
/** Liefert {user, conn} oder schreibt eine Fehlerantwort und liefert null. */
function requireUser(req, res, { needConn = true } = {}) {
  if (MODE === 'single') {
    const user = { sub: 'local', name: null, email: '' };
    const conn = { immichUrl: cfg.immichUrl, apiKey: cfg.apiKey, insecureTls: cfg.insecureTls, albumPrefix: cfg.albumPrefix };
    return { user, conn };
  }
  const user = sessions.read(req);
  if (!user) { send(res, 401, { error: 'Nicht angemeldet', login: 'auth/login' }); return null; }
  const conn = store.getConnection(user.sub);
  if (needConn && !conn) { send(res, 409, { error: 'Bitte zuerst in den Einstellungen Immich-Server und API-Key hinterlegen', needsSettings: true }); return null; }
  return { user, conn };
}

// ---------------------------------------------------------------- Auth-Routen
async function handleLogin(req, res) {
  try {
    const { url, flow } = await oidc.begin();
    redirect(res, url, [sessions.cookie('sdu_oidc', sessions.sign(flow), 600)]);
  } catch (e) {
    log('login error', e.message);
    htmlError(res, 502, `Identitätsanbieter nicht erreichbar: ${e.message}`);
  }
}

async function handleCallback(req, res, url) {
  const flow = sessions.verify(parseCookies(req).sdu_oidc);
  try {
    const u = await oidc.finish(url.searchParams, flow);
    store.touch(u.sub, u);
    log('login', u.sub, u.email || u.name);
    redirect(res, cfg.publicUrl + '/', [sessions.create({ sub: u.sub, name: u.name, email: u.email }), sessions.clear('sdu_oidc')]);
  } catch (e) {
    log('callback error', e.message);
    res.setHeader('set-cookie', sessions.clear('sdu_oidc'));
    htmlError(res, 403, e.message);
  }
}

async function handleLogout(req, res) {
  const target = (await oidc.logoutUrl()) || cfg.publicUrl + '/';
  redirect(res, target, [sessions.clear('sdu_session')]);
}

// ---------------------------------------------------------------- App-API
async function handleMe(req, res) {
  if (MODE === 'single') {
    return send(res, 200, { mode: 'single', user: null, settingsEditable: false, configured: true });
  }
  const user = sessions.read(req);
  if (!user) return send(res, 200, { mode: 'oidc', user: null, providerName: cfg.oidcName, login: 'auth/login' });
  send(res, 200, {
    mode: 'oidc',
    providerName: cfg.oidcName,
    user: { name: user.name, email: user.email },
    settingsEditable: true,
    configured: !!store.getConnection(user.sub),
    settings: store.getPublic(user.sub) || { immichUrl: '', hasApiKey: false, albumPrefix: '', insecureTls: false },
    defaultImmichUrl: cfg.immichUrl || '',
    allowInsecureTls: cfg.allowInsecureTlsSetting,
    allowedHosts: cfg.allowedHosts,
  });
}

async function handleSaveSettings(req, res) {
  const ctx = requireUser(req, res, { needConn: false });
  if (!ctx) return;
  let body;
  try { body = await readJsonBody(req, 64 * 1024); } catch (e) { return send(res, 400, { error: e.message }); }
  try {
    const immichUrl = validateImmichUrl(body.immichUrl);
    const apiKey = String(body.apiKey || '').trim() || store.getRawApiKey(ctx.user.sub);
    if (!apiKey) throw new Error('API-Key fehlt');
    if (apiKey.length > 256 || /\s/.test(apiKey)) throw new Error('API-Key hat ein ungültiges Format');
    const insecureTls = cfg.allowInsecureTlsSetting && !!body.insecureTls;
    const albumPrefix = String(body.albumPrefix || '').trim().slice(0, 100);
    let result;
    try {
      result = await testConnection({ immichUrl, apiKey, insecureTls });
    } catch (e) {
      return send(res, 422, { error: `Verbindungstest fehlgeschlagen: ${e.message}` });
    }
    store.save(ctx.user.sub, ctx.user, { immichUrl, apiKey: String(body.apiKey || '').trim() ? apiKey : '', albumPrefix, insecureTls });
    log('settings saved', ctx.user.sub, immichUrl);
    send(res, 200, { ok: true, ...result, settings: store.getPublic(ctx.user.sub) });
  } catch (e) {
    send(res, 400, { error: e.message });
  }
}

function handleDeleteSettings(req, res) {
  const ctx = requireUser(req, res, { needConn: false });
  if (!ctx) return;
  store.delete(ctx.user.sub);
  log('settings deleted', ctx.user.sub);
  send(res, 200, { ok: true });
}

async function handleConfig(req, res) {
  const ctx = requireUser(req, res);
  if (!ctx) return;
  const { conn } = ctx;
  try {
    const version = await getServerVersion(conn);
    const me = await immichJson(conn, 'GET', '/users/me');
    send(res, 200, {
      ok: true,
      immichVersion: `${version.major}.${version.minor}.${version.patch}`,
      // Bis Immich v2.x sind deviceAssetId/deviceId Pflichtfelder, ab v3 entfernt.
      legacyFields: version.major < 3,
      deviceId: cfg.deviceId,
      user: me.status === 200 && me.json ? (me.json.name || me.json.email) : null,
      userWarning: me.status === 200 ? null
        : me.status === 401 ? 'Immich lehnt den API-Key ab – bitte in den Einstellungen prüfen'
          : `Benutzerinfo nicht lesbar (HTTP ${me.status}) – API-Key-Rechte prüfen`,
      albumPrefix: conn.albumPrefix,
    });
  } catch (e) {
    log('config error', e.message);
    send(res, 502, { ok: false, error: `Immich nicht erreichbar: ${e.message}` });
  }
}

async function handleCheck(req, res) {
  const ctx = requireUser(req, res);
  if (!ctx) return;
  try {
    const body = await readJsonBody(req);
    if (!Array.isArray(body.assets)) return send(res, 400, { error: 'assets fehlt' });
    const assets = body.assets
      .filter((a) => a && typeof a.id === 'string' && typeof a.checksum === 'string')
      .map((a) => ({ id: a.id, checksum: a.checksum }));
    const r = await immichJson(ctx.conn, 'POST', '/assets/bulk-upload-check', { assets });
    if (r.status !== 200) return send(res, r.status, { error: (r.json && r.json.message) || r.text || 'Fehler' });
    send(res, 200, r.json);
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}

/** Upload wird als Stream 1:1 an Immich durchgereicht (kein Zwischenspeichern). */
function handleUpload(req, res) {
  const ctx = requireUser(req, res);
  if (!ctx) { req.resume(); return; }
  const ct = req.headers['content-type'] || '';
  if (!ct.startsWith('multipart/form-data')) return send(res, 400, { error: 'multipart/form-data erwartet' });

  const headers = { 'x-api-key': ctx.conn.apiKey, 'content-type': ct, accept: 'application/json' };
  if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
  else headers['transfer-encoding'] = 'chunked';

  const up = rawRequest(ctx.conn.immichUrl + '/api/assets', { method: 'POST', headers, insecureTls: ctx.conn.insecureTls }, (ur) => {
    collect(ur).then((r) => {
      if (r.status >= 400) log('upload rejected', ctx.user.sub, r.status, r.text.slice(0, 300));
      send(res, r.status, r.json || { error: r.text.slice(0, 500) || `HTTP ${r.status}` });
    }, (e) => { if (!res.headersSent) send(res, 502, { error: e.message }); });
  });
  up.on('error', (e) => {
    log('upload upstream error', e.message);
    if (!res.headersSent) send(res, 502, { error: `Immich: ${e.message}` });
  });
  req.on('aborted', () => up.destroy(new Error('Client hat abgebrochen')));
  req.pipe(up);
}

async function handleAlbum(req, res) {
  const ctx = requireUser(req, res);
  if (!ctx) return;
  try {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const ids = Array.isArray(body.assetIds) ? body.assetIds.filter((x) => typeof x === 'string') : [];
    if (!name) return send(res, 400, { error: 'Albumname fehlt' });
    if (!ids.length) return send(res, 200, { added: 0 });

    const list = await immichJson(ctx.conn, 'GET', '/albums');
    if (list.status !== 200) return send(res, 502, { error: `Alben nicht lesbar (HTTP ${list.status})` });
    let album = (list.json || []).find((a) => a.albumName === name);
    if (!album) {
      const cr = await immichJson(ctx.conn, 'POST', '/albums', { albumName: name });
      if (cr.status !== 201 && cr.status !== 200) return send(res, 502, { error: `Album nicht anlegbar (HTTP ${cr.status})` });
      album = cr.json;
      log('album created', ctx.user.sub, name, album.id);
    }
    let added = 0;
    for (let i = 0; i < ids.length; i += 500) {
      const r = await immichJson(ctx.conn, 'PUT', `/albums/${encodeURIComponent(album.id)}/assets`, { ids: ids.slice(i, i + 500) });
      if (r.status !== 200) return send(res, 502, { error: `Hinzufügen fehlgeschlagen (HTTP ${r.status})` });
      added += (r.json || []).filter((x) => x.success).length;
    }
    send(res, 200, { albumId: album.id, added });
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}

// ---------------------------------------------------------------- Router
async function router(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  if (p === '/healthz') return send(res, 200, { ok: true, mode: MODE });

  if (MODE === 'single' && !basicAuthOk(req)) {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="Immich SD Uploader", charset="UTF-8"' });
    res.end('Anmeldung erforderlich');
    return;
  }

  if (MODE === 'oidc' && p.startsWith('/auth/')) {
    if (p === '/auth/login' && m === 'GET') return handleLogin(req, res);
    if (p === '/auth/callback' && m === 'GET') return handleCallback(req, res, url);
    if (p === '/auth/logout' && (m === 'GET' || m === 'POST')) return handleLogout(req, res);
    return send(res, 404, { error: 'Unbekannter Endpunkt' });
  }

  if (p.startsWith('/app/')) {
    if (m !== 'GET' && m !== 'HEAD' && !sameOrigin(req)) { req.resume(); return send(res, 403, { error: 'Fremde Herkunft (Origin) abgelehnt' }); }
    if (p === '/app/me' && m === 'GET') return handleMe(req, res);
    if (p === '/app/settings' && m === 'PUT' && MODE === 'oidc') return handleSaveSettings(req, res);
    if (p === '/app/settings' && m === 'DELETE' && MODE === 'oidc') return handleDeleteSettings(req, res);
    if (p === '/app/config' && m === 'GET') return handleConfig(req, res);
    if (p === '/app/check' && m === 'POST') return handleCheck(req, res);
    if (p === '/app/upload' && m === 'POST') return handleUpload(req, res);
    if (p === '/app/album' && m === 'POST') return handleAlbum(req, res);
    req.resume();
    return send(res, 404, { error: 'Unbekannter Endpunkt' });
  }
  if (m === 'GET' || m === 'HEAD') return serveStatic(req, res, p);
  res.writeHead(405); res.end();
}

function onRequest(req, res) {
  router(req, res).catch((e) => {
    log('unhandled', e);
    if (!res.headersSent) send(res, 500, { error: 'Interner Fehler' });
  });
}

const server = cfg.tlsCert && cfg.tlsKey
  ? https.createServer({ cert: fs.readFileSync(cfg.tlsCert), key: fs.readFileSync(cfg.tlsKey) }, onRequest)
  : http.createServer(onRequest);

// Große Videodateien brauchen Zeit – keine Request-Timeouts für Uploads.
server.requestTimeout = 0;
server.headersTimeout = 60000;

server.listen(cfg.port, () => {
  const where = `${cfg.tlsCert ? 'https' : 'http'}://0.0.0.0:${cfg.port}`;
  if (MODE === 'oidc') log(`Immich SD Uploader (Mehrbenutzer, OIDC: ${cfg.oidcIssuer}) läuft auf ${where}, öffentlich ${cfg.publicUrl}`);
  else log(`Immich SD Uploader (Einzelbenutzer) läuft auf ${where} -> ${cfg.immichUrl}`);
  if (MODE === 'oidc') oidc.discover().then(() => log('OIDC-Discovery ok'), (e) => log('WARNUNG: ' + e.message));
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
