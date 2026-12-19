/* Login, OneDrive, armazenamento e letras. Sem dependências externas. */
'use strict';
const AUTH='https://login.microsoftonline.com/consumers/oauth2/v2.0', GRAPH='https://graph.microsoft.com/v1.0', LRC='https://lrclib.net/api';
// Só leitura; a permissão de alterar arquivos é pedida na primeira vez que a pessoa edita uma música.
const READ='Files.Read offline_access',WRITE='Files.ReadWrite offline_access',scope=()=>LS.get('rw')?WRITE:READ;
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
async function login(write){
  const v=b64(crypto.getRandomValues(new Uint8Array(48))),state=b64(crypto.getRandomValues(new Uint8Array(16)));
  const ch=b64(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v)));
  LS.set('pkce',{v,state,rw:!!write});
  location.assign(AUTH+'/authorize?'+new URLSearchParams({client_id:LS.get('client'),response_type:'code',redirect_uri:REDIRECT,
    response_mode:'query',scope:write?WRITE:scope(),state,code_challenge:ch,code_challenge_method:'S256'}));
}
async function tokenCall(p){
  const r=await fetch(AUTH+'/token',{method:'POST',body:new URLSearchParams({client_id:LS.get('client'),scope:scope(),...p})});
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
  if(s.rw){LS.set('rw',true);finishLogin.rw=true}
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
async function graph(path,o={}){
  const url=path.startsWith('https:')?path:GRAPH+path;
  if(!url.startsWith(GRAPH+'/'))throw new Error('Endereço inesperado');
  for(let n=0;;n++){
    const r=await fetch(url,{method:o.method||'GET',body:o.body,headers:{...o.headers,Authorization:'Bearer '+await token(n===1&&graph.denied)}});
    graph.denied=r.status===401;
    if(r.ok)return r.status===204?null:r.json();
    if(o.method){const j=await r.clone().json().catch(()=>({}));const e=new Error(j.error?.message||'OneDrive respondeu com erro '+r.status);e.status=r.status;e.code=j.error?.code;
      if(r.status===403||r.status===409||r.status===412||r.status===400)throw e}
    if(n<4&&(r.status===429||r.status>=500||(r.status===401&&n===0))){if(r.status!==401)await sleep(Math.min(30,+r.headers.get('Retry-After')||2**n)*1e3);continue}
    if(r.status===401)throw new LoginNeeded('login');
    const e=new Error('OneDrive respondeu com erro '+r.status);e.status=r.status;throw e;
  }
}
async function children(id){
  const out=[];let u=id==='root'?'/me/drive/root/children?$top=200':`/me/drive/items/${encodeURIComponent(id)}/children?$top=200`;
  while(u){const j=await graph(u);out.push(...j.value);u=j['@odata.nextLink']}return out;
}
const item=async id=>{const j=await graph('/me/drive/items/'+encodeURIComponent(id));if(!j['@microsoft.graph.downloadUrl'])throw new Error('O OneDrive não liberou este arquivo');return j};
const fileUrl=async id=>(await item(id))['@microsoft.graph.downloadUrl'];
const AUDIO=/\.(mp3|m4a|aac|flac|ogg|opus|wav)$/i, base=n=>n.replace(/\.[^.]+$/,'');
function toTrack(f,path){
  const a=f.audio||{};let title=(a.title||'').trim(),artist=(a.artist||a.albumArtist||'').trim();
  if(!title){const n=base(f.name).replace(/^\d{1,3}\s*[-._]\s*/,'').replace(/^\d{2}\s+/,'').replace(/_/g,' ');const m=n.match(/^(.+?)\s+[-–]\s+(.+)$/);
    if(m){artist||=m[1].trim();title=m[2].trim()}else title=n.trim()}
  return{id:f.id,name:f.name,tag:f.cTag||'',title,artist,aa:(a.albumArtist||'').trim(),album:(a.album||'').trim(),year:a.year||0,track:a.track||0,disc:a.disc||0,dur:a.duration?a.duration/1e3:0,folder:path,img:null,lrc:null,added:Date.parse(f.createdDateTime)||0};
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
async function scan(root,onProgress,fresh){ // fresh: relê das MP3 até o que já estava guardado
  const ed=fresh?{}:await DB.get('edits').catch(()=>null)||{},keep={};
  const tracks=[],arts=[],q=[{id:root.id,path:root.name}],need=[];let busy=0,err=null;scan.arts=arts;
  await Promise.all([0,1,2,3].map(async()=>{
    while(!err&&(q.length||busy)){
      const d=q.shift();if(!d){await sleep(40);continue}
      busy++;
      try{const kids=await children(d.id),lrc=new Map(),img=coverFile(kids),ai=artistFile(kids);if(ai)arts.push({path:d.path,id:ai});
        for(const k of kids)if(k.file&&/\.lrc$/i.test(k.name))lrc.set(base(k.name).toLowerCase(),k.id);
        for(const k of kids){if(k.folder)q.push({id:k.id,path:d.path+' / '+k.name});
          else if(k.file&&AUDIO.test(k.name)){const t=toTrack(k,d.path),o=ed[k.id];if(o&&o.tag===t.tag){Object.assign(t,o.v);keep[k.id]=o}else if(changed(k)||noTags(k))need.push([t,k]);t.img=img;t.lrc=lrc.get(base(k.name).toLowerCase())||null;tracks.push(t)}}
        onProgress(tracks.length);
      }catch(e){err=e}finally{busy--}
    }}));
  if(err)throw err;
  // O OneDrive não relê as tags quando o arquivo é regravado, e às vezes nem as lê: nesses casos lê direto da MP3.
  let n=0;await Promise.all([0,1,2,3].map(async()=>{for(let j;(j=need.shift());){
    onProgress(tracks.length,++n);
    try{const [t,k]=j,v=await fileTags(k);if(v){Object.assign(t,v);keep[k.id]={tag:t.tag,v}}}catch(e){if(e instanceof LoginNeeded)throw e;console.warn(e)}}}));
  await DB.set('edits',keep).catch(()=>{}); // o OneDrive já releu as tags dos outros arquivos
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
  const r=await fetch(LRC+path+'?'+new URLSearchParams(p),{headers:{'Lrclib-Client':'Nami (uso pessoal)'}});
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

/* ---------- editar tags e nome do arquivo ---------- */
// Lê a etiqueta ID3v2 da MP3, troca só as informações pedidas e devolve o arquivo inteiro.
// As outras informações (capa embutida, gênero, letra) e o áudio ficam como estavam.
// Grava sempre na versão 2.3 com texto UTF-16, a que o Windows, o OneDrive e os sons de carro leem sem erro;
// uma etiqueta 2.4 (texto UTF-8) é convertida.
const ID3=(()=>{
  const ss=(b,p)=>(b[p]&127)<<21|(b[p+1]&127)<<14|(b[p+2]&127)<<7|b[p+3]&127,be=(b,p,n)=>{let v=0;for(let i=0;i<n;i++)v=v*256+b[p+i];return v};
  const id=(b,p,n)=>String.fromCharCode(...b.subarray(p,p+n)),ok=s=>/^[A-Z0-9]{3,4}$/.test(s);
  const unsync=b=>{const o=[];for(let i=0;i<b.length;i++){o.push(b[i]);if(b[i]===255&&b[i+1]===0)i++}return Uint8Array.from(o)};
  const OLD={TT2:'TIT2',TP1:'TPE1',TP2:'TPE2',TAL:'TALB',TYE:'TYER',TRK:'TRCK',TPA:'TPOS',TCO:'TCON',TCM:'TCOM',COM:'COMM',ULT:'USLT',PIC:'APIC'};
  function read(b){
    if(b.length<10||id(b,0,3)!=='ID3'||b[3]<2||b[3]>4)return{ver:3,frames:[],end:0};
    const ver=b[3],fl=b[5],size=ss(b,6),end=Math.min(b.length,10+size+(ver===4&&fl&16?10:0));
    let t=b.subarray(10,10+size),p=0;const frames=[];
    if(fl&128&&ver<4)t=unsync(t);
    if(fl&64&&ver>2)p=ver===3?4+be(t,0,4):ss(t,0);
    while(p+(ver===2?6:10)<=t.length&&t[p]){
      const n=ver===2?3:4,f=id(t,p,n);if(!ok(f))break;
      let sz=ver===2?be(t,p+3,3):ver===3?be(t,p+4,4):ss(t,p+4);
      if(ver===4){const raw=be(t,p+4,4),nx=q=>q>=t.length||!t[q]||ok(id(t,q,4));if(raw!==sz&&!nx(p+10+sz)&&nx(p+10+raw))sz=raw} // gravadores que erram o tamanho na v2.4
      const h=ver===2?6:10,d=t.subarray(p+h,p+h+sz);p+=h+sz;
      if(ver===2){const m=OLD[f];if(!m)continue;
        if(m==='APIC'){const fm=id(d,1,3).toUpperCase();frames.push({id:m,fl:[0,0],data:Uint8Array.from([d[0],...new TextEncoder().encode(fm==='PNG'?'image/png':'image/jpeg'),0,...d.subarray(4)])})}
        else frames.push({id:m,fl:[0,0],data:d})}
      else frames.push({id:f,fl:[t[p-sz-2],t[p-sz-1]],data:d});
    }
    return{ver:ver===2?3:ver,frames,end};
  }
  const utf16=s=>{const o=[1,255,254];for(let i=0;i<s.length;i++){const u=s.charCodeAt(i);o.push(u&255,u>>8)}return Uint8Array.from(o)};
  const enc=(v,s)=>v===4?Uint8Array.from([3,...new TextEncoder().encode(s)]):utf16(s);
  const size=(v,n)=>v===4?[n>>21&127,n>>14&127,n>>7&127,n&127]:[n>>>24&255,n>>16&255,n>>8&255,n&255];
  // Converte um quadro da v2.4 para a v2.3. Devolve null para descartar o que a v2.3 não aceita.
  const u8=b=>new TextDecoder().decode(b),cut=(b,p)=>{let i=p;while(i<b.length&&b[i])i++;return[b.subarray(p,i),i+1]};
  const u16=s=>utf16(s).subarray(1),Z=[0,0];
  const T24={TDRC:'TYER',TDOR:'TORY'};
  function to23(f){
    let d=f.data,id=f.id;const g=f.fl[1]||0;
    if(g&12)return null;                        // comprimido ou criptografado
    if(g&1)d=d.subarray(4);if(g&2)d=unsync(d);  // tamanho extra / dessincronização do quadro
    if(id in T24){const y=frameText(d).slice(0,4);return /^\d{4}$/.test(y)?{id:T24[id],fl:[0,0],data:utf16(y)}:null}
    if(id==='TIPL'||id==='TMCL')return null;
    if(d[0]!==3)return{id,fl:[0,0],data:d};      // já está em Latin-1 ou UTF-16
    const r=d.subarray(1),out=(...p)=>({id,fl:[0,0],data:Uint8Array.from([1,...p.flatMap(x=>[...x])])});
    if(id==='TXXX'){const [a,n]=cut(r,0);return out(u16(u8(a)),Z,u16(u8(r.subarray(n)).split('\0')[0]))}
    if(id[0]==='T')return out(u16(u8(r).replace(/\0+$/,'').split('\0').join('/')));
    if(id==='COMM'||id==='USLT'){const [a,n]=cut(r,3);return out(r.subarray(0,3),u16(u8(a)),Z,u16(u8(r.subarray(n))))}
    if(id==='WXXX'){const [a,n]=cut(r,0);return out(u16(u8(a)),Z,r.subarray(n))}
    if(id==='APIC'){const [m,n]=cut(r,0),[a,k]=cut(r,n+1);return out(m,[0,r[n]],u16(u8(a)),Z,r.subarray(k))}
    return null;                                 // outro quadro com UTF-8 que a v2.3 não entende
  }
  const latin=(s,n)=>{const o=new Uint8Array(n);[...s.normalize('NFD').replace(/[̀-ͯ]/g,'')].slice(0,n).forEach((c,i)=>{const u=c.charCodeAt(0);o[i]=u<256?u:63});return o};
  // vals: {title,artist,aa,album,year,track,disc}; só as chaves presentes mudam; texto vazio apaga a informação.
  function write(b,vals){
    const T=read(b),v=3,YEAR='TYER';
    if(T.ver===4)T.frames=T.frames.map(to23).filter(Boolean);
    const
      of=(id,x)=>{if(x===undefined||!x)return x===undefined?undefined:'';const f=T.frames.find(y=>y.id===id),tot=f&&frameText(f.data).match(/\/\s*\d+/);return String(x)+(tot?tot[0].replace(/\s/g,''):'')}, // mantém o "/12" do total
      set={TIT2:vals.title,TPE1:vals.artist,TPE2:vals.aa,TALB:vals.album,TRCK:of('TRCK',vals.track),TPOS:of('TPOS',vals.disc),[YEAR]:vals.year===undefined?undefined:vals.year?String(vals.year):''};
    let fr=T.frames.filter(f=>!(f.id in set&&set[f.id]!==undefined)&&!(vals.year!==undefined&&(f.id==='TYER'||f.id==='TDRC')));
    const add=Object.entries(set).filter(([,x])=>x).map(([k,x])=>({id:k,fl:[0,0],data:enc(v,x)}));
    fr=[...add,...fr];
    const parts=fr.map(f=>Uint8Array.from([...new TextEncoder().encode(f.id),...size(v,f.data.length),...f.fl])).flatMap((h,i)=>[h,fr[i].data]);
    const body=parts.reduce((n,x)=>n+x.length,0),pad=Math.max(1024,T.end-10-body),tot=body+pad;
    let audio=b.subarray(T.end);
    if(audio.length>=128&&id(audio,audio.length-128,3)==='TAG'){ // etiqueta antiga (ID3v1) no fim do arquivo
      audio=audio.slice();const o=audio.length-128;
      for(const [k,at,n] of [['title',3,30],['artist',33,30],['album',63,30],['year',93,4]])if(vals[k]!==undefined)audio.set(latin(String(vals[k]||''),n),o+at);
      if(vals.track!==undefined&&(!audio[o+125]||!audio[o+126]))audio.set([0,Math.min(255,+vals.track||0)],o+125); // faixa da ID3v1.1
    }
    const out=new Uint8Array(10+tot+audio.length);
    out.set([73,68,51,v,0,0,tot>>21&127,tot>>14&127,tot>>7&127,tot&127]);let p=10;for(const x of parts){out.set(x,p);p+=x.length}
    out.set(audio,10+tot);return out;
  }
  return{read,write};
})();
// Troca as informações dentro do arquivo no OneDrive. Devolve o item atualizado.
async function retag(id,vals){
  const it=await item(id),r=await fetch(it['@microsoft.graph.downloadUrl']);
  if(!r.ok)throw new Error('Não deu para baixar o arquivo ('+r.status+')');
  const b=new Uint8Array(await r.arrayBuffer());
  if(b.length!==it.size)throw new Error('O arquivo veio incompleto. Tente de novo.');
  const out=ID3.write(b,vals);
  return graph(`/me/drive/items/${encodeURIComponent(id)}/content`,{method:'PUT',body:new Blob([out],{type:'audio/mpeg'}),headers:{'Content-Type':'audio/mpeg','If-Match':it.eTag}});
}
// MP3 alterada depois de ir para o OneDrive (pelo Nami ou por outro programa).
const changed=k=>/\.mp3$/i.test(k.name)&&Date.parse(k.lastModifiedDateTime)-Date.parse(k.createdDateTime)>6e4;
// MP3 em que o OneDrive não conseguiu ler artista nem título: o Nami lê as tags direto do arquivo, como o Mp3tag.
const noTags=k=>/\.mp3$/i.test(k.name)&&!(k.audio&&(k.audio.artist||k.audio.albumArtist||k.audio.title));
async function firstBytes(url,n){ // primeiros n bytes do arquivo
  const r=await fetch(url,{headers:{Range:'bytes=0-'+(n-1)}});if(!r.ok)throw new Error('Leitura '+r.status);
  const rd=r.body.getReader(),out=new Uint8Array(n);let p=0;
  while(p<n){const {done,value}=await rd.read();if(done)break;const c=value.subarray(0,n-p);out.set(c,p);p+=c.length}
  rd.cancel().catch(()=>{});return out.subarray(0,p);
}
function frameText(d){
  const e=d[0],b=d.subarray(1);let s;
  if(e===0)s=String.fromCharCode(...b);else if(e===3)s=new TextDecoder().decode(b);
  else{let le=e===1,q=b;if(e===1&&q[0]===254&&q[1]===255){le=false;q=q.subarray(2)}else if(e===1&&q[0]===255&&q[1]===254)q=q.subarray(2);
    const o=[];for(let i=0;i+1<q.length;i+=2)o.push(le?q[i]|q[i+1]<<8:q[i]<<8|q[i+1]);s=String.fromCharCode(...o)}
  return s.split('\0')[0].replace(/^\uFEFF/,'').trim();
}
// Duração da MP3 pelo primeiro quadro de áudio: cabeçalho Xing/Info/VBRI (VBR) ou taxa fixa × tamanho do arquivo.
function mp3Dur(b,p,size){
  while(p<b.length&&!b[p])p++;                                          // espaços depois da etiqueta
  for(const lim=Math.min(b.length-4,p+4096);p<lim&&!(b[p]===255&&(b[p+1]&224)===224);p++);
  if(p+4>b.length)return 0;
  const v=b[p+1]>>3&3,l=b[p+1]>>1&3,bi=b[p+2]>>4,si=b[p+2]>>2&3,mono=(b[p+3]>>6)===3,m1=v===3;
  if(l!==1||v===1||si===3||!bi||bi===15)return 0;                     // só MPEG camada III
  const sr=[44100,48000,32000][si]/(m1?1:v===2?2:4),spf=m1?1152:576;
  const kb=(m1?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bi];
  const be=q=>(b[q]<<24|b[q+1]<<16|b[q+2]<<8|b[q+3])>>>0,tx=(q,n)=>String.fromCharCode(...b.subarray(q,q+n));
  const x=p+4+(m1?(mono?17:32):(mono?9:17));
  if(x+12<=b.length&&/^(Xing|Info)$/.test(tx(x,4))&&b[x+7]&1)return be(x+8)*spf/sr;
  if(p+36+18<=b.length&&tx(p+36,4)==='VBRI')return be(p+36+14)*spf/sr;
  return (size-p)*8/(kb*1000);
}
async function fileTags(k){
  const url=k['@microsoft.graph.downloadUrl']||await fileUrl(k.id);
  let b=await firstBytes(url,262144);const id3=b.length>=10&&String.fromCharCode(b[0],b[1],b[2])==='ID3';
  const need=id3?10+((b[6]&127)<<21|(b[7]&127)<<14|(b[8]&127)<<7|b[9]&127)+4096:0;
  if(need>b.length&&b.length===262144)b=await firstBytes(url,Math.min(need,8<<20));
  const T=id3?ID3.read(b):{frames:[],end:0},g=id=>{const f=T.frames.find(x=>x.id===id);return f?frameText(f.data):''};
  const dur=k.audio?.duration?0:Math.round(mp3Dur(b,T.end,k.size||0)),o=dur?{dur}:{};
  if(!T.frames.length)return dur?o:null;
  const a={title:g('TIT2'),artist:g('TPE1'),albumArtist:g('TPE2'),album:g('TALB'),year:+(g('TDRC')||g('TYER')).slice(0,4)||0,track:parseInt(g('TRCK'))||0,disc:parseInt(g('TPOS'))||0};
  const t=toTrack({...k,audio:a},'');return{...o,title:t.title,artist:t.artist,aa:t.aa,album:t.album,year:t.year,track:t.track,disc:t.disc};
}
const BADNAME=/[\\/:*?"<>|]|^\s|[\s.]$/;
const rename=(id,name)=>graph('/me/drive/items/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({name,'@microsoft.graph.conflictBehavior':'fail'}),headers:{'Content-Type':'application/json'}});
