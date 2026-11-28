/**
 * 내 주변 NOTAM — Cloudflare 중계 서버 (relay-worker.js)
 * 이 파일 하나를 Cloudflare Worker 편집기에 그대로 붙여넣으면 됩니다. (scripts/build-cloudflare.mjs가 생성 — 직접 고치지 말 것)
 *
 * 하는 일
 *  1) 15분마다(Cron Trigger) FAA에서 한국 NOTAM을 받아 KV(NOTAM_KV)에 저장 — 받은 것이 이상하면 직전 데이터를 유지
 *  2) GET /notams.json  앱이 받는 NOTAM 데이터
 *  3) GET /traffic?lat=&lon=&r=  실시간 항공기(ADS-B) 중계
 *  4) GET /status  마지막 수집 결과 확인
 *  5) GET /collect  처음 설정 때 바로 한 번 수집 (데이터가 없을 때만, 이후엔 ADMIN_KEY 필요)
 *
 * 필요한 설정 (Cloudflare 대시보드)
 *  - KV 연결: Settings › Bindings › KV namespace, 변수 이름 NOTAM_KV
 *  - Cron Trigger: Settings › Triggers › Cron, 식 *\/15 * * * *
 *  - (선택) Variables: ALLOWED_ORIGIN — 앱 주소. 기본값은 https://notam-app.pages.dev(와 미리보기 주소), GitHub Pages 주소
 *  - (선택) Secrets: ADMIN_KEY(수동 수집용), OPENSKY_CLIENT_ID·OPENSKY_CLIENT_SECRET
 */
const BUILD = '/*@@BUILD@@*/';
const LOCATIONS = /*@@LOCATIONS@@*/;
const DEFAULT_ORIGINS = ['https://notam-app.pages.dev', '*.notam-app.pages.dev', 'https://wdp2j569cc-sys.github.io'];

/* ───────── NOTAM 수집 핵심 (scripts/fetch-notams.mjs와 같은 코드) ───────── */
/*@@CORE@@*/

/* ───────── 수집 실행 (Cron·수동) ───────── */
async function collect(env) {
  const kv = env.NOTAM_KV;
  if (!kv) throw new Error('KV가 연결되지 않았습니다 (변수 이름 NOTAM_KV)');
  const started = new Date().toISOString();
  let prev = null;
  try { prev = await kv.get('notams', 'json'); } catch (e) { prev = null; }
  const prevCounts = prev && Array.isArray(prev.notams) ? countByLocation(prev.notams) : null;
  const a = await fetchAll(LOCATIONS, fetch, () => {}, prevCounts, 4 * 60000);
  const status = { lastRun: started, finished: new Date().toISOString(), ok: a.notams.length > 0, received: a.notams.length,
    failedLocations: a.failed, errors: a.errors.slice(0, 20), source: [...a.sources].join(' + ') || null, build: BUILD };
  if (!a.notams.length) {
    status.note = '하나도 받지 못해 기존 데이터를 유지';
    await kv.put('status', JSON.stringify(status));
    return status;
  }
  const data = assemble(a, prev, LOCATIONS, status.finished);
  await kv.put('notams', JSON.stringify(data));
  status.count = data.count; status.reused = data.reused;
  await kv.put('status', JSON.stringify(status));
  return status;
}

/* ───────── HTTP ───────── */
function originAllowed(origin, env) {
  if (!origin) return false;
  const list = String(env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  // 기본: GitHub Pages, notam-app으로 시작하는 Cloudflare Pages 주소(이름이 겹쳐 뒤에 글자가 붙은 경우·미리보기 주소 포함)
  if (!list.length && /^https:\/\/([a-z0-9-]+\.)?notam-app[a-z0-9-]*\.pages\.dev$/.test(origin)) return true;
  const pats = list.length ? list : DEFAULT_ORIGINS;
  return pats.some(p => p === '*' || p === origin || (p.startsWith('*.') && /^https:\/\//.test(origin) && origin.endsWith(p.slice(1))));
}
function json(obj, status, headers) {
  return new Response(typeof obj === 'string' ? obj : JSON.stringify(obj), { status, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers) });
}

export default {
  async fetch(req, env = {}, ctx = {}) {
    const origin = req.headers.get('Origin');
    const ok = originAllowed(origin, env);
    const cors = { 'Access-Control-Allow-Origin': ok ? origin : 'null', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { status: ok ? 204 : 403, headers: cors });
    if (req.method !== 'GET') return json({ error: 'GET만 허용' }, 405, cors);
    // 다른 사이트가 이 서버를 쓰지 못하게 (주소창에서 직접 여는 확인은 허용)
    if (origin && !ok) return json({ error: '허용되지 않은 출처: ' + origin }, 403, cors);
    const url = new URL(req.url);
    try {
      if (url.pathname === '/') {
        return json({ ok: true, service: '내 주변 NOTAM 중계 서버', build: BUILD, kv: !!env.NOTAM_KV, endpoints: ['/notams.json', '/traffic', '/status', '/collect'] }, 200, cors);
      }
      if (url.pathname === '/notams.json') {
        if (!env.NOTAM_KV) return json({ error: 'KV가 연결되지 않았습니다' }, 503, cors);
        const txt = await env.NOTAM_KV.get('notams');
        if (!txt) return json({ error: '아직 수집 전입니다. /collect 를 한 번 열거나 15분 기다리세요.' }, 503, cors);
        return json(txt, 200, cors);
      }
      if (url.pathname === '/status') {
        const st = env.NOTAM_KV ? await env.NOTAM_KV.get('status', 'json') : null;
        return json({ kv: !!env.NOTAM_KV, build: BUILD, lastCollect: st }, 200, cors);
      }
      if (url.pathname === '/collect') {
        if (!env.NOTAM_KV) return json({ error: 'KV가 연결되지 않았습니다 (변수 이름 NOTAM_KV)' }, 503, cors);
        const has = await env.NOTAM_KV.get('notams');
        const keyOk = env.ADMIN_KEY && url.searchParams.get('key') === env.ADMIN_KEY;
        if (has && !keyOk) return json({ error: '이미 데이터가 있습니다. 15분마다 자동 수집됩니다. (수동 수집은 ADMIN_KEY 필요)' }, 403, cors);
        return json(await collect(env), 200, cors);
      }
      if (url.pathname === '/traffic') return await trafficHandler(url, env, ctx, cors);
      return json({ error: 'not found' }, 404, cors);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, cors);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(collect(env).catch(e => env.NOTAM_KV && env.NOTAM_KV.put('status', JSON.stringify({ lastRun: new Date().toISOString(), ok: false, error: String(e && e.message || e), build: BUILD }))));
  }
};

/* ───────── 실시간 항공기 (ADS-B) ───────── */
const TRAFFIC_TIMEOUT = 8000, TRAFFIC_CACHE_SEC = 5;
let osToken = null, osExp = 0;
async function trafficHandler(url, env, ctx, cors) {
  const num = (name, min, max, def) => {
    const v = url.searchParams.get(name) ?? def, x = parseFloat(v);
    if (!Number.isFinite(x) || x < min || x > max) throw Object.assign(new Error(`잘못된 ${name}: ${v}`), { status: 400 });
    return x;
  };
  let q;
  try { q = { lat: num('lat', -90, 90), lon: num('lon', -180, 180), r: Math.round(num('r', 1, 250, '25')) }; }
  catch (e) { return json({ error: e.message }, 400, cors); }
  const cacheKey = new Request(`https://cache.local/traffic/${q.lat.toFixed(2)}/${q.lon.toFixed(2)}/${q.r}`);
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) { const hit = await cache.match(cacheKey); if (hit) return json(await hit.text(), 200, Object.assign({ 'X-Cache': 'HIT' }, cors)); }
  const out = await getTraffic(q, env);
  if (!out.ok) return json({ error: '모든 ADS-B 소스 실패', errors: out.errors, time: Date.now() }, 502, cors);
  const body = JSON.stringify({ aircraft: out.aircraft, source: out.source, errors: out.errors, time: Date.now() });
  if (cache) { const put = cache.put(cacheKey, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${TRAFFIC_CACHE_SEC}` } })); if (ctx.waitUntil) ctx.waitUntil(put); else await put; }
  return json(body, 200, Object.assign({ 'X-Cache': 'MISS' }, cors));
}
async function getJsonT(u, init = {}) {
  try {
    const res = await fetch(u, Object.assign({ signal: AbortSignal.timeout(TRAFFIC_TIMEOUT) }, init, { headers: Object.assign({ 'User-Agent': 'notam-traffic-relay/3.0', 'Accept': 'application/json' }, init.headers || {}) }));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (e) { throw new Error(e.name === 'TimeoutError' || e.name === 'AbortError' ? '시간초과' : (e.message || String(e))); }
}
function readsb(ac, src) {
  if (!Array.isArray(ac)) throw new Error('응답 형식 오류');
  return ac.filter(a => a && a.lat != null && a.lon != null).map(a => ({
    hex: a.hex, flight: (a.flight || '').trim(), reg: a.r || '', type: a.t || '', lat: a.lat, lon: a.lon, ground: a.alt_baro === 'ground',
    alt: a.alt_baro === 'ground' ? 0 : (typeof a.alt_baro === 'number' ? a.alt_baro : (typeof a.alt_geom === 'number' ? a.alt_geom : null)),
    gs: a.gs ?? null, track: a.track ?? a.true_heading ?? null, vr: a.baro_rate ?? a.geom_rate ?? null, squawk: a.squawk || '', seen: a.seen_pos ?? a.seen ?? null, src
  }));
}
async function openSkyToken(env) {
  if (!env.OPENSKY_CLIENT_ID) return null;
  if (osToken && Date.now() < osExp) return osToken;
  const r = await fetch('https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.OPENSKY_CLIENT_ID, client_secret: env.OPENSKY_CLIENT_SECRET || '' })
  });
  if (!r.ok) return null;
  const j = await r.json(); osToken = j.access_token; osExp = Date.now() + ((j.expires_in || 1800) - 60) * 1000;
  return osToken;
}
async function openSky(env, { lat, lon, r }) {
  const dLat = r / 60, dLon = r / (60 * Math.cos(lat * Math.PI / 180));
  const tok = await openSkyToken(env).catch(() => null);
  const j = await getJsonT(`https://opensky-network.org/api/states/all?lamin=${(lat - dLat).toFixed(3)}&lamax=${(lat + dLat).toFixed(3)}&lomin=${(lon - dLon).toFixed(3)}&lomax=${(lon + dLon).toFixed(3)}`, tok ? { headers: { Authorization: `Bearer ${tok}` } } : {});
  return (j.states || []).filter(s => s[5] != null && s[6] != null).map(s => ({
    hex: s[0], flight: (s[1] || '').trim(), reg: '', type: '', lat: s[6], lon: s[5], ground: !!s[8],
    alt: s[8] ? 0 : (s[7] != null ? s[7] * 3.28084 : (s[13] != null ? s[13] * 3.28084 : null)),
    gs: s[9] != null ? s[9] * 1.94384 : null, track: s[10], vr: s[11] != null ? s[11] * 196.85 : null, squawk: s[14] || '', src: 'OpenSky'
  }));
}
async function getTraffic(q, env) {
  const { lat, lon, r } = q;
  const sources = [
    ['adsb.lol', () => getJsonT(`https://api.adsb.lol/v2/point/${lat}/${lon}/${r}`).then(j => readsb(j.ac, 'adsb.lol'))],
    ['airplanes.live', () => getJsonT(`https://api.airplanes.live/v2/point/${lat}/${lon}/${r}`).then(j => readsb(j.ac, 'airplanes.live'))],
    ['adsb.fi', () => getJsonT(`https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${r}`).then(j => readsb(j.ac || j.aircraft, 'adsb.fi'))],
    ['OpenSky', () => openSky(env, q)]
  ];
  const errors = [];
  for (const [name, fn] of sources) {
    try { return { ok: true, aircraft: await fn(), source: name, errors }; } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  return { ok: false, errors };
}
