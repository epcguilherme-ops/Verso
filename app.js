'use strict';
const $=id=>document.getElementById(id),audio=$('audio');
const I={play:'M8 5v14l11-7z',pause:'M6 5h4v14H6zm8 0h4v14h-4z',prev:'M6 6h2v12H6zm3.5 6 8.5 6V6z',next:'M6 18l8.5-6L6 6zM16 6v12h2V6z',
 shuf:'M10.6 9.2 5.4 4 4 5.4l5.2 5.2zM14.5 4l2 2L4 18.6 5.4 20 18 7.5l2 2V4zm.3 9.4-1.4 1.4 3.1 3.1-2 2.1H20v-5.5l-2 2z',rep:'M7 7h10v3l4-4-4-4v3H5v6h2zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2z'};
const icon=(el,n)=>{el.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${I[n]}"/></svg>`};
const S={tracks:[],tab:'songs',group:null,limit:150,queue:[],order:[],pos:-1,shuffle:LS.get('shuffle',false),repeat:LS.get('repeat','off'),
 lyr:null,lines:[],cur:-1,follow:true,nextUrl:null,loadId:0,retry:0};
const now=()=>S.queue[S.order[S.pos]];
const fmt=s=>!isFinite(s)?'0:00':Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
let tt;const toast=m=>{$('toast').textContent=m;$('toast').classList.add('show');clearTimeout(tt);tt=setTimeout(()=>$('toast').classList.remove('show'),4500)};
const show=id=>{for(const p of ['setup','picker','library'])$(p).hidden=p!==id};
function row(b,s,fn,on){const li=document.createElement('li'),x=document.createElement('button'),t=document.createElement('b'),m=document.createElement('small');
  t.textContent=b;m.textContent=s;x.append(t,m);x.onclick=fn;if(on)x.className='on';li.append(x);return li}
function fail(e){console.warn(e);if(e instanceof LoginNeeded){if(audio.paused){toast('Reconectando ao OneDrive…');login()}else toast('A sessão expirou. Toque em uma música para reconectar.')}
  else toast(e instanceof TypeError?'Sem conexão. Verifique a internet.':e.message)}

/* ---------- início ---------- */
async function boot(){
  for(const [k,n] of [['prev','prev'],['next','next'],['shuf','shuf'],['rep','rep'],['play','play'],['miniPlay','play']])icon($(k),n);
  modes();$('redir').value=REDIRECT;$('clientId').value=LS.get('client','');
  if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
  let fresh=false;
  try{fresh=await finishLogin()}catch(e){show('setup');$('setupErr').textContent=e.message;return}
  if(!LS.get('client')||!LS.get('tok')){show('setup');return}
  // A Microsoft encerra o login de apps web em 24 h: renova ao abrir, antes de começar a tocar.
  if(!fresh&&loginAge()>12*36e5&&navigator.onLine&&Date.now()-LS.get('auto',0)>6e4){LS.set('auto',Date.now());return login()}
  const root=LS.get('root');if(!root)return pick();
  S.tracks=(await DB.get('tracks').catch(()=>null))||[];show('library');render();
  if(!S.tracks.length)rescan();
}
$('setupForm').onsubmit=e=>{e.preventDefault();const v=$('clientId').value.trim();
  if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)){$('setupErr').textContent='Cole o ID completo, no formato 00000000-0000-0000-0000-000000000000.';return}
  LS.set('client',v);login()};
$('copyRedir').onclick=()=>navigator.clipboard.writeText(REDIRECT).then(()=>toast('Endereço copiado'),()=>$('redir').select());

/* ---------- escolha da pasta ---------- */
async function pick(trail=[{id:'root',name:'OneDrive'}]){
  show('picker');$('crumb').textContent=trail.map(x=>x.name).join(' / ');const ul=$('folders');ul.replaceChildren();$('useFolder').disabled=true;
  try{const f=(await children(trail.at(-1).id)).filter(x=>x.folder);
    if(trail.length>1)ul.append(row('← Voltar','Pasta anterior',()=>pick(trail.slice(0,-1))));
    for(const x of f)ul.append(row(x.name,x.folder.childCount+' itens',()=>pick([...trail,{id:x.id,name:x.name}])));
    $('useFolder').disabled=false;
    $('useFolder').onclick=()=>{LS.set('root',trail.at(-1));S.tracks=[];S.group=null;show('library');render();rescan()};
  }catch(e){fail(e);if(!(e instanceof LoginNeeded))ul.append(row('Tentar de novo','Não foi possível abrir a pasta',()=>pick(trail)))}
}
let scanning=false;
async function rescan(){
  if(scanning)return;scanning=true;$('count').textContent='Lendo a pasta…';
  try{S.tracks=await scan(LS.get('root'),n=>{$('count').textContent=`Lendo a pasta… ${n} músicas`});await DB.set('tracks',S.tracks)}
  catch(e){fail(e)}finally{scanning=false;render()}
}

/* ---------- biblioteca ---------- */
const KEY={artists:t=>t.artist||'Artista desconhecido',albums:t=>t.album||'Sem álbum',folders:t=>t.folder};
function visible(){
  const q=norm($('search').value);let l=S.tracks;
  if(S.group!==null)l=l.filter(t=>KEY[S.tab](t)===S.group);
  if(q)l=l.filter(t=>norm(t.title+' '+t.artist+' '+t.album).includes(q));
  if(S.group!==null&&S.tab!=='artists')l=[...l].sort((a,b)=>a.disc-b.disc||a.track-b.track);
  return l;
}
function render(){
  for(const b of $('tabs').children)b.setAttribute('aria-selected',b.dataset.tab===S.tab);
  $('groupHead').hidden=S.group===null;$('groupName').textContent=S.group||'';
  const l=visible(),ul=$('items'),grouped=S.tab!=='songs'&&S.group===null;let rows;
  if(grouped){const m=new Map();for(const t of l){const k=KEY[S.tab](t);m.set(k,(m.get(k)||0)+1)}
    rows=[...m].sort((a,b)=>a[0].localeCompare(b[0],'pt-BR')).map(([k,n])=>()=>row(k,n===1?'1 música':n+' músicas',()=>{S.group=k;S.limit=150;$('search').value='';render();scrollTo(0,0)}))}
  else rows=l.map((t,i)=>()=>row(t.title,[t.artist,t.album].filter(Boolean).join(' · ')||t.folder,()=>start(l,i),now()?.id===t.id));
  ul.replaceChildren(...rows.slice(0,S.limit).map(f=>f()));$('more').hidden=rows.length<=S.limit;
  if(!scanning)$('count').textContent=l.length?(l.length===1?'1 música':l.length+' músicas'):S.tracks.length?'Nada encontrado':'Nenhuma música nesta pasta';
  $('shuffleAll').hidden=!l.length;
}
$('tabs').onclick=e=>{const t=e.target.dataset.tab;if(t){S.tab=t;S.group=null;S.limit=150;render()}};
$('groupBack').onclick=()=>{S.group=null;render()};$('more').onclick=()=>{S.limit+=300;render()};
let st;$('search').oninput=()=>{clearTimeout(st);st=setTimeout(()=>{S.limit=150;render()},120)};
$('shuffleAll').onclick=()=>{const l=visible();S.shuffle=true;LS.set('shuffle',true);modes();start(l,Math.floor(Math.random()*l.length))};
$('menuBtn').onclick=()=>$('menu').showModal();
$('menu').onclick=async e=>{const a=e.target.dataset.act;if(!a)return;$('menu').close();
  if(a==='rescan')rescan();if(a==='folder')pick();
  if(a==='logout'){audio.pause();const c=LS.get('client');for(const k of ['tok','root','shuffle','repeat','auto'])LS.del(k);await DB.clear().catch(()=>{});LS.set('client',c);location.reload()}};

/* ---------- reprodução ---------- */
function makeOrder(i){const r=S.queue.map((_,k)=>k);if(!S.shuffle){S.order=r;S.pos=i;return}
  r.splice(i,1);for(let k=r.length-1;k>0;k--){const j=Math.floor(Math.random()*(k+1));[r[k],r[j]]=[r[j],r[k]]}S.order=[i,...r];S.pos=0}
function start(list,i){S.queue=list;makeOrder(i);openNow();load()}
const peek=()=>S.pos+1<S.order.length?S.pos+1:S.repeat==='all'?0:-1;
async function load(at=0){
  const t=now(),id=++S.loadId;if(!t)return;
  paint(t);loadLyrics(t);
  try{
    const pre=S.nextUrl;S.nextUrl=null;
    // Com o link já pronto, a troca é imediata e o Android não derruba o áudio em segundo plano.
    const u=pre&&pre.id===t.id&&Date.now()-pre.when<30*6e4?pre.url:await fileUrl(t.id);
    if(id!==S.loadId)return;
    audio.src=u;if(at)audio.currentTime=at;await audio.play();
  }catch(e){if(id!==S.loadId||e.name==='AbortError')return;if(e.name==='NotAllowedError')return toast('Toque em ▶ para começar');if(e.name!=='NotSupportedError')fail(e)}
}
async function prefetch(){const p=peek();if(p<0||S.repeat==='one')return;const t=S.queue[S.order[p]];
  if(S.nextUrl?.id===t.id||prefetch.busy)return;prefetch.busy=true;
  try{const url=await fileUrl(t.id);S.nextUrl={id:t.id,url,when:Date.now()};findLyrics(t).catch(()=>{})}catch{}finally{setTimeout(()=>prefetch.busy=false,5e3)}}
function go(d){if(d<0&&audio.currentTime>4){audio.currentTime=0;return}
  const p=d>0?peek():Math.max(0,S.pos-1);if(p<0){audio.pause();audio.currentTime=0;return}S.pos=p;S.retry=0;load()}
function toggle(){if(!now())return;if(!audio.paused)return audio.pause();
  if(!audio.currentSrc||audio.error)return load(audio.currentTime||0);audio.play().catch(()=>{})}
audio.onended=()=>{if(S.repeat==='one'){audio.currentTime=0;audio.play()}else go(1)};
audio.onerror=()=>{if(!audio.getAttribute('src'))return;const t=now();if(S.retry++<1)return load(audio.currentTime||0); // link expirado: pede outro e continua
  toast(`Não foi possível tocar "${t?.title}"`);if(S.retry<5&&peek()>=0){const r=S.retry;S.pos=peek();setTimeout(()=>{S.retry=r;load()},1200)}};
audio.onplaying=()=>{S.retry=0};
audio.onplay=audio.onpause=()=>{const n=audio.paused?'play':'pause';icon($('play'),n);icon($('miniPlay'),n);$('play').setAttribute('aria-label',audio.paused?'Tocar':'Pausar');
  if('mediaSession'in navigator)navigator.mediaSession.playbackState=audio.paused?'paused':'playing'};
let drag=false;
audio.ontimeupdate=()=>{const d=audio.duration,c=audio.currentTime;if(!drag){$('seek').value=d?c/d*1000:0;$('tCur').textContent=fmt(c)}
  if(d&&(c>20||d-c<25))prefetch();sync()};
audio.ondurationchange=()=>{$('tDur').textContent=fmt(audio.duration)};
audio.onseeked=audio.onloadedmetadata=()=>{try{if(isFinite(audio.duration))navigator.mediaSession.setPositionState({duration:audio.duration,position:Math.min(audio.currentTime,audio.duration)})}catch{}};
$('seek').oninput=()=>{drag=true;$('tCur').textContent=fmt($('seek').value/1000*audio.duration)};
$('seek').onchange=()=>{drag=false;if(isFinite(audio.duration))audio.currentTime=$('seek').value/1000*audio.duration};
$('play').onclick=$('miniPlay').onclick=toggle;$('next').onclick=()=>go(1);$('prev').onclick=()=>go(-1);
function modes(){$('shuf').setAttribute('aria-pressed',S.shuffle);$('rep').setAttribute('aria-pressed',S.repeat!=='off');$('rep').dataset.m=S.repeat;
  $('rep').setAttribute('aria-label',{off:'Repetir: desligado',all:'Repetir: todas',one:'Repetir: esta música'}[S.repeat])}
$('shuf').onclick=()=>{S.shuffle=!S.shuffle;LS.set('shuffle',S.shuffle);S.nextUrl=null;if(now())makeOrder(S.order[S.pos]);modes()};
$('rep').onclick=()=>{S.repeat={off:'all',all:'one',one:'off'}[S.repeat];LS.set('repeat',S.repeat);modes()};
if('mediaSession'in navigator)for(const [a,f] of [['play',toggle],['pause',()=>audio.pause()],['nexttrack',()=>go(1)],['previoustrack',()=>go(-1)],['seekto',d=>{audio.currentTime=d.seekTime}]])try{navigator.mediaSession.setActionHandler(a,f)}catch{}

function paint(t){$('mini').hidden=$('miniPlay').hidden=false;$('miniT').textContent=$('nowT').textContent=t.title;$('miniA').textContent=$('nowA').textContent=t.artist||t.folder;
  $('tDur').textContent=fmt(t.dur);$('tCur').textContent='0:00';$('seek').value=0;document.title=t.title+' · Verso';
  if('mediaSession'in navigator)navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist,album:t.album,artwork:[{src:'icon-512.png',sizes:'512x512',type:'image/png'}]});
  render()}
function openNow(){if($('now').hidden){$('now').hidden=false;document.body.style.overflow='hidden';history.pushState({now:1},'');S.cur=-1;sync();wake()}}
function closeNow(){$('now').hidden=true;document.body.style.overflow='';lock?.release();lock=null}
$('mini').onclick=openNow;$('closeNow').onclick=()=>history.back();addEventListener('popstate',()=>{if(!$('now').hidden)closeNow()});
// Mantém a tela acesa só enquanto a letra está aberta.
let lock=null;async function wake(){try{if(!$('now').hidden&&!document.hidden&&(!lock||lock.released))lock=await navigator.wakeLock.request('screen')}catch{}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){wake();S.cur=-1;sync()}});

/* ---------- letra na tela ---------- */
async function loadLyrics(t){
  S.lyr=null;S.lines=[];S.cur=-1;S.follow=true;$('follow').hidden=true;msg('Procurando a letra…');
  let l;try{l=await findLyrics(t)}catch(e){if(now()===t)msg('Não deu para buscar a letra agora.',()=>loadLyrics(t));return}
  if(now()===t)setLyrics(l);
}
function msg(m,retry){const p=document.createElement('p');p.className='msg';p.textContent=m;$('lyrics').className='';$('lyrics').replaceChildren(p);
  if(retry){const b=document.createElement('button');b.textContent='Tentar de novo';b.onclick=retry;$('lyrics').append(b)}}
function setLyrics(l){
  S.lyr=l;S.cur=-1;S.lines=l.synced?parseLrc(l.synced):[];const box=$('lyrics');$('follow').hidden=true;S.follow=true;
  if(S.lines.length){box.className='sync';box.replaceChildren(...S.lines.map(x=>{const p=document.createElement('p');p.textContent=x.text||'♪';
    p.onclick=()=>{audio.currentTime=Math.max(0,x.t-(l.offset||0));S.follow=true;$('follow').hidden=true};return p}));box.scrollTop=0;sync()}
  else if(l.plain){box.className='plain';box.replaceChildren(...l.plain.split('\n').map(x=>{const p=document.createElement('p');p.textContent=x;return p}));box.scrollTop=0}
  else if(l.instrumental)msg('Música instrumental');
  else msg('Letra não encontrada.',()=>$('lyrBtn').click()),$('lyrics').lastChild.textContent='Procurar manualmente';
}
function sync(){
  if(!S.lines.length||$('now').hidden||document.hidden)return;const c=audio.currentTime+(S.lyr.offset||0)+.15;
  let lo=0,hi=S.lines.length;while(lo<hi){const m=lo+hi>>1;S.lines[m].t<=c?lo=m+1:hi=m}
  const i=lo-1;if(i===S.cur)return;const jump=S.cur<0;S.cur=i;const ps=$('lyrics').children;
  for(let k=0;k<ps.length;k++)ps[k].className=k===i?'cur':k<i?'past':'';
  if(S.follow)center(jump);
}
function center(instant){const p=$('lyrics').children[Math.max(0,S.cur)],b=$('lyrics');if(p)b.scrollTo({top:p.offsetTop-b.clientHeight*.4+p.offsetHeight/2,behavior:instant||matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'})}
for(const ev of ['wheel','touchmove'])$('lyrics').addEventListener(ev,()=>{if(S.lines.length){S.follow=false;$('follow').hidden=false}},{passive:true});
$('follow').onclick=()=>{S.follow=true;$('follow').hidden=true;center()};
const offLabel=()=>{$('offV').textContent=((S.lyr?.offset||0)>0?'+':'')+(S.lyr?.offset||0).toLocaleString('pt-BR')+' s'};
$('lyrBtn').onclick=()=>{const t=now();$('lyrQ').value=[t.artist,clean(t.title)].filter(Boolean).join(' ');$('lyrRes').replaceChildren();offLabel();$('lyrDlg').showModal()};
$('lyrClose').onclick=()=>$('lyrDlg').close();
const shift=d=>{if(!S.lines.length)return toast('Esta letra não é sincronizada.');S.lyr.offset=(S.lyr.offset||0)+d;offLabel();S.cur=-1;sync();DB.set('lyr:'+now().id,S.lyr).catch(()=>{})};
$('offM').onclick=()=>shift(-.5);$('offP').onclick=()=>shift(.5);
$('lyrForm').onsubmit=async e=>{e.preventDefault();const t=now(),ul=$('lyrRes');ul.replaceChildren();
  try{const r=((await searchLyrics($('lyrQ').value))||[]).filter(x=>x.syncedLyrics||x.plainLyrics).slice(0,20);if(!r.length)return toast('Nenhuma letra encontrada.');
    ul.append(...r.map(x=>row(x.trackName+' · '+x.artistName,fmt(x.duration)+(x.syncedLyrics?' · sincronizada':' · só texto'),async()=>{
      const l={...fromApi(x),manual:true,offset:0};await DB.set('lyr:'+t.id,l).catch(()=>{});if(now()===t)setLyrics(l);$('lyrDlg').close()})))
  }catch(err){fail(err)}};
boot().catch(fail);
