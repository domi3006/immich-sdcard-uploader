'use strict';
/*
 * Richtet in einem frischen authentik per API ein: OAuth2-Provider + Anwendung "sd-uploader",
 * Gruppen (uploader, family, guests) und Testbenutzer alice/bob/carol.
 * Entspricht dem, was man in der authentik-Oberfläche von Hand klickt (siehe README).
 */
const AK = process.env.AK_URL || 'http://localhost:9000';
const TOKEN = process.env.AK_TOKEN || 'ak-bootstrap-token-0123456789';
const PASSWORD = process.env.PASSWORD || 'Test-Passw0rt!';
const REDIRECT = process.env.REDIRECT || 'http://localhost:3002/auth/callback';

async function api(method, p, body) {
  const r = await fetch(AK + '/api/v3' + p, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${t.slice(0, 400)}`);
  return t ? JSON.parse(t) : null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // Warten, bis Bootstrap-Token und Standard-Flows (Blueprints) vom Worker angelegt sind
  let flows;
  for (let i = 0; i < 60; i++) {
    try {
      flows = (await api('GET', '/flows/instances/?page_size=100')).results;
      const need = ['default-provider-authorization-implicit-consent', 'default-provider-invalidation-flow', 'default-authentication-flow'];
      if (need.every((s) => flows.some((f) => f.slug === s))) break;
    } catch { /* noch nicht bereit */ }
    await sleep(5000);
  }
  const flow = (slug) => flows.find((f) => f.slug === slug).pk;

  let mappings = [];
  for (let i = 0; i < 30 && mappings.length < 3; i++) {
    const all = (await api('GET', '/propertymappings/provider/scope/?page_size=100')).results;
    mappings = all.filter((m) => /scope-(openid|email|profile)$/.test(m.managed || '')).map((m) => m.pk);
    if (mappings.length < 3) await sleep(3000);
  }

  const provider = await api('POST', '/providers/oauth2/', {
    name: 'SD Uploader',
    authorization_flow: flow('default-provider-authorization-implicit-consent'),
    invalidation_flow: flow('default-provider-invalidation-flow'),
    client_type: 'confidential',
    client_id: 'sdu-client',
    client_secret: 'sdu-secret-0123456789',
    redirect_uris: [{ matching_mode: 'strict', url: REDIRECT }],
    property_mappings: mappings,
    sub_mode: 'hashed_user_id',
  });
  await api('POST', '/core/applications/', { name: 'SD Uploader', slug: 'sd-uploader', provider: provider.pk });

  const groups = {};
  for (const g of ['uploader', 'family', 'guests']) groups[g] = (await api('POST', '/core/groups/', { name: g })).pk;
  const users = [
    ['alice', 'Alice Example', 'alice@example.com', ['uploader']],
    ['bob', 'Bob Example', 'bob@example.com', ['family']],
    ['carol', 'Carol NoAccess', 'carol@example.com', ['guests']],
  ];
  for (const [username, name, email, gs] of users) {
    const u = await api('POST', '/core/users/', { username, name, email, is_active: true, path: 'users', groups: gs.map((g) => groups[g]) });
    await api('POST', `/core/users/${u.pk}/set_password/`, { password: PASSWORD });
  }
  console.log(`authentik eingerichtet: Provider ${provider.pk}, ${mappings.length} Scope-Mappings, 3 Benutzer`);
})().catch((e) => { console.error(e.message); process.exit(1); });
