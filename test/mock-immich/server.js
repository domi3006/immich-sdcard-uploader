// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
'use strict';
/**
 * Mock Immich for tests. Imitates the endpoints in use according to the official
 * OpenAPI specification (incl. validation of required fields per version).
 *   MOCK_MAJOR=2 -> deviceAssetId/deviceId are required (Immich <= v2.x)
 *   MOCK_MAJOR=3 -> these fields no longer exist; unknown fields -> 400 (stricter than needed)
 */
const http = require('node:http');
const crypto = require('node:crypto');

const API_KEY = process.env.MOCK_API_KEY || 'test-key';
const MAJOR = parseInt(process.env.MOCK_MAJOR || '3', 10);
const PORT = parseInt(process.env.PORT || '2283', 10);

const assets = new Map(); // id -> {checksum, filename, fields, size}
const byChecksum = new Map(); // hex -> id
const albums = new Map(); // id -> {id, albumName, assetIds:Set}
const stacks = new Map(); // id -> {id, primaryAssetId, assetIds[]}
const requests = [];
const config = { search: true }; // search=false: metadata search missing (e.g. API key without asset.read)

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function send(res, status, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length });
  res.end(b);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const c = [];
    req.on('data', (d) => c.push(d));
    req.on('end', () => resolve(Buffer.concat(c)));
    req.on('error', reject);
  });
}
function normChecksum(s) {
  if (/^[0-9a-f]{40}$/i.test(s)) return s.toLowerCase();
  return Buffer.from(s, 'base64').toString('hex');
}
function parseMultipart(buf, ct) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(ct);
  if (!m) throw new Error('no boundary');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const parts = {};
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    pos += boundary.length;
    if (buf.slice(pos, pos + 2).toString() === '--') break;
    pos += 2; // CRLF
    const headEnd = buf.indexOf('\r\n\r\n', pos);
    const head = buf.slice(pos, headEnd).toString();
    const next = buf.indexOf(boundary, headEnd);
    const data = buf.slice(headEnd + 4, next - 2);
    const name = /name="([^"]*)"/.exec(head)[1];
    const fn = /filename="([^"]*)"/.exec(head);
    parts[name] = fn ? { filename: fn[1], data } : data.toString();
    pos = next;
  }
  return parts;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  requests.push({ method: req.method, path: p });

  // Test helper endpoints (no auth)
  if (p === '/__state') {
    return send(res, 200, {
      assets: [...assets.entries()].map(([id, a]) => ({ id, ...a })),
      stacks: [...stacks.values()],
      albums: [...albums.values()].map((a) => ({ id: a.id, albumName: a.albumName, assetIds: [...a.assetIds] })),
      requests,
    });
  }
  if (p === '/__reset') { assets.clear(); byChecksum.clear(); albums.clear(); stacks.clear(); requests.length = 0; config.search = true; return send(res, 200, {}); }
  if (p === '/__config' && req.method === 'POST') { Object.assign(config, JSON.parse((await readBody(req)).toString())); return send(res, 200, config); }
  if (p === '/__seed' && req.method === 'POST') {
    const { checksum, filename } = JSON.parse((await readBody(req)).toString());
    const id = crypto.randomUUID();
    assets.set(id, { checksum, filename, size: 0, fields: {} });
    byChecksum.set(checksum, id);
    return send(res, 200, { id });
  }

  if (req.headers['x-api-key'] !== API_KEY) return send(res, 401, { message: 'Invalid API key', statusCode: 401 });

  if (p === '/api/server/version' && req.method === 'GET') return send(res, 200, { major: MAJOR, minor: 4, patch: 0 });
  if (p === '/api/users/me' && req.method === 'GET') return send(res, 200, { id: crypto.randomUUID(), name: 'Test User', email: 't@example.com' });

  if (p === '/api/assets/bulk-upload-check' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString());
    if (!Array.isArray(body.assets)) return send(res, 400, { message: 'assets must be an array' });
    const results = body.assets.map((a) => {
      const id = byChecksum.get(normChecksum(a.checksum));
      return id ? { id: a.id, action: 'reject', reason: 'duplicate', assetId: id, isTrashed: false } : { id: a.id, action: 'accept' };
    });
    return send(res, 200, { results });
  }

  if (p === '/api/search/metadata' && req.method === 'POST') {
    if (!config.search) return send(res, 403, { message: 'Missing required permission: asset.read', statusCode: 403 });
    const q = JSON.parse((await readBody(req)).toString());
    const size = Math.min(q.size || 250, 1000);
    if (!ISO.test(q.takenAfter || '') || !ISO.test(q.takenBefore || '')) return send(res, 400, { message: 'takenAfter/takenBefore must be ISO' });
    // The mock knows no EXIF data -> the time range is not filtered
    const all = [...assets.entries()];
    const page = Number(q.page || 1);
    const items = all.slice((page - 1) * size, page * size).map(([id, a]) => ({
      id, originalFileName: a.filename, isTrashed: false, exifInfo: q.withExif ? { fileSizeInByte: a.size } : undefined,
    }));
    return send(res, 200, { assets: { total: items.length, count: items.length, items, facets: [], nextPage: page * size < all.length ? String(page + 1) : null } });
  }

  if (p === '/api/assets' && req.method === 'POST') {
    const ct = req.headers['content-type'] || '';
    if (!ct.startsWith('multipart/form-data')) return send(res, 400, { message: 'multipart expected' });
    const buf = await readBody(req);
    if (req.headers['content-length'] && Number(req.headers['content-length']) !== buf.length) {
      return send(res, 400, { message: 'content-length mismatch' });
    }
    let parts;
    try { parts = parseMultipart(buf, ct); } catch (e) { return send(res, 400, { message: e.message }); }
    const allowed = ['assetData', 'duration', 'fileCreatedAt', 'fileModifiedAt', 'filename', 'isFavorite', 'livePhotoVideoId', 'metadata', 'sidecarData', 'visibility'];
    const required = ['assetData', 'fileCreatedAt', 'fileModifiedAt'];
    if (MAJOR < 3) { allowed.push('deviceAssetId', 'deviceId', 'isArchived', 'isVisible'); required.push('deviceAssetId', 'deviceId'); }
    const errors = [];
    for (const r of required) if (!(r in parts)) errors.push(`${r} is required`);
    for (const k of Object.keys(parts)) if (!allowed.includes(k)) errors.push(`property ${k} should not exist`);
    for (const k of ['fileCreatedAt', 'fileModifiedAt']) if (parts[k] && !ISO.test(parts[k])) errors.push(`${k} must be ISO date`);
    if (parts.assetData && typeof parts.assetData !== 'object') errors.push('assetData must be a file');
    if (errors.length) return send(res, 400, { message: errors, error: 'Bad Request', statusCode: 400 });

    const checksum = crypto.createHash('sha1').update(parts.assetData.data).digest('hex');
    const dupe = byChecksum.get(checksum);
    if (dupe) return send(res, 200, { id: dupe, status: 'duplicate' });
    const id = crypto.randomUUID();
    const fields = { ...parts }; delete fields.assetData;
    assets.set(id, { checksum, filename: parts.assetData.filename, size: parts.assetData.data.length, fields });
    byChecksum.set(checksum, id);
    return send(res, 201, { id, status: 'created' });
  }

  if (p === '/api/albums' && req.method === 'GET') {
    return send(res, 200, [...albums.values()].map((a) => ({ id: a.id, albumName: a.albumName, assetCount: a.assetIds.size })));
  }
  if (p === '/api/albums' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString());
    if (!body.albumName) return send(res, 400, { message: 'albumName required' });
    const a = { id: crypto.randomUUID(), albumName: body.albumName, assetIds: new Set() };
    albums.set(a.id, a);
    return send(res, 201, { id: a.id, albumName: a.albumName });
  }
  const am = /^\/api\/albums\/([^/]+)\/assets$/.exec(p);
  if (am && req.method === 'PUT') {
    const a = albums.get(am[1]);
    if (!a) return send(res, 400, { message: 'Not found or no album.read access' });
    const { ids } = JSON.parse((await readBody(req)).toString());
    return send(res, 200, ids.map((id) => {
      if (!assets.has(id)) return { id, success: false, error: 'not_found' };
      if (a.assetIds.has(id)) return { id, success: false, error: 'duplicate' };
      a.assetIds.add(id);
      return { id, success: true };
    }));
  }
  if (p === '/api/stacks' && req.method === 'POST') {
    const { assetIds, ...rest } = JSON.parse((await readBody(req)).toString());
    if (Object.keys(rest).length) return send(res, 400, { message: Object.keys(rest).map((k) => `property ${k} should not exist`) });
    if (!Array.isArray(assetIds) || assetIds.length < 2) return send(res, 400, { message: 'assetIds must contain at least 2 elements' });
    if (assetIds.some((id) => !assets.has(id))) return send(res, 400, { message: 'Not found or no asset.update access' });
    // existing stacks of these assets are merged (as in Immich)
    for (const [id, st] of stacks) if (st.assetIds.some((x) => assetIds.includes(x))) stacks.delete(id);
    const st = { id: crypto.randomUUID(), primaryAssetId: assetIds[0], assetIds };
    stacks.set(st.id, st);
    return send(res, 201, { id: st.id, primaryAssetId: st.primaryAssetId, assets: assetIds.map((id) => ({ id })) });
  }
  send(res, 404, { message: 'Not found' });
}

// Aborted uploads (e.g. proxy timeout) must not end the mock
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.log('request failed:', req.method, req.url, e.code || e.message);
    if (!res.headersSent && !res.destroyed) send(res, 400, { message: String(e.message || e) });
  });
});
server.on('clientError', (e, socket) => socket.destroy());

server.listen(PORT, () => console.log(`mock immich v${MAJOR} on ${PORT}`));
