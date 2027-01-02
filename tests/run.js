// Tests with fake servers (the real BDIX servers cannot be reached from GitHub or a developer's computer).
// Run: node tests/run.js   — exits 1 when a check fails. Uses only Node (no packages).
// Covers: phone crawl → cloud build → addon pages, network file, blocked host, addon network filter, plugin.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dhaka-test-'));
let failed = 0;
const check = (name, fn) => { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); } };
const node = (args, env) => spawnSync(process.execPath, args, { cwd: TMP, encoding: 'utf8', timeout: 240000,
  env: Object.assign({}, process.env, { AUDIO_FILE: path.join(TMP, 'audio.json') }, env) });

const mock = spawn(process.execPath, [path.join(__dirname, 'mock-servers.js')], { stdio: 'ignore' });
setTimeout(async () => {
  try {
    // 1. phone part
    fs.mkdirSync(path.join(TMP, 'repo'));
    fs.mkdirSync(path.join(TMP, 'phone'), { recursive: true });
    // a title known from another server (Flixhub search by name finds it on Flixhub)
    const cu = 'http://127.0.0.12:7791/#circle=12', cid = 'dm.' + Buffer.from(cu).toString('base64url');
    const ckey = 'bx' + require('crypto').createHash('md5').update('http://127.0.0.12:7791/').digest('hex').slice(0, 8);
    fs.writeFileSync(path.join(TMP, 'phone/dhaka-index.json'), JSON.stringify({ items: [{ id: 'x', url: 'http://10.255.0.1/old/Narco/', type: 'series', name: 'Narco Test', tid: 999, cat: 'TV Series' },
      // a CircleFTP series known with 1 episode, last asked long ago: asked again, its 2nd episode is added
      { id: cid, url: cu, type: 'series', name: 'Circle Show', cat: 'TV Series', src: ckey, epAt: 1, eps: [{ file: 'Circle.Show.S01E01.mkv', url: 'http://127.0.0.12:7791/media/Circle.Show.S01E01.mkv', season: 1, episode: 1 }] }] }));
    const phone = node(['-r', path.join(__dirname, 'stub-tmdb.js'), path.join(ROOT, 'addon/dhaka-addon.js'), 'crawl', path.join(TMP, 'repo'), 'nopush'], {
      DHAKA_NET: 'AS64000 Test ISP', BASE: 'http://127.0.0.1:7791/dm/', FS10_FILES: 'http://127.0.0.1:7791/fs/FILE--SERVER/',
      FS10_EMBY: 'http://127.0.0.1:7791/emby', BDIX_LIST: path.join(__dirname, 'bdix-list.txt'), INDEX_FILE: path.join(TMP, 'phone/dhaka-index.json'), FIRST_SITE_URLS: 'http://127.0.0.7:7791/,http://127.0.0.8:7791/', FH_ASKED_FILE: path.join(TMP, 'fh-asked.json'), CIRCLE_API: 'http://127.0.0.12:7791/api' });
    check('phone crawl finishes', () => assert.strictEqual(phone.status, 0, phone.stdout.slice(-400) + phone.stderr.slice(-400)));
    if (process.env.DEBUG) console.log(phone.stdout);
    const titles = +((phone.stdout.match(/Titles in list: (\d+)/) || [])[1] || 0);
    check('phone crawl finds the test titles (>= 10)', () => assert.ok(titles >= 10, 'found ' + titles));
    check('OXOO site (jatrapala type): free titles read, paid one skipped', () => assert.ok(/: 5 titles on the site, 4 new read/.test(phone.stdout), (phone.stdout.match(/.*(127\.0\.0\.7|oxoo).*/gi) || []).join(' | ')));
    check('Flixhub series: numbered episodes found, button text not used as name', () => {
      const z = require('zlib'); const it = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz')))).items;
      const c = it.find((e) => /show-c/.test(decodeURIComponent(e.url)));
      assert.ok(c && c.name === 'Show C' && c.eps && c.eps.length === 3, JSON.stringify(it.filter((e) => /127.0.0.3/.test(e.url)).map((e) => [e.type, e.name, decodeURIComponent(e.url), e.eps])));
    });
    check('Flixhub series: episode list with seasons read, linked series found', () => {
      const z = require('zlib'); const it = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz')))).items;
      const d = it.find((e) => /show-d/.test(decodeURIComponent(e.url))), e2 = it.find((e) => /show-e/.test(decodeURIComponent(e.url)));
      const got = d && d.eps && d.eps.map((x) => x.season + ':' + x.episode + ':' + x.url.split('/').pop()).sort().join(',');
      assert.ok(got === '1:1:pilot-9,1:2:allen-9,2:1:manhunt-9' && e2 && e2.eps && e2.eps.length === 1, got + ' | ' + JSON.stringify(e2 && e2.eps));
    });
    check('fmftp-style api: movies with file links and tmdb hints', () => {
      const z = require('zlib'); const it = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz')))).items;
      const sh = it.find((e) => /127\.0\.0\.8.*fmtv=77/.test(e.url));
      assert.ok(sh && sh.type === 'series' && sh.eps && sh.eps.map((x) => x.season + ':' + x.episode).join(',') === '1:1,1:2,2:1', JSON.stringify(sh));
      const f = it.filter((e) => /127\.0\.0\.8/.test(e.url) && e.type === 'movie');
      assert.ok(f.length === 3 && f.every((e) => e.files && /\/data\/disk-1\/movies\/hollywood\/Fm%20Film%20\d%20\(\d+\)\/Fm\.Film\.\d\.720p%20%5BYTS%5D\.mp4$/.test(e.files[0].url) && e.tmdbHint), JSON.stringify(f.map((e) => [e.name, e.year, e.files && e.files[0].url, e.tmdbHint])));
    });
    check('Flixhub search by a known name finds a series its lists miss', () => {
      const z = require('zlib'); const it = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz')))).items;
      const n = it.find((e) => /narco-test/.test(decodeURIComponent(e.url)));
      assert.ok(n && n.eps && n.eps.length === 2 && n.tmdbHint === 999 && /search asked 1 names/.test(phone.stdout), JSON.stringify(n) + ' ' + (phone.stdout.match(/.*search asked.*/) || [''])[0]);
    });
    check('CircleFTP api: movie file and series episodes from /api/posts', () => {
      const z = require('zlib'); const it = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz')))).items;
      const f = it.filter((e) => /#circle=/.test(decodeURIComponent(e.url)));
      const mv = f.find((e) => e.type === 'movie'), sr = f.find((e) => e.type === 'series');
      assert.ok(f.length === 2 && mv && mv.files && mv.files.length === 1 && sr && sr.eps && sr.eps.length === 2, JSON.stringify(f));
    });
    check('CircleFTP: a known running series is asked again and gets its new episode', () => {
      assert.ok(/1 series checked again, 1 new episodes/.test(phone.stdout), (phone.stdout.match(/CircleFTP:.*/) || [''])[0]);
    });
    check('khulnaplex-style: onclick cards give movies and a series with episodes', () => {
      const z = require('zlib'); const it = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz')))).items;
      const f = it.filter((e) => /127\.0\.0\.11/.test(e.url));
      const mv = f.filter((e) => e.files && e.files.length), sr = f.filter((e) => e.eps && e.eps.length);
      assert.ok(mv.length === 2 && mv.some((e) => /Khulna Film One/.test(e.name)) && sr.length === 1 && sr[0].eps.length >= 2, JSON.stringify(f.map((e) => [e.name, e.type, e.files, e.eps])));
    });
    check('cineplexbd-style: watch.php pages give HLS links named by their .mp4', () => {
      const z = require('zlib'); const it = JSON.parse(z.gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz')))).items;
      const f = it.filter((e) => /127\.0\.0\.9/.test(e.url));
      assert.ok(f.filter((e) => e.files && e.files.length === 1).length === 3 && f.some((e) => e.name === "Cine Film Three") && f.some((e) => e.type === 'series' && e.eps && e.eps.length === 2) && f.filter((e) => e.type === 'movie').every((e) => e.files && /master\.m3u8$/.test(e.files[0].url) && /^Cine\.Film\.\d\.1080p\.mp4$/.test(e.files[0].file)) && f.some((e) => e.eps && e.eps.every((x) => /Cine Show-S1E\d\.mp4/.test(x.file))), JSON.stringify(f.map((e) => [e.name, e.type, e.files, e.eps])));
    });
    check('bundle written', () => assert.ok(fs.existsSync(path.join(TMP, 'repo/data/crawl.json.gz'))));
    check('networks.json keeps fingerprints, not addresses', () => {
      const n = JSON.parse(fs.readFileSync(path.join(TMP, 'repo/data/networks.json'), 'utf8'))['AS64000 Test ISP'];
      assert.ok(n && n.hashed && n.hosts.length > 0, 'no hashed hosts');
      assert.ok(n.hosts.every((h) => /^[0-9a-f]{16}$/.test(h)), 'a plain address was saved');
    });
    // 2. cloud part
    const cloud = node(['-r', path.join(__dirname, 'stub-tmdb.js'), path.join(ROOT, 'addon/dhaka-addon.js'), 'cloud', path.join(TMP, 'repo/data/crawl.json.gz'), path.join(TMP, 'docs')], {
      CLOUD: '1', EXTRA_POSTERS: '0', OMDB_KEY: '', KMDB_KEY: '', INDEX_FILE: path.join(TMP, 'cloud/dhaka-index.json') });
    check('cloud build finishes', () => assert.strictEqual(cloud.status, 0, cloud.stdout.slice(-400) + cloud.stderr.slice(-400)));
    check('addon pages are valid', () => {
      JSON.parse(fs.readFileSync(path.join(TMP, 'docs/manifest.json'), 'utf8'));
      const idx = JSON.parse(fs.readFileSync(path.join(TMP, 'docs/search-index.json'), 'utf8'));
      assert.ok(idx.length >= 5, 'search index has ' + idx.length);
      assert.ok(fs.readdirSync(path.join(TMP, 'docs/links/movie')).length > 0, 'no links files');
    });
    // 2b. daily phone job: the cloud's plan -> only the new film and the new episode -> small file -> merged by the cloud
    check('cloud writes the daily plan (year folder + running series)', () => {
      const pl = JSON.parse(fs.readFileSync(path.join(TMP, 'repo/data/daily-plan.json'), 'utf8'));
      assert.ok(pl.folders.some((f) => /\/dy\/Movies\/2026\/$/.test(f.u)), 'no 2026 folder: ' + pl.folders.map((f) => f.u).join(' '));
      assert.ok(pl.shows.some((x) => /Run%20Show/.test(x.u) && x.n === 2), 'no running series: ' + JSON.stringify(pl.shows));
    });
    await fetch('http://localhost:7791/dy-add');
    const daily = node([path.join(ROOT, 'addon/dhaka-addon.js'), 'daily', path.join(TMP, 'repo')], { DAILY_MIN: '1', INDEX_FILE: path.join(TMP, 'phone/dhaka-index.json') });
    const dd = path.join(TMP, 'repo/data/delta');
    const dfiles = fs.existsSync(dd) ? fs.readdirSync(dd) : [];
    check('daily job: only the new film and the new episode are sent', () => {
      assert.strictEqual(daily.status, 0, daily.stdout.slice(-400) + daily.stderr.slice(-400));
      assert.strictEqual(dfiles.length, 1, daily.stdout);
      const d = JSON.parse(fs.readFileSync(path.join(dd, dfiles[0]), 'utf8'));
      assert.deepStrictEqual(d.items.map((x) => x.name), ['Film Three'], JSON.stringify(d.items.map((x) => x.url)));
      assert.ok(d.shows.length === 1 && d.shows[0].eps.length === 3, JSON.stringify(d.shows.map((x) => [x.url, x.eps.length])));
      assert.ok(/\(1 new episodes\)/.test(daily.stdout), daily.stdout);
    });
    const cloud2 = node(['-r', path.join(__dirname, 'stub-tmdb.js'), path.join(ROOT, 'addon/dhaka-addon.js'), 'cloud', path.join(TMP, 'repo/data/crawl.json.gz'), path.join(TMP, 'docs')], {
      CLOUD: '1', EXTRA_POSTERS: '0', OMDB_KEY: '', KMDB_KEY: '', INDEX_FILE: path.join(TMP, 'cloud/dhaka-index.json') });
    check('cloud merges the daily file into the pack and removes it', () => {
      assert.strictEqual(cloud2.status, 0, cloud2.stdout.slice(-400) + cloud2.stderr.slice(-400));
      assert.ok(/1 new titles, 1 series with new episodes/.test(cloud2.stdout), (cloud2.stdout.match(/.*merged.*/) || [''])[0]);
      assert.strictEqual(fs.readdirSync(dd).length, 0);
      const pk = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(TMP, 'repo/data/crawl.json.gz'))));
      assert.ok(pk.items.some((e) => e.name === 'Film Three'), 'Film Three not in the pack');
      const sh = pk.items.find((e) => /Run%20Show/.test(e.url)); assert.ok(sh && sh.eps.length === 3, 'Run Show episodes: ' + (sh && sh.eps.length));
      // the test TMDB knows none of the Film names, so they are in the cloud's list but not on the pages
      const ci = JSON.parse(fs.readFileSync(path.join(TMP, 'cloud/dhaka-index.json'), 'utf8')).items;
      assert.ok(ci.some((e) => e.name === 'Film Three' && e.added > 0), 'Film Three not in the cloud list');
    });
    // 3. blocked host: never contacted, also not through a redirect
    const deny = node(['-e', `
      const src = require('fs').readFileSync(${JSON.stringify(path.join(ROOT, 'addon/dhaka-addon.js'))}, 'utf8');
      eval(src.slice(src.indexOf('const DENY_HOSTS'), src.indexOf('async function getText')) + ';global.deniedHost = deniedHost;');
      const out = [];
      (async () => {
        for (const u of ['http://come2speed.com/', 'http://www.come2speed.com/x', 'http://127.0.0.1:7791/redirect-to-blocked']) {
          try { await fetch(u); out.push('open'); } catch (e) { out.push(/blocked/.test(e.message) ? 'blocked' : 'other'); }
        }
        out.push(deniedHost('http://come2speed.com.example.org/') ? 'wrong' : 'fine');
        console.log(out.join(','));
      })();`]);
    check('come2speed.com blocked (host, subdomain, redirect; look-alike allowed)', () => assert.strictEqual(deny.stdout.trim(), 'blocked,blocked,blocked,fine', deny.stdout + deny.stderr));
    // 4. addon: links fit the viewer's network
    const ad = node([path.join(__dirname, 'addon-network.js')]);
    check('addon network filter', () => assert.strictEqual(ad.status, 0, ad.stdout + ad.stderr));
    // 5. plugin
    const pl = node([path.join(__dirname, 'plugin.js')]);
    check('plugin keeps only servers that answer', () => assert.strictEqual(pl.status, 0, pl.stdout + pl.stderr));
    const pl2 = node([path.join(__dirname, 'plugin-live.js')]);
    check('plugin live search (CircleFTP, DhakaFlix, FTPBD guest)', () => assert.strictEqual(pl2.status, 0, pl2.stdout + pl2.stderr));
    const pl3 = node([path.join(__dirname, 'plugin-episode.js')]);
    check('plugin reads the show folder for an episode not listed yet', () => assert.strictEqual(pl3.status, 0, pl3.stdout + pl3.stderr));
  } catch (e) { failed++; console.log('FAIL ' + e.message); }
  mock.kill();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
  process.exit(failed ? 1 : 0);
}, 800);
