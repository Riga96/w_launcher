// Cache only public app-shell assets; never cache authenticated cloud requests.
const CACHE_NAME='webtoon-launcher-v14';
const SHELL=['./','./index.html','./manifest.json','./icons/icon.svg','./css/style.css?v=2.3.0','./js/app.js?v=2.3.0','./js/cloud-sync.js?v=2.3.0','./js/parser.js?v=2.3.0','./js/storage.js?v=2.3.0','./js/local-covers.js?v=2.3.0','./js/launcher.js?v=2.3.0','./js/version.js?v=2.3.0','./js/updater.js?v=2.3.0','./js/ui.js?v=2.3.0'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE_NAME).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE_NAME&&k.startsWith('webtoon-launcher-')).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
const scope=new URL(self.registration.scope);
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==scope.origin||!u.pathname.startsWith(scope.pathname))return;
  if(u.pathname.endsWith('/version.json'))return;
  const isShell=e.request.mode==='navigate'||SHELL.some(p=>new URL(p,scope).pathname===u.pathname);
  if(!isShell)return;
  e.respondWith(fetch(e.request,{cache:'no-store'}).then(async r=>{
    if(r.ok){const cache=await caches.open(CACHE_NAME);await cache.put(e.request,r.clone());}return r;
  }).catch(async()=> (await caches.match(e.request))||(e.request.mode==='navigate'&&await caches.match(new URL('./index.html',scope)))||Response.error()));
});
