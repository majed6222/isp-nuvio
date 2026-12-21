// node research/fetch-site.js <url> : page + same-site scripts/json (2 levels) -> research/sites/<host>/
const fs = require('fs'), path = require('path');
const starts = process.argv.slice(2).join(' ').split(/\s+/).filter(Boolean);
const start = new URL(starts[0]);
const out = path.join(__dirname, 'sites', start.hostname); fs.mkdirSync(out, { recursive: true });
const UA = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36' };
const seen = new Set(), texts = [];
async function get(u, depth) {
  if (seen.has(u) || seen.size > 80) return; seen.add(u);
  let t = ''; try { const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(20000) }); t = await r.text(); console.log(r.status, t.length, u); } catch (e) { console.log('fail', u, e.message); return; }
  const name = (new URL(u).pathname.replace(/\/$/, '/index.html').replace(/[^a-z0-9._-]+/gi, '_') || 'index.html').slice(-120);
  fs.writeFileSync(path.join(out, name), t); texts.push(t);
  if (depth >= 2) return;
  const refs = new Set();
  for (const m of t.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)) refs.add(m[1]);
  for (const m of t.matchAll(/["'`]((?:\.{0,2}\/)?[\w\/.\-]+\.(?:js|json|txt|m3u8?))(?:\?[^"'`]*)?["'`]/gi)) refs.add(m[1]);
  for (const m of t.matchAll(/fetch\(\s*["'`]([^"'`]+)["'`]/gi)) refs.add(m[1]);
  for (const r of refs) { let a; try { a = new URL(r, u); } catch (e) { continue; }
    if (a.hostname !== start.hostname) continue; if (!/\.(js|json|txt|m3u8?)$|\/api\/|fetch/i.test(a.pathname) && depth > 0) continue;
    if (/\.(png|jpe?g|svg|ico|css|woff2?|webp|gif)$/i.test(a.pathname)) continue; await get(a.href, depth + 1); }
}
(async () => {
  for (const u of starts) await get(new URL(u, start).href, 0);
  const all = texts.join('\n');
  const urls = [...new Set((all.match(/https?:\/\/[^\s"'<>`\\),\]]+/g) || []))];
  const ips = [...new Set((all.match(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/[^\s"'<>`\\),\]]*)?/g) || []))];
  const ours = fs.existsSync('addon/bdix-list.txt') ? fs.readFileSync('addon/bdix-list.txt', 'utf8') : '';
  const host = (u) => { try { return new URL(/^https?:/.test(u) ? u : 'http://' + u).host.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
  const have = new Set((ours.match(/https?:\/\/[^\s#]+/g) || []).map(host));
  const list = [...new Set(urls.concat(ips.map((x) => 'http://' + x)))].filter((u) => host(u) && host(u) !== start.hostname);
  fs.writeFileSync(path.join(out, 'addresses.txt'), list.map((u) => (have.has(host(u)) ? 'have ' : 'NEW  ') + u).join('\n') + '\n');
  console.log('addresses', list.length, 'new', list.filter((u) => !have.has(host(u))).length);
})();
