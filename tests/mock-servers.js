const http=require('http');
const tree={
 dm:{'Movies':{'Bollywood':{'Bhooth Bangla (2026)':{'Bhooth.Bangla.2026.1080p.WEB-DL.mkv':1}},'Hollywood':{"Mickey's Big Day (2001)":{'Mickey.2001.720p.mkv':1}}},
     'Tv_Shows':{'English':{'Show A (2020)':{'Season 1':{'Show.A.S01E01.720p.mkv':1}}}}},
 bx:{'ftpdata':{'English Movies':{'2019':{'Avengers Endgame (2019) 1080p':{'Avengers.Endgame.2019.1080p.mkv':1},'Zzqx Unknown Junk (2019)':{'zzqx.mkv':1}}},'TV Series':{'Show A (2020)':{'Season 1':{'Show.A.S01E01.mkv':1,'Show.A.S01E03.mkv':1}}},'Software':{'setup.exe':1}}},
 fs:{'FILE--SERVER':{'FTP-1':{'English Movies':{'1996':{'Broken.Arrow.1996.mp4':1}}},
   'FTP-2':{'Hindi Movies':{'2026':{'Bhooth Bangla (2026) 720p':{'Bhooth Bangla 2026 720p.mkv':1},'Only On FTP (2026)':{'Only.On.FTP.2026.1080p.mkv':1}}},
     'Awards & TV Shows':{'Show A (2020)':{'Season 1':{'Show.A.S01E01.1080p.mkv':1,'Show.A.S01E02.1080p.mkv':1}}},
     'Bangla Collection':{'BANGLA':{'Web Series':{'Charitraheen (2018)':{'Season 1':{'Charitraheen.S01E01.mp4':1}}},'Kolkata Bangla Movies':{}}}}}}
};
// a server that changes during the test (daily job): /dy-add puts a new film and a new episode on it
tree.dy={'Movies':{'2026':{'Film One (2026)':{'Film.One.2026.1080p.mkv':1},'Film Two (2026)':{'Film.Two.2026.720p.mkv':1}}},'Series':{'Run Show (2026)':{'Season 1':{'Run.Show.S01E01.mkv':1,'Run.Show.S01E02.mkv':1}}}};
function node(root,parts){let n=tree[root];for(const p of parts){if(!n||typeof n!=='object')return null;n=n[p];}return n;}
const esc=(s)=>s.replace(/&/g,'&amp;');
const items=[
 {Name:'Bhooth Bangla',ProductionYear:2026,Path:'/var/www/html/FILE--SERVER/FTP-2/Hindi Movies/2026/Bhooth Bangla (2026) 720p/Bhooth Bangla 2026 720p.mkv',ProviderIds:{Tmdb:'1239134'},MediaSources:[{Size:1500000000,MediaStreams:[{Type:'Audio',Language:'hin'}]}]},
 {Name:'Only On FTP',ProductionYear:2026,Path:'/var/www/html/FILE--SERVER/FTP-2/Hindi Movies/2026/Only On FTP (2026)/Only.On.FTP.2026.1080p.mkv',ProviderIds:{Tmdb:'777'},MediaSources:[{Size:2500000000,MediaStreams:[{Type:'Audio',Language:'hin'},{Type:'Audio',Language:'eng'}]}]},
 {Name:'Broken Arrow',ProductionYear:1996,Path:'/var/www/html/FILE--SERVER/FTP-1/English Movies/1996/Broken.Arrow.1996.mp4',ProviderIds:{Tmdb:'9208'},MediaSources:[{Size:900000000,MediaStreams:[{Type:'Audio',Language:'eng'}]}]},
 {Name:'Charitraheen E1',ProductionYear:2018,Path:'/var/www/html/FILE--SERVER/FTP-2/Bangla Collection/BANGLA/Web Series/Charitraheen (2018)/Season 1/Charitraheen.S01E01.mp4',ProviderIds:{},MediaSources:[{}]}
];
http.createServer((req,res)=>{
 const u=decodeURIComponent(req.url.split('?')[0]);
 const host=(req.headers.host||'');const qs=new URL(req.url,'http://x').searchParams;const H=(b)=>{res.setHeader('Content-Type','text/html');res.end('<html><head><title>T</title></head><body>'+b+'</body></html>');};
 if(host.startsWith('127.0.0.6')){ // api v2
   res.setHeader('Content-Type','application/json');
   if(u==='/')return res.end('<html><title>Circle FTP</title><body>Movies</body></html>');
   if(u==='/api/v2/movies')return res.end(JSON.stringify(qs.get('page')==='1'?{data:[{id:101,title:'Avengers Endgame',year:2019,tmdb_id:299534},{id:102,title:'Hotel Rwanda',year:2004}]}:{data:[]}));
   if(u==='/api/v2/series')return res.end(JSON.stringify({data:[]}));
   return res.end('VIDEO');}
 if(host.startsWith('127.0.0.7')){ // oxoo (jatrapala-like): lists come from filter_movies/<page> (POST), sitemap, player JSON
   const O='http://127.0.0.7:7791';
   if(u==='/')return H('<script src="/assets/player/js/ovoo-videojs.js"></script><a href="'+O+'/movies.html">Movies</a><a href="'+O+'/tv-series.html">Series</a><a href="'+O+'/watch/broken-arrow-1996-movie.html">Broken Arrow</a>');
   if(u==='/sitemap.xml'){res.setHeader('Content-Type','text/xml');return res.end('<urlset><url><loc>'+O+'/watch/zz-sitemap-only-2020-movie.html</loc></url></urlset>');}
   if(u==='/movies.html')return H('<script>function filter_data(page){$.ajax({url: "'+O+'/filter_movies/" + page,})}</script>');
   if(u==='/tv-series.html')return H('<script>url: "'+O+'/filter_tvseries/" + page,</script>');
   if(u.startsWith('/filter_movies/')){const pg=u.split('/').pop();res.setHeader('Content-Type','application/json');
     return res.end(JSON.stringify(req.method!=='POST'?{}:pg==='1'?{product_list:'<a href="'+O+'/watch/broken-arrow-1996-movie.html"><img alt="Broken Arrow"></a><a href="'+O+'/watch/paid-one-2025-movie.html"><img alt="Paid One"></a>'}:pg==='2'?{product_list:'<a href="'+O+'/watch/hotel-rwanda-2004-movie.html"><img alt="Hotel Rwanda"></a>'}:{product_list:''}));}
   if(u.startsWith('/filter_tvseries/')){const pg=u.split('/').pop();res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(pg==='1'?{product_list:'<a href="'+O+'/watch/show-b-2021.html"><img alt="Show B"></a>'}:{}));}
   const mount=(src)=>'<video id="play"></video><script>window.OvooVideojs && window.OvooVideojs.mount({"id":"play","source":'+JSON.stringify(src).replace(/\//g,'\\/')+',"live":false})</script>';
   if(u==='/watch/broken-arrow-1996-movie.html')return H(mount(O+'/download/Broken%20Arrow%20(1996)/Broken%20Arrow%20(1996)%20720p.mp4/playlist.m3u8')+'<a href="'+O+'/watch/broken-arrow-1996-movie.html?key=abc" class="btn">Server#1</a>');
   if(u==='/watch/zz-sitemap-only-2020-movie.html')return H(mount(O+'/download/Zz.Sitemap.Only.2020.mp4/playlist.m3u8'));
   if(u==='/watch/hotel-rwanda-2004-movie.html')return H('<script>var sources=[{file:"'+O+'/v/Hotel.Rwanda.2004.mkv"}]</script>');
   if(u==='/watch/paid-one-2025-movie.html')return H('<div>Oxoo Prime: subscribe to watch</div>');
   if(u==='/watch/show-b-2021.html')return H(qs.get('ep')==='2'?mount(O+'/v/Show.B.S01E02.mp4/playlist.m3u8'):mount(O+'/v/Show.B.S01E01.mp4/playlist.m3u8')+'<a href="'+O+'/watch/show-b-2021.html?key=k1&ep=1">Episode 1</a><a href="'+O+'/watch/show-b-2021.html?key=k1&ep=2">Episode 2</a>');
   return res.end('VIDEO');}
 if(host.startsWith('127.0.0.12')){ // CircleFTP-like JSON api (/api/posts, /api/posts/<id>)
   const J=(o)=>{res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(o));};
   if(u==='/'||u==='/circleftp/')return H('<title>Circle FTP Movies</title><a href="/circleftp/movies">Movies</a> <a href="/circleftp/series">TV Series</a> Watch Movie Download 1080p');
   if(u==='/api/posts'){const p=+qs.get('page')||1;return J({posts:p>1?[]:[{id:11,name:'Circle Film (2021)',type:'singleVideo',quality:'1080p',year:2021},{id:12,name:'Circle Show',type:'series'},{id:13,name:'Some Game',type:'game'}]});}
   if(u==='/api/posts/11')return J({id:11,content:'http://127.0.0.12:7791/media/Circle.Film.2021.1080p.mkv'});
   if(u==='/api/posts/12')return J({id:12,content:[{seasonName:'Season 1',episodes:[{title:'Episode 1',link:'http://127.0.0.12:7791/media/Circle.Show.S01E01.mkv'},{title:'Episode 2',link:'http://127.0.0.12:7791/media/Circle.Show.S01E02.mkv'}]}]});
   if(u.startsWith('/media/')){res.setHeader('Content-Type','video/x-matroska');return res.end('VIDEO');}
 }
 if(host.startsWith('127.0.0.11')){ // khulnaplex-like: onclick="openMovie(N)" cards, watch.php?id=N&type=movie|series
   const head='<script> function openMovie(id) { window.location.href = \'watch.php?id=\' + encodeURIComponent(id) + \'&type=movie\'; } </script>';
   if(u==='/'||u==='/index.php')return H(head+'<a href="movies.php">All Movies</a><a href="series.php">TV Shows</a><a href="tv/">Live TV</a>');
   if(u==='/movies.php')return H(head+(qs.get('page')?'':'<div class="movie-card" onclick="openMovie(501)"><img src="https://image.tmdb.org/t/p/w342/x.jpg" alt="Khulna Film One"><div class="info"><h3>Khulna Film One</h3><span>2022</span></div></div><div class="movie-card" onclick="openMovie(502)"><img alt="Khulna Film Two"><h3>Khulna Film Two</h3></div>'));
   if(u==='/series.php')return H(head+(qs.get('page')?'':'<div class="series-card" onclick="openSeries(77)"><img alt="Khulna Show"><h3>Khulna Show</h3></div>'));
   if(u==='/watch.php'){const id=qs.get('id');if(qs.get('type')==='series')return H('<video><source src="/media/series/Khulna Show/S01/Khulna.Show.S01E0'+(qs.get('episode')||1)+'.mkv"></video><a href="watch.php?id=77&type=series&season=1&episode=1">E1</a><a href="watch.php?id=77&type=series&season=1&episode=2">E2</a>');return H('<video><source src="/media/movies/Khulna.Film.'+id+'.2022.1080p.mkv" type="video/x-matroska"></video>');}
   if(u.startsWith('/media/')){res.setHeader('Content-Type','video/x-matroska');return res.end('VIDEO');}
 }
 if(host.startsWith('127.0.0.9')){ // cineplexbd-like: category pages -> watch.php?id=N -> <source src="/hls/...mp4/master.m3u8">
   if(u==='/'||u==='/index.php')return H('<a href="category.php?category=English">English</a><a href="watch.php?id=1&h="><img alt="Cine Film One"> 2024</a><a href="watch.php?id=4&h="><img alt="Cine Show"></a>');
   if(u==='/category.php')return H(qs.get('page')?'':'<a href="watch.php?id=2&h="><img alt="Cine Film Two"> 2023</a><a href="watch.php?id=3&h=" class="card"><div class="aspect">'+' '.repeat(900)+'<img src="/p.png" alt="Cine Film Three"></div><div class="badge"><img alt="IMDb"> 0.0</div></a>');
   const rel='<a href="watch.php?id=99&h="><img alt="Other Film"></a>';   // other films linked on every page
   if(u==='/watch.php'&&qs.get('id')==='4'){const e=qs.get('ep')||1;return H('<video><source src="/hls/tr4/Web/Cine%20Show/Cine%20Show-S1E'+e+'.mp4/master.m3u8"></video><a href="watch.php?id=4&ep=1">E1</a><a href="watch.php?id=4&ep=2">E2</a>'+rel);}
   if(u==='/watch.php')return H('<video id="player"><source src="/hls/tr4/English/Cine%20Film%20'+qs.get('id')+'%20(2024)/Cine.Film.'+qs.get('id')+'.1080p.mp4/master.m3u8" type="application/x-mpegURL"></video>'+rel);
   res.setHeader('Content-Type','application/vnd.apple.mpegurl');return res.end('#EXTM3U');
 }
 if(host.startsWith('127.0.0.8')){ // fmftp-like: React page + /api/movies?page=N&limit=M
   if(u==='/')return H('<!doctype html><html><head><title>FM</title></head><body><div id="root"></div></body></html>');
   if(u==='/api/movies'){res.setHeader('Content-Type','application/json');const all=[1,2,3].map(i=>({id:900+i,title:'Fm Film '+i,year:2020+i,tmdb_id:String(5000+i),status:'VISIBLE',Library:{name:'Hollywood',type:'MOVIE'},url:'/data/disk-1/movies/hollywood/Fm Film '+i+' ('+(2020+i)+')/Fm.Film.'+i+'.720p [YTS].mp4'}));const lim=+qs.get('limit')||10,pg=+qs.get('page')||1;return res.end(JSON.stringify({total:all.length,pages:Math.ceil(all.length/lim),current_page:pg,limit:lim,data:all.slice((pg-1)*lim,pg*lim)}));}
   if(u==='/api/tv-shows'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({total:1,pages:1,current_page:1,limit:100,data:[{id:77,title:'Fm Show',year:2021,tmdb_id:'95057',status:'VISIBLE',Library:{name:'English tv series',type:'TV_SHOW'},url:'/data/disk-1/tvseries/English/Fm Show'}]}));}
   if(u==='/api/tv-shows/77/episodes'){res.setHeader('Content-Type','application/json');const sn=+qs.get('season');if(!sn){res.statusCode=500;return res.end(JSON.stringify({success:false,message:"Unknown column 'NaN' in 'where clause'"}));}return res.end(JSON.stringify({data:sn>2?[]:[1,2].slice(0,sn===1?2:1).map(e=>({episode_number:e,url:'/data/disk-1/tvseries/English/Fm Show/S0'+sn+'/Fm.Show.S0'+sn+'E0'+e+'.mp4'}))}));}
   if(u==='/api/tv-shows/77-old'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({id:77,title:'Fm Show',seasons:[{season_number:1,episodes:[{episode_number:1,url:'/data/disk-1/tvseries/English/Fm Show/S01/Fm.Show.S01E01.mp4'},{episode_number:2,url:'/data/disk-1/tvseries/English/Fm Show/S01/Fm.Show.S01E02.mp4'}]},{season_number:2,episodes:[{episode_number:1,url:'/data/disk-1/tvseries/English/Fm Show/S02/Fm.Show.S02E01.mp4'}]}]}));}
   if(u.startsWith('/data/')){res.setHeader('Content-Type','video/mp4');return res.end('VIDEO');}
 }
 if(host.startsWith('127.0.0.3')){ // flixhub
   if(u==='/')return H('<a href="/movies">Movies</a><a href="/tv-shows">TV Series</a><a href="/watch/movie/avengers-endgame-2019"><img alt="Avengers Endgame"> 2019 FHD</a>');
   if(u==='/movies')return H(qs.get('page')==='1'?'<a href="/watch/movie/zz-unknown-2011">Zz Unknown 2011</a>':'');
   if(u==='/tv-shows')return H(qs.get('page')==='1'?'<a href="/watch/series/show-a"><img alt="Show A"> 2020</a><a href="/watch/series/show-c">Watch Now</a><a href="/watch/series/show-d"><img alt="Show D"></a>':'');
   if(u==='/search/suggestions'){res.setHeader('Content-Type','application/json');const q=(qs.get('q')||'').toLowerCase();return res.end(JSON.stringify({results:q.includes('narco')?[{tmdb_id:'999',title:'Narco Test',content_type:'tv',year:'2015',is_available:true,watch_url:'http://127.0.0.3:7791/watch/series/narco-test'},{tmdb_id:'998',title:'Narco Not Here',content_type:'tv',is_available:false,watch_url:null}]:[]}));}
   if(u==='/watch/series/narco-test')return H([[1,1,'narco-ep1'],[1,2,'narco-ep2']].map(x=>'<div class="card" data-season-number="'+x[0]+'"><a href="http://127.0.0.3:7791/watch/episode/'+x[2]+'" class="l"><img alt="Episode '+x[1]+'"></a></div>').join(''));
   if(u==='/watch/series/show-d')return H('<video><source src="/stream/episode/pilot-9"></video><div data-season-filter="1">Season 1</div>'+[[1,1,'pilot-9'],[1,2,'allen-9'],[2,1,'manhunt-9']].map(x=>'<div class="card" data-season-number="'+x[0]+'"><a href="http://127.0.0.3:7791/watch/episode/'+x[2]+'" class="l"><img alt="Episode '+x[1]+'"></a></div>').join('')+'<a href="/watch/series/show-e"><img alt="Show E"></a>');
   if(u==='/watch/series/show-e')return H('<div data-season-number="1"><a href="/watch/episode/e-one"><img alt="Episode 1"></a></div>');
   if(u==='/watch/series/show-c')return H('<video><source src="/stream/episode/episode-1-55"></video>');
   if(/^\/stream\/episode\/episode-(\d+)-55$/.test(u)){const n=+u.match(/episode-(\d+)/)[1];if(n>3){res.statusCode=404;return res.end('no');}res.setHeader('Content-Type','video/mp4');return res.end('VIDEO');}
   if(u==='/watch/series/show-a')return H('<a href="/stream/series/show-a/Show.A.S01E09.mkv">E9</a> <video><source src="http://127.0.0.3:7791/files/Show.A.S01E10.mkv"></video>');
   return res.end('VIDEO');}
 if(host.startsWith('127.0.0.4')){ // cms
   if(u==='/')return H('<a href="view.php?id=7"><img alt="Avengers Endgame">Avengers Endgame 2019</a><a href="tview.php?id=3">Show A 2020</a><script>load_more_movies.php</script>');
   if(u==='/load_more_movies.php')return H(qs.get('offset')==='0'?'<a href="view.php?id=8">Hotel Rwanda 2004</a>':'');
   if(u==='/view.php'&&qs.get('id')==='7')return H('<a href="player.php?id=7">Play</a>');
   if(u==='/view.php'&&qs.get('id')==='8')return H('<a href="player.php?id=8">Play</a>');
   if(u==='/player.php')return H('<video src="http://127.0.0.4:7791/data/movie'+qs.get('id')+'.1080p.mkv"></video><a href="http://127.0.0.4:7791/data/movie'+qs.get('id')+'.1080p.mkv">dl</a>');
   if(u==='/tview.php')return H('<a href="play.php?id=3&season=1&ep=11">E11</a>');
   if(u==='/play.php')return H('<a href="http://127.0.0.4:7791/data/showa.s01e11.mkv">dl</a>');
   return res.end('VIDEO');}
 if(host.startsWith('127.0.0.5')){ // softin
   if(u==='/'){res.statusCode=302;res.setHeader('Location','/dashboard.php?session=abcdefabcdefabcdef12');return res.end();}
   if(u==='/dashboard.php'){const c=qs.get('category');if(qs.get('page'))return H('');
     if(c==='0'||c===null)return H('<a href="dashboard.php?session=abcdefabcdefabcdef12&category=5">Hollywood 120</a><a href="dashboard.php?session=abcdefabcdefabcdef12&category=9">Software 10</a><a href="player.php?session=abcdefabcdefabcdef12&play=41"><img alt="Avengers Endgame (2019)"></a>');
     if(c==='5')return H('<a href="player.php?session=abcdefabcdefabcdef12&play=42">Hotel Rwanda (2004)</a>');return H('');}
   if(u==='/player.php')return H('<source src="http://127.0.0.5:7791/m/'+qs.get('play')+'.720p.mp4">');
   return res.end('VIDEO');}
 if(u==='/isptv/'){res.setHeader('Content-Type','text/html');return res.end('<html><title>Live TV</title><video id="video" class="video-js"></video><script src="js/app.js"></script><script src="js/apps.php"></script></html>');}
 if(u==='/isptv/js/app.js'){return res.end('var x=1;');}
 if(u==='/isptv/js/apps.php'){return res.end("var player=videojs('video');player.playlist([{name:'Somoy TV',sources:[{src:'http://172.17.50.112:8080/hls/somoy.m3u8',type:'application/x-mpegURL'}],thumbnail:[{src:'img/somoy.png'}]},{name:'T Sports HD',sources:[{src:'http://172.17.50.112:8080/hls/tsports.m3u8',type:'application/x-mpegURL'}],thumbnail:[{src:'img/ts.png'}]},{name:'Jamuna',sources:[{src:'/hls/jamuna.m3u8'}]}]);");}
 if(u==='/jp/live-tv.html'){res.setHeader('Content-Type','text/html');return res.end('<html><a href="/jp/live/somoy.html"><img alt="Somoy TV"></a><a href="/jp/live/tsports.html"><img alt="T Sports"></a><a href="/jp/live/btv.html">BTV</a><a href="/jp/movies/x.html">Movie</a></html>');}
 if(u==='/redirect-to-blocked'){res.writeHead(302,{location:'http://come2speed.com/'});return res.end();}
 if(u.startsWith('/jp/live/')){res.setHeader('Content-Type','text/html');const n=u.split('/').pop().replace('.html','');if(n==='btv')return res.end('<html><title>BTV</title><iframe src="/jp/player/btv.html"></iframe></html>');return res.end('<html><title>'+n+'</title><script>var src="http://127.0.0.1:7791/hls/'+n+'/index.m3u8";</script></html>');}
 if(u==='/jp/player/btv.html'){return res.end('<video><source src="http://127.0.0.1:7791/hls/btv.m3u8"></video>');}
 if(u==='/jtv/'){res.setHeader('Content-Type','text/html');return res.end('<html><title>Live TV</title><script src="/jtv/app.js"></script></html>');}
 if(u==='/jtv/app.js'){return res.end('fetch("/jtv/data/list.json")');}
 if(u==='/jtv/data/list.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({groups:[{title:'News',items:[{channel_name:'Jamuna TV',stream:'http://127.0.0.1:7791/hls/jamuna.m3u8',category:'News'}]},{title:'Sports',items:[{channel_name:'T Sports',stream:'http://127.0.0.1:7791/hls/ts.m3u8',category:'Sports'}]}]}));}
 if(u==='/live/api/channels'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify([{id:1,name:'Somoy TV',url:'/live/somoy.m3u8',logo:'/live/s.png',category:'News'},{id:2,name:'T Sports',url:'http://localhost:7791/live/ts.m3u8',category:'Sports'}]));}
 if(u==='/iptv.m3u'){return res.end('#EXTM3U\n#EXTINF:-1 tvg-logo="x.png" group-title="News",Somoy TV\nhttp://localhost:7791/b/somoy.m3u8\n#EXTINF:-1 group-title="Kids",Duronto\nhttp://localhost:7791/b/duronto.m3u8\n');}
 if(u==='/jss/'){res.setHeader('Content-Type','text/html');return res.end('<html><head><title>CTG Movies Test</title><script src="/jss/app.js"></script></head><body><div id=root></div></body></html>');}
 if(u==='/jss/app.js'){return res.end('fetch("/jss/api/movies?page=1").then(r=>r.json());const x="/jss/api/login";');}
 if(u==='/jss/api/movies'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({data:[{title:'Avengers Endgame',year:2019,file:'http://127.0.0.2:7791/media3/a.mkv'},{name:'Show A',seasons:[{episodes:[{url:'http://127.0.0.2:7791/media3/Show.A.S01E07.mkv'}]}]}]}));}
 if(u.startsWith('/site/')){res.setHeader('Content-Type','text/html');
   if(u==='/site/')return res.end('<html><head><title>Test FTP Movies</title></head><body>Movies Series Download <a href="/site/movie/1">Avengers</a> <a href="/site/movie/2">Other</a> <a href="/site/series/a">Show A</a> <a href="/site/login">login</a></body></html>');
   if(u==='/site/movie/1')return res.end('<html><head><meta property="og:title" content="Avengers Endgame (2019) - Test FTP"></head><body><h1>x</h1><a href="http://localhost:7791/media2/Movies/Avengers.Endgame.2019.720p.mkv">Download</a></body></html>');
   if(u==='/site/movie/2')return res.end('<html><head><title>Zzqx Nothing (2011)</title></head><body><a href="../files/zzqx.2011.mp4">dl</a></body></html>');
   if(u==='/site/series/a')return res.end('<html><head><title>Show A</title></head><body><script>var d={"eps":["http:\\/\\/localhost:7791\\/media2\\/TV\\/Show.A.S01E05.720p.mkv","http:\\/\\/localhost:7791\\/media2\\/TV\\/Show.A.S01E06.720p.mkv"]}</script></body></html>');
   res.statusCode=404;return res.end('nf');}
 if(u.startsWith('/media2/')){return res.end('VIDEO');}
 if(u==='/portal/'){res.setHeader('Content-Type','text/html');return res.end('<html><title>Portal</title><a href="http://localhost:7791/jf/">Main Server</a><a href="https://facebook.com/x">fb</a></html>');}
 if(u.startsWith('/jf/')){
   res.setHeader('Content-Type','application/json');
   const q=new URL(req.url,'http://x').searchParams;
   if(u==='/jf/')return res.end('<html><head><title>Jellyfin</title><script src="main.js"></script></head></html>');
   if(u==='/jf/System/Info/Public')return res.end(JSON.stringify({ServerName:'Test JF',Version:'10.9'}));
   if(u==='/jf/Users/Public')return res.end(JSON.stringify([{Name:'guest',HasPassword:false}]));
   if(u==='/jf/Users/AuthenticateByName')return res.end(JSON.stringify({AccessToken:'JT',User:{Id:'g1'}}));
   if(u==='/jf/Users/g1/Items'){const t=q.get('IncludeItemTypes');if(+q.get('StartIndex'))return res.end(JSON.stringify({Items:[],TotalRecordCount:1}));
     if(t==='Movie')return res.end(JSON.stringify({Items:[{Id:'m1',Name:'Avengers Endgame',ProductionYear:2019,Path:'/media/English Movies/Avengers Endgame (2019)/Avengers.Endgame.2019.2160p.mkv',ProviderIds:{Tmdb:'299534'},MediaSources:[{Size:9000000000}]}],TotalRecordCount:1}));
     if(t==='Series')return res.end(JSON.stringify({Items:[{Id:'s1',Name:'Show A',ProductionYear:2020,Path:'/media/TV/Show A',ProviderIds:{Tmdb:'500'}}],TotalRecordCount:1}));
     if(t==='Episode')return res.end(JSON.stringify({Items:[{Id:'e4',SeriesId:'s1',ParentIndexNumber:1,IndexNumber:4,Path:'/media/TV/Show A/S01E04.mkv',MediaSources:[{Size:500000000}]}],TotalRecordCount:1}));}
   if(u==='/jf/Shows/s1/Episodes')return res.end(JSON.stringify({Items:[{Id:'e4',ParentIndexNumber:1,IndexNumber:4,Path:'/media/TV/Show A/S01E04.1080p.mkv',MediaSources:[{Size:500000000}]}]}));
   if(u.startsWith('/jf/Videos/'))return res.end('VIDEO');
   res.statusCode=404;return res.end('{}');
 }
 if(u.startsWith('/emby/')){
   res.setHeader('Content-Type','application/json');
   if(u==='/emby/Users/AuthenticateByName')return res.end(JSON.stringify({AccessToken:'TOK',User:{Id:'u1'}}));
   if(u==='/emby/Users/u1/Items'){const st=+new URL(req.url,'http://x').searchParams.get('StartIndex');return res.end(JSON.stringify({Items:st?[]:items,TotalRecordCount:items.length}));}
   res.statusCode=404;return res.end('{}');
 }
 if(u==='/dy-add'){tree.dy.Movies['2026']['Film Three (2026)']={'Film.Three.2026.1080p.mkv':1};tree.dy.Series['Run Show (2026)']['Season 1']['Run.Show.S01E03.mkv']=1;return res.end('ok');}
 const parts=u.split('/').filter(Boolean);const root=parts.shift();
 const n=node(root,parts);
 if(n===1){res.end('VIDEO');return;}
 if(!n){res.statusCode=404;return res.end('nf');}
 const rows=Object.keys(n).map(k=>{const d=typeof n[k]==='object';const href=encodeURIComponent(k).replace(/%26/g,'&amp;').replace(/%27/g,"'")+(d?'/':'');return `<tr><td><a href="${href}">${esc(k)}${d?'/':''}</a></td><td align="right">2024-01-01 10:00  </td><td align="right">${d?'-':'1.4G'}</td></tr>`;}).join('\n');
 res.setHeader('Content-Type','text/html');res.end(`<html><head><title>Index of /x</title></head><body><table><tr><th><a href="?C=N;O=D">Name</a></th></tr><tr><td><a href="/">Parent Directory</a></td></tr>\n${rows}</table></body></html>`);
}).listen(7791,()=>console.log('mock up'));
