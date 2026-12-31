'use strict';
const CACHE_PREFIX='ahl-bayt-cafe-shell-';
const CACHE_NAME=CACHE_PREFIX+'2026-12-31-v1';
const SHELL=[
 './','./index.html','./pos.html','./public-menu.html','./manifest.webmanifest',
 './assets/ahl-al-bayt-logo.png','./assets/cappuccino.webp','./assets/espresso.webp',
 './assets/lemonmint.webp','./assets/mango.webp','./assets/minttea.webp',
 './assets/mocha.webp','./assets/orange.webp','./assets/tea.webp',
 './assets/turkish.webp','./assets/water.webp','./assets/menu-qr.png'
];
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(CACHE_NAME);
  await cache.addAll(SHELL);
  await self.skipWaiting();
 })());
});
self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  const names=await caches.keys();
  await Promise.all(names.filter(name=>name.startsWith(CACHE_PREFIX)&&name!==CACHE_NAME).map(name=>caches.delete(name)));
  await self.clients.claim();
 })());
});
self.addEventListener('fetch',event=>{
 const request=event.request;
 if(request.method!=='GET'||request.mode==='navigate'&&new URL(request.url).origin!==self.location.origin)return;
 const url=new URL(request.url);
 if(url.origin!==self.location.origin)return;
 if(url.pathname.startsWith('/functions/')||url.pathname.includes('/rest/v1/')||url.pathname.includes('/auth/v1/'))return;
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE_NAME);
  if(request.mode==='navigate'){
   try{
    const response=await fetch(request);
    if(response.ok)await cache.put(request,response.clone());
    return response;
   }catch{
    return await cache.match(request)||await cache.match('./index.html')||Response.error();
   }
  }
  const cached=await cache.match(request);
  const network=fetch(request).then(async response=>{
   if(response.ok&&response.type==='basic')await cache.put(request,response.clone());
   return response;
  }).catch(()=>null);
  if(cached){event.waitUntil(network.then(()=>undefined));return cached}
  return await network||Response.error();
 })());
});
