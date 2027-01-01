// 앱 셸 캐시 + 지도 타일 캐시 + 푸시 알림
const CACHE = 'notam-traffic-v48';
const TILES = 'notam-tiles-v1';
const TILE_MAX = 3000; // 저장할 최대 타일 수 (약 50~60MB 이내)
const SHELL = [
  './', './index.html', './notam.js', './nearby-core.js', './sections.js', './feed.js', './traffic-core.js', './traffic.js', './secure-core.js', './lock.js', './app.js', './manifest.webmanifest', './icon.svg', './icon-180.png',
  './icon-512.png', './vendor/leaflet/leaflet.css', './vendor/leaflet/leaflet.js',
  './vendor/leaflet/images/layers.png', './vendor/leaflet/images/layers-2x.png', './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png', './vendor/leaflet/images/marker-shadow.png'
];
// 같은 계정의 다른 GitHub Pages 앱과 캐시 저장소를 함께 쓰므로(같은 주소 origin), 이 앱 이름의 캐시만 정리
const OWN = k => /^notam-(traffic|tiles)-/.test(k);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => OWN(k) && k !== CACHE && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

let trimming = false, lastTrim = 0;
async function trimTiles() {
  // 타일마다 하지 않고 1분에 한 번만 정리 (휴대폰에서 지도 이동 시 부담 줄이기)
  if (trimming || Date.now() - lastTrim < 60000) return; trimming = true; lastTrim = Date.now();
  try {
    const c = await caches.open(TILES), ks = await c.keys();
    for (let i = 0; i < ks.length - TILE_MAX; i++) await c.delete(ks[i]);
  } finally { trimming = false; }
}
/** 네트워크를 ms 동안 기다리고, 늦거나 실패·오류 응답이면 저장본 (저장본도 없으면 네트워크 결과를 끝까지 기다림) */
function netOrCache(e, req, cacheName, ms, store) {
  const net = fetch(req).then(r => {
    if (r.ok && store) { const cp = r.clone(); e.waitUntil(caches.open(cacheName).then(c => c.put(e.request, cp)).then(cacheName === TILES ? trimTiles : undefined)); }
    return r;
  });
  const cached = () => caches.open(cacheName).then(c => c.match(e.request, { ignoreSearch: cacheName !== TILES }));
  return new Promise(resolve => {
    let done = false;
    const useCache = async () => { if (done) return; const c = await cached(); if (c && !done) { done = true; resolve(c); } };
    const t = setTimeout(useCache, ms);
    net.then(async r => {
      if (done) return;
      if (r.ok) { done = true; clearTimeout(t); resolve(r); return; }
      const c = await cached(); if (done) return; done = true; clearTimeout(t); resolve(c || r);   // 5xx 등은 저장본 우선
    }).catch(async () => {
      const c = await cached(); if (done) return; done = true; clearTimeout(t); resolve(c || Response.error());
    });
  });
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // 지도 타일: 본 적 있는 타일은 저장, 통신이 느리거나 안 되면 저장본
  if (/(^|\.)tile\.openstreetmap\.org$/.test(url.hostname)) {
    e.respondWith(netOrCache(e, e.request, TILES, 5000, true));
    return;
  }
  url.search = '';
  const isShell = url.origin === self.location.origin &&
    (SHELL.some(s => url.href === new URL(s, self.registration.scope).href) || url.pathname.includes('/vendor/leaflet/'));
  if (!isShell) return; // 데이터는 네트워크 그대로 (앱이 마지막 결과를 따로 보관)
  // Leaflet 은 버전이 바뀔 때만(CACHE 이름과 함께) 바뀌므로 저장본 먼저 (약한 신호에서 4초 기다리지 않게)
  if (url.pathname.includes('/vendor/leaflet/')) {
    e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || netOrCache(e, e.request, CACHE, 4000, true)));
    return;
  }
  // 네트워크 우선(브라우저 HTTP 캐시 우회해 최신), 4초 넘게 걸리거나 오류면 저장본 — 신호가 약한 현장에서도 바로 열리게
  e.respondWith(netOrCache(e, new Request(e.request.url, { cache: 'no-cache' }), CACHE, 4000, true));
});

// 푸시: GitHub Actions(scripts/notify.mjs)가 보냄 — {title, body, tag}
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || '새 NOTAM', {
    body: d.body || '', tag: d.tag || 'notam', icon: 'icon-180.png', badge: 'icon-180.png', data: { url: './' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if ('focus' in w) return w.focus();
    return self.clients.openWindow(self.registration.scope);
  }));
});
