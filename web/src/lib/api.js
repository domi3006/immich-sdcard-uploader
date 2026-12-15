// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
/** Calls to our own backend. Errors carry hints for the user interface (login / needsSettings). */

export class ApiError extends Error {
  constructor(message, { status, login = false, needsSettings = false } = {}) {
    super(message);
    this.status = status;
    this.login = login;
    this.needsSettings = needsSettings;
  }
}

let onAuthProblem = () => {};
/** The app registers here to show the matching view on 401/409. */
export function setAuthHandler(fn) { onAuthProblem = fn; }

export async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts });
  let json = null;
  try { json = await r.json(); } catch { /* not JSON */ }
  if (r.status === 401 && json?.login) {
    const e = new ApiError('Session expired – please sign in again', { status: 401, login: true });
    onAuthProblem(e);
    throw e;
  }
  if (r.status === 409 && json?.needsSettings) {
    const e = new ApiError(json.error, { status: 409, needsSettings: true });
    onAuthProblem(e);
    throw e;
  }
  if (!r.ok) throw new ApiError(json?.error || json?.message || `HTTP ${r.status}`, { status: r.status });
  return json;
}

export const postJson = (path, body, method = 'POST') => api(path, {
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
