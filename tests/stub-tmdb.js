const real=global.fetch;
const det=(id,t,extra)=>Object.assign({id,title:t,name:t,poster_path:'/p'+id+'.jpg',backdrop_path:'/b.jpg',overview:'ov '+t,genres:[{name:'Drama'}],credits:{cast:[],crew:[]},videos:{results:[]},external_ids:{},recommendations:{results:[]},release_dates:{results:[]},content_ratings:{results:[]},original_language:'hi'},extra||{});
global.fetch=async(u,o)=>{u=String(u);
 if(u.includes('api.themoviedb.org')){let j={};
  if(u.includes('/search/movie')){const q=decodeURIComponent(u.split('query=')[1].split('&')[0]);j={results:q.startsWith('Hotel Rwanda')?[{id:205,title:'Hotel Rwanda',release_date:'2004-12-22',poster_path:'/h.jpg'}]:q.startsWith('Avengers Endgame')?[{id:299534,title:'Avengers Endgame',release_date:'2019-04-24',poster_path:'/a.jpg'}]:q.startsWith('Bhooth Bangla')?[{id:1239134,title:'Bhooth Bangla',release_date:'2026-04-16',poster_path:'/x.jpg'}]:[]};}
  else if(u.includes('/search/tv')){const q=decodeURIComponent(u.split('query=')[1].split('&')[0]);j={results:q.startsWith('Show A')?[{id:500,name:'Show A',first_air_date:'2020-01-01',poster_path:'/s.jpg'}]:q.startsWith('Charitraheen')?[{id:600,name:'Charitraheen',first_air_date:'2018-01-01',poster_path:'/c.jpg'}]:[]};}
  else {const m=u.match(/\/(movie|tv)\/(\d+)/);if(m&&!u.includes('/season/'))j=det(+m[2],'T'+m[2]);else j={episodes:[]};}
  return {ok:true,status:200,json:async()=>j,text:async()=>JSON.stringify(j)};}
 if(u.includes('api.tvmaze.com'))return {ok:true,status:200,json:async()=>[]};
 return real(u,o);};
