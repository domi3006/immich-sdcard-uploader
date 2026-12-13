'use strict';
/**
 * Persistente Ablage der Benutzereinstellungen (JSON-Datei im Daten-Volume).
 * Immich-API-Keys werden mit AES-256-GCM verschlüsselt gespeichert.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class Store {
  constructor(dataDir, secret) {
    this.file = path.join(dataDir, 'users.json');
    this.encKey = crypto.createHash('sha256').update('sdu-enc:' + secret).digest();
    fs.mkdirSync(dataDir, { recursive: true });
    try {
      this.users = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`${this.file} ist nicht lesbar: ${e.message}`);
      this.users = {};
    }
  }

  _save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.users, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  encrypt(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.encKey, iv);
    const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
  }

  decrypt(blob) {
    const [v, iv, tag, data] = String(blob).split(':');
    if (v !== 'v1') throw new Error('Unbekanntes Format');
    const d = crypto.createDecipheriv('aes-256-gcm', this.encKey, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  }

  /** Öffentliche Sicht (ohne Key). */
  getPublic(sub) {
    const u = this.users[sub];
    if (!u) return null;
    return {
      immichUrl: u.immichUrl || '',
      hasApiKey: !!u.apiKeyEnc,
      albumPrefix: u.albumPrefix ?? u.defaultAlbum ?? '',
      insecureTls: !!u.insecureTls,
      updatedAt: u.updatedAt || null,
    };
  }

  /** Verbindungsdaten inkl. entschlüsseltem Key oder null, wenn unvollständig. */
  getConnection(sub) {
    const u = this.users[sub];
    if (!u || !u.immichUrl || !u.apiKeyEnc) return null;
    try {
      return { immichUrl: u.immichUrl, apiKey: this.decrypt(u.apiKeyEnc), insecureTls: !!u.insecureTls, albumPrefix: u.albumPrefix ?? u.defaultAlbum ?? '' };
    } catch {
      return null; // z. B. SECRET_KEY geändert
    }
  }

  getRawApiKey(sub) {
    const u = this.users[sub];
    try { return u && u.apiKeyEnc ? this.decrypt(u.apiKeyEnc) : ''; } catch { return ''; }
  }

  save(sub, profile, settings) {
    const prev = this.users[sub] || {};
    const { defaultAlbum, ...rest } = prev; // altes Feld (vor Album-Präfix)
    this.users[sub] = {
      ...rest,
      sub,
      name: profile.name || prev.name || '',
      email: profile.email || prev.email || '',
      immichUrl: settings.immichUrl,
      apiKeyEnc: settings.apiKey ? this.encrypt(settings.apiKey) : prev.apiKeyEnc,
      albumPrefix: settings.albumPrefix || '',
      insecureTls: !!settings.insecureTls,
      updatedAt: new Date().toISOString(),
    };
    this._save();
  }

  touch(sub, profile) {
    const u = this.users[sub];
    if (!u) return;
    u.name = profile.name || u.name;
    u.email = profile.email || u.email;
    u.lastLogin = new Date().toISOString();
    this._save();
  }

  delete(sub) {
    delete this.users[sub];
    this._save();
  }
}

/** Liefert SECRET_KEY aus der Umgebung oder erzeugt einmalig einen im Daten-Volume. */
function loadSecret(dataDir) {
  if (process.env.SECRET_KEY) {
    if (process.env.SECRET_KEY.length < 32) throw new Error('SECRET_KEY muss mindestens 32 Zeichen lang sein');
    return process.env.SECRET_KEY;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const f = path.join(dataDir, 'secret.key');
  try {
    return fs.readFileSync(f, 'utf8').trim();
  } catch {
    const s = crypto.randomBytes(48).toString('base64url');
    fs.writeFileSync(f, s, { mode: 0o600 });
    return s;
  }
}

module.exports = { Store, loadSecret };
