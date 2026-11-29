// Cloudflare driver: the Durable Object's built-in SQLite storage, with the same shape as Node's
// DatabaseSync (prepare -> get / all / run), so the route code doesn't change.
const toParam = v => {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  return v;
};

export function durableObjectDatabase(storage) {
  const sql = storage.sql;
  const exec = (query, params = []) => sql.exec(query, ...params.map(toParam));
  return {
    exec: query => { exec(query).toArray(); },
    prepare: query => ({
      get: (...p) => exec(query, p).toArray()[0],
      all: (...p) => exec(query, p).toArray(),
      run: (...p) => {
        exec(query, p).toArray();
        const r = exec('SELECT changes() AS changes, last_insert_rowid() AS id').toArray()[0];
        return { changes: r.changes, lastInsertRowid: r.id };
      }
    }),
    // BEGIN/COMMIT aren't allowed in Durable Objects; this is the equivalent
    transaction: fn => storage.transactionSync(fn)
  };
}
