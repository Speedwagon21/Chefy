// End-to-end API test in demo payments mode, against a throwaway database.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chefy-test-'));
process.env.DATA_DIR = dir;
delete process.env.STRIPE_SECRET_KEY;
process.env.ADMIN_SETUP_TOKEN = 'setup-token-for-tests-123';
const app = require('../server');
const { run: dbRun } = require('../src/db');

let server, base;
before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// Tiny client that keeps its own session cookie.
function client() {
  let cookie = '';
  return async function call(method, p, body, headers = {}) {
    const res = await fetch(base + p, {
      method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('full order lifecycle with held payment, review, refund and payout', async () => {
  const cook = client(), eater = client(), admin = client(), stranger = client();
  let r0;

  // accounts
  assert.equal((await cook('POST', '/api/auth/signup', { name: 'Maria G', email: 'maria@test.dev', password: 'short' })).status, 400);
  assert.equal((await cook('POST', '/api/auth/signup', { name: 'Maria G', email: 'maria@test.dev', password: 'tamales-2026' })).status, 201);
  assert.equal((await stranger('POST', '/api/auth/signup', { name: 'Dup', email: 'MARIA@test.dev', password: 'whatever-123' })).status, 409);
  assert.equal((await eater('POST', '/api/auth/signup', { name: 'Alex R', email: 'alex@test.dev', password: 'birria-2026' })).status, 201);
  r0 = await admin('POST', '/api/auth/signup', { name: 'Boss', email: 'boss@test.dev', password: 'admin-pass-1' });
  assert.equal(r0.status, 201);
  assert.equal(r0.body.user.isAdmin, false, 'signing up never grants admin');
  assert.equal((await admin('GET', '/api/admin/queue')).status, 403);
  dbRun('UPDATE users SET is_admin = 1 WHERE email = ?', 'boss@test.dev'); // what `npm run make-admin` does
  assert.equal((await stranger('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@test.dev', password: 'sam-pass-123' })).status, 201);
  assert.equal((await eater('POST', '/api/auth/login', { email: 'alex@test.dev', password: 'wrong-pass' })).status, 401);
  assert.equal((await eater('POST', '/api/auth/login', { email: 'alex@test.dev', password: 'birria-2026' })).status, 200);
  assert.equal((await admin('GET', '/api/me')).body.user.isAdmin, true);

  // CSRF guard: form-encoded posts are refused
  assert.equal((await eater('POST', '/api/orders', 'a=1', { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 415);

  // kitchen setup
  const avatar = await cook('POST', '/api/uploads', { kind: 'image', dataUrl: PNG });
  assert.equal(avatar.status, 201);
  let r = await cook('POST', '/api/chef', { kitchenName: "Abuela's <Kitchen>", pickupAddress: '24th & Folsom', pickupNotes: 'Ring #2', avatarUrl: avatar.body.url });
  assert.equal(r.status, 200);
  assert.equal(r.body.chef.kitchenName, "Abuela's <Kitchen>"); // stored as typed; the app escapes on display
  assert.equal((await cook('POST', '/api/chef', { kitchenName: 'x', avatarUrl: 'javascript:alert(1)' })).status, 400);
  const permitFile = await cook('POST', '/api/uploads', { kind: 'permit', dataUrl: PNG });
  assert.equal((await cook('POST', '/api/chef/permit', { state: 'CA', number: 'CFO-123', expiry: '2020-01-01', file: permitFile.body.file })).status, 400);
  r = await cook('POST', '/api/chef/permit', { state: 'CA', number: 'CFO-123', expiry: '2030-01-01', file: permitFile.body.file });
  assert.equal(r.body.chef.permit.status, 'pending');
  assert.equal((await stranger('GET', `/api/files/${permitFile.body.file}`)).status, 403);
  assert.equal((await cook('POST', '/api/chef/bank', { bank: 'Checking', routing: '123456789', account: '000123456789' })).body.chef.payouts.bankLabel, 'Checking •••• 6789');
  const dish = await cook('POST', '/api/chef/dishes', { title: 'Pork tamales (3)', categories: ['Comfort Food', 'High Protein'], price: 14.5, description: 'Hand-wrapped', prepTime: '20 min' });
  assert.equal(dish.status, 201);
  assert.equal(dish.body.dish.price, 1450);
  assert.deepEqual(dish.body.dish.categories, ['Comfort Food', 'High Protein']);
  assert.equal((await cook('POST', '/api/chef/dishes', { title: 'x', categories: ['Tamales'], price: 5, description: 'x' })).status, 400, 'old categories are rejected');
  assert.equal((await cook('POST', '/api/chef/dishes', { title: 'x', categories: [], price: 5, description: 'x' })).status, 400, 'at least one');
  assert.equal((await cook('POST', '/api/chef/dishes', { title: 'x', categories: ['Healthy', 'Breakfast', 'Desserts', 'Other'], price: 5, description: 'x' })).status, 400, 'at most three');
  assert.deepEqual((await cook('PATCH', `/api/chef/dishes/${dish.body.dish.id}`, { available: true })).body.dish.categories, ['Comfort Food', 'High Protein'], 'editing keeps categories');

  // not visible until the permit is approved
  assert.equal((await eater('GET', '/api/dishes')).body.dishes.length, 0);
  assert.equal((await cook('GET', '/api/admin/queue')).status, 403);
  const q = await admin('GET', '/api/admin/queue');
  assert.equal(q.body.permits.length, 1);
  assert.equal((await admin('POST', `/api/admin/permits/${q.body.permits[0].chefId}`, { decision: 'verified' })).status, 200);
  assert.equal((await eater('GET', '/api/dishes')).body.dishes.length, 1);

  // order: the server prices it, ignoring anything the client sends
  r = await eater('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 2, price: 1 }], fulfillment: 'pickup', tipPercent: 15, total: 1 });
  assert.equal(r.status, 201);
  let o = r.body.order;
  assert.equal(o.subtotal, 2900); assert.equal(o.fee, 149); assert.equal(o.tip, 435); assert.equal(o.total, 3484);
  assert.equal(o.chef.pickupAddress, null, 'address hidden until paid');

  // an unpaid order that is cancelled must not reveal the cook's address
  const probe = await eater('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 1 }], fulfillment: 'pickup', tipPercent: 0 });
  assert.equal((await eater('POST', `/api/orders/${probe.body.order.code}/cancel`, {})).body.order.status, 'canceled');
  assert.equal((await eater('GET', `/api/orders/${probe.body.order.code}`)).body.order.chef.pickupAddress, null, 'cancelled unpaid order hides address');
  assert.equal((await eater('GET', '/api/orders')).body.orders.find(x => x.code === probe.body.order.code).chef.pickupAddress, null);
  assert.equal((await cook('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 1 }], fulfillment: 'pickup', tipPercent: 0 })).status, 400, 'no self-orders');
  assert.equal((await eater('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 1 }], fulfillment: 'delivery', tipPercent: 0, deliveryAddress: '1 Main St' })).status, 400, 'pickup-only cook');

  r = await eater('POST', `/api/orders/${o.code}/confirm`, { demoCard: { brand: 'Visa', last4: '4242' } });
  o = r.body.order;
  assert.equal(o.status, 'received'); assert.equal(o.payment.status, 'authorized'); assert.equal(o.chef.pickupAddress, '24th & Folsom');
  assert.equal((await stranger('GET', `/api/orders/${o.code}`)).status, 404, 'other users cannot see the order');
  assert.equal((await stranger('POST', `/api/chef/orders/${o.code}/accept`, {})).status, 403);

  // cook flow: accept -> ready (captures) -> complete
  assert.equal((await cook('POST', `/api/chef/orders/${o.code}/ready`, {})).status, 409, 'must accept first');
  assert.equal((await cook('POST', `/api/chef/orders/${o.code}/accept`, {})).body.order.status, 'preparing');
  assert.equal((await eater('POST', `/api/orders/${o.code}/cancel`, {})).status, 409, 'no cancel after accept');
  let sum = (await cook('GET', '/api/chef/summary')).body;
  assert.equal(sum.balance.held, 2900 - 290 + 435);
  r = await cook('POST', `/api/chef/orders/${o.code}/ready`, {});
  assert.equal(r.body.order.payment.status, 'captured');
  assert.equal((await cook('POST', `/api/chef/orders/${o.code}/complete`, {})).body.order.status, 'completed');
  sum = (await cook('GET', '/api/chef/summary')).body;
  assert.equal(sum.balance.available, 3045);
  assert.equal(sum.stats.todayEarned, 3045);

  // review once
  assert.equal((await eater('POST', `/api/orders/${o.code}/review`, { rating: 5, text: 'So good' })).status, 200);
  assert.equal((await eater('POST', `/api/orders/${o.code}/review`, { rating: 1 })).status, 409);
  const page = (await stranger('GET', `/api/chefs/${sum.chef.id}`)).body;
  assert.equal(page.chef.rating.count, 1);
  assert.equal(page.reviews[0].name, 'Alex');

  // payout
  r = await cook('POST', '/api/chef/payouts', { instant: true });
  assert.equal(r.body.amount, 3045); assert.equal(r.body.fee, 46);
  assert.equal((await cook('GET', '/api/chef/summary')).body.balance.available, 0);

  // problem report -> admin refund
  assert.equal((await eater('POST', `/api/orders/${o.code}/issue`, { reason: 'One tamal was missing' })).status, 200);
  assert.equal((await admin('GET', '/api/admin/queue')).body.issues.length, 1);
  assert.equal((await admin('POST', `/api/admin/issues/${o.code}`, { decision: 'refund' })).status, 200);
  o = (await eater('GET', `/api/orders/${o.code}`)).body.order;
  assert.equal(o.payment.status, 'refunded'); assert.equal(o.issue.status, 'refunded');
  assert.equal((await cook('GET', '/api/chef/summary')).body.balance.available, -3045, 'refund after payout leaves the cook owing');

  // second order: cook declines -> hold released
  r = await eater('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 1 }], fulfillment: 'pickup', tipPercent: 0 });
  await eater('POST', `/api/orders/${r.body.order.code}/confirm`, { demoCard: { brand: 'Visa', last4: '4242' } });
  const declinedCode = r.body.order.code;
  r = await cook('POST', `/api/chef/orders/${declinedCode}/decline`, {});
  assert.equal(r.body.order.status, 'declined'); assert.equal(r.body.order.payment.status, 'canceled');
  assert.equal((await eater('GET', `/api/orders/${declinedCode}`)).body.order.chef.pickupAddress, null, 'declined order hides address');

  // sold out dishes can't be ordered
  await cook('PATCH', `/api/chef/dishes/${dish.body.dish.id}`, { available: false });
  assert.equal((await eater('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 1 }], fulfillment: 'pickup', tipPercent: 0 })).status, 409);

  // saved dishes and popularity
  assert.equal((await stranger('POST', `/api/saved/${dish.body.dish.id}`, { saved: true })).status, 200);
  assert.equal((await stranger('GET', '/api/saved')).body.dishes.length, 1);
  assert.equal((await stranger('GET', '/api/saved')).body.dishes[0].available, false, 'sold out dish shows as unavailable');
  assert.equal((await cook('GET', '/api/saved')).body.dishes.length, 0, 'saved lists are per user');
  await stranger('POST', `/api/saved/${dish.body.dish.id}`, { saved: false });
  assert.equal((await stranger('GET', '/api/saved')).body.dishes.length, 0);
  assert.equal((await stranger('POST', '/api/saved/99999', { saved: true })).status, 404);
  assert.equal((await fetch(base + '/api/saved')).status, 401);
  await cook('PATCH', `/api/chef/dishes/${dish.body.dish.id}`, { available: true });
  assert.equal((await stranger('GET', '/api/dishes')).body.dishes[0].popularity, 0, 'refunded and declined orders do not count');
  const pop = await eater('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 3 }], fulfillment: 'pickup', tipPercent: 0 });
  await eater('POST', `/api/orders/${pop.body.order.code}/confirm`, { demoCard: { brand: 'Visa', last4: '4242' } });
  assert.equal((await stranger('GET', '/api/dishes')).body.dishes[0].popularity, 3, 'popularity counts paid quantities');

  // cooks can remove a dish (DELETE with a JSON body)
  const extra = await cook('POST', '/api/chef/dishes', { title: 'Extra', category: 'Other', price: 5, description: 'x' });
  assert.equal((await cook('DELETE', `/api/chef/dishes/${extra.body.dish.id}`, {})).status, 200);
  assert.equal((await cook('GET', '/api/chef/dishes')).body.dishes.some(x => x.id === extra.body.dish.id), false);

  // dishes saved with the old single categories are moved onto the new ones
  const { run: rawRun, one: rawOne, migrateCategories } = require('../src/db');
  const legacy = rawRun(`INSERT INTO dishes (chef_id, title, category, price_cents, description, created_at) VALUES (?, 'Old taco', 'Tacos', 900, 'x', 0)`, sum.chef.id);
  migrateCategories();
  assert.deepEqual([rawOne('SELECT category, categories FROM dishes WHERE id = ?', legacy.lastInsertRowid)].map(r => [r.category, r.categories])[0], ['Street Food', 'Street Food']);

  // the home page is rendered from the live menu and escapes what cooks type
  await cook('PATCH', `/api/chef/dishes/${dish.body.dish.id}`, { available: true, title: 'Tamales <script>x</script>' });
  const home = await fetch(base + '/');
  const html = await home.text();
  assert.equal(home.status, 200);
  assert.match(html, /Dinner from<br> the kitchen<br> down the street\./);
  assert.match(html, /Tamales &lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>x<\/script>/);
  assert.match(html, /href="\/app#\/chef\//);
  const appPage = await fetch(base + '/app');
  assert.match(await appPage.text(), /id="view"/);
  const stray = await fetch(base + '/no-such-page', { redirect: 'manual' });
  assert.equal(stray.status, 302);
  assert.equal(stray.headers.get('location'), '/');

  // sign out ends the session
  await eater('POST', '/api/auth/logout', {});
  assert.equal((await eater('GET', '/api/orders')).status, 401);
});

test('cooks outside the US sell, get charged and get paid in their own currency', async () => {
  const cook = client(), eater = client(), admin = client();
  assert.equal((await cook('POST', '/api/auth/signup', { name: 'Lena K', email: 'lena@test.dev', password: 'spaetzle-2026' })).status, 201);
  assert.equal((await eater('POST', '/api/auth/signup', { name: 'Tom B', email: 'tom@test.dev', password: 'hungry-2026' })).status, 201);
  assert.equal((await admin('POST', '/api/auth/signup', { name: 'Ops', email: 'ops@test.dev', password: 'admin-pass-2' })).status, 201);
  dbRun('UPDATE users SET is_admin = 1 WHERE email = ?', 'ops@test.dev');

  const cfg = (await eater('GET', '/api/config')).body;
  assert.ok(cfg.countries.some(c => c.code === 'DE' && c.currency === 'eur'));
  assert.equal(cfg.currencies.eur.pickup, 139);

  assert.equal((await cook('POST', '/api/chef', { kitchenName: 'Lena', pickupAddress: 'Kastanienallee 1', country: 'ZA' })).status, 400, 'unsupported country');
  let r = await cook('POST', '/api/chef', { kitchenName: 'Lenas Küche', pickupAddress: 'Kastanienallee 1', country: 'de' });
  assert.equal(r.status, 200);
  assert.equal(r.body.chef.country, 'DE');
  assert.equal(r.body.chef.currency, 'eur');

  // non-US bank details: IBAN instead of a routing number
  assert.equal((await cook('POST', '/api/chef/bank', { bank: 'Sparkasse', account: 'x' })).status, 400);
  assert.equal((await cook('POST', '/api/chef/bank', { bank: 'Sparkasse', account: 'DE89 3704 0044 0532 0130 00' })).body.chef.payouts.bankLabel, 'Sparkasse •••• 3000');

  // price limits come from the currency
  const big = await cook('POST', '/api/chef/dishes', { title: 'Feast', categories: ['Other'], price: 451, description: 'x' });
  assert.equal(big.status, 400);
  assert.match(big.body.error, /€/);
  const dish = await cook('POST', '/api/chef/dishes', { title: 'Käsespätzle', categories: ['Comfort Food'], price: 12, description: 'With onions' });
  assert.equal(dish.status, 201);
  assert.equal(dish.body.dish.currency, 'eur');

  const permitFile = await cook('POST', '/api/uploads', { kind: 'permit', dataUrl: PNG });
  await cook('POST', '/api/chef/permit', { state: 'Other', number: 'BE-4471', expiry: '2030-01-01', file: permitFile.body.file });
  const chefId = r.body.chef.id;
  assert.equal((await admin('POST', `/api/admin/permits/${chefId}`, { decision: 'verified' })).status, 200);
  assert.equal((await eater('GET', '/api/dishes')).body.dishes.find(d => d.id === dish.body.dish.id).chef.currency, 'eur');

  // order is priced in EUR with the EUR fee
  r = await eater('POST', '/api/orders', { items: [{ dishId: dish.body.dish.id, qty: 2 }], fulfillment: 'pickup', tipPercent: 10 });
  assert.equal(r.status, 201);
  const o = r.body.order;
  assert.equal(o.currency, 'eur');
  assert.equal(o.subtotal, 2400); assert.equal(o.fee, 139); assert.equal(o.tip, 240); assert.equal(o.total, 2779);
  await eater('POST', `/api/orders/${o.code}/confirm`, { demoCard: { brand: 'Visa', last4: '4242' } });
  await cook('POST', `/api/chef/orders/${o.code}/accept`, {});
  assert.equal((await cook('POST', `/api/chef/orders/${o.code}/ready`, {})).body.order.payment.status, 'captured');

  // country can't change once there are orders
  const lock = await cook('POST', '/api/chef', { country: 'FR' });
  assert.equal(lock.status, 409);
  assert.equal((await cook('POST', '/api/chef', { country: 'DE', bio: 'Same country is fine' })).status, 200);

  // payout is in EUR, ledger text uses €
  const sum = (await cook('GET', '/api/chef/summary')).body;
  assert.equal(sum.balance.available, 2400 - 240 + 240);
  assert.ok(sum.ledger[0].detail.includes('€'));
  const po = await cook('POST', '/api/chef/payouts', { instant: false });
  assert.equal(po.body.currency, 'eur');

  // admin revenue is reported per currency, never mixed
  const q = (await admin('GET', '/api/admin/queue')).body;
  const eur = q.totals.revenueByCurrency.find(x => x.currency === 'eur');
  assert.equal(eur.amount, 240 + 139);
});

test('uploaded photos are served from the database, permits stay private', async () => {
  const cook = client(), stranger = client();
  await cook('POST', '/api/auth/signup', { name: 'Pat', email: 'pat@test.dev', password: 'photos-2026' });
  await stranger('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@test.dev', password: 'photos-2026' });
  const photo = await cook('POST', '/api/uploads', { kind: 'image', dataUrl: PNG });
  assert.equal(photo.status, 201);
  const res = await fetch(base + photo.body.url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), Buffer.from(PNG.split(',')[1], 'base64'));
  assert.equal((await fetch(base + '/uploads/nope.png')).status, 404);

  const permit = await cook('POST', '/api/uploads', { kind: 'permit', dataUrl: PNG });
  assert.equal((await fetch(base + '/uploads/' + permit.body.file)).status, 404);           // never public
  const own = await fetch(base + '/api/files/' + permit.body.file, { headers: {} });
  assert.equal(own.status, 401);                                                             // needs a session
});

test('the one-time setup token makes the signed-in user an admin', async () => {
  const me = client();
  await me('POST', '/api/auth/signup', { name: 'Owner', email: 'owner@test.dev', password: 'owner-2026!' });
  assert.equal((await me('GET', '/api/setup/claim-admin?token=wrong')).status, 403);
  assert.equal((await client()('GET', '/api/setup/claim-admin?token=setup-token-for-tests-123')).status, 401);
  const ok = await me('GET', '/api/setup/claim-admin?token=setup-token-for-tests-123');
  assert.equal(ok.status, 200);
  assert.equal((await me('GET', '/api/me')).body.user.isAdmin, true);
});
