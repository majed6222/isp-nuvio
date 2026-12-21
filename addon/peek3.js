// peek3.js - looks inside the Emby server 146.196.48.9 with its public no-password user "Taltola.Net"
// (the same user its own login page offers to everyone) and uploads a small sample to GitHub.
// The access code it gets is NOT saved in the uploaded files.
//
// Run from Termux:  node ~/repo/addon/peek3.js

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const OUT = path.join(REPO, 'peek');
const BASE = 'http://146.196.48.9/emby';
const USER = 'Taltola.Net';
const AUTH = 'MediaBrowser Client="DhakaAddon", Device="Termux", DeviceId="dhaka-addon-termux", Version="1.0.0"';

let token = '';
const hide = (s) => (token ? String(s).split(token).join('<TOKEN>') : String(s));

async function call(method, p, body) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30000);
  const headers = { 'Content-Type': 'application/json', 'X-Emby-Authorization': AUTH + (token ? ', Token="' + token + '"' : '') };
  try {
    const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    clearTimeout(t);
    const txt = await r.text();
    let j = null; try { j = JSON.parse(txt); } catch (e) {}
    return { status: r.status, j, txt };
  } catch (e) { return { status: 'ERR ' + String((e.cause && e.cause.code) || e.message), j: null, txt: '' }; }
}

const out = [];
const put = (title, obj) => out.push('===== ' + title + '\n' + hide(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1)).slice(0, 60000));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const login = await call('POST', '/Users/AuthenticateByName', { Username: USER, Pw: '' });
  put('login status', String(login.status));
  if (!login.j || !login.j.AccessToken) { put('login answer', login.txt.slice(0, 2000)); }
  else {
    token = login.j.AccessToken;
    const uid = login.j.User.Id;
    const views = await call('GET', '/Users/' + uid + '/Views');
    put('libraries', (views.j && views.j.Items || []).map((v) => ({ Name: v.Name, Id: v.Id, CollectionType: v.CollectionType })));
    for (const type of ['Movie', 'Series', 'Episode']) {
      const r = await call('GET', '/Users/' + uid + '/Items?Recursive=true&IncludeItemTypes=' + type + '&Limit=3&Fields=Path,ProviderIds,MediaSources,ProductionYear,ParentId,Genres,Overview&SortBy=DateCreated&SortOrder=Descending');
      put(type + ' total', String(r.j ? r.j.TotalRecordCount : r.status));
      put(type + ' sample', r.j ? r.j.Items : r.txt.slice(0, 2000));
    }
    // does a plain file link work without the access code?
    const one = await call('GET', '/Users/' + uid + '/Items?Recursive=true&IncludeItemTypes=Movie&Limit=1&Fields=MediaSources');
    const it = one.j && one.j.Items && one.j.Items[0];
    if (it) {
      for (const [label, u] of [['stream without code', BASE + '/Videos/' + it.Id + '/stream?static=true'], ['stream with code', BASE + '/Videos/' + it.Id + '/stream?static=true&api_key=' + token]]) {
        try {
          const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
          const r = await fetch(u, { headers: { Range: 'bytes=0-1023' }, signal: ctl.signal });
          clearTimeout(t);
          put(label, r.status + ' ' + (r.headers.get('content-type') || '') + ' ' + (r.headers.get('content-range') || ''));
          try { ctl.abort(); } catch (e) {}
        } catch (e) { put(label, 'ERR ' + String((e.cause && e.cause.code) || e.message)); }
      }
    }
  }
  fs.writeFileSync(path.join(OUT, 'emby-sample.txt'), out.join('\n\n') + '\n');
  console.log(out.map((x) => x.split('\n')[0] + ' ' + (x.split('\n')[1] || '').slice(0, 60)).join('\n'));
  console.log('\nUploading to GitHub...');
  try {
    const run = (c) => execSync(c, { cwd: REPO, stdio: 'inherit' });
    run('git add peek');
    run('git commit -q -m "peek3 emby sample"');
    run('git pull -q --no-rebase --no-edit');
    run('git push -q');
    console.log('\nDONE. Tell Claude: peek3 done');
  } catch (e) {
    console.log('\nUpload failed. Run:  cd ~/repo && git push   then tell Claude: peek3 done');
  }
  process.exit(0);
})();
