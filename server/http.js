'use strict';
/** Kleine HTTP-Client-Helfer auf Basis von node:http/https (keine Abhängigkeiten). */
const http = require('node:http');
const https = require('node:https');

const agents = new Map();
function agentFor(url, insecureTls) {
  const key = url.protocol + (insecureTls ? 'i' : 's');
  if (!agents.has(key)) {
    const lib = url.protocol === 'https:' ? https : http;
    agents.set(key, new lib.Agent({ keepAlive: true, maxSockets: 16, ...(insecureTls ? { rejectUnauthorized: false } : {}) }));
  }
  return agents.get(key);
}

/** Startet eine Anfrage und liefert das ClientRequest-Objekt (für Streaming). */
function rawRequest(urlStr, { method = 'GET', headers = {}, insecureTls = false, timeout = 0 } = {}, onResponse) {
  const url = new URL(urlStr);
  const lib = url.protocol === 'https:' ? https : http;
  const req = lib.request(url, { method, headers, agent: agentFor(url, insecureTls), timeout: timeout || undefined }, onResponse);
  if (timeout) req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
  return req;
}

function collect(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', (c) => {
      size += c.length;
      if (size > 20 * 1024 * 1024) { res.destroy(new Error('Antwort zu groß')); return; }
      chunks.push(c);
    });
    res.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* kein JSON */ }
      resolve({ status: res.statusCode, json, text, headers: res.headers });
    });
    res.on('error', reject);
  });
}

function httpJson(method, url, body, headers = {}, opts = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = rawRequest(url, {
      method,
      insecureTls: opts.insecureTls,
      timeout: opts.timeout || 20000,
      headers: {
        accept: 'application/json',
        ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}),
        ...headers,
      },
    }, (res) => collect(res).then(resolve, reject));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function httpForm(url, params, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(new URLSearchParams(params).toString());
    const req = rawRequest(url, {
      method: 'POST',
      timeout: 20000,
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'content-length': data.length, ...headers },
    }, (res) => collect(res).then(resolve, reject));
    req.on('error', reject);
    req.end(data);
  });
}

module.exports = { rawRequest, collect, httpJson, httpForm };
