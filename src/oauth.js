// "Continue with Google" and "Continue with Apple" (OpenID Connect, authorization-code flow).
//
// Each provider is on only when its settings exist, so the buttons appear by themselves once the keys are added:
//   Google: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
//   Apple:  APPLE_CLIENT_ID (the Services ID), APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY (the .p8 file's text)
// Redirect URLs to register with each provider: <PUBLIC_URL>/auth/google/callback and <PUBLIC_URL>/auth/apple/callback.
//
// The ID token comes straight from the provider's token endpoint over TLS in exchange for a one-time code
// (OpenID Connect Core 3.1.3.7), so its claims are checked (issuer, audience, expiry, nonce) without fetching keys.
// Works on Node and Cloudflare: it only uses fetch and Web Crypto.
const crypto = require('node:crypto');
const express = require('express');
const { one, run } = require('./db');
const auth = require('./auth');

const STATE_COOKIE = 'chefy_oauth';
const STATE_MAX_AGE = 10 * 60000;
const SECURE = () => process.env.NODE_ENV === 'production' || /^https:/.test(process.env.PUBLIC_URL || '');
const publicUrl = () => (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
const subtle = () => globalThis.crypto?.subtle || crypto.webcrypto.subtle;
const b64url = buf => Buffer.from(buf).toString('base64url');

const PROVIDERS = {
  google: {
    enabled: () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    clientId: () => process.env.GOOGLE_CLIENT_ID,
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    params: { scope: 'openid email profile', prompt: 'select_account' },
    clientSecret: async () => process.env.GOOGLE_CLIENT_SECRET
  },
  apple: {
    enabled: () => !!(process.env.APPLE_CLIENT_ID && process.env.APPLE_TEAM_ID && process.env.APPLE_KEY_ID && process.env.APPLE_PRIVATE_KEY),
    clientId: () => process.env.APPLE_CLIENT_ID,
    authorizeUrl: 'https://appleid.apple.com/auth/authorize',
    tokenUrl: 'https://appleid.apple.com/auth/token',
    issuers: ['https://appleid.apple.com'],
    // Asking for name or email makes Apple post the result back as a form instead of a redirect
    params: { scope: 'name email', response_mode: 'form_post' },
    clientSecret: appleClientSecret
  }
};

const enabledProviders = () => Object.fromEntries(Object.entries(PROVIDERS).map(([k, p]) => [k, p.enabled()]));

// Apple's "client secret" is a short-lived ES256 JWT signed with the developer's private key.
async function appleClientSecret() {
  const pem = String(process.env.APPLE_PRIVATE_KEY).replace(/\\n/g, '\n');
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  const key = await subtle().importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const iat = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: process.env.APPLE_KEY_ID }));
  const payload = b64url(JSON.stringify({
    iss: process.env.APPLE_TEAM_ID, iat, exp: iat + 300, aud: 'https://appleid.apple.com', sub: process.env.APPLE_CLIENT_ID
  }));
  // Web Crypto returns the raw r||s signature, which is exactly the JWT ES256 format
  const sig = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(sig)}`;
}

// Where to land after signing in: an app route like "/orders/CH-ABC123", never another site.
const safeNext = n => (typeof n === 'string' && /^\/(?!\/)[\w\-./?=&%]*$/.test(n) && n.length <= 200 ? n : '/');

function setStateCookie(res, value) {
  // Apple posts the result from its own site, so this cookie must be sent on a cross-site POST (SameSite=None).
  // It holds only random values, lives ten minutes and is cleared as soon as it's used.
  const secure = SECURE();
  res.cookie(STATE_COOKIE, value, { httpOnly: true, secure, sameSite: secure ? 'none' : 'lax', maxAge: STATE_MAX_AGE, path: '/auth' });
}
const clearStateCookie = res => res.clearCookie(STATE_COOKIE, { path: '/auth' });

function fail(res, code) {
  clearStateCookie(res);
  res.redirect(303, `/app?auth_error=${encodeURIComponent(code)}#/`);
}

const decodeJwtPayload = jwt => JSON.parse(Buffer.from(String(jwt).split('.')[1] || '', 'base64url').toString('utf8'));
const sameText = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

async function exchangeCode(p, name, code) {
  const res = await fetch(p.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, client_id: p.clientId(), client_secret: await p.clientSecret(),
      redirect_uri: `${publicUrl()}/auth/${name}/callback`
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id_token) throw new Error(`${name} token exchange failed: ${res.status} ${data.error || ''}`);
  return decodeJwtPayload(data.id_token);
}

// Finds the Chefy account for a provider identity, linking or creating one as needed.
function accountFor(provider, claims, fallbackName) {
  const linked = one('SELECT u.* FROM oauth_identities o JOIN users u ON u.id = o.user_id WHERE o.provider = ? AND o.subject = ?', provider, claims.sub);
  if (linked) return linked;
  const email = String(claims.email || '').toLowerCase();
  // Only trust an email the provider says it has verified; Apple only returns verified addresses.
  const verified = claims.email_verified === true || claims.email_verified === 'true' || (provider === 'apple' && email);
  if (!email || !verified) return null;
  let user = one('SELECT * FROM users WHERE email = ?', email);
  if (!user) {
    const name = String(claims.name || fallbackName || email.split('@')[0]).trim().slice(0, 80) || 'Chefy member';
    // No password: this account signs in with the provider (password sign-in never matches an empty hash).
    const r = run('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)', email, name, '', Date.now());
    user = one('SELECT * FROM users WHERE id = ?', r.lastInsertRowid);
  }
  run('INSERT OR IGNORE INTO oauth_identities (provider, subject, user_id, created_at) VALUES (?, ?, ?, ?)', provider, claims.sub, user.id, Date.now());
  return user;
}

function appleName(raw) {
  try {
    const n = JSON.parse(raw || '{}').name || {};
    return [n.firstName, n.lastName].filter(Boolean).join(' ');
  } catch { return ''; }
}

async function finish(name, req, res, params) {
  const p = PROVIDERS[name];
  if (!p?.enabled()) return fail(res, 'unavailable');
  let saved;
  try { saved = JSON.parse(Buffer.from(req.cookies[STATE_COOKIE] || '', 'base64url').toString('utf8')); } catch { saved = null; }
  if (params.error) return fail(res, params.error === 'access_denied' || params.error === 'user_cancelled_authorize' ? 'cancelled' : 'failed');
  if (!saved || saved.p !== name || !params.state || !sameText(saved.s, params.state) || !params.code) return fail(res, 'expired');
  try {
    auth.rateLimit('oauth:' + req.ip, 30);
    const claims = await exchangeCode(p, name, String(params.code));
    const now = Date.now() / 1000;
    if (!p.issuers.includes(claims.iss) || claims.aud !== p.clientId() || !(claims.exp > now) || !claims.sub
        || (claims.nonce !== undefined && !sameText(claims.nonce, saved.n))) return fail(res, 'failed');
    const user = accountFor(name, claims, name === 'apple' ? appleName(params.user) : '');
    if (!user) return fail(res, 'no_email');
    clearStateCookie(res);
    auth.createSession(res, user.id);
    res.redirect(303, '/app#' + safeNext(saved.next));
  } catch (e) {
    if (e.status === 429) return fail(res, 'busy');
    console.error(e);
    fail(res, 'failed');
  }
}

const router = express.Router();

router.get('/:provider/start', (req, res) => {
  const name = req.params.provider;
  const p = PROVIDERS[name];
  if (!p?.enabled()) return fail(res, 'unavailable');
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  setStateCookie(res, b64url(JSON.stringify({ p: name, s: state, n: nonce, next: safeNext(req.query.next) })));
  const q = new URLSearchParams({
    client_id: p.clientId(), redirect_uri: `${publicUrl()}/auth/${name}/callback`, response_type: 'code', state, nonce, ...p.params
  });
  res.set('Cache-Control', 'no-store').redirect(302, `${p.authorizeUrl}?${q}`);
});

router.get('/google/callback', (req, res, next) => { finish('google', req, res, req.query).catch(next); });
router.post('/apple/callback', express.urlencoded({ extended: false, limit: '20kb' }), (req, res, next) => {
  finish('apple', req, res, req.body || {}).catch(next);
});

module.exports = { router, enabledProviders, safeNext };
