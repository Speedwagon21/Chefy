// Uploaded photos and permit documents, stored in the database so they live wherever the data lives
// (a SQLite file on Node, the Durable Object's storage on Cloudflare). Files are split into 1 MB parts
// because Cloudflare limits a single stored value to 2 MB.
const { one, all, run, tx } = require('./db');

const PART_BYTES = 1024 * 1024;
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };

// SQLite drivers hand blobs back as Uint8Array (Node) or ArrayBuffer (Cloudflare)
const toBuffer = v => Buffer.isBuffer(v) ? v : Buffer.from(v instanceof ArrayBuffer ? v : v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
// Pass blobs to SQLite as a plain ArrayBuffer-backed Uint8Array copy, which both drivers accept
const toBlob = buf => new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

function mimeFor(name) {
  return MIME[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';
}

function saveFile(name, buf, { isPrivate = false } = {}) {
  const mime = mimeFor(name);
  const created = Date.now();
  tx(() => {
    run('DELETE FROM files WHERE name = ?', name);
    for (let i = 0, part = 0; i < buf.length || part === 0; i += PART_BYTES, part++) {
      run('INSERT INTO files (name, part, mime, private, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        name, part, mime, isPrivate ? 1 : 0, toBlob(buf.subarray(i, i + PART_BYTES)), created);
    }
  });
}

// Returns { mime, data } or null. `isPrivate` must match how the file was saved.
function readFile(name, { isPrivate = false } = {}) {
  const parts = all('SELECT mime, data FROM files WHERE name = ? AND private = ? ORDER BY part', name, isPrivate ? 1 : 0);
  if (!parts.length) return null;
  return { mime: parts[0].mime, data: Buffer.concat(parts.map(p => toBuffer(p.data))) };
}

function fileExists(name, { isPrivate = false } = {}) {
  return Boolean(one('SELECT 1 AS ok FROM files WHERE name = ? AND private = ? LIMIT 1', name, isPrivate ? 1 : 0));
}

module.exports = { saveFile, readFile, fileExists, mimeFor };
