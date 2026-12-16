/* Login, OneDrive, armazenamento e letras. Sem dependências externas. */
'use strict';
const AUTH='https://login.microsoftonline.com/consumers/oauth2/v2.0', GRAPH='https://graph.microsoft.com/v1.0', LRC='https://lrclib.net/api';
const SCOPE='Files.Read offline_access';
const REDIRECT=location.origin+location.pathname.replace(/index\.html$/,'');
const LS={get:(k,d=null)=>{try{const v=localStorage.getItem('verso.'+k);return v===null?d:JSON.parse(v)}catch{return d}},
  set:(k,v)=>{try{localStorage.setItem('verso.'+k,JSON.stringify(v))}catch{}},del:k=>{try{localStorage.removeItem('verso.'+k)}catch{}}};
class LoginNeeded extends Error{}

/* ---------- banco local ---------- */
const DB={open(){return this.p??=new Promise((ok,no)=>{const r=indexedDB.open('verso',1);
    r.onupgradeneeded=()=>{r.result.createObjectStore('kv')};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)})},
  async run(mode,fn){const d=await this.open();return new Promise((ok,no)=>{const t=d.transaction('kv',mode),q=fn(t.objectStore('kv'));
    t.oncomplete=()=>ok(q.result);t.onerror=t.onabort=()=>no(t.error)})},
  get(k){return this.run('readonly',s=>s.get(k))},set(k,v){return this.run('readwrite',s=>s.put(v,k))},clear(){return this.run('readwrite',s=>s.clear())}};

/* ---------- login (código de autorização + PKCE) ---------- */
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function login(){
  const v=b64(crypto.getRandomValues(new Uint8Array(48))),state=b64(crypto.getRandomValues(new Uint8Array(16)));
  const ch=b64(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v)));
  LS.set('pkce',{v,state});
  location.assign(AUTH+'/authorize?'+new URLSearchParams({client_id:LS.get('client'),response_type:'code',redirect_uri:REDIRECT,
    response_mode:'query',scope:SCOPE,state,code_challenge:ch,code_challenge_method:'S256'}));
}
async function tokenCall(p){
  const r=await fetch(AUTH+'/token',{method:'POST',body:new URLSearchParams({client_id:LS.get('client'),scope:SCOPE,...p})});
  const j=await r.json().catch(()=>({}));
  if(!r.ok){const e=new Error(j.error_description||('Erro '+r.status));e.code=j.error;throw e}
  const old=LS.get('tok')||{};
  LS.set('tok',{at:j.access_token,exp:Date.now()+(j.expires_in-120)*1e3,rt:j.refresh_token||old.rt,born:p.grant_type==='authorization_code'?Date.now():old.born});
}
async function finishLogin(){ // true se acabou de voltar da tela da Microsoft
  const q=new URLSearchParams(location.search);if(!q.has('code')&&!q.has('error'))return false;
  const s=LS.get('pkce');LS.del('pkce');history.replaceState(null,'',REDIRECT);
  if(q.has('error'))throw new Error(q.get('error_description')||q.get('error'));
  if(!s||s.state!==q.get('state'))throw new Error('O login não foi reconhecido. Tente de novo.');
  await tokenCall({grant_type:'authorization_code',code:q.get('code'),redirect_uri:REDIRECT,code_verifier:s.v});return true;
}
let refreshing=null;
async function token(force){
  const t=LS.get('tok');if(!t)throw new LoginNeeded('login');
  if(!force&&t.exp>Date.now())return t.at;
  refreshing??=tokenCall({grant_type:'refresh_token',refresh_token:t.rt}).catch(e=>{if(e.code)throw new LoginNeeded(e.message);throw e}).finally(()=>{refreshing=null});
  await refreshing;return LS.get('tok').at;
}
const loginAge=()=>Date.now()-(LS.get('tok')?.born||0);

/* ---------- OneDrive ---------- */
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function graph(path){
  const url=path.startsWith('https:')?path:GRAPH+path;
  if(!url.startsWith(GRAPH+'/'))throw new Error('Endereço inesperado');
  for(let n=0;;n++){
    const r=await fetch(url,{headers:{Authorization:'Bearer '+await token(n===1&&graph.denied)}});
    graph.denied=r.status===401;
    if(r.ok)return r.json();
    if(n<4&&(r.status===429||r.status>=500||(r.status===401&&n===0))){if(r.status!==401)await sleep(Math.min(30,+r.headers.get('Retry-After')||2**n)*1e3);continue}
    if(r.status===401)throw new LoginNeeded('login');
    const e=new Error('OneDrive respondeu com erro '+r.status);e.status=r.status;throw e;
  }
}
async function children(id){
  const out=[];let u=id==='root'?'/me/drive/root/children?$top=200':`/me/drive/items/${encodeURIComponent(id)}/children?$top=200`;
  while(u){const j=await graph(u);out.push(...j.value);u=j['@odata.nextLink']}return out;
}
const fileUrl=async id=>{const j=await graph('/me/drive/items/'+encodeURIComponent(id));const u=j['@microsoft.graph.downloadUrl'];if(!u)throw new Error('O OneDrive não liberou este arquivo');return u};
const AUDIO=/\.(mp3|m4a|aac|flac|ogg|opus|wav)$/i, base=n=>n.replace(/\.[^.]+$/,'');
function toTrack(f,path){
  const a=f.audio||{};let title=(a.title||'').trim(),artist=(a.artist||a.albumArtist||'').trim();
  if(!title){const n=base(f.name).replace(/^\d{1,3}\s*[-._]\s*/,'').replace(/^\d{2}\s+/,'').replace(/_/g,' ');const m=n.match(/^(.+?)\s+[-–]\s+(.+)$/);
    if(m){artist||=m[1].trim();title=m[2].trim()}else title=n.trim()}
  return{id:f.id,title,artist,aa:(a.albumArtist||'').trim(),album:(a.album||'').trim(),year:a.year||0,track:a.track||0,disc:a.disc||0,dur:a.duration?a.duration/1e3:0,folder:path,img:null,lrc:null};
}
// Capa salva na pasta do álbum (o Picard grava cover.jpg). Fotos soltas em pastas cheias de imagens são ignoradas.
function coverFile(kids){
  const im=kids.filter(k=>k.file&&/\.(jpe?g|png|webp)$/i.test(k.name)&&!/^(artist|artista|fanart)\./i.test(k.name));
  return(im.find(k=>/^(cover|folder|front|capa|frente)\b/i.test(k.name))||im.find(k=>/albumart.*large|^album/i.test(k.name))||im.find(k=>/albumart/i.test(k.name))||(im.length<=2?im[0]:null))?.id||null;
}
// Miniatura que o OneDrive gera: para MP3 é a capa gravada nas tags; para imagem, a própria imagem.
async function thumbUrl(id){
  try{const j=await graph(`/me/drive/items/${encodeURIComponent(id)}/thumbnails`),t=j.value?.[0];return(t?.large||t?.medium)?.url||null}
  catch(e){if(e.status===404)return null;throw e}
}
// Foto do artista salva na pasta dele (artist.jpg, como no Kodi e no Plex): tem prioridade sobre a da internet.
const artistFile=kids=>kids.find(k=>k.file&&/^(artist|artista|fanart)\.(jpe?g|png|webp)$/i.test(k.name))?.id||null;
async function scan(root,onProgress){
  const tracks=[],arts=[],q=[{id:root.id,path:root.name}];let busy=0,err=null;scan.arts=arts;
  await Promise.all([0,1,2,3].map(async()=>{
    while(!err&&(q.length||busy)){
      const d=q.shift();if(!d){await sleep(40);continue}
      busy++;
      try{const kids=await children(d.id),lrc=new Map(),img=coverFile(kids),ai=artistFile(kids);if(ai)arts.push({path:d.path,id:ai});
        for(const k of kids)if(k.file&&/\.lrc$/i.test(k.name))lrc.set(base(k.name).toLowerCase(),k.id);
        for(const k of kids){if(k.folder)q.push({id:k.id,path:d.path+' / '+k.name});
          else if(k.file&&AUDIO.test(k.name)){const t=toTrack(k,d.path);t.img=img;t.lrc=lrc.get(base(k.name).toLowerCase())||null;tracks.push(t)}}
        onProgress(tracks.length);
      }catch(e){err=e}finally{busy--}
    }}));
  if(err)throw err;
  const c=new Intl.Collator('pt-BR',{sensitivity:'base',numeric:true});
  return tracks.sort((a,b)=>c.compare(a.title,b.title)||c.compare(a.artist,b.artist));
}

/* ---------- fotos de artistas ---------- */
// TheAudioDB (fotos de divulgação feitas pela comunidade); se não achar, a foto do verbete na Wikipédia.
// A chave gratuita aceita 30 consultas por minuto: as buscas saem uma de cada vez, com intervalo.
const ADB='https://www.theaudiodb.com/api/v1/json/123/search.php?s=';
let adbNext=0;
async function audioDb(name){
  for(let n=0;n<3;n++){
    const w=Math.max(0,adbNext-Date.now());adbNext=Math.max(Date.now(),adbNext)+2100;if(w)await sleep(w);
    const r=await fetch(ADB+encodeURIComponent(name));
    if(r.status===429){adbNext=Date.now()+3e4;continue}
    if(!r.ok)throw new Error('TheAudioDB '+r.status);
    const l=(await r.json().catch(()=>null))?.artists||[],a=l.find(x=>norm(x.strArtist)===norm(name))||(l.length===1?l[0]:null);
    if(!a?.strArtistThumb&&!a?.strArtistFanart)return null;
    const th=a.strArtistThumb,fa=a.strArtistFanart||a.strArtistFanart2;
    return{thumb:th?th+'/medium':fa+'/medium',fan:fa||th,src:'TheAudioDB'};
  }
  throw new Error('TheAudioDB ocupado');
}
const MUSICAL=/\b(band|banda|grupo|group|cantor|cantora|singer|songwriter|compositor|compositora|músic|music|rapper|duo|dupla|trio|orquestra|orchestra|DJ|pianist|guitarr|guitarist|violonista|sambista|instrumentist|vocalist|conjunto|ensemble|artista)/i;
async function wikiPhoto(name){
  for(const lang of ['pt','en']){
    const r=await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g,'_'))}`);
    if(r.status===404)continue;if(!r.ok)throw new Error('Wikipédia '+r.status);
    const j=await r.json();if(j.type!=='standard'||!MUSICAL.test((j.description||'')+' '+(j.extract||'').slice(0,200)))continue;
    const o=j.originalimage,t=j.thumbnail?.source;if(!o&&!t)continue;
    const big=o&&Math.max(o.width,o.height)<=2200?o.source:t;return{thumb:t||big,fan:big,src:'Wikipédia'};
  }
  return null;
}
const NOPHOTO=/^(v[aá]rios|various|artista desconhecido|unknown|diversos)/i;
async function artistPhoto(name){if(NOPHOTO.test(name))return null;return await audioDb(name)||await wikiPhoto(name)}

/* ---------- capa e ano do álbum ---------- */
// Primeiro o TheAudioDB; se não achar, o MusicBrainz com as capas do Cover Art Archive (1 consulta por segundo).
const albumName=s=>s.replace(/\s*[([][^)\]]*[)\]]\s*/g,' ').replace(/\s+/g,' ').trim()||s;
async function adbAlbum(artist,album){
  for(let n=0;n<3;n++){
    const w=Math.max(0,adbNext-Date.now());adbNext=Math.max(Date.now(),adbNext)+2100;if(w)await sleep(w);
    const r=await fetch('https://www.theaudiodb.com/api/v1/json/123/searchalbum.php?'+new URLSearchParams({s:artist,a:album}));
    if(r.status===429){adbNext=Date.now()+3e4;continue}
    if(r.status===404)return null;if(!r.ok)throw new Error('TheAudioDB '+r.status);
    const l=(await r.json().catch(()=>null))?.album||[],a=l.find(x=>norm(x.strAlbum)===norm(album))||l[0];
    if(!a)return null;
    return{img:a.strAlbumThumb?a.strAlbumThumb+'/medium':null,year:+a.intYearReleased||0};
  }
  throw new Error('TheAudioDB ocupado');
}
let mbNext=0;
async function mbAlbum(artist,album){
  const w=Math.max(0,mbNext-Date.now());mbNext=Math.max(Date.now(),mbNext)+1200;if(w)await sleep(w);
  const q=v=>'"'+v.replace(/[\\"]/g,' ')+'"';
  const r=await fetch('https://musicbrainz.org/ws/2/release-group/?'+new URLSearchParams({query:'releasegroup:'+q(album)+(artist?' AND artist:'+q(artist):''),fmt:'json',limit:'5'}));
  if(!r.ok)throw new Error('MusicBrainz '+r.status);
  const g=((await r.json())['release-groups']||[]).find(x=>x.score>=90&&norm(x.title)===norm(album));
  if(!g)return null;
  return{img:'https://coverartarchive.org/release-group/'+g.id+'/front-500',year:+(g['first-release-date']||'').slice(0,4)||0};
}
async function albumOnline(artist,album){
  if(NOPHOTO.test(artist||''))artist='';album=albumName(album);if(!album)return null;
  let o=artist?await adbAlbum(artist,album).catch(e=>{console.warn(e);return null}):null;
  if(!o?.img||!o.year){const m=await mbAlbum(artist,album).catch(e=>{if(!o)throw e;return null});if(m)o={img:o?.img||m.img,year:o?.year||m.year}}
  return o&&(o.img||o.year)?o:null;
}

/* ---------- letras ---------- */
function parseLrc(txt){
  const out=[];let off=0;
  for(const l of txt.replace(/^﻿/,'').split(/\r?\n/)){
    const o=l.match(/^\[offset:\s*([+-]?\d+)\s*\]/i);if(o){off=+o[1]/1e3;continue}
    const st=[...l.matchAll(/\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];if(!st.length)continue;
    const text=l.replace(/\[[^\]]*\]/g,'').replace(/<\d+:\d+(?:[.:]\d+)?>/g,'').trim();
    for(const m of st)out.push({t:Math.max(0,+m[1]*60+ +m[2]+(m[3]?+('0.'+m[3]):0)-off),text});
  }
  return out.sort((a,b)=>a.t-b.t);
}
const norm=s=>(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const clean=s=>s.replace(/\s*[([][^)\]]*(remaster|official|oficial|audio|video|clipe|lyric|letra|explicit|bonus)[^)\]]*[)\]]/gi,'').replace(/\s+-\s+.*remaster.*$/i,'').trim()||s;
async function lrclib(path,p){
  const r=await fetch(LRC+path+'?'+new URLSearchParams(p),{headers:{'Lrclib-Client':'Verso (uso pessoal)'}});
  if(r.status===404)return null;if(!r.ok)throw new Error('Serviço de letras fora do ar ('+r.status+')');return r.json();
}
const fromApi=j=>({synced:j.syncedLyrics||null,plain:j.plainLyrics||null,instrumental:!!j.instrumental,src:'LRCLIB'});
const searchLyrics=q=>lrclib('/search',{q});
async function findLyrics(t,dur){
  const key='lyr:'+t.id,c=await DB.get(key).catch(()=>null);
  if(c&&(c.manual||!(t.lrc&&c.lrcId!==t.lrc))&&!(c.miss&&Date.now()-c.miss>7*864e5))return c;
  const keep=async v=>{v.offset=c?.offset||0;await DB.set(key,v).catch(()=>{});return v};
  if(t.lrc)try{const r=await fetch(await fileUrl(t.lrc));if(r.ok){const x=await r.text();return keep(parseLrc(x).length?{synced:x,lrcId:t.lrc,src:'arquivo .lrc'}:{plain:x,lrcId:t.lrc,src:'arquivo .lrc'})}}catch(e){if(e instanceof LoginNeeded)throw e}
  const title=clean(t.title),d=Math.round(dur||t.dur||0);let hit=null;
  if(t.artist&&t.album&&d)hit=await lrclib('/get',{track_name:title,artist_name:t.artist,album_name:t.album,duration:d});
  if(!hit||(!hit.syncedLyrics&&!hit.instrumental)){
    const list=(await lrclib('/search',t.artist?{track_name:title,artist_name:t.artist}:{q:title}))||[];
    const score=x=>{const a=norm(x.trackName)===norm(title)?2:0,b=t.artist&&(norm(x.artistName).includes(norm(t.artist))||norm(t.artist).includes(norm(x.artistName)))?2:0;
      const gap=d&&x.duration?Math.abs(x.duration-d):5;return{x,ok:a&&(b||!t.artist)&&(t.artist?gap<=8:d&&gap<=2),s:a+b+(x.syncedLyrics?3:0)-gap/3}};
    const best=list.map(score).filter(o=>o.ok).sort((a,b)=>b.s-a.s)[0];
    if(best&&(!hit||best.x.syncedLyrics))hit=best.x;
  }
  return keep(hit?fromApi(hit):{miss:Date.now()});
}
