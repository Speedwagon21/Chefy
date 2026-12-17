// "Continue with Google / Apple": the redirect dance, account linking and Apple's signed client secret.
// The providers' token endpoints are faked; everything else runs for real against a throwaway database.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chefy-oauth-'));
process.env.DATA_DIR = dir;
process.env.PUBLIC_URL = 'http://localhost:3000';
delete process.env.STRIPE_SECRET_KEY;
for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'APPLE_CLIENT_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY']) delete process.env[k];
const app = require('../server');
const { safeNext } = require('../src/oauth');

// Fake token endpoints. `nextClaims` is what the provider "says" about the person signing in.
let nextClaims = null;
let lastTokenRequest = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u === 'https://oauth2.googleapis.com/token' || u === 'https://appleid.apple.com/auth/token') {
    lastTokenRequest = { url: u, body: new URLSearchParams(String(opts.body)) };
    const part = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    return new Response(JSON.stringify({ id_token: `${part({ alg: 'RS256' })}.${part(nextClaims)}.sig` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(url, opts);
};

let server, base;
before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => { server.close(); globalThis.fetch = realFetch; fs.rmSync(dir, { recursive: true, force: true }); });

// A browser-ish client: keeps cookies by name and doesn't follow redirects.
function browser() {
  const jar = {};
  async function req(method, p, { body, form } = {}) {
    const headers = {};
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    const res = await realFetch(base + p, {
      method, headers, redirect: 'manual',
      body: form ? new URLSearchParams(form).toString() : body !== undefined ? JSON.stringify(body) : undefined
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const v = pair.slice(i + 1);
      if (v && !/Expires=Thu, 01 Jan 1970/.test(c)) jar[pair.slice(0, i)] = v; else delete jar[pair.slice(0, i)];
    }
    return { status: res.status, location: res.headers.get('location'), body: await res.json().catch(() => null) };
  }
  return { req, jar };
}

// Starts a sign-in and returns the state and nonce the app sent to the provider.
async function start(b, provider, next = '/orders') {
  const r = await b.req('GET', `/auth/${provider}/start?next=${encodeURIComponent(next)}`);
  assert.equal(r.status, 302);
  const q = new URL(r.location).searchParams;
  return { location: r.location, state: q.get('state'), nonce: q.get('nonce') };
}

const now = () => Math.floor(Date.now() / 1000);

test('buttons stay hidden until a provider has keys', async () => {
  const b = browser();
  assert.deepEqual((await b.req('GET', '/api/config')).body.signIn, { google: false, apple: false });
  const r = await b.req('GET', '/auth/google/start');
  assert.equal(r.status, 303);
  assert.match(r.location, /auth_error=unavailable/);
});

test('Google: sign up, come back to the same screen, sign in again, link an existing account', async () => {
  process.env.GOOGLE_CLIENT_ID = 'google-client.apps.example';
  process.env.GOOGLE_CLIENT_SECRET = 'google-secret';
  const b = browser();
  assert.equal((await b.req('GET', '/api/config')).body.signIn.google, true);

  const s = await start(b, 'google', '/orders');
  assert.match(s.location, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  assert.match(s.location, /redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fauth%2Fgoogle%2Fcallback/);
  assert.match(s.location, /scope=openid\+email\+profile/);
  assert.ok(b.jar.chefy_oauth);

  // Wrong state (e.g. a forged link) is refused before talking to Google
  const forged = await b.req('GET', '/auth/google/callback?code=abc&state=not-the-state');
  assert.match(forged.location, /auth_error=expired/);

  const s2 = await start(b, 'google', '/orders');
  nextClaims = { iss: 'https://accounts.google.com', aud: 'google-client.apps.example', exp: now() + 300, sub: 'g-111', email: 'Lena@Example.com', email_verified: true, name: 'Lena Park', nonce: s2.nonce };
  const ok = await b.req('GET', `/auth/google/callback?code=the-code&state=${s2.state}`);
  assert.equal(ok.status, 303);
  assert.equal(ok.location, '/app#/orders');
  assert.equal(lastTokenRequest.body.get('code'), 'the-code');
  assert.equal(lastTokenRequest.body.get('client_secret'), 'google-secret');
  assert.equal(b.jar.chefy_oauth, undefined, 'state cookie is cleared after use');
  const me = (await b.req('GET', '/api/me')).body.user;
  assert.equal(me.email, 'lena@example.com');
  assert.equal(me.name, 'Lena Park');

  // The state can't be replayed
  const replay = await b.req('GET', `/auth/google/callback?code=the-code&state=${s2.state}`);
  assert.match(replay.location, /auth_error=expired/);

  // Password sign-in on a Google-only account explains what to do
  const pw = await browser().req('POST', '/api/auth/login', { body: { email: 'lena@example.com', password: 'whatever-123' } });
  assert.equal(pw.status, 401);
  assert.match(pw.body.error, /Google or Apple/);

  // Signing in again on another device lands on the same account
  const b2 = browser();
  const s3 = await start(b2, 'google', '/');
  nextClaims = { ...nextClaims, email: 'changed@example.com', nonce: s3.nonce };
  await b2.req('GET', `/auth/google/callback?code=c&state=${s3.state}`);
  assert.equal((await b2.req('GET', '/api/me')).body.user.id, me.id);

  // An existing email-and-password account is linked, not duplicated, and its password keeps working
  const pwUser = browser();
  const made = await pwUser.req('POST', '/api/auth/signup', { body: { name: 'Sam Ortiz', email: 'sam@example.com', password: 'sam-password-1' } });
  const b3 = browser();
  const s4 = await start(b3, 'google');
  nextClaims = { iss: 'accounts.google.com', aud: 'google-client.apps.example', exp: now() + 300, sub: 'g-222', email: 'sam@example.com', email_verified: true, name: 'Samuel', nonce: s4.nonce };
  await b3.req('GET', `/auth/google/callback?code=c&state=${s4.state}`);
  const linked = (await b3.req('GET', '/api/me')).body.user;
  assert.equal(linked.id, made.body.user.id);
  assert.equal(linked.name, 'Sam Ortiz');
  assert.equal((await browser().req('POST', '/api/auth/login', { body: { email: 'sam@example.com', password: 'sam-password-1' } })).status, 200);
});

test('Google: unverified email, wrong audience, wrong nonce, expired token and cancel are refused', async () => {
  const cases = [
    [{ email_verified: false }, 'no_email'],
    [{ aud: 'someone-elses-app' }, 'failed'],
    [{ nonce: 'wrong-nonce' }, 'failed'],
    [{ exp: now() - 10 }, 'failed'],
    [{ iss: 'https://evil.example' }, 'failed']
  ];
  for (const [override, code] of cases) {
    const b = browser();
    const s = await start(b, 'google');
    nextClaims = { iss: 'https://accounts.google.com', aud: 'google-client.apps.example', exp: now() + 300, sub: 'g-' + code + Math.random(), email: `x${Math.random()}@example.com`, email_verified: true, nonce: s.nonce, ...override };
    const r = await b.req('GET', `/auth/google/callback?code=c&state=${s.state}`);
    assert.match(r.location, new RegExp(`auth_error=${code}`), JSON.stringify(override));
    assert.equal((await b.req('GET', '/api/me')).body.user, null);
  }
  const b = browser();
  const s = await start(b, 'google');
  const r = await b.req('GET', `/auth/google/callback?error=access_denied&state=${s.state}`);
  assert.match(r.location, /auth_error=cancelled/);
});

test('Apple: signed client secret, form post callback and first-time name', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  process.env.APPLE_CLIENT_ID = 'com.chefy.web';
  process.env.APPLE_TEAM_ID = 'TEAM123456';
  process.env.APPLE_KEY_ID = 'KEY1234567';
  // Pasted into a dashboard, newlines sometimes arrive as literal "\n"
  process.env.APPLE_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n');

  const b = browser();
  assert.equal((await b.req('GET', '/api/config')).body.signIn.apple, true);
  const s = await start(b, 'apple', '/kitchen');
  assert.match(s.location, /^https:\/\/appleid\.apple\.com\/auth\/authorize\?/);
  assert.match(s.location, /response_mode=form_post/);

  nextClaims = { iss: 'https://appleid.apple.com', aud: 'com.chefy.web', exp: now() + 300, sub: 'a-001.abc', email: 'xyz@privaterelay.appleid.com', email_verified: 'true', nonce: s.nonce };
  const r = await b.req('POST', '/auth/apple/callback', {
    form: { code: 'apple-code', state: s.state, user: JSON.stringify({ name: { firstName: 'Rosa', lastName: 'Diaz' }, email: 'xyz@privaterelay.appleid.com' }) }
  });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/app#/kitchen');
  const me = (await b.req('GET', '/api/me')).body.user;
  assert.equal(me.name, 'Rosa Diaz');

  // The client secret is an ES256 JWT Apple can verify with the matching public key
  const secret = lastTokenRequest.body.get('client_secret');
  const [h, p, sig] = secret.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.iss, 'TEAM123456');
  assert.equal(claims.sub, 'com.chefy.web');
  assert.equal(claims.aud, 'https://appleid.apple.com');
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('only app routes are allowed as the place to come back to', () => {
  assert.equal(safeNext('/orders/CH-ABC123'), '/orders/CH-ABC123');
  assert.equal(safeNext('/?cat=Healthy'), '/?cat=Healthy');
  for (const bad of ['//evil.example', 'https://evil.example', '/x" onload="', 'javascript:alert(1)', undefined, '/a\\b']) {
    assert.equal(safeNext(bad), '/', String(bad));
  }
});

test('privacy policy and terms pages exist for the sign-in providers to link to', async () => {
  for (const [p, heading] of [['/privacy', 'Privacy policy'], ['/terms', 'Terms of service']]) {
    const res = await realFetch(base + p);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, new RegExp(`<h1>${heading}</h1>`));
    assert.match(html, /contact the Chefy team/i);
  }
  process.env.SUPPORT_EMAIL = 'help@chefy.example';
  assert.match(await (await realFetch(base + '/privacy')).text(), /mailto:help@chefy\.example/);
  delete process.env.SUPPORT_EMAIL;
});
