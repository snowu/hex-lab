// Generates offline-files.json (every file the app needs offline, with a content hash) and stamps the
// combined version into sw.js, so each deploy that changes a file installs a new service worker.
//   node scripts/gen-offline.mjs           write both
//   node scripts/gen-offline.mjs --check   CI: fail if either is out of date
// "core" files are cached before the new version activates (the app must work offline with them);
// "extra" files (large kata bundles) are downloaded in the background after that.
// "cdn" lists third-party files the app loads (editor, fonts, Python runtime); they are cached too.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const check = process.argv.includes('--check');
const tracked = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(root, f)));

const isApp = (f) => f === 'index.html' || f === 'manifest.webmanifest' || /^(assets|content|icons)\//.test(f);
const skip = (f) => /\.(md|pyc)$/i.test(f) || /(^|\/)(LICENSE[^/]*|__pycache__\/.*)$/.test(f) && !/^content\/katas\//.test(f);
const isExtra = (f) => /^content\/(katas\/(native|python)\/|native-projects\/)/.test(f);
const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex').slice(0, 12);

const files = tracked.filter((f) => isApp(f) && !skip(f)).sort();
const core = {}, extra = {};
for (const f of files) (isExtra(f) ? extra : core)[f] = hash(f);

// Third-party files: every https script/stylesheet in index.html, plus the Python runtime the worker imports.
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const cdn = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="(https:\/\/[^"]+)"/g)].map((m) => m[1])
  .filter((u) => !/fonts\.gstatic\.com$/.test(u) && !/^https:\/\/fonts\.googleapis\.com\/?$/.test(u));
const pyImport = fs.readFileSync(path.join(root, 'assets/pyworker.js'), 'utf8').match(/importScripts\('(https:[^']+\/)pyodide\.js'\)/);
if (!pyImport) throw new Error('assets/pyworker.js: could not find the Pyodide importScripts URL');
const pyodide = { base: pyImport[1], files: ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'], packages: ['sqlite3'] };

const version = crypto.createHash('sha256').update(JSON.stringify({ core, extra, cdn, pyodide })).digest('hex').slice(0, 12);
const manifest = JSON.stringify({ version, core, extra, cdn, pyodide }, null, 1) + '\n';

const swPath = path.join(root, 'sw.js'), sw = fs.readFileSync(swPath, 'utf8');
const swNext = sw.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`);
if (swNext === sw && !sw.includes(`const VERSION = '${version}';`)) throw new Error('sw.js: no VERSION line to stamp');
const outPath = path.join(root, 'offline-files.json');
const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';

const kb = (list) => Math.round(Object.keys(list).reduce((n, f) => n + fs.statSync(path.join(root, f)).size, 0) / 1024);
if (check) {
  if (cur !== manifest || swNext !== sw) { console.error('✗ offline-files.json / sw.js are out of date: run node scripts/gen-offline.mjs'); process.exit(1); }
  console.log(`offline manifest in sync ✓ (${Object.keys(core).length} core files, ${Object.keys(extra).length} extra, version ${version})`);
} else {
  fs.writeFileSync(outPath, manifest); fs.writeFileSync(swPath, swNext);
  console.log(`offline-files.json: ${Object.keys(core).length} core files (${kb(core)} KB), ${Object.keys(extra).length} extra (${kb(extra)} KB), ${cdn.length} CDN files + Python runtime; version ${version}`);
}
