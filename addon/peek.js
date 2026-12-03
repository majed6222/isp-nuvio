// peek.js - looks at the new servers from YOUR phone (they only open on your ISP network)
// and uploads small samples of their pages to GitHub, so Claude can read how they are built.
// It only reads public pages. It does not log in anywhere and saves no passwords.
//
// Run from Termux:  node ~/repo/addon/peek.js

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const OUT = path.join(REPO, 'peek');
const MAX = 300000; // keep at most 300 KB of each page

const START = [
  { name: 'fs10', urls: ['http://146.196.48.10/FILE--SERVER/', 'http://146.196.48.10/'], follow: 2 },
  { name: 'c2s', urls: ['http://come2speed.com/', 'https://come2speed.com/', 'http://www.come2speed.com/'], follow: 2 },
  {
    name: 'emby9', follow: 0, urls: [
      'http://146.196.48.9/emby/Items/',
      'http://146.196.48.9/emby/System/Info/Public',
      'http://146.196.48.9/emby/Users/Public',
      'http://146.196.48.9/',
      'http://146.196.48.9/web/index.html'
    ]
  }
];

let n = 0;
const seen = new Set();
const report = [];

async function grab(url) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0' } });
    clearTimeout(t);
    const body = (await r.text()).slice(0, MAX);
    return { status: r.status, final: r.url, type: r.headers.get('content-type') || '', body };
  } catch (e) {
    return { status: 0, final: url, type: '', body: '', err: String((e.cause && e.cause.code) || e.message || e) };
  }
}

function links(html, base) {
  const out = [];
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const u = new URL(m[1], base).href;
      if (u.indexOf(new URL(base).origin) !== 0) continue;           // stay on the same server
      if (/\.(css|js|png|jpe?g|gif|svg|ico|woff2?|ttf|mkv|mp4|avi|srt|vtt|zip|rar|iso)(\?|$)/i.test(u)) continue;
      if (u === base || seen.has(u)) continue;
      out.push(u);
    } catch (e) {}
  }
  return Array.from(new Set(out));
}

async function visit(server, url, depth, follow) {
  if (seen.has(url) || n > 60) return;
  seen.add(url);
  const r = await grab(url);
  n++;
  const file = server + '-' + String(n).padStart(2, '0') + '.txt';
  fs.writeFileSync(path.join(OUT, file),
    'URL: ' + url + '\nFINAL: ' + r.final + '\nSTATUS: ' + r.status + (r.err ? ' (' + r.err + ')' : '') +
    '\nTYPE: ' + r.type + '\n\n' + r.body);
  report.push(file + '  ' + r.status + (r.err ? ' ' + r.err : '') + '  ' + url);
  console.log(r.status + (r.err ? ' ' + r.err : '') + '  ' + url);
  if (depth < follow && r.body && /html/i.test(r.type + r.body.slice(0, 200))) {
    // a few links from each page: enough to see the folder layout, not the whole server
    for (const u of links(r.body, r.final || url).slice(0, depth === 0 ? 6 : 3)) await visit(server, u, depth + 1, follow);
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(OUT)) fs.unlinkSync(path.join(OUT, f));
  for (const s of START) for (const u of s.urls) await visit(s.name, u, 0, s.follow);
  fs.writeFileSync(path.join(OUT, '_report.txt'), report.join('\n') + '\n');
  console.log('\nSaved ' + n + ' pages. Uploading to GitHub...');
  try {
    const run = (c) => execSync(c, { cwd: REPO, stdio: 'inherit' });
    run('git add peek');
    run('git commit -q -m "peek new servers"');
    run('git pull -q --no-rebase --no-edit');
    run('git push -q');
    console.log('\nDONE. Tell Claude: peek done');
  } catch (e) {
    console.log('\nUpload failed. Run this, then tell Claude: cd ~/repo && git push');
  }
})();
