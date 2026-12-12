// Database access. The SQL and helpers are the same everywhere; only the driver underneath changes:
//  - Node (npm start, tests, scripts): Node's built-in SQLite file in DATA_DIR (src/sqlite-node.js)
//  - Cloudflare: the Durable Object's own SQLite storage (worker/sqlite-do.js)
// A driver has exec(sql), prepare(sql) -> { get, all, run } and transaction(fn).

let db = null;

// The Node driver is loaded by name so the Cloudflare bundle never pulls in node:sqlite.
const NODE_DRIVER = './sqlite-node';
function getDb() {
  if (!db) useDatabase(require(NODE_DRIVER).openNodeDatabase());
  return db;
}

function useDatabase(driver) {
  db = driver;
  initSchema();
  return db;
}

function initSchema() {
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  neighborhood TEXT,
  phone TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Google / Apple sign-in: which provider account belongs to which Chefy account
CREATE TABLE IF NOT EXISTS oauth_identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  kitchen_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  cuisine TEXT NOT NULL DEFAULT '',
  neighborhood TEXT NOT NULL DEFAULT '',
  pickup_address TEXT NOT NULL DEFAULT '',
  pickup_notes TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  cover_url TEXT,
  offers_delivery INTEGER NOT NULL DEFAULT 0,
  accepting_orders INTEGER NOT NULL DEFAULT 1,
  permit_state TEXT,
  permit_number TEXT,
  permit_expiry TEXT,
  permit_file TEXT,
  permit_status TEXT NOT NULL DEFAULT 'none',
  permit_note TEXT,
  stripe_account_id TEXT,
  charges_enabled INTEGER NOT NULL DEFAULT 0,
  payout_bank_label TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dishes (
  id INTEGER PRIMARY KEY,
  chef_id INTEGER NOT NULL REFERENCES chefs(user_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  prep_time TEXT NOT NULL DEFAULT '',
  dietary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  available INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  eater_id INTEGER NOT NULL REFERENCES users(id),
  chef_id INTEGER NOT NULL REFERENCES chefs(user_id),
  status TEXT NOT NULL,
  fulfillment TEXT NOT NULL,
  delivery_address TEXT,
  notes TEXT,
  subtotal_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL,
  tip_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  commission_cents INTEGER NOT NULL,
  chef_payout_cents INTEGER NOT NULL,
  payment_provider TEXT NOT NULL,
  payment_intent_id TEXT,
  payment_status TEXT NOT NULL DEFAULT 'pending',
  card_label TEXT,
  refund_cents INTEGER NOT NULL DEFAULT 0,
  issue_reason TEXT,
  issue_status TEXT,
  created_at INTEGER NOT NULL,
  authorized_at INTEGER,
  accepted_at INTEGER,
  ready_at INTEGER,
  completed_at INTEGER,
  closed_at INTEGER,
  captured_at INTEGER,
  refunded_at INTEGER
);
CREATE INDEX IF NOT EXISTS orders_eater ON orders(eater_id, created_at);
CREATE INDEX IF NOT EXISTS orders_chef ON orders(chef_id, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id INTEGER NOT NULL REFERENCES dishes(id),
  title TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  qty INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
  eater_id INTEGER NOT NULL REFERENCES users(id),
  chef_id INTEGER NOT NULL REFERENCES chefs(user_id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_dishes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY,
  chef_id INTEGER NOT NULL REFERENCES chefs(user_id),
  amount_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL DEFAULT 0,
  instant INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  provider_id TEXT,
  destination TEXT,
  arrives_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  name TEXT NOT NULL,
  part INTEGER NOT NULL,
  mime TEXT NOT NULL,
  private INTEGER NOT NULL DEFAULT 0,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (name, part)
);
`);
migrateCategories();
addColumn('chefs', 'country', "TEXT NOT NULL DEFAULT 'US'");
addColumn('chefs', 'currency', "TEXT NOT NULL DEFAULT 'usd'");
addColumn('orders', 'currency', "TEXT NOT NULL DEFAULT 'usd'");
addColumn('payouts', 'currency', "TEXT NOT NULL DEFAULT 'usd'");
}

// Categories: a dish has 1-3 of these. Old single categories are mapped onto them once.
const CATEGORIES = ['Quick Meals', 'Healthy', 'High Protein', 'Desserts', 'Comfort Food', 'Breakfast', 'Street Food', 'Baked Goods', 'Other'];
const OLD_CATEGORY_MAP = { Tamales: 'Comfort Food', Tacos: 'Street Food', Bakery: 'Baked Goods', 'Hot Meals': 'Comfort Food', Desserts: 'Desserts', Other: 'Other' };

function migrateCategories() {
  const cols = db.prepare('PRAGMA table_info(dishes)').all().map(c => c.name);
  if (!cols.includes('categories')) db.exec('ALTER TABLE dishes ADD COLUMN categories TEXT');
  const rows = db.prepare('SELECT id, category FROM dishes WHERE categories IS NULL').all();
  const upd = db.prepare('UPDATE dishes SET category = ?, categories = ? WHERE id = ?');
  for (const r of rows) {
    const c = CATEGORIES.includes(r.category) ? r.category : (OLD_CATEGORY_MAP[r.category] || 'Other');
    upd.run(c, c, r.id);
  }
  return rows.length;
}
// Country and currency: cooks pick their country; orders and payouts remember the currency they were made in.
// Rows from before this existed were all US dollars.
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

// Small helpers so route code stays readable
const one = (sql, ...p) => getDb().prepare(sql).get(...p);
const all = (sql, ...p) => getDb().prepare(sql).all(...p);
const run = (sql, ...p) => getDb().prepare(sql).run(...p);
const tx = fn => getDb().transaction(fn);

module.exports = { useDatabase, one, all, run, tx, CATEGORIES, migrateCategories };
