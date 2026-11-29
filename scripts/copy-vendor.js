// Copies the fonts and icons the pages use out of node_modules into public/vendor, so Cloudflare can
// serve them as static assets. Runs automatically before `wrangler deploy` and `wrangler dev`.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'public', 'vendor');
const copy = (from, to) => fs.cpSync(path.join(root, 'node_modules', from), path.join(out, to), { recursive: true });

fs.rmSync(out, { recursive: true, force: true });
for (const font of ['inter', 'bricolage-grotesque']) {
  const src = path.join(root, 'node_modules', '@fontsource', font);
  fs.mkdirSync(path.join(out, 'fonts', font), { recursive: true });
  for (const f of fs.readdirSync(src)) if (/^latin-\d+\.css$/.test(f)) copy(`@fontsource/${font}/${f}`, `fonts/${font}/${f}`);
  // only the Latin files the CSS above points at
  fs.mkdirSync(path.join(out, 'fonts', font, 'files'), { recursive: true });
  for (const f of fs.readdirSync(path.join(src, 'files'))) {
    if (/-latin-\d+-normal\.woff2?$/.test(f)) copy(`@fontsource/${font}/files/${f}`, `fonts/${font}/files/${f}`);
  }
}
copy('@fortawesome/fontawesome-free/css', 'fa/css');
copy('@fortawesome/fontawesome-free/webfonts', 'fa/webfonts');
console.log('Copied fonts and icons to public/vendor');
