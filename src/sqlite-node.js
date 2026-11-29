// Node driver: Node's built-in SQLite, one file in DATA_DIR. Used by `npm start`, the tests and the scripts.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openNodeDatabase() {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(process.env.DB_FILE || path.join(dataDir, 'chefy.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  return {
    exec: sql => db.exec(sql),
    prepare: sql => db.prepare(sql),
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  };
}

module.exports = { openNodeDatabase };
