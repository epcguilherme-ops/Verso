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
// O andamento fica guardado no aparelho ('scan'): se o app fechar ou a internet cair no meio, a próxima leitura continua de onde parou.
const savedScan=async id=>{const cp=await DB.get('scan').catch(()=>null);return cp&&cp.root===id&&Date.now()-cp.at<3*864e5?cp:null};
async function scan(root,onProgress,{fresh,first,onList}={}){ // fresh: relê das MP3 até o que já estava guardado; onList: a lista ficou pronta, faltam só tags
  const cp=await savedScan(root.id);
  const {at,tracks,arts,q,need,keep}=cp||{at:Date.now(),tracks:[],arts:[],q:[{id:root.id,path:root.name}],need:[],keep:{}};
  first=cp?cp.first:!!first;fresh=cp?cp.fresh:!!fresh;scan.arts=arts;
  const ed=fresh?{}:await DB.get('edits').catch(()=>null)||{},busy=new Set();let err=null,saved=Date.now();
  // O que está em andamento volta para a fila; o endereço de download vence em 1 hora e não é guardado.
  const save=()=>{saved=Date.now();const wip=[...busy],dirs=wip.filter(x=>!Array.isArray(x)),tags=wip.filter(Array.isArray);
    return DB.set('scan',{root:root.id,at,first,fresh,tracks,arts,keep,q:[...dirs,...q],need:[...tags,...need].map(([t,k])=>[t,{id:k.id,name:k.name,size:k.size,audio:k.audio}])}).catch(()=>{})};
  if(!cp)await save();
  const tick=()=>{if(Date.now()-saved>1e4)save()};
  await Promise.all([0,1,2,3].map(async()=>{
    while(!err&&(q.length||busy.size)){
      const d=q.shift();if(!d){await sleep(40);continue}
      busy.add(d);
      try{const kids=await children(d.id),lrc=new Map(),img=coverFile(kids),ai=artistFile(kids);busy.delete(d);if(ai)arts.push({path:d.path,id:ai});
        for(const k of kids)if(k.file&&/\.lrc$/i.test(k.name))lrc.set(base(k.name).toLowerCase(),k.id);
        for(const k of kids){if(k.folder)q.push({id:k.id,path:d.path+' / '+k.name});
          else if(k.file&&AUDIO.test(k.name)){const t=toTrack(k,d.path),o=ed[k.id];if(o&&o.tag===t.tag){Object.assign(t,o.v);keep[k.id]=o}else if(changed(k)||noTags(k))need.push([t,k]);t.img=img;t.lrc=lrc.get(base(k.name).toLowerCase())||null;tracks.push(t)}}
        onProgress(tracks.length);tick();
      }catch(e){err??=e;if(busy.delete(d))q.unshift(d)}
    }}));
  if(err){await save();throw err}
  const c=new Intl.Collator('pt-BR',{sensitivity:'base',numeric:true}),sort=()=>tracks.sort((a,b)=>c.compare(a.title,b.title)||c.compare(a.artist,b.artist));
  if(need.length){await save();await onList?.(sort())}
  // O OneDrive não relê as tags quando o arquivo é regravado, e às vezes nem as lê: nesses casos lê direto da MP3.
  const total=need.length,again=new Set();let n=0;await Promise.all([0,1,2,3].map(async()=>{for(let j;!err&&(j=need.shift());){
    busy.add(j);n=Math.max(n,total-need.length);onProgress(tracks.length,n,total);
    try{const [t,k]=j,v=await fileTags(k);if(v){Object.assign(t,v);keep[k.id]={tag:t.tag,v}}}
    catch(e){// Falha de rede: se o OneDrive responde, o problema foi só neste arquivo (tenta mais uma vez e segue); senão para, e continua depois.
      const net=e instanceof TypeError?await graph('/me/drive/root?$select=id').then(()=>null,x=>x):null;
      if(e instanceof LoginNeeded||net){err??=net||e;need.unshift(j)}else if(e instanceof TypeError&&!again.has(j)){again.add(j);need.unshift(j)}else console.warn(e)}
    busy.delete(j);tick()}}));
  if(err){await save();throw err}
  // Músicas editadas no Nami durante a leitura: vale a edição, não o que tinha sido lido antes dela.
  const cur=await DB.get('edits').catch(()=>null)||{};for(const t of tracks){const o=cur[t.id];if(o?.at>at){Object.assign(t,o.v,{tag:o.tag});keep[t.id]=o}}
  await DB.set('edits',keep).catch(()=>{}); // o OneDrive já releu as tags dos outros arquivos
  return sort();
}

/* ---------- fotos de artistas ---------- */
// TheAudioDB (fotos de divulgação feitas pela comunidade); se não achar, a foto do verbete na Wikipédia.
// A chave gratuita aceita 30 consultas por minuto: as buscas saem uma de cada vez, com intervalo.
const ADB='https://www.theaudiodb.com/api/v1/json/123/search.php?s=';
let adbNext=0;
async function adbJson(url){ // TheAudioDB com intervalo entre consultas (30 por minuto)
  for(let n=0;n<3;n++){
    const w=Math.max(0,adbNext-Date.now());adbNext=Math.max(Date.now(),adbNext)+2100;if(w)await sleep(w);
    const r=await fetch(url);
    if(r.status===429){adbNext=Date.now()+3e4;continue}
    if(r.status===404)return null;if(!r.ok)throw new Error('TheAudioDB '+r.status);
    return await r.json().catch(()=>null);
  }
  throw new Error('TheAudioDB ocupado');
}
async function adbArtist(name){const l=(await adbJson(ADB+encodeURIComponent(name)))?.artists||[];return l.find(x=>norm(x.strArtist)===norm(name))||(l.length===1?l[0]:null)}
async function audioDb(name){
  const a=await adbArtist(name);
  if(!a?.strArtistThumb&&!a?.strArtistFanart)return null;
  const th=a.strArtistThumb,fa=a.strArtistFanart||a.strArtistFanart2;
  return{thumb:th?th+'/medium':fa+'/medium',fan:fa||th,src:'TheAudioDB'};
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
async function artistPhoto(name){if(NOPHOTO.test(name))return null;return await audioDb(name)||await wikiPhoto(name)||await wikidataPhoto(name,true).catch(()=>null)}

/* ---------- capa e ano do álbum ---------- */
// Primeiro o TheAudioDB; se não achar, o MusicBrainz com as capas do Cover Art Archive (1 consulta por segundo).
const albumName=s=>s.replace(/\s*[([][^)\]]*[)\]]\s*/g,' ').replace(/\s+/g,' ').trim()||s;
async function adbAlbumRaw(artist,album){const l=(await adbJson('https://www.theaudiodb.com/api/v1/json/123/searchalbum.php?'+new URLSearchParams({s:artist,a:album})))?.album||[];
  return l.find(x=>norm(x.strAlbum)===norm(album))||l[0]||null}
async function adbAlbum(artist,album){
  const a=await adbAlbumRaw(artist,album);if(!a)return null;
  return{img:a.strAlbumThumb?a.strAlbumThumb+'/medium':null,year:+a.intYearReleased||0};
}
let mbNext=0;
async function mbAlbum(artist,album){
  const j=await mbGet('release-group/?'+new URLSearchParams({query:'releasegroup:'+mbq(album)+(artist?' AND artist:'+mbq(artist):''),fmt:'json',limit:'5'}),true);
  const g=(j['release-groups']||[]).find(x=>x.score>=90&&squash(x.title)===squash(album));
  if(!g)return null;
  return{img:'https://coverartarchive.org/release-group/'+g.id+'/front-500',year:+(g['first-release-date']||'').slice(0,4)||0};
}
async function albumOnline(artist,album){
  if(NOPHOTO.test(artist||''))artist='';album=albumName(album);if(!album)return null;
  let o=artist?await adbAlbum(artist,album).catch(e=>{console.warn(e);return null}):null;
  if(!o?.img||!o.year){const m=await mbAlbum(artist,album).catch(e=>{if(!o)throw e;return null});if(m)o={img:o?.img||m.img,year:o?.year||m.year}}
  return o&&(o.img||o.year)?o:null;
}

/* ---------- pesquisar informações (botão Pesquisar) ---------- */
// Junta o que a internet tem sobre o álbum e o artista: capas, fotos, textos e dados.
const ptEn=(o,k)=>(o?.[k+'PT']||o?.[k+'EN']||'').trim();
// A Wikipédia pede que apps se identifiquem; sem isso ela recusa com "muitas consultas".
const WIKI_UA={'Api-User-Agent':'Nami/1.0 (https://github.com/epcguilherme-ops/verso)'};
async function wikiPage(q,test){ // primeiro verbete da busca que passa no teste; português antes de inglês
  for(const lang of ['pt','en']){
    const r=await fetch(`https://${lang}.wikipedia.org/w/api.php?`+new URLSearchParams({action:'query',list:'search',srsearch:q,srlimit:'3',format:'json',origin:'*'}),{headers:WIKI_UA});
    if(!r.ok)continue;const hits=(await r.json())?.query?.search||[];
    for(const h of hits){
      const s=await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(h.title.replace(/ /g,'_'))}`,{headers:WIKI_UA});
      if(!s.ok)continue;const j=await s.json();if(j.type!=='standard'||!test(j))continue;
      return{text:j.extract||'',url:j.content_urls?.desktop?.page,img:j.originalimage&&Math.max(j.originalimage.width,j.originalimage.height)<=2200?j.originalimage.source:j.thumbnail?.source,thumb:j.thumbnail?.source};
    }
  }
  return null;
}
// MusicBrainz: uma consulta por segundo; quando está ocupado (503) espera e tenta de novo.
let mbFg=0; // buscas pedidas por você passam na frente das capas que o app procura sozinho
async function mbGet(path,bg){
  if(!bg)mbFg++;
  try{for(let n=0;;n++){
    while(bg&&mbFg)await sleep(1500);
    const w=Math.max(0,mbNext-Date.now());mbNext=Math.max(Date.now(),mbNext)+1200;if(w)await sleep(w);
    let r;try{r=await fetch('https://musicbrainz.org/ws/2/'+path)}catch(e){r=null;if(n>=5)throw e}
    if(r?.ok)return r.json();
    if(r&&r.status!==503&&r.status!==429)throw new Error('MusicBrainz '+r.status);
    if(n>=5)throw new Error('MusicBrainz ocupado');
    mbNext=Math.max(mbNext,Date.now()+1500*(n+1));
  }}finally{if(!bg)mbFg--}
}
const squash=s=>norm(s).replace(/ /g,''); // "Araketu" = "Ara Ketu"
const inName=(t,w)=>squash(t).includes(squash(w));
const mbq=v=>'"'+v.replace(/[\\"]/g,' ')+'"';
// Artista no MusicBrainz, aceitando outras grafias (alias): "Araketu" acha "Ara Ketu".
const MBA=new Map();
function mbArtist(name){
  const k=squash(name);if(!k||NOPHOTO.test(name))return Promise.resolve(null);
  if(!MBA.has(k))MBA.set(k,mbGet('artist/?'+new URLSearchParams({query:name,fmt:'json',limit:'5'})).then(j=>{
    const l=(j.artists||[]).filter(a=>a.score>=85),ok=a=>squash(a.name)===k||squash(a['sort-name']||'')===k||(a.aliases||[]).some(x=>squash(x.name)===k);
    const a=l.find(ok)||(l[0]?.score===100?l[0]:null);if(!a)return null;
    const ls=a['life-span']||{},tags=(a.tags||[]).sort((x,y)=>y.count-x.count).slice(0,3).map(t=>t.name);
    return{id:a.id,name:a.name,country:a.area?.name||a.country||'',begin:(ls.begin||'').slice(0,4),group:a.type==='Group',tags,dis:a.disambiguation||''}}).catch(e=>{MBA.delete(k);throw e}));
  return MBA.get(k);
}
async function mbCovers(arid,artist,album){
  const j=await mbGet('release-group/?'+new URLSearchParams({query:'releasegroup:'+mbq(album)+(arid?' AND arid:'+arid:artist?' AND artist:'+mbq(artist):''),fmt:'json',limit:'6'}));
  let l=(j['release-groups']||[]).filter(x=>x.score>=80);const a=squash(album);
  if(arid&&!l.some(x=>squash(x.title)===a)){ // "Araketu" = "Ara Ketu": procura entre os discos do artista
    const k=await mbGet('release-group/?'+new URLSearchParams({query:'arid:'+arid,fmt:'json',limit:'100'})).catch(()=>({}));
    l=[...(k['release-groups']||[]).filter(x=>squash(x.title)===a),...l]}
  l=l.slice(0,4);
  return{year:+(l[0]?.['first-release-date']||'').slice(0,4)||0,type:l[0]?.['primary-type']||'',
    imgs:l.map(g=>({img:'https://coverartarchive.org/release-group/'+g.id+'/front-500',thumb:'https://coverartarchive.org/release-group/'+g.id+'/front-250',src:'Cover Art Archive'})),
    url:l[0]&&'https://musicbrainz.org/release-group/'+l[0].id};
}
async function searchAlbum(artist,album){
  if(NOPHOTO.test(artist||''))artist='';album=albumName(album||'');if(!album)return null;
  const M=artist?await mbArtist(artist).catch(e=>{console.warn(e);return null}):null,ar=M?.name||artist;
  const [a,m,w]=await Promise.all([
    artist?adbAlbumRaw(artist,album).then(x=>x||(ar!==artist?adbAlbumRaw(ar,album):null)).catch(e=>{console.warn(e);return null}):null,
    mbCovers(M?.id,ar,album).catch(e=>{console.warn(e);return null}),
    wikiPage(`${album} ${ar} álbum`,j=>inName(j.title,album)&&/(album|álbum|disco|ep|trilha|soundtrack|compila)/i.test(j.description||j.extract?.slice(0,200)||'')).catch(e=>{console.warn(e);return null})]);
  const imgs=[];
  if(a?.strAlbumThumb)imgs.push({img:a.strAlbumThumb,thumb:a.strAlbumThumb+'/medium',src:'TheAudioDB'});
  if(m)imgs.push(...m.imgs);
  if(w?.img)imgs.push({img:w.img,thumb:w.thumb||w.img,src:'Wikipédia'});
  const text=ptEn(a,'strDescription'),facts=[+a?.intYearReleased||m?.year||0,a?.strGenre,a?.strStyle,a?.strLabel].filter(Boolean);
  const out={imgs,facts:[...new Set(facts)],text:text||w?.text||'',textSrc:text?'TheAudioDB':w?.text?'Wikipédia':'',links:[w?.url&&{t:'Wikipédia',u:w.url},m?.url&&{t:'MusicBrainz',u:m.url}].filter(Boolean)};
  return imgs.length||out.text||out.facts.length?out:null;
}
async function searchArtist(name){
  if(!name||NOPHOTO.test(name))return null;
  const M=await mbArtist(name).catch(e=>{console.warn(e);return null}),nm=M?.name||name;
  const [a,wd,w]=await Promise.all([
    adbArtist(name).then(x=>x||(nm!==name?adbArtist(nm):null)).catch(e=>{console.warn(e);return null}),
    M?wikidataPhoto(nm).catch(e=>{console.warn(e);return null}):null,
    wikiPage(nm,j=>(inName(j.title,nm)||inName(j.title,name))&&MUSICAL.test((j.description||'')+' '+(j.extract||'').slice(0,200))).catch(e=>{console.warn(e);return null})]);
  const imgs=[];
  for(const k of ['strArtistThumb','strArtistFanart','strArtistFanart2','strArtistFanart3','strArtistFanart4','strArtistWideThumb'])
    if(a?.[k])imgs.push({img:a[k],thumb:a[k]+'/medium',src:'TheAudioDB'});
  if(w?.img)imgs.push({img:w.img,thumb:w.thumb||w.img,src:'Wikipédia'});
  if(wd&&!imgs.some(x=>x.src==='Wikipédia'))imgs.push({img:wd.fan,thumb:wd.thumb,src:'Wikidata'});
  const born=a?.intFormedYear||a?.intBornYear,text=ptEn(a,'strBiography');
  const facts=[a?.strCountry||M?.country,born&&born!=='0'?(a.intFormedYear?'desde ':'nasceu em ')+born:M?.begin&&(M.group?'desde ':'nasceu em ')+M.begin,a?.strGenre,a?.strStyle,...(a?[]:M?.tags||[])].filter(Boolean);
  const out={imgs,facts:[...new Set(facts)],text:text||w?.text||'',textSrc:text?'TheAudioDB':w?.text?'Wikipédia':'',logo:a?.strArtistLogo||'',as:M&&nm!==name?nm:'',
    links:[w?.url&&{t:'Wikipédia',u:w.url},M&&{t:'MusicBrainz',u:'https://musicbrainz.org/artist/'+M.id},a?.strWebsite&&{t:'Site oficial',u:/^https?:/.test(a.strWebsite)?a.strWebsite:'https://'+a.strWebsite}].filter(Boolean)};
  return imgs.length||out.text||out.facts.length?out:null;
}

// Foto do Wikidata (a mesma base da Wikipédia), achada pelo link que o MusicBrainz guarda do artista.
async function wikidataPhoto(name,bg){
  const M=await mbArtist(name);if(!M)return null;
  const j=await mbGet('artist/'+M.id+'?'+new URLSearchParams({inc:'url-rels',fmt:'json'}),bg);
  const q=(j.relations||[]).map(x=>x.url?.resource||'').map(u=>u.match(/wikidata\.org\/wiki\/(Q\d+)/)?.[1]).find(Boolean);if(!q)return null;
  const r=await fetch('https://www.wikidata.org/w/api.php?'+new URLSearchParams({action:'wbgetclaims',entity:q,property:'P18',format:'json',origin:'*'}),{headers:WIKI_UA});
  if(!r.ok)return null;const f=(await r.json())?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;if(!f)return null;
  const u='https://commons.wikimedia.org/wiki/Special:FilePath/'+encodeURIComponent(f.replace(/ /g,'_'));
  return{thumb:u+'?width=400',fan:u+'?width=1600',src:'Wikidata'};
}

/* ---------- edições do disco (como "Procurar informações do álbum" do Media Player) ---------- */
const credit=ac=>(ac||[]).map(c=>(c.name||c.artist?.name||'')+(c.joinphrase||'')).join('').trim();
const relOf=x=>({id:x.id,title:x.title,artist:credit(x['artist-credit']),date:x.date||'',year:+(x.date||'').slice(0,4)||0,
  country:x.country||'',label:x['label-info']?.[0]?.label?.name||'',tracks:x['track-count']||(x.media||[]).reduce((n,m)=>n+(m['track-count']||0),0),
  format:[...new Set((x.media||[]).map(m=>m.format).filter(Boolean))].join(' + '),discs:(x.media||[]).length||1,type:x['release-group']?.['primary-type']||'',
  status:x.status||'',thumb:'https://coverartarchive.org/release/'+x.id+'/front-250',img:'https://coverartarchive.org/release/'+x.id+'/front-500'});
// Edições que batem com o nome, da mais provável para a menos. Se o nome do disco não bate com nenhuma,
// mostra as do artista com nome parecido (ou todas), para você achar a certa.
async function mbReleases(artist,album){
  if(NOPHOTO.test(artist||''))artist='';album=albumName(album||'');if(!album)return{list:[]};
  const M=artist?await mbArtist(artist).catch(()=>null):null;
  const j=await mbGet('release/?'+new URLSearchParams({query:'release:'+mbq(album)+(M?' AND arid:'+M.id:artist?' AND artist:'+mbq(artist):''),fmt:'json',limit:'25'}));
  let l=(j.releases||[]).filter(x=>x.score>=70),all=false;
  if(M){ // também as edições do artista com o nome parecido ("Araketu" = "Ara Ketu"), que a busca por nome não acha
    const k=await mbGet('release/?'+new URLSearchParams({query:'arid:'+M.id,fmt:'json',limit:'100'})).catch(e=>{if(!l.length)throw e;return{}}),r=k.releases||[],a=squash(album);
    const near=r.filter(x=>{const t=squash(x.title);return t===a||t.includes(a)||a.includes(t)}),ids=new Set(l.map(x=>x.id));
    near.sort((x,y)=>(squash(y.title)===a)-(squash(x.title)===a));l=[...l,...near.filter(x=>!ids.has(x.id))];
    if(!l.length&&r.length){l=r;all=true}
  }
  return{list:l.slice(0,all?40:12).map(relOf),as:M&&M.name!==artist?M.name:'',all};
}
async function mbRelease(id){ // faixas da edição escolhida
  const x=await mbGet('release/'+encodeURIComponent(id)+'?'+new URLSearchParams({inc:'recordings artist-credits labels release-groups',fmt:'json'}));
  const media=x.media||[],multi=media.length>1;
  return{id:x.id,title:x.title,artist:credit(x['artist-credit']),year:+(x['release-group']?.['first-release-date']||x.date||'').slice(0,4)||0,discs:media.length||1,
    tracks:media.flatMap((m,i)=>(m.tracks||[]).map(t=>({disc:multi?(m.position||i+1):0,n:t.position||+t.number||0,title:t.title||t.recording?.title||'',
      artist:credit(t['artist-credit'])||credit(x['artist-credit']),dur:(t.length||t.recording?.length||0)/1e3})))};
}
// Grava a capa como cover.jpg na pasta do álbum (precisa da permissão de alterar arquivos).
async function putCover(trackId,blob){
  const it=await graph('/me/drive/items/'+encodeURIComponent(trackId)+'?$select=id,parentReference'),p=it.parentReference?.id;
  if(!p)throw new Error('Pasta do álbum não encontrada');
  return graph(`/me/drive/items/${encodeURIComponent(p)}:/cover.jpg:/content`,{method:'PUT',body:blob,headers:{'Content-Type':'image/jpeg'}});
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
// Tags das M4A/MP4 (formato do iTunes): caixas moov › udta › meta › ilst. Troca só as informações pedidas;
// a capa e o resto ficam como estavam. Se a moov fica antes do áudio, corrige os endereços (stco/co64).
const MP4=(()=>{
  const be=(b,p)=>(b[p]<<24|b[p+1]<<16|b[p+2]<<8|b[p+3])>>>0,typ=(b,p)=>String.fromCharCode(b[p],b[p+1],b[p+2],b[p+3]);
  const u32=n=>[n>>>24&255,n>>16&255,n>>8&255,n&255],nm=s=>[...s].map(c=>c.charCodeAt(0)&255);
  function boxes(b,s,e){const o=[];
    while(s+8<=e){let n=be(b,s),h=8;if(n===1){n=be(b,s+8)*2**32+be(b,s+12);h=16}else if(n===0)n=e-s;
      if(n<h||s+n>e)break;o.push({t:typ(b,s+4),s,h,e:s+n});s+=n}
    return o}
  const box=(t,...parts)=>{const body=parts.flatMap(x=>[...x]);return Uint8Array.from([...u32(8+body.length),...nm(t),...body])};
  const kids=(b,x,full)=>boxes(b,x.s+x.h+(full?4:0),x.e),find=(l,t)=>l.find(x=>x.t===t);
  const metaFull=(b,x)=>be(b,x.s+x.h)===0;            // no iTunes a meta tem 4 bytes de versão; no QuickTime não
  function ilstOf(b){const m=find(boxes(b,0,b.length),'moov'),u=m&&find(kids(b,m),'udta'),me=u&&find(kids(b,u),'meta');
    const i=me&&find(kids(b,me,metaFull(b,me)),'ilst');return{m,u,me,i}}
  const KEY={title:'©nam',artist:'©ART',aa:'aART',album:'©alb',year:'©day'};
  function items(b,i){const out={};if(!i)return out;
    for(const x of kids(b,i)){const d=find(kids(b,x),'data');if(!d)continue;
      const ty=be(b,d.s+8)&0xffffff,p=b.subarray(d.s+16,d.e);
      out[x.t]=ty===1?new TextDecoder().decode(p):ty===2?new TextDecoder('utf-16be').decode(p):p}
    return out}
  function read(b){const {m,i}=ilstOf(b),it=items(b,i),s=k=>typeof it[k]==='string'?it[k].trim():'',n=(k,o)=>it[k]instanceof Uint8Array&&it[k].length>=o+2?it[k][o]<<8|it[k][o+1]:0;
    let dur=0;const mv=m&&find(kids(b,m),'mvhd');
    if(mv){const p=mv.s+mv.h,v=b[p];dur=v===1?(be(b,p+24)*2**32+be(b,p+28))/be(b,p+20):be(b,p+16)/be(b,p+12)}
    return{title:s('©nam'),artist:s('©ART'),albumArtist:s('aART'),album:s('©alb'),year:+s('©day').slice(0,4)||0,track:n('trkn',2),disc:n('disk',2),dur:dur||0,any:!!i}}
  const text=(t,v)=>box(t,box('data',[0,0,0,1,0,0,0,0],new TextEncoder().encode(v)));
  const pair=(t,k,tot,trk)=>box(t,box('data',[0,0,0,0,0,0,0,0],[0,0,k>>8&255,k&255,tot>>8&255,tot&255,...(trk?[0,0]:[])]));
  function write(b,vals){
    const {m,u,me,i}=ilstOf(b);if(!m)throw new Error('Este arquivo M4A não tem as informações no formato esperado.');
    const it=items(b,i),set={},tot=k=>it[k]instanceof Uint8Array&&it[k].length>=6?it[k][4]<<8|it[k][5]:0;
    for(const [k,t] of Object.entries(KEY))if(vals[k]!==undefined)set[t]=vals[k]?text(t,String(vals[k])):null;
    if(vals.track!==undefined)set.trkn=+vals.track?pair('trkn',+vals.track,tot('trkn'),1):null;
    if(vals.disc!==undefined)set.disk=+vals.disc?pair('disk',+vals.disc,tot('disk'),0):null;
    const keep=i?kids(b,i).filter(x=>!(x.t in set)).map(x=>b.subarray(x.s,x.e)):[];
    const ilst=box('ilst',...Object.values(set).filter(Boolean),...keep);
    const swap=(par,full,t,nw,extra=[])=>{ // refaz a caixa "par" trocando (ou acrescentando) o filho "t"
      const l=par?kids(b,par,full):[],has=l.some(x=>x.t===t),head=par?b.subarray(par.s+4,par.s+8):Uint8Array.from(nm(extra.name));
      const body=[...(full?[par?b.subarray(par.s+par.h,par.s+par.h+4):[0,0,0,0]]:[]),...(par?[]:extra.pre||[]),...l.map(x=>x.t===t?nw:b.subarray(x.s,x.e)),...(has?[]:[nw])];
      return box(typ(head,0),...body)};
    const hdlr=box('hdlr',[0,0,0,0,0,0,0,0],nm('mdirappl'),[0,0,0,0,0,0,0,0,0]);
    const full=me?metaFull(b,me):true;
    const nMeta=swap(me,full,'ilst',ilst,{name:'meta',pre:[hdlr]}),nUdta=swap(u,false,'meta',nMeta,{name:'udta'}),moov=swap(m,false,'udta',nUdta);
    if(m.h!==8)throw new Error('Este arquivo M4A tem um formato que o Nami ainda não sabe gravar.');
    const delta=moov.length-(m.e-m.s),mdat=boxes(b,0,b.length).filter(x=>x.t==='mdat');
    if(delta&&mdat.some(x=>x.s>m.s)){ // áudio depois da moov: os endereços dos pedaços de áudio andam "delta" bytes
      const walk=(s,e)=>{for(const x of boxes(moov,s,e)){
        if(['trak','mdia','minf','stbl','edts'].includes(x.t))walk(x.s+x.h,x.e);
        else if(x.t==='stco'||x.t==='co64'){const n=be(moov,x.s+12),w=x.t==='co64'?8:4;
          for(let j=0,p=x.s+16;j<n;j++,p+=w){let v=w===8?be(moov,p)*2**32+be(moov,p+4):be(moov,p);if(v<m.s)continue;v+=delta;
            if(w===8){moov.set(u32(Math.floor(v/2**32)),p);moov.set(u32(v>>>0),p+4)}else moov.set(u32(v),p)}}}};
      walk(8,moov.length);
      if(boxes(b,0,b.length).some(x=>x.t==='moof'))throw new Error('Este arquivo M4A é fragmentado e o Nami ainda não sabe gravar nele.');
    }
    const out=new Uint8Array(b.length+delta);out.set(b.subarray(0,m.s));out.set(moov,m.s);out.set(b.subarray(m.e),m.s+moov.length);return out;
  }
  return{read,write,boxes};
})();
const TAGS=/\.(mp3|m4a|m4b|mp4|flac)$/i,isFlac=n=>/\.flac$/i.test(n||''),isMp4=n=>/\.(m4a|m4b|mp4)$/i.test(n||'');
// Lê só a parte do arquivo com as tags da M4A (a caixa moov pode ficar no começo ou no fim).
async function mp4Head(url,size){
  const at=async(a,n)=>{const r=await fetch(url,{headers:{Range:`bytes=${a}-${a+n-1}`}});if(!r.ok)throw new Error('Leitura '+r.status);return new Uint8Array(await r.arrayBuffer())};
  let p=0;
  for(let k=0;k<64&&p+8<=size;k++){
    const h=await at(p,16),n0=(h[0]<<24|h[1]<<16|h[2]<<8|h[3])>>>0,t=String.fromCharCode(...h.subarray(4,8));
    const n=n0===1?(h[8]<<24|h[9]<<16|h[10]<<8|h[11])*2**32+((h[12]<<24|h[13]<<16|h[14]<<8|h[15])>>>0):n0===0?size-p:n0;
    if(t==='moov'){if(n>32<<20)return null;const m=await at(p,n),out=new Uint8Array(n);out.set(m);return out} // só a moov, como se fosse o arquivo
    if(n<8)return null;p+=n}
  return null;
}
// Tags das FLAC: bloco VORBIS_COMMENT (TITLE=, ARTIST=...). Usa o espaço livre (PADDING) do arquivo quando dá,
// para o tamanho não mudar; o áudio fica intacto.
const FLAC=(()=>{
  const le=(b,p)=>(b[p]|b[p+1]<<8|b[p+2]<<16|b[p+3]<<24)>>>0,le4=n=>[n&255,n>>8&255,n>>16&255,n>>>24&255];
  const start=b=>{let p=0;if(b[0]===73&&b[1]===68&&b[2]===51)p=10+((b[6]&127)<<21|(b[7]&127)<<14|(b[8]&127)<<7|b[9]&127); // ID3 antes do fLaC
    return String.fromCharCode(b[p],b[p+1],b[p+2],b[p+3])==='fLaC'?p:-1};
  function blocks(b,p){const o=[];p+=4;
    for(let last=0;!last&&p+4<=b.length;){last=b[p]>>7;const t=b[p]&127,n=b[p+1]<<16|b[p+2]<<8|b[p+3];o.push({t,s:p,d:p+4,e:p+4+n,last});p+=4+n}
    return o}
  function comments(b,x){const out=[];if(!x)return{vendor:new TextEncoder().encode('Nami'),list:out};
    let p=x.d;const vn=le(b,p),vendor=b.slice(p+4,p+4+vn);p+=4+vn;const n=le(b,p);p+=4;
    for(let i=0;i<n&&p+4<=x.e;i++){const l=le(b,p);out.push(new TextDecoder().decode(b.subarray(p+4,p+4+l)));p+=4+l}
    return{vendor,list:out}}
  const KEY={title:'TITLE',artist:'ARTIST',aa:'ALBUMARTIST',album:'ALBUM',year:'DATE',track:'TRACKNUMBER',disc:'DISCNUMBER'};
  function read(b){const s=start(b);if(s<0)return null;const B=blocks(b,s),si=B.find(x=>x.t===0),c=comments(b,B.find(x=>x.t===4)).list;
    const g=k=>{const l=c.find(x=>x.slice(0,k.length+1).toUpperCase()===k+'=');return l?l.slice(k.length+1).trim():''};
    let dur=0;if(si&&si.e<=b.length){const p=si.d+10,sr=b[p]<<12|b[p+1]<<4|b[p+2]>>4,ns=(b[p+3]&15)*2**32+((b[p+4]<<24|b[p+5]<<16|b[p+6]<<8|b[p+7])>>>0);if(sr)dur=ns/sr}
    return{title:g('TITLE'),artist:g('ARTIST'),albumArtist:g('ALBUMARTIST')||g('ALBUM ARTIST'),album:g('ALBUM'),year:+g('DATE').slice(0,4)||+g('YEAR').slice(0,4)||0,track:parseInt(g('TRACKNUMBER'))||0,disc:parseInt(g('DISCNUMBER'))||0,dur,any:c.length>0}}
  function write(b,vals){
    const s=start(b);if(s<0)throw new Error('Este arquivo FLAC não está no formato esperado.');
    const B=blocks(b,s),vc=B.find(x=>x.t===4),{vendor,list}=comments(b,vc);
    if(!B.length||!B.at(-1).last)throw new Error('Este arquivo FLAC não está no formato esperado.');
    let l=list;
    for(const [k,K] of Object.entries(KEY)){if(vals[k]===undefined)continue;
      const has=x=>x.slice(0,K.length+1).toUpperCase()===K+'=',old=l.find(has),tot=(k==='track'||k==='disc')&&old?.match(/\/\s*\d+/);
      l=l.filter(x=>!has(x)&&!(K==='ALBUMARTIST'&&/^ALBUM ARTIST=/i.test(x)));
      if(vals[k])l.push(K+'='+vals[k]+(tot?tot[0].replace(/\s/g,''):''))}
    const enc=l.map(x=>new TextEncoder().encode(x));
    const body=Uint8Array.from([...le4(vendor.length),...vendor,...le4(enc.length),...enc.flatMap(x=>[...le4(x.length),...x])]);
    if(body.length>=1<<24)throw new Error('Informações grandes demais para o FLAC.');
    // Blocos novos: os de antes, com o comentário trocado; o espaço livre encolhe ou cresce para compensar.
    const old=B.filter(x=>x.t!==4&&x.t!==1),pad=B.filter(x=>x.t===1).reduce((n,x)=>n+4+(x.e-x.d),0);
    const oldLen=B.at(-1).e-B[0].s,keep=old.reduce((n,x)=>n+x.e-x.s,0),need=keep+4+body.length;
    let padLen=oldLen-need-4;if(padLen<0)padLen=4096;      // não coube: abre 4 KB de espaço novo
    const parts=[...old.map(x=>b.slice(x.s,x.e)),Uint8Array.from([4,body.length>>16&255,body.length>>8&255,body.length&255,...body]),Uint8Array.from([1,padLen>>16&255,padLen>>8&255,padLen&255,...new Uint8Array(padLen)])];
    parts.forEach((x,i)=>x[0]=(x[0]&127)|(i===parts.length-1?128:0));
    const meta=parts.reduce((n,x)=>n+x.length,0),out=new Uint8Array(B[0].s+meta+(b.length-B.at(-1).e));
    out.set(b.subarray(0,B[0].s));let p=B[0].s;for(const x of parts){out.set(x,p);p+=x.length}out.set(b.subarray(B.at(-1).e),p);
    return out}
  return{read,write};
})();
// Lê só os blocos de informação do começo da FLAC (pula as capas grandes sem baixar).
async function flacHead(url,size){
  const at=async(a,n)=>{const r=await fetch(url,{headers:{Range:`bytes=${a}-${a+n-1}`}});if(!r.ok)throw new Error('Leitura '+r.status);return new Uint8Array(await r.arrayBuffer())};
  let h=await at(0,65536),p=0;
  if(h[0]===73&&h[1]===68&&h[2]===51)p=10+((h[6]&127)<<21|(h[7]&127)<<14|(h[8]&127)<<7|h[9]&127);
  const get=async(a,n)=>a+n<=h.length?h.subarray(a,a+n):at(a,n);
  if(String.fromCharCode(...await get(p,4))!=='fLaC')return null;
  const out=[102,76,97,67];p+=4;
  for(let last=0,k=0;!last&&k<64&&p<size;k++){const x=await get(p,4),t=x[0]&127,n=x[1]<<16|x[2]<<8|x[3];last=x[0]>>7;
    if(t===0||t===4)out.push(...x,...await get(p+4,n));p+=4+n}
  if(out.length>4){const i=out.length;out.push(129,0,0,0)} // marca o fim
  return Uint8Array.from(out);
}
// Troca as informações dentro do arquivo no OneDrive. Devolve o item atualizado.
async function retag(id,vals){
  const it=await item(id),r=await fetch(it['@microsoft.graph.downloadUrl']);
  if(!r.ok)throw new Error('Não deu para baixar o arquivo ('+r.status+')');
  const b=new Uint8Array(await r.arrayBuffer());
  if(b.length!==it.size)throw new Error('O arquivo veio incompleto. Tente de novo.');
  const m4=isMp4(it.name),fl=isFlac(it.name),out=m4?MP4.write(b,vals):fl?FLAC.write(b,vals):ID3.write(b,vals),ty=m4?'audio/mp4':fl?'audio/flac':'audio/mpeg';
  return graph(`/me/drive/items/${encodeURIComponent(id)}/content`,{method:'PUT',body:new Blob([out],{type:ty}),headers:{'Content-Type':ty,'If-Match':it.eTag}});
}
// MP3 ou M4A alterada depois de ir para o OneDrive (pelo Nami ou por outro programa).
const changed=k=>TAGS.test(k.name)&&Date.parse(k.lastModifiedDateTime)-Date.parse(k.createdDateTime)>6e4;
// MP3 em que o OneDrive não conseguiu ler artista nem título: o Nami lê as tags direto do arquivo, como o Mp3tag.
const noTags=k=>TAGS.test(k.name)&&!(k.audio&&(k.audio.artist||k.audio.albumArtist||k.audio.title));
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
  if(isMp4(k.name)||isFlac(k.name)){const fl=isFlac(k.name),m=fl?await flacHead(url,k.size||0):await mp4Head(url,k.size||0);if(!m)return null;const a=fl?FLAC.read(m):MP4.read(m),o=!k.audio?.duration&&a.dur?{dur:Math.round(a.dur)}:{};
    if(!a.any)return a.dur?o:null;const t=toTrack({...k,audio:a},'');return{...o,title:t.title,artist:t.artist,aa:t.aa,album:t.album,year:t.year,track:t.track,disc:t.disc}}
  let b=await firstBytes(url,262144);const id3=b.length>=10&&String.fromCharCode(b[0],b[1],b[2])==='ID3';
  const need=id3?10+((b[6]&127)<<21|(b[7]&127)<<14|(b[8]&127)<<7|b[9]&127)+4096:0;
  if(need>b.length&&b.length===262144)b=await firstBytes(url,Math.min(need,8<<20));
  const T=id3?ID3.read(b):{frames:[],end:0},g=id=>{const f=T.frames.find(x=>x.id===id);return f?frameText(f.data):''};
  const dur=k.audio?.duration?0:Math.round(mp3Dur(b,T.end,k.size||0)),o=dur?{dur}:{};
  if(!T.frames.length)return dur?o:null;
  const a={title:g('TIT2'),artist:g('TPE1'),albumArtist:g('TPE2'),album:g('TALB'),year:+(g('TDRC')||g('TYER')).slice(0,4)||0,track:parseInt(g('TRCK'))||0,disc:parseInt(g('TPOS'))||0};
  const t=toTrack({...k,audio:a},'');return{...o,title:t.title,artist:t.artist,aa:t.aa,album:t.album,year:t.year,track:t.track,disc:t.disc};
}
/* ---------- descobrir a música pelo som (AcoustID) ---------- */
// Chave do aplicativo no AcoustID: pode ficar no código. A chave da pessoa nunca: fica só no aparelho (LS acUser).
const AC_APP='';
const acKeys=()=>({client:AC_APP||LS.get('acApp')||'',user:LS.get('acUser')||''});
let FPM=null;
// Lê o começo da música e calcula a impressão digital do som, no próprio aparelho. O AcoustID usa os 2 primeiros minutos.
async function fingerprint(t){
  const it=await item(t.id),url=it['@microsoft.graph.downloadUrl'],size=it.size||0;let b;
  if(/\.mp3$/i.test(it.name)){ // MP3 dá para ler só um pedaço: etiqueta + 2 minutos a 320 kbps
    const h=await firstBytes(url,10),tag=h.length===10&&h[0]===73&&h[1]===68&&h[2]===51?10+((h[6]&127)<<21|(h[7]&127)<<14|(h[8]&127)<<7|h[9]&127):0;
    b=await firstBytes(url,Math.min(size||Infinity,tag+5.5e6));
  }else{const r=await fetch(url);if(!r.ok)throw new Error('Leitura '+r.status);b=new Uint8Array(await r.arrayBuffer())}
  const cut=size>b.length,dur=t.dur||it.audio?.duration/1e3||(cut?mp3Dur(b,ID3.read(b).end,size):0);
  let a;try{a=await new OfflineAudioContext(1,1,44100).decodeAudioData(b.slice().buffer)}catch(e){console.warn(e);throw new Error('Este aparelho não conseguiu abrir o som deste arquivo.')}
  FPM??=import('./fp/chromaprint.js').then(m=>m.default()).catch(e=>{FPM=null;throw e});
  const M=await FPM,sr=a.sampleRate,ch=Math.min(2,a.numberOfChannels),n=Math.min(a.length,120*sr),d=[...Array(ch)].map((_,c)=>a.getChannelData(c)),STEP=65536;
  const ctx=M._chromaprint_new(1),p=M._malloc(STEP*ch*2),out=M._malloc(4);
  try{
    let ok=M._chromaprint_start(ctx,sr,ch);
    for(let i=0;ok&&i<n;i+=STEP){const k=Math.min(STEP,n-i),q=new Int16Array(k*ch);
      for(let c=0;c<ch;c++)for(let j=0;j<k;j++)q[j*ch+c]=Math.max(-1,Math.min(1,d[c][i+j]))*32767;
      M.HEAP16.set(q,p/2);ok=M._chromaprint_feed(ctx,p,k*ch)}
    if(!ok||!M._chromaprint_finish(ctx)||!M._chromaprint_get_fingerprint(ctx,out))throw new Error('Não deu para analisar o som.');
    const s=M.HEAP32[out/4],fp=M.UTF8ToString(s);M._free(s);
    return{fp,dur:Math.round(dur||a.duration)};
  }finally{M._free(p);M._free(out);M._chromaprint_free(ctx)}
}
async function acoustid(f){
  const k=acKeys();
  for(let n=0;;n++){
    const r=await fetch('https://api.acoustid.org/v2/lookup',{method:'POST',body:new URLSearchParams({client:k.client,user:k.user,duration:f.dur,fingerprint:f.fp,meta:'recordings releasegroups',format:'json'})});
    const j=await r.json().catch(()=>({}));if(j.status==='ok')return j.results||[];
    const c=j.error?.code;if((r.status===429||c===14)&&n<3){await sleep(2000*(n+1));continue}
    const e=new Error(r.status===429||c===14?'O AcoustID está ocupado agora. Tente de novo daqui a um minuto.':'AcoustID: '+(j.error?.message||r.status));
    e.key=/key/i.test(j.error?.message||'');throw e;
  }
}
const names=l=>(l||[]).map((a,i)=>a.name+(a.joinphrase??(i<l.length-1?', ':''))).join('');
// Respostas do AcoustID viram opções {rec,title,artist,rg,album,aa,type}: o disco que você já tem e os álbuns de estúdio primeiro.
function acList(res,t){
  const m=new Map();
  for(const r of res)if(r.score>=.5)for(const c of r.recordings||[]){if(!c.title)continue;
    const artist=names(c.artists),gs=c.releasegroups?.length?c.releasegroups:[{}];
    for(const g of gs){const sec=g.secondarytypes||[],k=[squash(c.title),squash(artist),g.id||''].join('|');
      const s=r.score*4+(t.album&&g.title&&squash(albumName(t.album))===squash(g.title)?3:0)+(g.type==='Album'&&!sec.length?1:0)-(sec.includes('Compilation')?.5:0)
        +(squash(clean(t.title))===squash(c.title)?1:0)+(g.id?0:-2);
      const o={s,score:r.score,rec:c.id,title:c.title,artist,rg:g.id||'',album:g.title||'',aa:names(g.artists)||artist,type:sec.includes('Compilation')?'coletânea':sec.includes('Live')?'ao vivo':g.type==='Single'?'single':g.type==='EP'?'EP':''};
      if(!m.has(k)||m.get(k).s<s)m.set(k,o)}}
  return[...m.values()].sort((a,b)=>b.s-a.s).slice(0,12);
}
// Número da faixa, disco e ano da opção escolhida, pelo MusicBrainz ({} se não achar).
async function acMore(o){
  if(!o.rg)return{};
  const j=await mbGet('recording/'+encodeURIComponent(o.rec)+'?'+new URLSearchParams({inc:'releases release-groups media',fmt:'json'}));
  const l=(j.releases||[]).filter(r=>r['release-group']?.id===o.rg).sort((a,b)=>(b.status==='Official')-(a.status==='Official')||(a.date||'9').localeCompare(b.date||'9')),r=l[0];if(!r)return{};
  const ms=r.media||[],m=ms.find(m=>(m.tracks||m.track||[]).length),t=m&&(m.tracks||m.track)[0];
  return{year:+(r['release-group']['first-release-date']||r.date||'').slice(0,4)||0,track:t?t.position||parseInt(t.number)||(m['track-offset']??-1)+1:0,disc:m&&m.position>1?m.position:0};
}
const BADNAME=/[\\/:*?"<>|]|^\s|[\s.]$/;
const rename=(id,name)=>graph('/me/drive/items/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({name,'@microsoft.graph.conflictBehavior':'fail'}),headers:{'Content-Type':'application/json'}});
