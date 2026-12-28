// bdix-report.js - for the BDIX servers that answer on this network, saves a short sample of each
// front page (title, server type, first part of the page) and uploads it, so Claude can add the ones
// that are not plain folder listings (Emby, Jellyfin, h5ai, own websites...).
// Run from Termux:  node ~/repo/addon/bdix-report.js

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const OUT = path.join(REPO, 'peek', 'bdix');
const known = JSON.parse(fs.readFileSync(path.join(os.homedir(), 'dhaka-bdix.json'), 'utf8'));
const alive = Object.keys(known).filter((u) => known[u].seen && !known[u].dead);

async function grab(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const txt = await r.text();
    return { status: r.status, final: r.url, server: r.headers.get('server') || '', type: r.headers.get('content-type') || '', txt };
  } catch (e) { return { status: 'ERR ' + String((e.cause && e.cause.code) || e.message) }; } finally { clearTimeout(t); }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(OUT)) fs.unlinkSync(path.join(OUT, f));
  const lines = [];
  let n = 0;
  for (const u of alive) {
    const r = await grab(u);
    n++;
    const title = ((r.txt || '').match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
    lines.push([String(n).padStart(3), r.status, (known[u].kind || ''), u, '-> ' + (r.final || ''), '| server: ' + (r.server || ''), '| title: ' + title.trim().slice(0, 80)].join('  '));
    fs.writeFileSync(path.join(OUT, String(n).padStart(3, '0') + '.txt'),
      'URL: ' + u + '\nFINAL: ' + r.final + '\nSTATUS: ' + r.status + '\nSERVER: ' + r.server + '\nTYPE: ' + r.type + '\n\n' + String(r.txt || '').slice(0, 6000));
    console.log(lines[lines.length - 1]);
  }
  fs.writeFileSync(path.join(OUT, '_list.txt'), lines.join('\n') + '\n');
  console.log('\nSaved ' + n + ' servers. Uploading...');
  try {
    const run = (c) => execSync(c, { cwd: REPO, stdio: 'inherit' });
    run('git add peek');
    run('git commit -q -m "bdix report"');
    run('git pull -q --no-rebase --no-edit');
    run('git push -q');
    console.log('\nDONE. Tell Claude: report done');
  } catch (e) { console.log('\nUpload failed. Run:  cd ~/repo && git push'); }
})();
