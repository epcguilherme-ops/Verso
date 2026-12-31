'use strict';
const $=id=>document.getElementById(id);
// Dois tocadores: enquanto um toca, o outro já baixa a próxima música, e a troca no fim da faixa é instantânea.
let audio=$('audio'),spare=$('audio2');
// Ícones: fonte Material Symbols guardada no próprio app (fonts/icons.woff2).
const I={play:'play_arrow',prev:'skip_previous',next:'skip_next',shuf:'shuffle',rep:'repeat'};
const icon=(el,n)=>{el.innerHTML=`<span class="ms" aria-hidden="true">${I[n]||n}</span>`};
const S={tracks:[],albums:new Map(),tab:'home',artists:new Map(),arts:[],sort:LS.get('sort','artist'),stack:[],vis:[],limit:150,queue:[],order:[],pos:-1,shuffle:LS.get('shuffle',false),repeat:LS.get('repeat','off'),
 lyr:null,lines:[],cur:-1,follow:true,nextUrl:null,loadId:0,retry:0};
const now=()=>S.queue[S.order[S.pos]];
const fmt=s=>!isFinite(s)?'0:00':Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
let tt;const toast=m=>{$('toast').textContent=m;$('toast').classList.add('show');clearTimeout(tt);tt=setTimeout(()=>$('toast').classList.remove('show'),4500)};
const show=id=>{for(const p of ['setup','picker','library'])$(p).hidden=p!==id};
function row(b,s,fn,on,A){const li=document.createElement('li'),x=document.createElement('button'),t=document.createElement('b'),m=document.createElement('small');
  t.textContent=b;m.textContent=s;if(A){const w=document.createElement('span');w.append(t,m);x.append(cover(A,'sm'),w);x.classList.add('wc')}else x.append(t,m);
  x.onclick=fn;if(on)x.classList.add('on');li.append(x);return li}
// Linha de música com o lápis para editar ao lado.
function song(t,b,s,fn,A){const li=row(b,s,fn,now()?.id===t.id,A),e=document.createElement('button');e.className='ed';icon(e,'edit');
  e.setAttribute('aria-label','Editar '+t.title);e.onclick=()=>openEdit({t});li.classList.add('ed');li.append(e);return li}
function fail(e){console.warn(e);if(e instanceof LoginNeeded){if(audio.paused){toast('Reconectando ao OneDrive…');login()}else toast('A sessão expirou. Toque em uma música para reconectar.')}
  else toast(e instanceof TypeError?'Sem conexão. Verifique a internet.':e.message)}

/* ---------- início ---------- */
async function boot(){
  for(const [k,n] of [['prev','prev'],['next','next'],['shuf','shuf'],['rep','rep'],['play','play'],['miniPlay','play'],['miniPrev','prev'],['miniNext','next'],['miniShuf','shuf'],['miniRep','rep']])icon($(k),n);
  modes();$('redir').value=REDIRECT;$('clientId').value=LS.get('client','');
  if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
  let fresh=false;
  try{fresh=await finishLogin()}catch(e){show('setup');$('setupErr').textContent=e.message;return}
  if(finishLogin.rw)setTimeout(()=>toast('Pronto! Agora é só tocar no ✎ para editar.'),800);
  if(!LS.get('client')||!LS.get('tok')){show('setup');return}
  // A Microsoft encerra o login de apps web em 24 h: renova ao abrir, antes de começar a tocar.
  if(!fresh&&loginAge()>12*36e5&&navigator.onLine&&Date.now()-LS.get('auto',0)>6e4){LS.set('auto',Date.now());return login()}
  const root=LS.get('root');if(!root)return pick();
  S.tracks=(await DB.get('tracks').catch(()=>null))||[];S.arts=(await DB.get('arts').catch(()=>null))||[];index();show('library');render();loadYears();
  // O índice guardado basta: só lê o OneDrive sozinho se ainda não há índice, ou para terminar uma leitura que parou no meio.
  // Começar uma atualização é sempre um pedido da pessoa.
  if(!S.tracks.length)rescan();else resumeScan();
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
    $('useFolder').onclick=async()=>{LS.set('root',trail.at(-1));LS.del('idx');for(const k of ['tracks','arts','scan'])await DB.set(k,null).catch(()=>{});S.tracks=[];S.arts=[];index();S.stack=[];show('library');render();rescan()};
  }catch(e){fail(e);if(!(e instanceof LoginNeeded))ul.append(row('Tentar de novo','Não foi possível abrir a pasta',()=>pick(trail)))}
}
let scanning=false;
const scanMsg=m=>{$('scanS').textContent=m;$('scanS').hidden=!m};
// Leitura interrompida (tela apagada, app fechado, internet): continua sozinha de onde parou, sem nunca começar uma nova.
// Um erro do próprio OneDrive não é repetido sozinho (LS 'idxErr'): espera a pessoa tocar em Atualizar índice.
let netTries=0;
async function resumeScan(){
  if(scanning||document.hidden||!navigator.onLine||!LS.get('tok')||LS.get('idxErr'))return;
  const cp=await savedScan(LS.get('root')?.id);if(cp)rescan();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){netTries=0;resumeScan()}});
addEventListener('online',()=>{netTries=0;resumeScan()});
async function rescan(){ // atualiza o índice; enquanto isso, as listas e a pesquisa seguem usando o índice guardado
  if(scanning)return;scanning=true;
  const root=LS.get('root'),first=!S.tracks.length,same=()=>LS.get('root')?.id===root.id,verb=first?'Criando o índice':'Atualizando o índice';
  const use=async l=>{if(!same())return;S.tracks=l;S.arts=scan.arts||[];index();await DB.set('tracks',l);await DB.set('arts',S.arts);render()};
  LS.del('idxErr');scanMsg(verb+'…');wake();
  try{
    const l=await scan(root,(n,m,total)=>{netTries=0;if(same())scanMsg(m?`${verb}… lendo as informações de ${m} de ${total} músicas`:`${verb}…${n?' '+n2(n,'música','músicas'):''}`)},
      {fresh:LS.get('scanv')!==2,first,onList:first?use:null}); // scanv 2: relê as tags que o OneDrive não leu
    if(same()){COV.url.clear();COV.blob.clear();COV.stop=false;ART.got.clear();await use(l);await DB.set('scan',null);LS.set('scanv',2);LS.set('idx',Date.now());loadYears();
      navigator.storage?.persist?.().catch(()=>{}); // pede ao navegador para não apagar o índice quando faltar espaço
      toast('Índice atualizado: '+n2(l.length,'música','músicas'))}
  }catch(e){if(e instanceof LoginNeeded)fail(e); // depois do login o app reabre e continua
    else if(e instanceof TypeError){console.warn(e); // ao acender a tela, os pedidos que estavam no ar falham: tenta de novo em seguida
      if(++netTries<=3)setTimeout(resumeScan,3e3);else toast('Sem conexão. A atualização do índice continua quando você voltar ao app.')}
    else{console.warn(e);LS.set('idxErr',1);toast(e.message+'. A leitura parou no meio: toque em ⋯ > Atualizar índice para continuar.')}}
  finally{scanning=false;scanMsg('');sleepOk();render()}
  if(!same()&&LS.get('root'))rescan(); // trocou de pasta durante a leitura
}

/* ---------- biblioteca ---------- */
const C=new Intl.Collator('pt-BR',{sensitivity:'base',numeric:true});
const disc=f=>f.replace(/ \/ (cd|dis[ck]o?|disk)\s*\d+$/i,''); // junta "Álbum / CD1" e "Álbum / CD2"
// Sem tags, o nome das pastas diz o resto: "Artista / 1986 - Álbum", "Artista - Álbum (1986)" e parecidos.
const YR=/^(?:(?:19|20)\d\d)$/;
const GROUP=/^\s*\d{1,3}\s*$|^\s*[([]?\s*(19|20)\d\d|\b(albums?|álbu(m|ns)|discograph|discografia|compila|coletâneas?|singles?|eps?|ao vivo|live albums?|bootlegs?|box sets?|studio|est[uú]dio|outros|others|extras?)\b/i;
function fromFolder(path,root){
  const p=disc(path).split(' / '),own=p.at(-1);
  let name=own.replace(/\s*\[[^\]]*(flac|mp3|kbps|320|v0|cd|web|deluxe|remaster)[^\]]*\]/gi,'').trim(),year=0,artist='';
  let m=name.match(/^[([]?((?:19|20)\d\d)[)\]]?\s*[-–.]?\s+(.+)$/);if(m){year=+m[1];name=m[2]}
  m=name.match(/^(.+?)\s*[([]((?:19|20)\d\d)[)\]]\s*$/);if(m){name=m[1];year||=+m[2]}
  m=name.match(/^(.+?)\s+[-–]\s+(.+)$/);if(m&&!YR.test(m[1])){artist=m[1].trim();name=m[2].trim()}
  m=name.match(/^((?:19|20)\d\d)\s+[-–]\s+(.+)$/);if(m){year||=+m[1];name=m[2]}
  // Sobe pelas pastas pulando as de agrupamento ("(1954 - 1962) Capitol albums", "Discografia", "Ao vivo").
  for(let i=p.length-2,n=0;!artist&&i>=(p[0]===root?1:0)&&n<3;i--,n++){const q=p[i];
    if(/^(m[uú]sic|music|mp3|discos?$|cds?$)/i.test(q))break;
    if(GROUP.test(q))continue;artist=q.replace(/^\d+\s*[-.]\s*/,'').trim()}
  return{title:name.trim()||own,artist,year};
}
function index(){
  const m=new Map(),root=LS.get('root')?.name,ff=new Map();
  for(const t of S.tracks){
    let F=ff.get(t.folder);if(!F)ff.set(t.folder,F=fromFolder(t.folder,root));
    if(t.fa){t.artist='';delete t.fa}                       // artista tirado da pasta é refeito a cada vez, nunca fica guardado
    if(!t.artist&&F.artist){t.artist=F.artist;t.fa=1}
    const k=t.album?'a|'+norm(t.album)+'|'+(t.aa?norm(t.aa):disc(t.folder)):'f|'+disc(t.folder);t.ak=k;
    let A=m.get(k);if(!A)m.set(k,A={key:k,title:t.album||F.title,tracks:[],arts:new Set(),aa:'',year:0,fy:F.year,dur:0,imgs:[]});
    A.tracks.push(t);if(t.artist)A.arts.add(t.artist);A.aa||=t.aa;if(t.year&&(!A.year||t.year<A.year))A.year=t.year;A.dur+=t.dur;
    if(t.img&&!A.imgs.includes(t.img))A.imgs.push(t.img);
    const fd=fileDisc(t.name);t.n=t.track||fileNum(t.name);t.dn=t.disc||(t.track?0:fd)||1; // sem número na tag, usa o do nome do arquivo
  }
  for(const A of m.values()){
    A.year||=A.fy||ALB.year.get(A.key)||0;
    A.artist=A.aa||(A.arts.size===1?[...A.arts][0]:A.arts.size?'Vários artistas':'Artista desconhecido');
    A.tracks.sort(byNum);
    A.cands=[...A.imgs.slice(0,2),...A.tracks.slice(0,2).map(t=>t.id)];
  }
  S.albums=m;
  // Artistas pelo "artista do álbum": participações especiais não viram um artista à parte.
  const ar=new Map(),local=new Map(S.arts.map(x=>[x.path,x.id]));
  for(const A of m.values()){const k=A.artist;let R=ar.get(k);if(!R)ar.set(k,R={name:k,albums:[],n:0,file:null});R.albums.push(A);R.n+=A.tracks.length;
    if(!R.file)for(const t of A.tracks.slice(0,1)){const p=t.folder.split(' / ');for(let i=p.length;i>1;i--){const f=local.get(p.slice(0,i).join(' / '));if(f){R.file=f;break}}}}
  S.artists=ar;
}
const view=()=>S.stack.at(-1);
function enter(v){v.q=$('search').value;S.stack.push(v);S.limit=150;$('search').value='';history.pushState({v:S.stack.length},'');render();scrollTo(0,0)}
addEventListener('popstate',()=>{if(!$('now').hidden)return closeNow();if(S.stack.length){$('search').value=S.stack.pop().q||'';S.limit=150;render()}});
$('groupBack').onclick=$('artBack').onclick=()=>history.back();

const SORT={artist:(a,b)=>C.compare(a.artist,b.artist)||a.year-b.year||C.compare(a.title,b.title),
  title:(a,b)=>C.compare(a.title,b.title)||C.compare(a.artist,b.artist),
  year:(a,b)=>(b.year||0)-(a.year||0)||C.compare(a.artist,b.artist)||C.compare(a.title,b.title)};
const mins=s=>{const m=Math.round(s/60);return m<60?m+' min':Math.floor(m/60)+' h '+String(m%60).padStart(2,'0')+' min'};
const n2=(n,a,b)=>n===1?'1 '+a:n+' '+b;

const TITLE={home:'Início',artists:'Artistas',albums:'Álbuns',songs:'Músicas',folders:'Pastas'};
// O campo de pesquisa diz o que filtra: cada lista procura só nela; o Início procura em tudo.
const FIND={home:'Buscar música, artista ou álbum',artists:'Pesquisar artistas',albums:'Pesquisar álbuns',songs:'Pesquisar músicas',folders:'Pesquisar pastas',
  album:'Pesquisar neste álbum',artist:'Pesquisar álbuns deste artista',decade:'Pesquisar nesta década',folder:'Pesquisar nesta pasta'};
const greet=()=>{const h=new Date().getHours();return h>=5&&h<12?'Bom dia':h>=12&&h<18?'Boa tarde':'Boa noite'};
function render(){
  for(const b of $('tabs').children)b.setAttribute('aria-selected',b.dataset.tab===S.tab);
  {const home=S.tab==='home'&&!S.stack.length,stats=S.tracks.length?[n2(S.artists.size,'artista','artistas'),n2(S.albums.size,'álbum','álbuns'),n2(S.tracks.length,'música','músicas')].join(' · '):'';
    $('pageT').textContent=home?greet():TITLE[S.tab];$('pageS').textContent=home?stats:'';$('sideS').textContent=stats||'Biblioteca no aparelho'}
  const v=view(),q=norm($('search').value),ul=$('items');let rows,tracks,shelf=false,what='músicas';
  $('search').placeholder=FIND[v?.t||S.tab];$('search').setAttribute('aria-label',$('search').placeholder);
  const hit=s=>!q||norm(s).includes(q),songHit=t=>hit(t.title+' '+t.artist+' '+t.album);
  $('groupHead').hidden=!v||v.t==='artist';$('bar').hidden=v?.t==='album'||v?.t==='artist';$('albumHead').hidden=v?.t!=='album';$('groupName').textContent=v&&v.t==='folder'?v.k:'';
  $('artHead').hidden=v?.t!=='artist';if(v?.t==='artist')artHead(v.k);
  if(v?.t==='decade')$('groupName').textContent=decade(v.k);
  const atHome=!v&&S.tab==='home';$('home').hidden=!atHome;$('items').hidden=atHome;
  if(atHome){$('bar').hidden=true;$('more').hidden=true;$('sort').hidden=true;$('shuffleAll').hidden=true;S.vis=S.tracks;return home(q)}
  if(v?.t==='album'){
    const A=S.albums.get(v.k);if(!A){S.stack.pop();return render()}
    head(A);tracks=A.tracks.filter(songHit);
    const discs=new Set(tracks.map(t=>t.dn)).size>1;
    rows=tracks.map((t,i)=>()=>{const li=song(t,t.title,[t.artist!==A.artist&&t.artist,t.dur&&fmt(t.dur)].filter(Boolean).join(' · '),()=>start(tracks,i)),
      b=li.firstChild,w=document.createElement('span'),n=el('span','tn',t.n?(discs?t.dn+'-':'')+t.n:'–');w.append(...b.childNodes);b.append(n,w);b.classList.add('wn');return li});
  }else if(!v&&S.tab==='artists'){
    const ar=[...S.artists.values()].filter(R=>hit(R.name)).sort((a,b)=>C.compare(a.name,b.name));
    shelf=true;what='artistas';tracks=ar.flatMap(R=>R.albums.flatMap(A=>A.tracks));rows=ar.map(R=>()=>artistTile(R));
  }else if(v?.t==='artist'||v?.t==='decade'||(!v&&S.tab==='albums')){
    let al=[...S.albums.values()];
    if(v?.t==='decade')al=al.filter(A=>A.year&&A.year-A.year%10===v.k).sort((a,b)=>a.year-b.year||C.compare(a.artist,b.artist));
    else if(v)al=al.filter(A=>A.artist===v.k||A.tracks.some(t=>t.artist===v.k)).sort((a,b)=>(a.year||9999)-(b.year||9999)||C.compare(a.title,b.title));else al.sort(SORT[S.sort]);
    al=al.filter(A=>hit(A.title+' '+A.artist));shelf=true;what='álbuns';
    tracks=al.flatMap(A=>v?.t==='artist'?A.tracks.filter(t=>t.artist===v.k||A.artist===v.k):A.tracks);
    rows=al.map(A=>()=>tile(A));
  }else if(v?.t==='folder'){
    tracks=S.tracks.filter(t=>t.folder===v.k&&songHit(t)).sort(byNum);
    rows=tracks.map((t,i)=>()=>song(t,t.title,[t.artist,t.album].filter(Boolean).join(' · '),()=>start(tracks,i),S.albums.get(t.ak)));
  }else if(S.tab==='songs'){
    tracks=S.tracks.filter(songHit);
    rows=tracks.map((t,i)=>()=>song(t,t.title,[t.artist,t.album].filter(Boolean).join(' · ')||t.folder,()=>start(tracks,i),S.albums.get(t.ak)));
  }else{ // pastas
    const m=new Map();tracks=S.tracks.filter(t=>hit(t.folder));for(const t of tracks)m.set(t.folder,(m.get(t.folder)||0)+1);what='pastas';
    rows=[...m].sort((a,b)=>C.compare(a[0],b[0])).map(([k,n])=>()=>row(k,n2(n,'música','músicas'),()=>enter({t:'folder',k})));
  }
  if(v?.t==='artist')$('artM').textContent=[n2(rows.length,'álbum','álbuns'),n2(tracks.length,'música','músicas')].join(' · ');
  S.vis=tracks;ul.className=shelf?(!v&&S.tab==='artists'?'shelf people':'shelf'):'list';
  ul.replaceChildren(...rows.slice(0,S.limit).map(f=>f()));$('more').hidden=rows.length<=S.limit;
  $('sort').hidden=!(shelf&&!v&&S.tab==='albums');$('sort').value=S.sort;
  const one={músicas:'música','álbuns':'álbum',artistas:'artista',pastas:'pasta'}[what];
  $('count').textContent=rows.length?n2(rows.length,one,what):S.tracks.length?'Nada encontrado':scanning?'':'Nenhuma música nesta pasta';
  $('shuffleAll').hidden=!tracks.length;
}
function head(A){
  const c=$('albCov');c.replaceChildren(cover(A,'big'));$('albT').textContent=A.title;$('albA').textContent=A.artist;
  $('albM').textContent=[A.year,n2(A.tracks.length,'música','músicas'),A.dur&&mins(A.dur)].filter(Boolean).join(' · ');
  $('albPlay').onclick=()=>start(A.tracks,0);$('albEd').onclick=()=>openEdit({A});$('albSrch').onclick=()=>openInfo({A});
  $('albShuf').onclick=()=>{S.shuffle=true;LS.set('shuffle',true);modes();start(A.tracks,Math.floor(Math.random()*A.tracks.length))};
}
function artistTile(R){
  const li=document.createElement('li'),b=document.createElement('button'),t=document.createElement('b'),m=document.createElement('small');
  t.textContent=R.name;m.textContent=n2(R.albums.length,'álbum','álbuns');
  b.append(photo(R,'thumb'),t,m);b.onclick=()=>enter({t:'artist',k:R.name});if(now()&&R.albums.some(A=>A.key===now().ak))b.className='on';li.append(b);return li;
}
function artHead(k){
  const R=S.artists.get(k),h=$('artHead');$('artN').textContent=k;
  if(h.dataset.k!==k){h.dataset.k=k;$('artBg').replaceChildren(R?photo(R,'fan','bg'):'');}
  const all=()=>S.vis;
  $('artPlay').onclick=()=>start(all(),0);$('artSrch').onclick=()=>openInfo({ar:k});
  $('artShuf').onclick=()=>{const l=all();S.shuffle=true;LS.set('shuffle',true);modes();start(l,Math.floor(Math.random()*l.length))};
}
function tile(A){
  const li=document.createElement('li'),b=document.createElement('button'),t=document.createElement('b'),m=document.createElement('small');
  t.textContent=A.title;m.textContent=[A.artist,A.year].filter(Boolean).join(' · ');m.dataset.ak=A.key;
  b.append(cover(A),t,m);b.onclick=()=>enter({t:'album',k:A.key});if(now()?.ak===A.key)b.className='on';li.append(b);return li;
}
$('tabs').onclick=e=>{const t=e.target.closest('[data-tab]')?.dataset.tab;if(!t)return;const back=S.stack.length;S.tab=t;LS.set('tab',t);S.stack=[];S.limit=150;$('search').value='';
  if(back)history.go(-back);render()};
$('sort').onchange=()=>{S.sort=$('sort').value;LS.set('sort',S.sort);S.limit=150;render()};
$('more').onclick=()=>{S.limit+=300;render()};
new IntersectionObserver(e=>{if(e[0].isIntersecting&&!$('more').hidden)$('more').click()},{rootMargin:'600px'}).observe($('more'));
let st;$('search').oninput=()=>{clearTimeout(st);st=setTimeout(()=>{S.limit=150;render();scrollTo(0,0)},120)};
$('search').onkeydown=e=>{if(e.key==='Enter')e.target.blur()}; // recolhe o teclado do celular
$('shuffleAll').onclick=()=>{const l=S.vis;S.shuffle=true;LS.set('shuffle',true);modes();start(l,Math.floor(Math.random()*l.length))};
// Aparência: Prata (padrão), Coral (o visual anterior) ou Escuro. Fica guardada no aparelho.
function tema(t){t=['coral','escuro'].includes(t)?t:'prata';if(t==='prata')delete document.documentElement.dataset.tema;else document.documentElement.dataset.tema=t;
  for(const b of $('temas').children)b.setAttribute('aria-checked',b.dataset.tema===t);
  document.querySelector('meta[name=theme-color]').content={coral:'#f8f9ff',escuro:'#111319'}[t]||'#eceef2'}
$('temas').onclick=e=>{const t=e.target.closest('[data-tema]')?.dataset.tema;if(!t)return;LS.set('tema',t);tema(t)};
tema(LS.get('tema'));
$('menuBtn').onclick=()=>{const d=LS.get('idx');
  $('idxS').textContent=scanning?'Atualizando agora…':d?'Última atualização: '+new Date(d).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'Procura músicas novas ou alteradas no OneDrive';$('menu').showModal()};
$('menu').onclick=async e=>{const a=e.target.closest('[data-act]')?.dataset.act;if(!a)return;$('menu').close();
  if(a==='rescan')rescan();if(a==='folder')pick();
  if(a==='logout'){audio.pause();const c=LS.get('client');for(const k of ['tok','root','shuffle','repeat','auto','hist','plays','idx','idxErr'])LS.del(k);await DB.clear().catch(()=>{});LS.set('client',c);location.reload()}};

/* ---------- início ---------- */
// Página de entrada: continuar de onde parou, tocados há pouco, artistas, novidades e sugestões do dia.
const decade=d=>'Anos '+(d<2000?String(d).slice(2):d);
function played(t){const A=S.albums.get(t.ak);if(!A)return;
  LS.set('hist',[A.key,...LS.get('hist',[]).filter(k=>k!==A.key)].slice(0,30));
  const p=LS.get('plays',{});p[A.artist]=(p[A.artist]||0)+1;LS.set('plays',p)}
// Sorteio que muda uma vez por dia: as sugestões não pulam a cada toque.
function daily(list,n,salt){const d=new Date();let s=Math.imul(d.getFullYear()*372+d.getMonth()*31+d.getDate(),2654435761)+salt>>>0;
  const r=()=>(s=Math.imul(s,1664525)+1013904223>>>0)/4294967296,a=[...list];
  for(let i=a.length-1;i>0;i--){const j=Math.floor(r()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a.slice(0,n)}
const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e};
function rail(title,items,more,cls){const s=el('section','rail'),h=el('div','rh');h.append(el('h2','',title));
  if(more){const b=el('button','link','Ver tudo');b.onclick=more;h.append(b)}
  const ul=el('ul','shelf scroll'+(cls?' '+cls:''));ul.append(...items);s.append(h,ul);return s}
function goTab(t){S.tab=t;S.stack=[];S.limit=150;render();scrollTo(0,0)}
function shuffled(l){if(!l.length)return;S.shuffle=true;LS.set('shuffle',true);modes();start(l,Math.floor(Math.random()*l.length))}
let homeSig='',flowKey='';
function home(q){
  const box=$('home'),hist=LS.get('hist',[]),sig=[q,S.tracks.length,S.albums.size,ALB.year.size,hist.join(),now()?.id,new Date().toDateString()].join('|');
  if(sig===homeSig&&box.childElementCount)return;homeSig=sig;
  const al=[...S.albums.values()],out=[];
  if(q){ // busca: artistas, álbuns e músicas de uma vez
    const hit=s=>norm(s).includes(q);
    const ar=[...S.artists.values()].filter(R=>hit(R.name)).sort((a,b)=>C.compare(a.name,b.name));
    const ab=al.filter(A=>hit(A.title+' '+A.artist)).sort(SORT.artist);
    const sg=S.tracks.filter(t=>hit(t.title+' '+t.artist+' '+t.album));
    if(ar.length)out.push(rail('Artistas',ar.slice(0,20).map(artistTile),ar.length>20&&(()=>goTab('artists')),'circle'));
    if(ab.length)out.push(rail('Álbuns',ab.slice(0,30).map(tile),ab.length>30&&(()=>goTab('albums'))));
    if(sg.length){const s=el('section','rail'),h=el('div','rh'),ul=el('ul','list');h.append(el('h2','',sg.length>1?sg.length+' músicas':'1 música'));
      if(sg.length>40){const b=el('button','link','Ver todas');b.onclick=()=>goTab('songs');h.append(b)}
      ul.append(...sg.slice(0,40).map((t,i)=>song(t,t.title,[t.artist,t.album].filter(Boolean).join(' · '),()=>start(sg,i),S.albums.get(t.ak))));s.append(h,ul);out.push(s)}
    if(!out.length)out.push(el('p','empty','Nada encontrado para essa busca.'));
    box.replaceChildren(...out);return;
  }
  if(!al.length){if(!scanning)out.push(el('p','empty','Nenhuma música nesta pasta. Toque em ⋯ para trocar de pasta.'));box.replaceChildren(...out);return}
  // Destaque: o último álbum tocado, ou uma sugestão do dia.
  const recent=hist.map(k=>S.albums.get(k)).filter(Boolean),H=recent[0]||daily(al,1,7)[0];
  // Atalhos em pílulas, como os climas do YouTube Music.
  {const a=el('div','quick'),s=el('button','on'),r=el('button');icon(s,'shuf');s.append(' Aleatório');s.onclick=()=>shuffled(S.tracks);
    icon(r,'casino');r.append(' Me surpreenda');r.onclick=()=>enter({t:'album',k:al[Math.floor(Math.random()*al.length)].key});a.append(s,r);out.push(a)}
  // Cover Flow: carrossel de discos. Toque no disco do lado (ou arraste) para passar; toque no do meio para abrir.
  {const c=el('div','hero'),flow=el('div','flow'),txt=el('div','ht'),tag=el('small'),ti=el('b'),sub=el('span'),b=el('button','play');
    const L=[H,...recent,...daily(al,12,5)].filter((A,i,l)=>l.indexOf(A)===i).slice(0,12),n=L.length;
    let i=Math.max(0,L.findIndex(A=>A.key===flowKey));
    const cs=L.map((A,j)=>{const x=cover(A,'fc');x.onclick=e=>{e.stopPropagation();if(j===i)enter({t:'album',k:A.key});else move(j)};flow.append(x);return x});
    function move(j){i=(j+n)%n;flowKey=L[i].key;const A=L[i];
      cs.forEach((x,k)=>{let d=k-i;if(n>2){if(d>n/2)d-=n;if(d<-n/2)d+=n}d=Math.max(-2,Math.min(2,d));x.style.setProperty('--d',d);x.classList.toggle('mid',!d);x.classList.toggle('near',Math.abs(d)===1);x.setAttribute('aria-hidden',Math.abs(d)>1)});
      tag.textContent=(A===recent[0]?'Cover Flow • Continuar ouvindo':A===H?'Cover Flow • Sugestão de hoje':'Cover Flow • '+(n>1?`${i+1} de ${n}`:'')).toUpperCase();
      ti.textContent=A.title;sub.textContent=[A.artist,A.year].filter(Boolean).join(' · ')}
    let x0=null;flow.onpointerdown=e=>{x0=e.clientX};
    flow.onpointerup=e=>{if(x0===null)return;const dx=e.clientX-x0;x0=null;if(Math.abs(dx)>40){flow._sw=Date.now();move(i+(dx<0?1:-1))}};
    flow.addEventListener('click',e=>{if(Date.now()-(flow._sw||0)<300)e.stopPropagation()},true);
    txt.append(tag,ti,sub);icon(b,'play');b.append(' Tocar agora');b.onclick=e=>{e.stopPropagation();start(L[i].tracks,0)};c.append(flow,txt,b);
    c.onclick=()=>enter({t:'album',k:L[i].key});c.setAttribute('role','button');c.tabIndex=0;
    c.onkeydown=e=>{if(e.key==='Enter')c.click();if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();move(i+(e.key==='ArrowRight'?1:-1))}};
    move(i);out.push(c)}
  // Escolhas rápidas: músicas soltas sorteadas do dia, com a duração ao lado.
  {const pk=daily(S.tracks,6,13);if(pk.length>2){const s=el('section','rail'),h=el('div','rh'),ul=el('ul','picks'),all=el('button','pill','Tocar tudo');
    all.onclick=()=>start(pk,0);h.append(el('h2','','Escolhas rápidas'),all);
    ul.append(...pk.map((t,i)=>{const li=el('li'),x=el('button'),w=el('span');w.append(el('b','',t.title),el('small','',t.artist||t.album||''));
      x.append(cover(S.albums.get(t.ak),'sm'),w,el('time','',t.dur?fmt(t.dur):''));x.onclick=()=>start(pk,i);if(now()?.id===t.id)x.className='on';li.append(x);return li}));
    s.append(h,ul);out.push(s)}}
  if(recent.length>1)out.push(rail('Ouvir novamente',recent.slice(0,15).map(tile)));
  const plays=LS.get('plays',{}),real=[...S.artists.values()].filter(R=>R.name!=='Vários artistas'&&R.name!=='Artista desconhecido');
  const fav=real.filter(R=>plays[R.name]).sort((a,b)=>plays[b.name]-plays[a.name]).slice(0,8);
  const arts=[...fav,...daily(real.filter(R=>!fav.includes(R)),14-fav.length,3)];
  if(arts.length)out.push(rail(fav.length?'Seus artistas':'Artistas para ouvir hoje',arts.map(artistTile),()=>goTab('artists'),'circle'));
  if(al.some(A=>A.tracks.some(t=>t.added))){const ad=A=>Math.max(...A.tracks.map(t=>t.added||0));
    out.push(rail('Adicionados recentemente',[...al].sort((a,b)=>ad(b)-ad(a)).slice(0,15).map(tile)))}
  const seen=new Set(recent.slice(0,10));
  out.push(rail('Para redescobrir',daily(al.filter(A=>!seen.has(A)&&A!==H),15,11).map(tile),()=>goTab('albums')));
  const dec=new Map();for(const A of al)if(A.year){const d=A.year-A.year%10;dec.set(d,(dec.get(d)||0)+1)}
  if(dec.size>1){const s=el('section','rail'),h=el('div','rh'),w=el('div','chips');h.append(el('h2','','Por década'));
    for(const [d,n] of [...dec].sort((a,b)=>a[0]-b[0])){const b=el('button');b.append(el('b','',decade(d)),el('small','',n2(n,'álbum','álbuns')));
      b.style.setProperty('--h',(d-1950)*23%360);b.onclick=()=>enter({t:'decade',k:d});w.append(b)}
    s.append(h,w);out.push(s)}
  box.replaceChildren(...out);
}

/* ---------- fotos dos artistas ---------- */
// Busca uma vez por artista e guarda no aparelho. Só procura quando a foto aparece na tela.
const ART={got:new Map(),run:new Map(),wait:new Map()};
function photo(R,kind,cls){
  const d=document.createElement('div');d.className='cov art'+(cls?' '+cls:'');d.style.setProperty('--h',hue(R.name));
  d.dataset.ini=(R.name.match(/[\p{L}\p{N}]+/gu)||['♪']).slice(0,2).map(w=>w[0]).join('').toUpperCase();d._R=R;d._kind=kind;
  const g=ART.got.get(R.name);if(g!==undefined){if(g)setPhoto(d,g);else albumPhoto(d,R)}else artSeen.observe(d);
  return d;
}
// Artista sem foto em lugar nenhum: mostra a capa de um disco dele, em vez das iniciais.
function albumPhoto(d,R){const A=R.albums?.find(a=>COV.url.get(a.key))||R.albums?.[0];if(!A)return;
  getCover(A).then(u=>{if(u&&d.isConnected&&!d.classList.contains('has'))setPhoto(d,{thumb:u,fan:u})}).catch(()=>{})}
function setPhoto(d,g){const u=g[d._kind]||g.thumb||g.fan;if(!u)return;const i=new Image();i.alt='';i.decoding='async';i.referrerPolicy='no-referrer';
  i.onload=()=>d.classList.add('has');i.onerror=()=>{i.remove();d.classList.remove('has')};i.src=u;d.replaceChildren(i)}
const artSeen=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){const d=e.target;artSeen.unobserve(d);const k=d._R.name;
  if(!ART.wait.has(k))ART.wait.set(k,new Set());ART.wait.get(k).add(d);getPhoto(d._R)}},{rootMargin:'300px'});
function getPhoto(R){
  if(!ART.run.has(R.name))ART.run.set(R.name,fetchPhoto(R).then(g=>{if(g!==undefined)ART.got.set(R.name,g);
    for(const d of ART.wait.get(R.name)||[])if(d.isConnected){if(g)setPhoto(d,g);else if(g===null)albumPhoto(d,R)}ART.wait.delete(R.name)}).finally(()=>ART.run.delete(R.name)));
  return ART.run.get(R.name);
}
async function fetchPhoto(R){ // undefined = tentar de novo depois
  const key='art:'+norm(R.name),c=await DB.get(key).catch(()=>null);
  if(c&&(c.file||null)===R.file){
    if(c.blob){const u=URL.createObjectURL(c.blob);return{thumb:u,fan:u}}
    if(c.thumb||c.fan)return c;
    if(c.miss&&c.v===2&&Date.now()-c.miss<14*864e5)return null; // v2: depois que o Wikidata entrou
  }
  // Ninguém mais olhando (rolou a tela rápido): deixa para depois e não gasta consulta.
  if(![...(ART.wait.get(R.name)||[])].some(d=>d.isConnected))return undefined;
  try{
    if(R.file){const u=await thumbUrl(R.file);if(u){const r=await fetch(u);if(r.ok){const blob=await shrink(await r.blob());await DB.set(key,{blob,file:R.file}).catch(()=>{});const o=URL.createObjectURL(blob);return{thumb:o,fan:o}}}}
    const g=await artistPhoto(R.name);await DB.set(key,g?{...g,file:R.file}:{miss:Date.now(),v:2,file:R.file}).catch(()=>{});return g;
  }catch(e){console.warn(e);return undefined}
}

/* ---------- capas ---------- */
// Cada capa é baixada uma vez, reduzida e guardada no aparelho.
const COV={web:new Set(),blob:new Map(),url:new Map(),wait:new Map(),q:[],busy:0,run:new Map(),stop:false};
const hue=s=>{let h=0;for(const c of s)h=(h*31+c.charCodeAt(0))>>>0;return h%360};
function cover(A,cls){
  const d=document.createElement('div');d.className='cov'+(cls?' '+cls:'');d.style.setProperty('--h',hue(A.key));d._key=A.key;
  d.dataset.ini=(A.title.match(/[\p{L}\p{N}]/gu)||['♪']).slice(0,2).join('').toUpperCase();
  const u=COV.url.get(A.key);if(u)put(d,u,A);else if(u===undefined){d._A=A;seen.observe(d)}
  return d;
}
function put(d,u,A){const i=new Image();i.alt='';i.decoding='async';i.src=u;
  i.onerror=()=>{i.remove();d.classList.remove('has');if(!u.startsWith('blob:')&&COV.url.get(A.key)===u){const w=COV.web.has(u);w?COV.url.set(A.key,null):COV.url.delete(A.key);DB.set('cov:'+A.key,w?{miss:Date.now(),sig:A.cands.join(',')}:{}).catch(()=>{})}};
  d.replaceChildren(i);d.classList.add('has')}
const seen=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){seen.unobserve(e.target);const A=e.target._A;
  if(!COV.wait.has(A.key))COV.wait.set(A.key,new Set());COV.wait.get(A.key).add(e.target);getCover(A).catch(()=>{}).then(()=>{if(!A.year&&!COV.stop)albumInfo(A)})}},{rootMargin:'400px'});
function getCover(A){
  if(COV.url.has(A.key))return Promise.resolve(COV.url.get(A.key));
  if(!COV.run.has(A.key))COV.run.set(A.key,new Promise((ok,no)=>{COV.q.push({A,ok,no});pump()}).finally(()=>COV.run.delete(A.key)));
  return COV.run.get(A.key);
}
async function pump(){
  while(COV.busy<4&&COV.q.length&&!COV.stop){const j=COV.q.shift();COV.busy++;
    fetchCover(j.A).then(u=>{COV.url.set(j.A.key,u);for(const d of COV.wait.get(j.A.key)||[])if(d.isConnected&&u)put(d,u,j.A);COV.wait.delete(j.A.key);j.ok(u)},
      e=>{if(e instanceof LoginNeeded)COV.stop=true;j.no(e)}).finally(()=>{COV.busy--;pump()})}
}
async function shrink(b){try{const bm=await createImageBitmap(b),s=Math.min(1,480/Math.max(bm.width,bm.height)),c=document.createElement('canvas');
  c.width=Math.round(bm.width*s);c.height=Math.round(bm.height*s);c.getContext('2d').drawImage(bm,0,0,c.width,c.height);bm.close?.();
  return await new Promise(r=>c.toBlob(r,'image/jpeg',.86))||b}catch{return b}}
async function fetchCover(A){
  const pk=await DB.get('pick:'+A.key).catch(()=>null);if(pk?.img){COV.web.add(pk.img);return pk.img} // escolhida em Pesquisar
  if(pk?.blob){COV.blob.set(A.key,pk.blob);return URL.createObjectURL(pk.blob)}
  const key='cov:'+A.key,sig=A.cands.join(','),c=await DB.get(key).catch(()=>null);
  if(c?.blob&&c.sig===sig){COV.blob.set(A.key,c.blob);return URL.createObjectURL(c.blob)}
  if(c?.url&&c.sig===sig&&Date.now()-c.at<36e5*6)return c.url;
  if(c?.online&&c.sig===sig){COV.web.add(c.online);return c.online}
  if(c?.miss&&c.sig===sig&&Date.now()-c.miss<7*864e5)return null;
  if(c?.local===false&&c.sig===sig)return web(A,key,sig);
  for(const id of A.cands){
    const u=await thumbUrl(id);if(!u)continue;
    try{const r=await fetch(u);if(!r.ok)throw 0;const blob=await shrink(await r.blob());await DB.set(key,{blob,sig}).catch(()=>{});COV.blob.set(A.key,blob);return URL.createObjectURL(blob)}
    catch{await DB.set(key,{url:u,at:Date.now(),sig}).catch(()=>{});return u} // sem permissão para guardar: usa o endereço direto
  }
  return web(A,key,sig);
}
// Sem capa na pasta nem na MP3: procura na internet pelo artista e nome do álbum.
async function web(A,key,sig){
  const o=await albumInfo(A);
  if(o===undefined){await DB.set(key,{local:false,sig}).catch(()=>{});return null} // falhou agora: tenta na próxima vez
  if(o?.img){COV.web.add(o.img);await DB.set(key,{online:o.img,sig}).catch(()=>{});return o.img}
  await DB.set(key,{miss:Date.now(),sig}).catch(()=>{});return null;
}
/* ---------- capa e ano pela internet ---------- */
const ALB={year:new Map(),run:new Map()};
async function loadYears(){ // anos achados antes, para a estante já sair ordenada
  let n=0;for(const A of S.albums.values())if(!A.year){const c=await DB.get('alb:'+A.key).catch(()=>null);if(c?.year){ALB.year.set(A.key,c.year);A.year=c.year;n++}}
  if(n)render();
}
function albumInfo(A){
  if(!ALB.run.has(A.key))ALB.run.set(A.key,(async()=>{
    const key='alb:'+A.key,c=await DB.get(key).catch(()=>null);
    if(c&&(c.img||c.year||Date.now()-c.miss<14*864e5))return c.miss?null:c;
    try{const o=await albumOnline(A.artist,A.title);await DB.set(key,o||{miss:Date.now()}).catch(()=>{});return o}
    catch(e){console.warn(e);ALB.run.delete(A.key);return undefined}
  })().then(o=>{if(o?.year&&!A.year){A.year=o.year;ALB.year.set(A.key,o.year);for(const d of document.querySelectorAll('[data-ak]'))if(d.dataset.ak===A.key)d.textContent=[A.artist,A.year].filter(Boolean).join(' · ');
      if(view()?.t==='album'&&view().k===A.key)head(A);if(now()?.ak===A.key)info()}return o}));
  return ALB.run.get(A.key);
}
// A tela de bloqueio e o carro mostram a capa: o Android aceita melhor uma imagem embutida.
const dataUrl=b=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result);f.onerror=()=>r(null);f.readAsDataURL(b)});
async function artwork(A){const u=await getCover(A).catch(()=>null);if(!u)return null;if(!u.startsWith('blob:'))return u;
  const b=COV.blob.get(A.key);return b?dataUrl(b):null}

/* ---------- reprodução ---------- */
function makeOrder(i){const r=S.queue.map((_,k)=>k);if(!S.shuffle){S.order=r;S.pos=i;return}
  r.splice(i,1);for(let k=r.length-1;k>0;k--){const j=Math.floor(Math.random()*(k+1));[r[k],r[j]]=[r[j],r[k]]}S.order=[i,...r];S.pos=0}
function start(list,i){S.queue=list;makeOrder(i);openNow();load()}
const peek=()=>S.pos+1<S.order.length?S.pos+1:S.repeat==='all'?0:-1;
async function load(at=0){
  const t=now(),id=++S.loadId;if(!t)return;
  if(!at)played(t);paint(t);loadLyrics(t);
  try{
    const pre=S.nextUrl,fresh=pre&&pre.id===t.id&&Date.now()-pre.when<30*6e4;S.nextUrl=null;
    // A próxima já está baixada no segundo tocador: troca na hora, sem esperar a internet.
    // A anterior só é calada quando a nova já está soando: o Android (tela apagada) encerra o
    // serviço de mídia do Chrome se houver qualquer instante sem som, e depois não deixa reabrir.
    if(fresh&&spare.dataset.id===t.id&&!spare.error){const old=audio;audio=spare;spare=old;audio.volume=old.volume;
      if(at)audio.currentTime=at;const p=audio.play();retire(old);refresh();return await p}
    clearSpare();
    const u=fresh?pre.url:await fileUrl(t.id);
    if(id!==S.loadId)return;
    audio.src=u;if(at)audio.currentTime=at;await audio.play();
  }catch(e){if(id!==S.loadId||e.name==='AbortError')return;if(e.name==='NotAllowedError'){S.resume=document.hidden;return toast('Toque em ▶ para começar')}if(e.name!=='NotSupportedError')fail(e)}
}
async function prefetch(){const p=peek();if(p<0||S.repeat==='one')return;const t=S.queue[S.order[p]];
  if(S.nextUrl?.id===t.id||prefetch.busy||S.retiring)return;prefetch.busy=true;
  try{const url=await fileUrl(t.id);if(now()&&peek()===p&&S.queue[S.order[p]]===t){S.nextUrl={id:t.id,url,when:Date.now()};spare.dataset.id=t.id;spare.src=url;spare.load()}findLyrics(t).catch(()=>{})}catch{}finally{setTimeout(()=>prefetch.busy=false,5e3)}}
function go(d){if(d<0&&audio.currentTime>4){audio.currentTime=0;return}
  const p=d>0?peek():Math.max(0,S.pos-1);if(p<0){audio.pause();audio.currentTime=0;return}S.pos=p;S.retry=0;load()}
function toggle(){if(!now())return;if(!audio.paused)return audio.pause();
  if(!audio.currentSrc||audio.error)return load(audio.currentTime||0);audio.play().catch(()=>{})}
// Cala o tocador anterior assim que o novo começa a tocar (ou em 1,5 s, no máximo).
function retire(old){const r=S.retiring={};const done=()=>{if(S.retiring!==r)return;S.retiring=null;if(spare===old)clearSpare()};
  audio.addEventListener('playing',done,{once:true});setTimeout(done,1500)}
function clearSpare(){S.retiring=null;if(!spare.getAttribute('src'))return;delete spare.dataset.id;spare.pause();spare.removeAttribute('src');spare.load()}
function dropNext(){S.nextUrl=null;clearSpare()}
// Eventos dos dois tocadores; só o que está tocando conta.
const on=(ev,f)=>{for(const el of [$('audio'),$('audio2')])el['on'+ev]=e=>{if(e.target===audio)f(e)}};
// Depois da troca de tocador, atualiza tempo, duração e botões com o novo.
function refresh(){onDur();onMeta();onPlay();onTime()}
on('ended',()=>{if(S.repeat==='one'){audio.currentTime=0;audio.play()}else go(1)});
on('error',()=>{if(!audio.getAttribute('src'))return;const t=now();if(S.retry++<1)return load(audio.currentTime||0); // link expirado: pede outro e continua
  toast(`Não foi possível tocar "${t?.title}"`);if(S.retry<5&&peek()>=0){const r=S.retry;S.pos=peek();setTimeout(()=>{S.retry=r;load()},1200)}});
on('playing',()=>{S.retry=0;S.resume=false});
function onPlay(){const n=audio.paused?'play':'pause';icon($('play'),n);icon($('miniPlay'),n);$('play').setAttribute('aria-label',audio.paused?'Tocar':'Pausar');
  if('mediaSession'in navigator)navigator.mediaSession.playbackState=audio.paused?'paused':'playing'}
on('play',onPlay);on('pause',onPlay);
let drag=false;
// Pinta a parte já tocada da barra (o Chrome não faz isso sozinho).
const fill=r=>r.style.setProperty('--p',r.value/r.max*100+'%');
function onTime(){const d=audio.duration,c=audio.currentTime;if(!drag){$('seek').value=$('mSeek').value=d?c/d*1000:0;fill($('seek'));fill($('mSeek'));$('tCur').textContent=$('mCur').textContent=fmt(c)}
  if(d&&(c>20||d-c<25))prefetch();handoff(d-c);sync()}
// Começa a próxima um pouquinho antes do fim desta, para nunca haver silêncio entre as faixas.
function handoff(left){if(!(left<1.2)||audio.paused||S.hand===S.loadId||S.repeat==='one')return;const p=peek(),t=p>=0&&S.queue[S.order[p]];
  if(!t||spare.dataset.id!==t.id||S.nextUrl?.id!==t.id||spare.readyState<3)return;
  const id=S.hand=S.loadId;setTimeout(()=>{if(S.loadId===id&&!audio.paused)go(1)},Math.max(0,(left-.3)*1e3))}
on('timeupdate',onTime);
function onDur(){if(isFinite(audio.duration))$('tDur').textContent=$('mDur').textContent=fmt(audio.duration)}
on('durationchange',onDur);
function onMeta(){try{if(isFinite(audio.duration))navigator.mediaSession.setPositionState({duration:audio.duration,position:Math.min(audio.currentTime,audio.duration)})}catch{}}
on('seeked',onMeta);on('loadedmetadata',onMeta);
for(const [r,c] of [['seek','tCur'],['mSeek','mCur']]){
  $(r).oninput=()=>{drag=true;fill($(r));$(c).textContent=fmt($(r).value/1000*audio.duration)};
  $(r).onchange=()=>{drag=false;if(isFinite(audio.duration))audio.currentTime=$(r).value/1000*audio.duration}}
// Volume (só aparece no computador; no celular quem manda são os botões do aparelho).
const vol=()=>{const v=+$('vol').value;fill($('vol'));audio.volume=spare.volume=v/100;$('vol').previousElementSibling.textContent=v?'volume_up':'volume_off'};
$('vol').value=LS.get('vol',100);vol();$('vol').oninput=()=>{vol();LS.set('vol',+$('vol').value)};
$('play').onclick=$('miniPlay').onclick=toggle;$('next').onclick=$('miniNext').onclick=()=>go(1);$('prev').onclick=$('miniPrev').onclick=()=>go(-1);
$('miniX').onclick=stop;
function modes(){for(const k of ['shuf','miniShuf'])$(k).setAttribute('aria-pressed',S.shuffle);
  for(const k of ['rep','miniRep']){const b=$(k);b.setAttribute('aria-pressed',S.repeat!=='off');b.dataset.m=S.repeat;icon(b,S.repeat==='one'?'repeat_one':'rep');
    b.setAttribute('aria-label',{off:'Repetir: desligado',all:'Repetir: todas',one:'Repetir: esta música'}[S.repeat])}}
$('shuf').onclick=$('miniShuf').onclick=()=>{S.shuffle=!S.shuffle;LS.set('shuffle',S.shuffle);dropNext();if(now())makeOrder(S.order[S.pos]);modes()};
$('rep').onclick=$('miniRep').onclick=()=>{S.repeat={off:'all',all:'one',one:'off'}[S.repeat];LS.set('repeat',S.repeat);modes()};
if('mediaSession'in navigator)for(const [a,f] of [['play',toggle],['pause',()=>audio.pause()],['nexttrack',()=>go(1)],['previoustrack',()=>go(-1)],['seekto',d=>{audio.currentTime=d.seekTime}]])try{navigator.mediaSession.setActionHandler(a,f)}catch{}

function paint(t){$('miniBar').hidden=false;info(t);
  const A=S.albums.get(t.ak);$('miniCov').replaceChildren(...A?[cover(A,'sm')]:[]);$('bigCov').replaceChildren(...A?[cover(A,'big')]:[]);
  if(A&&'mediaSession'in navigator)artwork(A).then(u=>{if(u&&now()===t)navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist,album:t.album,artwork:[{src:u,sizes:'480x480',type:'image/jpeg'}]})});
  $('tDur').textContent=$('mDur').textContent=fmt(t.dur);$('tCur').textContent=$('mCur').textContent='0:00';$('seek').value=$('mSeek').value=0;fill($('seek'));fill($('mSeek'));document.title=t.title+' · Nami';
  if('mediaSession'in navigator)navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist,album:t.album,artwork:[{src:'icon-512.png',sizes:'512x512',type:'image/png'}]});
  render()}
// Nome, artista, álbum e ano da música tocando (embaixo da capa grande).
function info(t=now()){if(!t)return;const A=S.albums.get(t.ak),ar=t.artist||A?.artist||t.folder,y=t.year||A?.year||'';
  $('miniT').textContent=$('nowT').textContent=t.title;$('miniA').textContent=$('nowA').textContent=ar;
  $('nowAl').textContent=$('nowFrom').textContent=t.album||A?.title||'';$('nowY').textContent=y}
// Fecha o player: para a música e tira a faixa de baixo.
function stop(){S.loadId++;audio.pause();audio.removeAttribute('src');audio.load();S.queue=[];S.order=[];S.pos=-1;dropNext();
  $('miniBar').hidden=true;document.title='Nami';if('mediaSession'in navigator){navigator.mediaSession.metadata=null;navigator.mediaSession.playbackState='none'}render()}
function openNow(){if($('now').hidden){$('now').hidden=false;document.body.style.overflow='hidden';history.pushState({now:1},'');S.cur=-1;sync();wake()}}
function closeNow(){$('now').hidden=true;document.body.style.overflow='';sleepOk()}
$('mini').onclick=openNow;$('closeNow').onclick=()=>history.back();
// Mantém a tela acesa só enquanto a letra está aberta.
// A tela fica acesa com o Tocando agora aberto ou enquanto o índice é lido.
let lock=null,locking=false;const awake=()=>(scanning||!$('now').hidden)&&!document.hidden;
async function wake(){if(locking||!awake()||(lock&&!lock.released))return;locking=true;
  try{lock=await navigator.wakeLock.request('screen')}catch{}finally{locking=false;sleepOk()}}
function sleepOk(){if(!awake()){lock?.release().catch(()=>{});lock=null}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(S.resume&&audio.paused&&now()){S.resume=false;audio.play().catch(()=>{})}wake();S.cur=-1;sync()}});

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

/* ---------- editar músicas ---------- */
// Muda faixa, título, artistas, álbum, disco e ano dentro da MP3, M4A ou FLAC (tags) e o nome do arquivo, direto no OneDrive.
let ED=null;
const isMp3=t=>TAGS.test(t.name||'')||!t.name; // arquivos em que o Nami grava as informações: MP3, M4A e FLAC
const F=['edTrack','edTitle','edArtist','edAA','edAlbum','edDisc','edYear'],KEY={edTrack:'track',edTitle:'title',edArtist:'artist',edAA:'aa',edAlbum:'album',edDisc:'disc',edYear:'year'};
const num=n=>n?String(n):'';
// Número da faixa que está no nome do arquivo: "03 - Música", "3. Música", "Track 03", "1-03 Música", "Artista - 03 - Música".
// Disco que está no nome do arquivo: "1-03 Música" ou "203 Música" (disco 2); 0 se não tiver.
function fileDisc(nm){const b=(nm||'').trim();let m;
  if(m=b.match(/^(\d{1,2})[-.](\d{1,3})(?=[\s._)-])/))return +m[1];
  if(m=b.match(/^\(?(\d{3})(?=[\s._)-])/))return Math.floor(+m[1]/100);
  return 0}
// Ordem das faixas: disco, depois o número (as sem número vão para o fim), depois o nome.
function byNum(a,b){return a.dn-b.dn||!a.n-!b.n||a.n-b.n||C.compare(a.title,b.title)}
function fileNum(nm){
  const b=(nm||'').replace(/\.[^.]+$/,'').trim();let m;
  if(m=b.match(/^(\d{1,2})[-.](\d{1,3})(?=[\s._)-])/))return +m[2]||0;       // disco-faixa
  if(m=b.match(/^\(?(\d{1,3})(?=[\s._)-]|$)/)){let k=+m[1];if(m[1].length===3)k%=100;return k} // 101 = disco 1, faixa 01
  if(m=b.match(/^(?:track|faixa)\s*(\d{1,3})\b/i))return +m[1];
  if(m=b.match(/\s-\s(\d{1,3})\s*[-.]\s/))return +m[1];
  return 0}
// Mostra a sugestão de número tirada do nome do arquivo; se a faixa está vazia, já preenche.
function trackSug(fill){
  const b=$('edTrackSug'),k=ED?.t&&isMp3(ED.t)?fileNum($('edFile').value):0,v=$('edTrack').value.trim();
  if(k&&fill&&!v){$('edTrack').value=String(k);$('edTrackSug').hidden=false;b.disabled=true;b.textContent=`Faixa ${k} sugerida pelo nome do arquivo`;return}
  b.hidden=!k||+v===k;b.disabled=false;b.textContent=`Usar faixa ${k} (do nome do arquivo)`}
$('edTrackSug').onclick=()=>{const k=fileNum($('edFile').value);if(k){$('edTrack').value=String(k);trackSug()}};
$('edFile').addEventListener('input',()=>trackSug());$('edTrack').addEventListener('input',()=>trackSug());
async function openEdit(o){
  ED=o;const t=o.t,A=o.A||S.albums.get(t.ak),d=$('edDlg');
  $('edErr').textContent='';$('edNote').textContent='';$('edSave').disabled=false;
  $('edPerm').hidden=!!LS.get('rw');$('edForm').hidden=!LS.get('rw');
  $('edH').textContent=t?'Editar música':'Editar álbum';$('edSongBox').hidden=$('edFileBox').hidden=!t;$('edTracksBox').hidden=!!t;
  const same=f=>{const s=new Set(A.tracks.map(f));return s.size===1?[...s][0]:null}; // valor igual em todas as faixas, ou nada
  const val=t?{track:num(t.track),title:t.title,artist:t.artist,aa:t.aa,album:t.album||A?.title||'',disc:num(t.disc),year:num(t.year||A?.year)}
    :{artist:same(x=>x.artist)??'',aa:A.artist,album:A.title,disc:num(same(x=>x.disc)),year:num(A.year)};
  o.old={};for(const k of F){$(k).value=val[KEY[k]]??'';$(k).disabled=false;$(k).classList.remove('sug');if(t||!['edTrack','edTitle'].includes(k))o.old[KEY[k]]=$(k).value}
  $('edDisc').placeholder=$('edArtist').placeholder=t?'':'vários';if(!t){if(val.disc)$('edDisc').placeholder='';if(val.artist)$('edArtist').placeholder=''}
  $('edTrackSug').hidden=true;$('edIdBox').hidden=!t||!isMp3(t);$('edKeys').hidden=true;$('edIdOut').replaceChildren();$('edId').disabled=false;
  if(t){$('edFile').value='';$('edExt').textContent='';
    if(!t.name)try{const j=await item(t.id);t.name=j.name;t.tag??=j.cTag}catch(e){fail(e)}
    if(ED!==o)return;
    const n=t.name||'';o.ext=(n.match(/\.[^.]+$/)||[''])[0];$('edFile').value=n.slice(0,n.length-o.ext.length);$('edExt').textContent=o.ext;o.file=$('edFile').value;
    if(!isMp3(t))$('edNote').textContent='Neste tipo de arquivo dá para mudar só o nome (o Nami grava informações em MP3, M4A e FLAC).';
    for(const k of F)$(k).disabled=!isMp3(t);
    trackSug(true);
  }else{
    await trackRows(o,A);if(ED!==o)return;
    const n=A.tracks.filter(x=>!isMp3(x)).length;$('edNote').textContent='Vale para as '+n2(A.tracks.length,'música','músicas')+' do álbum.'+(n?' '+n2(n,'arquivo de outro tipo vai','arquivos de outro tipo vão')+' ficar como está.':'');
  }
  if(!d.open)d.showModal();
}
// Lista de faixas do álbum, como a grade do Mp3tag: número, título e nome do arquivo de cada uma.
async function trackRows(o,A){
  const box=$('edTracks');box.replaceChildren();
  const miss=A.tracks.filter(x=>!x.name);if(miss.length)await Promise.all(miss.map(x=>item(x.id).then(j=>{x.name=j.name;x.tag??=j.cTag}).catch(()=>{})));
  o.rows=A.tracks.map(x=>{
    const d=document.createElement('div'),n=document.createElement('input'),ti=document.createElement('input'),f=document.createElement('div'),fi=document.createElement('input'),e=document.createElement('span');
    d.className='trk';f.className='f';n.inputMode='numeric';n.maxLength=3;n.value=num(x.track);n.setAttribute('aria-label','Faixa');
    ti.value=x.title;ti.setAttribute('aria-label','Título');fi.spellcheck=false;fi.setAttribute('aria-label','Nome do arquivo');
    const nm=x.name||'',ext=(nm.match(/\.[^.]+$/)||[''])[0];fi.value=nm.slice(0,nm.length-ext.length);e.textContent=ext;
    if(!isMp3(x))n.disabled=ti.disabled=true;else if(!n.value&&fileNum(nm)){n.value=String(fileNum(nm));n.classList.add('sug');n.title='Sugerido pelo nome do arquivo'}
    for(const i of [n,ti,fi])i.autocomplete='off';
    f.append(fi,e);d.append(n,ti,f);box.append(d);
    return{x,n,ti,fi,ext,old:{track:n.value,title:ti.value,file:fi.value}};
  });
}
$('edNum').onclick=()=>{let k=0;for(const r of ED?.rows||[])if(!r.n.disabled)r.n.value=String(++k)};
$('edFnum').onclick=()=>{for(const r of ED?.rows||[]){const k=fileNum(r.fi.value);if(k&&!r.n.disabled)r.n.value=String(k)}};
$('edNames').onclick=()=>{for(const r of ED?.rows||[]){const k=+r.n.value,t=r.ti.value.replace(/[\\/:*?"<>|]/g,'').trim()||r.fi.value;r.fi.value=(k?String(k).padStart(2,'0')+' - ':'')+t}};
$('edCancel').onclick=$('edPermNo').onclick=()=>{ED=null;$('edDlg').close()};
$('edPermOk').onclick=()=>{audio.pause();login(true)};
$('edSug').onclick=()=>{const t=ED?.t;if(!t)return;const n=($('edTitle').value||t.title).replace(/[\\/:*?"<>|]/g,'').trim(),k=+$('edTrack').value;
  $('edFile').value=(k?String(k).padStart(2,'0')+' - ':'')+n};
function editErr(e){
  if(e instanceof LoginNeeded)return fail(e);
  if(e.status===403||e.code==='accessDenied'){LS.del('rw');$('edForm').hidden=true;$('edPerm').hidden=false;return}
  $('edErr').textContent=e.status===409||e.code==='nameAlreadyExists'?'Já existe um arquivo com esse nome nesta pasta.':
    e.status===412?'O arquivo mudou no OneDrive enquanto você editava. Feche e tente de novo.':e instanceof TypeError?'Sem conexão. Verifique a internet.':e.message;
}
// Descobrir pelo som: lista o que o AcoustID reconheceu; tocar numa opção preenche os campos, e só Salvar grava no arquivo.
function acAsk(msg){$('edIdOut').replaceChildren(...msg?[el('p','err',msg)]:[]);$('acAppBox').hidden=!!AC_APP;$('acApp').value=LS.get('acApp')||'';$('acUser').value=LS.get('acUser')||'';$('edKeys').hidden=false}
$('acSave').onclick=()=>{LS.set('acApp',$('acApp').value.trim());LS.set('acUser',$('acUser').value.trim());$('edId').click()};
for(const i of ['acApp','acUser'])$(i).addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('acSave').click()}});
$('edId').onclick=async()=>{
  const o=ED,t=o?.t;if(!t)return;const k=acKeys(),out=$('edIdOut'),say=(s,c='note busy')=>out.replaceChildren(el('p',c,s));
  if(!k.client||!k.user)return acAsk($('edKeys').hidden?'':'Preencha as chaves para continuar.');
  $('edKeys').hidden=true;$('edId').disabled=true;
  try{
    say('Escutando a música…');o.fp??=await fingerprint(t);if(ED!==o)return;
    say('Procurando no AcoustID…');const l=acList(await acoustid(o.fp),t);if(ED!==o)return;
    if(!l.length)return say('O AcoustID não conhece esta gravação. Você pode preencher os campos à mão.','note');
    const ul=el('ul','rels');
    for(const x of l){const li=el('li'),b=el('button'),s=el('span','rt');b.type='button';
      s.append(el('b','',x.title),el('small','',x.artist),el('small','',[x.album,x.type].filter(Boolean).join(' · ')||'sem álbum'));
      b.append(s);b.setAttribute('aria-pressed',false);b.onclick=()=>acUse(o,x,ul,b);li.append(b);ul.append(li)}
    out.replaceChildren(el('p','note','Toque na opção certa para preencher os campos. Nada muda no arquivo até você salvar.'),ul,el('p','note'));
  }catch(e){if(ED!==o)return;console.warn(e);if(e instanceof LoginNeeded)fail(e);else if(e.key)acAsk('O AcoustID não aceitou as chaves. Confira as duas e tente de novo.');else say(e instanceof TypeError?'Não deu para conectar. Verifique a internet e tente de novo.':e.message,'err')}
  finally{if(ED===o)$('edId').disabled=false}
};
async function acUse(o,x,ul,b){
  for(const q of ul.querySelectorAll('button'))q.setAttribute('aria-pressed',q===b);
  const put=v=>{for(const k of F)if(v[KEY[k]]!==undefined){$(k).value=v[KEY[k]];$(k).classList.toggle('sug',$(k).value!==o.old[KEY[k]])}};
  const same=x.album&&squash(albumName(o.old.album))===squash(x.album),note=ul.nextSibling,run=o.idRun=(o.idRun||0)+1; // mesmo disco: não mexe no que já está certo
  put({track:o.old.track,disc:o.old.disc,year:o.old.year,aa:o.old.aa,album:o.old.album});
  put({title:x.title,...x.artist?{artist:x.artist}:{},...x.album&&!same?{album:x.album,aa:x.aa}:{},...same&&!o.old.aa?{aa:x.aa}:{}});trackSug(true);
  if(!x.rg){note.textContent='Campos preenchidos. Confira abaixo e toque em Salvar.';return}
  note.textContent='Campos preenchidos. Procurando o ano e o número da faixa…';let m=null;
  try{m=await acMore(x)}catch(e){console.warn(e)}
  if(ED!==o||run!==o.idRun)return;
  if(m){const v={};for(const k of ['track','disc','year'])if(m[k]&&!(same&&o.old[k]))v[k]=String(m[k]);put(v);trackSug()}
  note.textContent=m?'Campos preenchidos. Confira abaixo e toque em Salvar.':'O ano e a faixa não vieram (MusicBrainz ocupado). O resto está preenchido: confira e toque em Salvar.';
}
async function remember(t,j){ // guarda o que foi gravado até o OneDrive reler as tags do arquivo
  const ed=await DB.get('edits').catch(()=>null)||{};t.tag=j?.cTag||t.tag;
  ed[t.id]={at:Date.now(),tag:t.tag,v:{title:t.title,artist:t.fa?'':t.artist,aa:t.aa,album:t.album,year:t.year,track:t.track,disc:t.disc}};await DB.set('edits',ed).catch(()=>{});
}
async function saveTags(t,vals){
  const j=await retag(t.id,vals);
  for(const k of ['title','artist','aa','album'])if(vals[k]!==undefined)t[k]=vals[k];for(const k of ['year','track','disc'])if(vals[k]!==undefined)t[k]=+vals[k]||0;
  await remember(t,j);
}
$('edForm').onsubmit=async e=>{
  e.preventDefault();const o=ED;if(!o)return;const t=o.t,A=o.A;$('edErr').textContent='';
  const v={};for(const k of F)v[KEY[k]]=$(k).value.trim();
  if(v.year&&!/^\d{4}$/.test(v.year))return $('edErr').textContent='Escreva o ano com 4 números, como 1986.';
  if(v.track&&!/^\d{1,3}$/.test(v.track)||v.disc&&!/^\d{1,2}$/.test(v.disc))return $('edErr').textContent='Faixa e disco aceitam só números.';
  if(v.track)v.track=String(+v.track);if(v.disc)v.disc=String(+v.disc);
  if(t&&!v.title)return $('edErr').textContent='A música precisa de um nome.';
  const ch={};for(const k in o.old)if(v[k]!==o.old[k])ch[k]=v[k];if(!t&&ch.disc==='')delete ch.disc;
  const file=t?$('edFile').value.trim():'',newName=t&&file!==o.file;
  if(newName&&(!file||BADNAME.test(file)))return $('edErr').textContent='O nome do arquivo não pode ficar vazio nem ter \\ / : * ? " < > |';
  if(!t&&ch.artist==='')delete ch.artist;
  const rows=[];for(const r of o.rows||[]){const c={track:r.n.value.trim(),title:r.ti.value.trim(),file:r.fi.value.trim()};
    if(c.track&&!/^\d{1,3}$/.test(c.track))return $('edErr').textContent='Faixa aceita só números.';if(c.track)c.track=String(+c.track);
    if(!c.title&&!r.ti.disabled)return $('edErr').textContent='Toda música precisa de um título.';
    if(c.file!==r.old.file&&(!c.file||BADNAME.test(c.file)))return $('edErr').textContent='Nome de arquivo inválido: '+(c.file||'(vazio)');
    const d={};for(const k of ['track','title'])if(c[k]!==r.old[k])d[k]=c[k];if(r.disc&&String(r.disc)!==num(r.x.disc))d.disc=String(r.disc);rows.push({r,d,file:c.file!==r.old.file?c.file:null})}
  if(new Set((o.rows||[]).map(r=>r.fi.value.trim().toLowerCase())).size<(o.rows||[]).length)return $('edErr').textContent='Duas faixas ficaram com o mesmo nome de arquivo.';
  if(!Object.keys(ch).length&&!newName&&!rows.some(x=>Object.keys(x.d).length||x.file)){ED=null;$('edDlg').close();return}
  $('edSave').disabled=true;const key=view()?.t==='album'?view().k:null;let done=0;
  try{
    if(t){
      if(Object.keys(ch).length){$('edNote').textContent='Gravando as informações no arquivo…';await saveTags(t,ch)}
      if(newName){$('edNote').textContent='Mudando o nome do arquivo…';const old=t.name,j=await rename(t.id,file+o.ext);t.name=j.name;
        if(t.tag&&j.cTag&&(await DB.get('edits').catch(()=>null))?.[t.id])await remember(t,j);
        if(t.lrc)rename(t.lrc,base(j.name)+'.lrc').catch(x=>console.warn('letra .lrc não renomeada',x)); // a letra acompanha o nome da música
        if(old&&!old.startsWith(file))dropNext()}
    }else{
      const oa=A.artist,list=rows.filter(({r,d,file})=>file||(isMp3(r.x)&&(Object.keys(ch).length||Object.keys(d).length)));
      // Renomeia em duas etapas quando um nome novo é o antigo de outra faixa (ex.: trocar a numeração).
      const taken=new Set(rows.map(y=>y.r.old.file.toLowerCase()));
      for(const {r,d,file} of list){const x=r.x;
        $('edNote').textContent=`Gravando ${done+1} de ${list.length}…`;
        if(isMp3(x)){const vals={...d};for(const k of ['album','year','disc','artist'])if(k in ch)vals[k]=ch[k];
          if('aa'in ch){vals.aa=ch.aa;if(!('artist'in ch)&&(!x.artist||x.artist===oa||A.arts.size<=1))vals.artist=ch.aa}
          if(Object.keys(vals).length)await saveTags(x,vals)}
        if(file){const tmp=taken.has(file.toLowerCase())&&file.toLowerCase()!==r.old.file.toLowerCase();
          const j=await rename(x.id,(tmp?'~'+Date.now()+'-'+done+' ':'')+file+r.ext);x.name=j.name;if(tmp)r.tmp=file;
          if(x.lrc)await rename(x.lrc,base(j.name)+'.lrc').catch(()=>{});taken.delete(r.old.file.toLowerCase())}
        done++}
      for(const {r} of list)if(r.tmp){const j=await rename(r.x.id,r.tmp+r.ext);r.x.name=j.name;if(r.x.lrc)await rename(r.x.lrc,base(j.name)+'.lrc').catch(()=>{})}
    }
    const oldKey=A?.key,oldAA=A?.artist;
    index();await DB.set('tracks',S.tracks).catch(()=>{});
    if(A)await carry(oldKey,oldAA,S.albums.get(A.tracks[0]?.ak));
    const f=(t||A.tracks[0]);if(key&&f&&S.albums.has(f.ak)&&(A||!S.albums.has(key)))view().k=f.ak; // o álbum pode ter mudado de nome
    if(now()&&(t?now()===t:A.tracks.includes(now())))info()
    render();ED=null;$('edDlg').close();toast(t?'Música atualizada':'Álbum atualizado');
  }catch(err){console.warn(err);editErr(err);if(done){index();DB.set('tracks',S.tracks).catch(()=>{});render();$('edErr').textContent+=` (${n2(done,'música já foi atualizada','músicas já foram atualizadas')})`}}
  finally{$('edSave').disabled=false;if(!$('edErr').textContent)$('edNote').textContent=''}
};
$('nowEd').onclick=()=>{if(now())openEdit({t:now()})};
// Álbum ou artista mudou de nome na edição: a capa e a foto escolhidas vão junto.
async function carry(oldKey,oldAA,N){if(!N)return;
  if(N.key!==oldKey){const p=await DB.get('pick:'+oldKey).catch(()=>null);if(p&&!(await DB.get('pick:'+N.key).catch(()=>null))){await DB.set('pick:'+N.key,p).catch(()=>{});COV.url.delete(N.key)}}
  if(oldAA&&N.artist!==oldAA){const c=await DB.get('art:'+norm(oldAA)).catch(()=>null),k='art:'+norm(N.artist);
    if(c?.pick&&!(await DB.get(k).catch(()=>null))?.pick){await DB.set(k,{...c,file:S.artists.get(N.artist)?.file??null}).catch(()=>{});ART.got.delete(N.artist)}}}

/* ---------- pesquisar artista e álbum ---------- */
// Mostra capas, fotos, textos e dados achados na internet. Tocar numa imagem passa a usá-la no Nami (só neste aparelho).
let INF=null;
function openInfo(o){
  const t=o.t,A=o.A||(t&&S.albums.get(t.ak)),ar=o.ar||t?.artist||A?.artist||'';
  INF={A,ar,run:0,as:''};$('infoAr').value=NOPHOTO.test(ar)?'':ar;$('infoAl').value=A?A.title:'';$('infoAlBox').hidden=!A;
  $('infoDlg').showModal();$('infoForm').requestSubmit();
}
$('infoClose').onclick=()=>$('infoDlg').close();
$('infoForm').onsubmit=async e=>{e.preventDefault();if(!INF)return;const id=++INF.run,ar=$('infoAr').value.trim(),al=INF.A?$('infoAl').value.trim():'';
  const q=[ar,al].filter(Boolean).join(' '),g='https://www.google.com/search?q='+encodeURIComponent(q);
  $('infoG').href=g;$('infoGi').href=g+'&udm=2';$('infoYt').href='https://www.youtube.com/results?search_query='+encodeURIComponent(q);$('infoWeb').hidden=!q;
  const out=$('infoOut');if(!q)return out.replaceChildren(el('p','note','Escreva o nome do artista ou do álbum.'));
  out.replaceChildren(el('p','note busy','Pesquisando…'));
  const [ra,rr]=await Promise.all([INF.A&&al?searchAlbum(ar,al).catch(()=>undefined):null,ar?searchArtist(ar).catch(()=>undefined):null]);
  if(id!==INF.run||!$('infoDlg').open)return;
  INF.as=rr?.as||'';const parts=[];
  if(INF.A&&al)parts.push(infoPart('Álbum',ra,'capas',u=>COV.url.get(INF.A.key)===u,x=>x.src==='TheAudioDB'?x.thumb:x.img,pickCover));
  if(ar)parts.push(infoPart('Artista',rr,'fotos',u=>{const g=ART.got.get(INF.ar);return!!g&&(g.fan===u||g.thumb===u)},x=>x.img,pickPhoto));
  if(INF.A&&al)parts[0].firstChild.after(relBlock(ar,al));
  out.replaceChildren(...parts);
};
function infoPart(h,r,what,isOn,url,choose){
  const s=el('section','info');s.append(el('h3','',h));
  if(r===undefined){s.append(el('p','err','Não deu para pesquisar agora. Veja se há internet e tente de novo.'),own(what,choose));return s}
  if(!r){s.append(el('p','note','Nada encontrado. Confira o nome acima e pesquise de novo.'),own(what,choose));return s}
  if(r.as)s.append(el('p','note','Encontrado como “'+r.as+'”.'));
  if(r.imgs.length){
    const ul=el('ul','imgs');
    for(const x of r.imgs){const li=el('li'),b=el('button'),i=new Image(),u=url(x);i.alt='';i.loading='lazy';i.referrerPolicy='no-referrer';i.src=x.thumb;
      i.onerror=()=>li.remove();b.append(i,el('small','',x.src));b.setAttribute('aria-pressed',isOn(u));b.setAttribute('aria-label','Usar esta imagem ('+x.src+')');
      b.onclick=async()=>{await choose(x);for(const o of ul.querySelectorAll('button'))o.setAttribute('aria-pressed',o===b)};li.append(b);ul.append(li)}
    s.append(ul,el('p','note','Toque numa imagem para usar no Nami.'));s.append(own(what,choose));
    const back=el('button','link',what==='capas'?'Voltar à capa original':'Voltar à foto original');back.onclick=async()=>{await choose(null);for(const o of ul.querySelectorAll('button'))o.setAttribute('aria-pressed',false);toast(what==='capas'?'Capa original de volta':'Foto original de volta')};s.append(back);
  }
  if(!r.imgs.length)s.append(own(what,choose));
  if(r.facts.length)s.append(el('p','facts',r.facts.join(' · ')));
  if(r.text){const p=el('p','txt',r.text),m=el('button','link','Ler tudo');p.title='Fonte: '+r.textSrc;
    m.onclick=()=>{p.classList.toggle('open');m.textContent=p.classList.contains('open')?'Ler menos':'Ler tudo'};
    s.append(p,el('small','src','Texto: '+r.textSrc));requestAnimationFrame(()=>{if(p.scrollHeight>p.clientHeight+2)p.after(m)})}
  if(r.links.length){const d=el('div','links');for(const l of r.links){const a=el('a','',l.t);a.href=l.u;a.target='_blank';a.rel='noopener';d.append(a)}s.append(d)}
  return s;
}
// Edições do disco, como o "Procurar informações do álbum" do Media Player: escolhe a que tem as mesmas músicas e o Nami preenche tudo.
function relBlock(ar,al){
  const box=el('div','rel'),go=el('button','relGo');go.innerHTML='<span class="ms" aria-hidden="true">library_music</span> Escolher a edição certa do disco';
  box.append(el('h4','','Edições do disco'),el('p','note','Como no Media Player: escolha a edição com as mesmas músicas que as suas, e o Nami preenche números e nomes das faixas, álbum, artista, ano e capa.'),go);
  go.onclick=()=>relList(box,ar,al);return box}
async function relList(box,ar,al){
  const A=INF.A,id=INF.run;box.replaceChildren(el('h4','','Edições do disco'),el('p','note busy','Procurando as edições…'));
  let R;try{R=await mbReleases(ar,al)}catch(e){console.warn(e);R=null}
  if(id!==INF.run)return;const n=A.tracks.length,l0=R?.list;
  if(!R){box.lastChild.replaceWith(el('p','err','O MusicBrainz está ocupado agora. Tente de novo daqui a um minuto.'));return}
  if(!l0.length){box.lastChild.replaceWith(el('p','note','Nenhuma edição encontrada. Confira o nome do artista e do álbum acima.'));return}
  let l=l0;
  l=l.map((x,i)=>({x,i})).sort((a,b)=>(a.x.tracks!==n)-(b.x.tracks!==n)||a.i-b.i).map(o=>o.x);
  const ul=el('ul','rels');
  for(const x of l){const li=el('li'),b=el('button'),c=el('span','rc'),i=new Image(),t=el('span','rt');
    i.alt='';i.loading='lazy';i.referrerPolicy='no-referrer';i.onerror=()=>i.remove();i.src=x.thumb;c.append(i);
    t.append(el('b','',x.title),el('small','',[x.artist,x.year,x.country,x.label].filter(Boolean).join(' · ')),
      el('small','',[x.format,n2(x.tracks,'faixa','faixas'),x.discs>1&&x.discs+' discos',x.type==='Compilation'&&'coletânea',x.status&&x.status!=='Official'&&'não oficial'].filter(Boolean).join(' · ')));
    if(x.tracks===n)t.append(el('em','','Mesmo número de músicas que o seu'));
    b.append(c,t);b.onclick=()=>relShow(box,ar,al,x);li.append(b);ul.append(li)}
  const why=[R.as&&`Artista encontrado como “${R.as}”.`,R.all&&`Nenhuma edição chamada “${al}”: estas são todas as do artista.`].filter(Boolean).join(' ');
  box.lastChild.replaceWith(...why?[el('p','note',why)]:[],el('p','note',`Você tem ${n2(n,'música','músicas')} neste álbum. Toque na edição certa para comparar as faixas.`),ul);
}
// Liga cada música sua a uma faixa da edição: pelo nome, depois pela duração e pelo número.
function matchRel(loc,rt){
  const words=s=>new Set(norm(s.replace(/\s*[([][^)\]]*[)\]]/g,'')).split(' ').filter(Boolean));
  const sim=(a,b)=>{const x=words(a),y=words(b);if(!x.size||!y.size)return 0;let k=0;for(const w of x)if(y.has(w))k++;return k/Math.max(x.size,y.size)};
  const sc=[];loc.forEach((t,i)=>rt.forEach((r,j)=>{const s=sim(t.title,r.title)+(t.dur&&r.dur&&Math.abs(t.dur-r.dur)<4?.3:0)+(t.n&&t.n===r.n&&(t.dn||1)===(r.disc||1)?.2:0);if(s>=.45)sc.push([s,i,j])}));
  sc.sort((a,b)=>b[0]-a[0]);const m=new Map(),used=new Set();
  for(const [,i,j] of sc)if(!m.has(loc[i])&&!used.has(j)){m.set(loc[i],rt[j]);used.add(j)}
  if(loc.length===rt.length){const fl=loc.filter(t=>!m.has(t)),fr=rt.filter((_,j)=>!used.has(j));if(fl.length===fr.length)fl.forEach((t,k)=>m.set(t,fr[k]))} // o que sobrou, na ordem
  return m}
async function relShow(box,ar,al,x){
  const A=INF.A,id=INF.run,back=el('button','link','← Outras edições');back.onclick=()=>relList(box,ar,al);
  const top=el('div','rhd'),c=el('span','rc'),i=new Image();i.alt='';i.referrerPolicy='no-referrer';i.onerror=()=>i.remove();i.src=x.img;c.append(i);
  const t=el('span','rt');t.append(el('b','',x.title),el('small','',[x.artist,x.year,x.country,x.label,x.format].filter(Boolean).join(' · ')));top.append(c,t);
  box.replaceChildren(back,top,el('p','note busy','Lendo as faixas desta edição…'));
  let R;try{R=await mbRelease(x.id)}catch(e){console.warn(e);R=null}
  if(id!==INF.run)return;
  if(!R){box.lastChild.replaceWith(el('p','err','Não deu para ler as faixas agora. Tente de novo.'));return}
  const m=matchRel(A.tracks,R.tracks),inv=new Map([...m].map(([a,b])=>[b,a])),ol=el('ol','rtr');
  for(const r of R.tracks){const li=el('li'),mine=inv.get(r);
    li.append(el('span','n',(R.discs>1?r.disc+'-':'')+r.n),el('span','t',r.title),el('span','d',r.dur?fmt(r.dur):''),
      el('small',mine?'ok':'no',mine?(norm(mine.title)===norm(r.title)?'✓ você tem':'✓ sua: '+mine.title):'você não tem'));ol.append(li)}
  const extra=A.tracks.filter(t=>!m.has(t));
  const sum=el('p','facts',`${m.size} de ${n2(A.tracks.length,'música sua bate','músicas suas batem')} com esta edição.`);
  const opt=(txt,on)=>{const l=el('label','chk'),c=document.createElement('input');c.type='checkbox';c.checked=on;l.append(c,document.createTextNode(' '+txt));return[l,c]};
  const [l1,c1]=opt('Números e nomes das faixas, álbum, artista do álbum e ano',m.size>0),[l2,c2]=opt('Capa: salvar como cover.jpg na pasta do álbum',true);
  const use=el('button','primary','Usar esta edição');
  box.lastChild.replaceWith(sum,ol,...extra.length?[el('p','note','Suas músicas sem par (ficam como estão): '+extra.map(t=>t.title).join(', '))]:[],l1,l2,use);
  use.onclick=()=>useRel(A,R,x,m,c1.checked,c2.checked,use);
}
async function useRel(A,R,x,m,tags,cov,btn){
  if(!tags&&!cov)return toast('Marque o que quer usar.');
  if(!LS.get('rw')){$('infoDlg').close();openEdit({A});return}
  btn.disabled=true;
  try{
    if(cov){btn.textContent='Salvando a capa…';let blob=null;
      try{const r=await fetch(x.img);if(r.ok)blob=await r.blob()}catch(e){console.warn(e)}
      if(blob){try{await putCover(A.tracks[0].id,blob.type==='image/jpeg'?blob:await shrink(blob))}catch(e){if(e instanceof LoginNeeded||e.status===403)throw e;console.warn(e);blob=null}}
      await DB.set('pick:'+A.key,{img:x.img}).catch(()=>{});COV.web.add(x.img);COV.url.set(A.key,x.img);COV.blob.delete(A.key);repaint();
      toast(blob?'Capa salva na pasta do álbum':'Capa usada no Nami (não deu para salvar na pasta)')}
    if(tags){$('infoDlg').close();await openEdit({A});if(ED?.A!==A||!ED.rows)return;
      const set=(k,v)=>{if(v&&$(k).value!==String(v)){$(k).value=String(v);$(k).classList.add('sug')}};
      set('edAA',R.artist);set('edAlbum',R.title);set('edYear',R.year);
      for(const r of ED.rows){const t=m.get(r.x);if(!t||r.n.disabled)continue;
        if(r.n.value!==String(t.n)){r.n.value=String(t.n);r.n.classList.add('sug')}
        if(t.title&&r.ti.value!==t.title){r.ti.value=t.title;r.ti.classList.add('sug')}
        if(R.discs>1)r.disc=t.disc}
      $('edNote').textContent=`Preenchido com a edição ${[x.format,x.year,x.country,x.label].filter(Boolean).join(', ')||'do MusicBrainz'}${R.year?` (ano do lançamento original: ${R.year})`:''}. O que mudou está em cor. Confira e toque em Salvar.`}
  }catch(e){console.warn(e);if(e instanceof LoginNeeded)fail(e);else if(e.status===403){LS.del('rw');$('infoDlg').close();openEdit({A})}else toast('Não deu: '+e.message)}
  finally{btn.disabled=false;btn.textContent='Usar esta edição'}
}
// Imagem sua: um arquivo do aparelho ou o endereço de uma imagem da internet (por exemplo, copiado do Google Imagens).
function own(what,choose){
  const d=el('div','own'),f=document.createElement('input'),pick=el('button','link',what==='capas'?'Usar uma imagem do aparelho':'Usar uma foto do aparelho'),
    paste=el('button','link','Colar o endereço de uma imagem'),row=el('div','row'),u=document.createElement('input'),ok=el('button','','Usar');
  f.type='file';f.accept='image/*';f.hidden=true;u.type='url';u.placeholder='https://…';u.setAttribute('aria-label','Endereço da imagem');row.hidden=true;row.append(u,ok);
  pick.onclick=()=>f.click();
  f.onchange=async()=>{const b=f.files[0];if(!b)return;const blob=await shrink(b);if(!blob)return toast('Não deu para abrir essa imagem.');await choose({blob})};
  paste.onclick=()=>{row.hidden=false;u.focus()};
  ok.onclick=async()=>{const v=u.value.trim();if(!/^https:\/\/\S+$/i.test(v))return toast('Cole um endereço que comece com https://');
    const i=new Image();i.referrerPolicy='no-referrer';i.onload=()=>choose({img:v,thumb:v,src:'endereço'});i.onerror=()=>toast('Esse endereço não abriu uma imagem.');i.src=v};
  d.append(el('div','links'),f,row);d.firstChild.append(pick,paste);return d}
// Troca a capa/foto em todo lugar que aparece agora.
function repaint(){$('artHead').dataset.k='';const t=now(),A=t&&S.albums.get(t.ak);if(A){$('miniCov').replaceChildren(cover(A,'sm'));$('bigCov').replaceChildren(cover(A,'big'))}render()}
async function pickCover(x){const A=INF.A;
  if(x?.blob){await DB.set('pick:'+A.key,{blob:x.blob}).catch(()=>{});COV.blob.set(A.key,x.blob);COV.url.set(A.key,URL.createObjectURL(x.blob));toast('Capa trocada')}
  else if(x){const u=x.src==='TheAudioDB'?x.thumb:x.img;await DB.set('pick:'+A.key,{img:u}).catch(()=>{});COV.web.add(u);COV.url.set(A.key,u);COV.blob.delete(A.key);toast('Capa trocada')}
  else{await DB.set('pick:'+A.key,null).catch(()=>{});COV.url.delete(A.key)}
  repaint()}
// A foto escolhida vale para todos os nomes do artista na janela: o digitado, o do álbum e o oficial ("Ara Ketu").
async function pickPhoto(x){
  const names=[...new Set([INF.ar,INF.A?.artist,INF.as].filter(Boolean))];
  for(const n of names){const R=S.artists.get(n),key='art:'+norm(n);
    if(x){const g=x.blob?{blob:x.blob,file:R?.file??null,pick:1}:{thumb:x.thumb,fan:x.img,src:x.src,file:R?.file??null,pick:1};await DB.set(key,g).catch(()=>{});
      if(x.blob){const o=URL.createObjectURL(x.blob);ART.got.set(n,{thumb:o,fan:o})}else ART.got.set(n,g)}
    else{await DB.set(key,{}).catch(()=>{});ART.got.delete(n)}}
  if(x)toast('Foto trocada');repaint()}
