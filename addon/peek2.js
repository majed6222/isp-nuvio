// peek2.js - maps the folder layout of the 146.196.48.10 file server (folder names and file counts only)
// and uploads the map to GitHub so Claude can write the right reader for it. Reads public pages only.
//
// Run from Termux:  node ~/repo/addon/peek2.js

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const OUT = path.join(REPO, 'peek');
const ROOT = 'http://146.196.48.10/FILE--SERVER/';
const VIDEO = /\.(mkv|mp4|avi|webm|m3u8|ts|mov|m4v|wmv|flv|mpg|mpeg|3gp)$/i;
const MAX_PAGES = 700;

const dec = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
let pages = 0;
const lines = [];

async function list(url) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    clearTimeout(t);
    const html = await r.text();
    pages++;
    const dirs = [], files = [], other = [];
    const re = /href\s*=\s*["']([^"'#?][^"']*)["'][^>]*>([^<]*)</gi;
    let m;
    while ((m = re.exec(html))) {
      let u;
      try { u = new URL(m[1], url).href; } catch (e) { continue; }
      if (!u.startsWith(url) || u === url) continue;
      const tail = html.slice(m.index, m.index + 400).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
      const name = dec(u.slice(url.length));
      if (name.endsWith('/')) dirs.push({ name: name.slice(0, -1), url: u });
      else if (VIDEO.test(name)) files.push(name + '   [' + tail.slice(name.length, name.length + 40).trim() + ']');
      else other.push(name);
    }
    return { dirs, files, other, status: r.status };
  } catch (e) {
    return { dirs: [], files: [], other: [], status: 'ERR ' + String((e.cause && e.cause.code) || e.message) };
  }
}

async function walk(url, depth, label) {
  if (pages >= MAX_PAGES) return;
  const l = await list(url);
  const pad = '  '.repeat(depth);
  lines.push(pad + '[' + label + ']  folders: ' + l.dirs.length + '  videos: ' + l.files.length + '  other files: ' + l.other.length + (l.status !== 200 ? '  status: ' + l.status : ''));
  l.files.slice(0, 4).forEach((f) => lines.push(pad + '    file: ' + f));
  l.other.slice(0, 4).forEach((f) => lines.push(pad + '    other: ' + f));
  if (depth >= 5) { l.dirs.slice(0, 5).forEach((d) => lines.push(pad + '    folder: ' + d.name)); return; }
  // top levels: open every folder; deeper: open a few as samples and list the rest by name
  const open = depth <= 1 ? l.dirs : l.dirs.slice(0, depth === 2 ? 4 : 2);
  for (const d of open) await walk(d.url, depth + 1, d.name);
  const rest = l.dirs.slice(open.length);
  if (rest.length) lines.push(pad + '    (+' + rest.length + ' more folders, e.g. ' + rest.slice(0, 6).map((d) => d.name).join(' | ') + ')');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  console.log('Reading the folder layout (a few minutes)...');
  await walk(ROOT, 0, ROOT);
  const file = path.join(OUT, 'tree-fs10.txt');
  fs.writeFileSync(file, 'Pages read: ' + pages + '\n\n' + lines.join('\n') + '\n');
  console.log('Saved ' + lines.length + ' lines (' + pages + ' pages). Uploading to GitHub...');
  try {
    const run = (c) => execSync(c, { cwd: REPO, stdio: 'inherit' });
    run('git add peek');
    run('git commit -q -m "peek2 file server layout"');
    run('git pull -q --no-rebase --no-edit');
    run('git push -q');
    console.log('\nDONE. Tell Claude: peek2 done');
  } catch (e) {
    console.log('\nUpload failed. Run:  cd ~/repo && git push   then tell Claude: peek2 done');
  }
})();
