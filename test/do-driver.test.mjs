// The Cloudflare database driver (worker/sqlite-do.js), run against a stand-in for Durable Object
// storage built on Node's SQLite. It mimics what matters: exec(query, ...bindings) returning a cursor,
// blobs coming back as ArrayBuffer, ArrayBuffer bindings, no BEGIN/COMMIT, and transactionSync.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { durableObjectDatabase } from '../worker/sqlite-do.js';

const require = createRequire(import.meta.url);

function fakeStorage() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const toNode = v => (v instanceof ArrayBuffer ? new Uint8Array(v) : v);
  const fromNode = row => Object.fromEntries(Object.entries(row).map(([k, v]) =>
    [k, v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v]));
  return {
    sql: {
      exec(query, ...params) {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(query)) throw new Error('transactions are not allowed; use transactionSync');
        for (const p of params) if (p instanceof Uint8Array) throw new Error('bind ArrayBuffer, not a typed array');
        let rows;
        const statements = query.split(';').filter(s => s.trim());
        if (statements.length > 1) { assert.equal(params.length, 0); db.exec(query); rows = []; }
        else rows = db.prepare(query).all(...params.map(toNode)).map(fromNode);
        return { toArray: () => rows };
      }
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  };
}

const dbmod = require('../src/db.js');
dbmod.useDatabase(durableObjectDatabase(fakeStorage()));
const files = require('../src/files.js');
const { one, all, run, tx } = dbmod;

test('schema is created and inserts report ids and changes', () => {
  const r = run('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)', 'a@b.dev', 'Ana', 'x', Date.now());
  assert.equal(r.lastInsertRowid, 1);
  assert.equal(r.changes, 1);
  assert.equal(one('SELECT name FROM users WHERE email = ?', 'A@B.DEV').name, 'Ana');   // COLLATE NOCASE
  assert.equal(one('SELECT * FROM users WHERE id = ?', 99), undefined);
  assert.equal(run('UPDATE users SET name = ? WHERE id = ?', 'Ana B', 99).changes, 0);
  const cols = all('PRAGMA table_info(chefs)').map(c => c.name);
  assert.ok(cols.includes('country') && cols.includes('currency'));
});

test('transactions commit and roll back', () => {
  assert.throws(() => tx(() => {
    run('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)', 'c@d.dev', 'Cy', 'x', 1);
    throw new Error('boom');
  }));
  assert.equal(one('SELECT 1 AS x FROM users WHERE email = ?', 'c@d.dev'), undefined);
  const id = tx(() => run('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)', 'e@f.dev', 'Ed', 'x', 1).lastInsertRowid);
  assert.equal(id, 2);
});

test('booleans and undefined bind like Node', () => {
  run('UPDATE users SET is_admin = ?, phone = ? WHERE id = 1', true, undefined);
  const u = one('SELECT is_admin, phone FROM users WHERE id = 1');
  assert.equal(u.is_admin, 1);
  assert.equal(u.phone, null);
});

test('files over 1 MB are split into parts and read back intact; private files stay private', () => {
  const big = Buffer.alloc(2.5 * 1024 * 1024);
  for (let i = 0; i < big.length; i++) big[i] = i % 251;
  files.saveFile('1-abc.jpg', big);
  assert.equal(one('SELECT COUNT(*) AS n FROM files WHERE name = ?', '1-abc.jpg').n, 3);
  const back = files.readFile('1-abc.jpg');
  assert.equal(back.mime, 'image/jpeg');
  assert.ok(back.data.equals(big));

  files.saveFile('1-permit.pdf', Buffer.from('%PDF-1.4 hello'), { isPrivate: true });
  assert.equal(files.readFile('1-permit.pdf'), null);                       // not served publicly
  assert.equal(files.readFile('1-permit.pdf', { isPrivate: true }).data.toString(), '%PDF-1.4 hello');
  assert.ok(files.fileExists('1-permit.pdf', { isPrivate: true }));
  assert.ok(!files.fileExists('1-nope.pdf', { isPrivate: true }));

  files.saveFile('1-abc.jpg', Buffer.from('small'));                         // overwrite drops old parts
  assert.equal(one('SELECT COUNT(*) AS n FROM files WHERE name = ?', '1-abc.jpg').n, 1);
});
