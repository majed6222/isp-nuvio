// Plugin live search on public BDIX sites (CircleFTP, DhakaFlix h5ai, FTPBD Emby guest), all faked here.
const assert = require('assert');
global.fetch = async (u, o) => {
  u = String(u); o = o || {};
  const J = (x, s) => ({ ok: (s || 200) < 400, status: s || 200, json: async () => x, text: async () => typeof x === 'string' ? x : JSON.stringify(x) });
  if (u.includes('github.io') || u.includes('vercel.app')) return J({}, 404);
  if (u.includes('themoviedb.org/3/find')) return J({ movie_results: [{ id: 101 }] });
  if (u.includes('themoviedb.org/3/movie/101')) return J({ title: 'Test Movie', release_date: '2024-05-01' });
  if (u.startsWith('http://new.circleftp.net:5000/api/posts?')) return J({ posts: [{ id: 7, type: 'singleVideo', name: 'Test Movie', year: '2024', quality: '1080p' }, { id: 8, type: 'singleVideo', name: 'Other', year: '2024' }] });
  if (u === 'http://new.circleftp.net:5000/api/posts/7') return J({ content: 'http://circle.example/Test.Movie.2024.1080p.mkv' });
  if (u === 'http://172.16.50.14/DHAKA-FLIX-14/' && o.method === 'POST') return J({ search: [{ href: '/DHAKA-FLIX-14/English/Test%20Movie%20(2024)/Test.Movie.2024.720p.mkv', size: 1 }, { href: '/DHAKA-FLIX-14/English/Test%20Movie%20(1999)/Test.Movie.1999.mkv', size: 1 }] });
  if (u.includes('media.ftpbd.net') && u.includes('AuthenticateByName')) return J({ AccessToken: 'tok', User: { Id: 'u1' } });
  if (u.includes('media.ftpbd.net') && u.includes('/Users/u1/Items')) return J({ Items: [{ Id: 'm9', Name: 'Test Movie', ProductionYear: 2024, ProviderIds: { Tmdb: '101' }, Path: '/x/Test.Movie.2024.2160p.mkv', MediaSources: [{ Size: 4e9 }] }] });
  if (u.includes('discoveryftp') || u.includes('10.16.100.244') || u.includes('roarzone')) throw new Error('not on this network');
  return J('', 200);   // server checks: answer
};
const p = require('../providers/isp-server.js');
p.getStreams('tt0000101', 'movie').then((r) => {
  const urls = r.map((x) => x.url).join(' ');
  assert.ok(/circle\.example\/Test\.Movie\.2024/.test(urls), 'CircleFTP link');
  assert.ok(/Test\.Movie\.2024\.720p/.test(urls) && !/1999/.test(urls), 'DhakaFlix link, right year only');
  assert.ok(/media\.ftpbd\.net:8096\/emby\/Videos\/m9/.test(urls), 'FTPBD guest link');
  console.log('plugin live checks passed (' + r.length + ' links)');
}).catch((e) => { console.log(e.message); process.exit(1); });
