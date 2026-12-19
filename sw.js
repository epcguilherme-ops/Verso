// Guarda só a "casca" do app. Músicas e chamadas à Microsoft nunca passam por aqui.
const C='verso-23',F=['./','index.html','app.css','tema.js','core.js','app.js','manifest.webmanifest','icon-192.png','icon-512.png','icon-maskable-512.png','fonts/wix-madefor-display.woff2','fonts/instrument-sans.woff2','fonts/spline-sans-mono.woff2','fonts/plus-jakarta-sans.woff2','fonts/red-hat-mono.woff2','fonts/icons.woff2'];
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(F)))});
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('verso-')&&x!==C).map(x=>caches.delete(x)))).then(()=>clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||!u.href.startsWith(registration.scope))return;
  const nav=e.request.mode==='navigate';
  e.respondWith(fetch(e.request).then(r=>{if(r.ok&&!u.search){const k=r.clone();e.waitUntil(caches.open(C).then(c=>c.put(e.request,k)))}return r})
    .catch(async()=>(await caches.match(e.request,{ignoreSearch:true}))||(nav?caches.match('index.html'):Response.error())))});
