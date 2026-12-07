/**
 * 실시간 항공기 중계 서버 (Cloudflare Workers 무료 플랜) — 이 파일 하나를 그대로 붙여넣으면 됩니다.
 *
 * 왜 필요한가: 아이폰 Safari가 공개 ADS-B 서버(adsb.lol 등)에 직접 묻는 것을 막아서(CORS),
 *            이 서버가 대신 받아 앱에 전달합니다.
 *
 * GET /traffic?lat=36.5&lon=127.2&r=25
 *   → 200 { aircraft:[{hex, flight, reg, type, lat, lon, alt, ground, gs, track, vr, squawk, src}], source, errors, time }
 *   → 502 { error, errors }   모든 소스가 실패하면 (빈 목록을 '항공기 없음'으로 오해하지 않도록 오류로 돌려줌)
 * GET /  (또는 /status) → 상태 확인 + NOTAM 수집 예약 상태
 *
 * NOTAM 수집 정시 실행(선택): Cloudflare 예약 실행(Cron, 예: 0 * * * *)이 올 때마다
 *   GitHub Actions의 'NOTAM 자동 수집'(notam-fetch.yml)을 1회 실행 요청만 함 (재시도·반복 없음).
 *   GitHub 무료 예약 실행이 몇 시간씩 밀리는 문제를 피하기 위함.
 *   필요: Secret GH_TOKEN — GitHub fine-grained 토큰(이 저장소만, Actions: Read and write)
 *   선택: GH_REPO(기본 wdp2j569cc-sys/notam-traffic), GH_WORKFLOW(기본 notam-fetch.yml), GH_REF(기본 main)
 *   KV를 NOTAM_KV 이름으로 연결해 두면 마지막 요청 결과를 /status 에서 볼 수 있음 (없어도 동작)
 *
 * 설정(선택) — Workers › Settings › Variables:
 *   ALLOWED_ORIGIN : 허용할 앱 주소. 기본값 https://wdp2j569cc-sys.github.io (쉼표로 여러 개)
 *   OPENSKY_CLIENT_ID, OPENSKY_CLIENT_SECRET : OpenSky API 클라이언트(Secret으로). 없으면 OpenSky는 익명으로 시도
 */
const DEFAULT_ORIGIN = 'https://wdp2j569cc-sys.github.io';
const TIMEOUT_MS = 8000;
const CACHE_SEC = 5;
let osToken = null, osExp = 0;
let lastDispatch = null; // KV가 없을 때 같은 인스턴스 안에서만 유지
const MIN_GAP_MS = 50 * 60 * 1000;     // 수집 요청 최소 간격
const STATUS_CACHE_MS = 5 * 60 * 1000; // /status 의 GitHub 조회 결과 재사용 (토큰 요청 한도 보호)
let runsCache = null;

export default {
  async scheduled(event, env = {}, ctx = {}) {
    // 예약 주기를 실수로 짧게(예: 매분) 넣어도 50분에 한 번만 요청 → Actions 연속 사용 방지
    const p = loadDispatch(env).then(last => {
      if (last && last.ok && Date.now() - Date.parse(last.at) < MIN_GAP_MS) return last;
      return dispatchWorkflow(env).then(r => saveDispatch(env, r));
    });
    if (ctx.waitUntil) ctx.waitUntil(p); else await p;
  },
  async fetch(req, env = {}, ctx = {}) {
    const allowed = String(env.ALLOWED_ORIGIN || DEFAULT_ORIGIN).split(',').map(s => s.trim()).filter(Boolean);
    const origin = req.headers.get('Origin');
    const okOrigin = origin && (allowed.includes(origin) || allowed.includes('*'));
    const cors = {
      'Access-Control-Allow-Origin': okOrigin ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin'
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    if (req.method !== 'GET') return json({ error: 'GET만 허용' }, 405, cors);
    const url = new URL(req.url);
    if (url.pathname === '/' || url.pathname === '/status') {
      return json({ ok: true, service: 'notam-traffic relay', endpoints: ['/traffic', '/status'], allowedOrigins: allowed, collect: await collectStatus(env) }, 200, cors);
    }
    if (url.pathname !== '/traffic') return json({ error: 'not found' }, 404, cors);
    // 다른 사이트가 이 중계 서버를 쓰지 못하게 (주소창에서 직접 열어 보는 시험은 허용)
    if (origin && !okOrigin) return json({ error: '허용되지 않은 출처: ' + origin }, 403, cors);
    let q;
    try { q = params(url); } catch (e) { return json({ error: e.message }, 400, cors); }

    // 같은 조건의 요청은 5초 동안 저장본 사용 (상위 서버 부담·요청 제한 회피)
    const cacheKey = new Request(`https://cache.local/traffic/${q.lat.toFixed(2)}/${q.lon.toFixed(2)}/${q.r}`);
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) { const body = await hit.text(); return new Response(body, { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'HIT' }, cors) }); }
    }
    const out = await getTraffic(q, env);
    if (!out.ok) return json({ error: '모든 ADS-B 소스 실패', errors: out.errors, time: Date.now() }, 502, cors);
    const body = JSON.stringify({ aircraft: out.aircraft, source: out.source, errors: out.errors, time: Date.now() });
    if (cache) {
      const put = cache.put(cacheKey, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${CACHE_SEC}` } }));
      if (ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
    return new Response(body, { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'MISS' }, cors) });
  }
};

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers) });
}
function params(url) {
  const num = (name, min, max, def) => {
    const v = url.searchParams.get(name) ?? def;
    const x = parseFloat(v);
    if (!Number.isFinite(x) || x < min || x > max) throw new Error(`잘못된 ${name}: ${v}`);
    return x;
  };
  return { lat: num('lat', -90, 90), lon: num('lon', -180, 180), r: Math.round(num('r', 1, 250, '25')) };
}
async function getJson(u, init = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(u, Object.assign({ signal: ac.signal }, init, { headers: Object.assign({ 'User-Agent': 'notam-traffic-relay/2.0', 'Accept': 'application/json' }, init.headers || {}) }));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? '시간초과' : (e.message || String(e)));
  } finally { clearTimeout(t); }
}
function readsb(ac, src) {
  if (!Array.isArray(ac)) throw new Error('응답 형식 오류');
  return ac.filter(a => a && a.lat != null && a.lon != null).map(a => ({
    hex: a.hex, flight: (a.flight || '').trim(), reg: a.r || '', type: a.t || '',
    lat: a.lat, lon: a.lon, ground: a.alt_baro === 'ground',
    alt: a.alt_baro === 'ground' ? 0 : (typeof a.alt_baro === 'number' ? a.alt_baro : (typeof a.alt_geom === 'number' ? a.alt_geom : null)),
    gs: a.gs ?? null, track: a.track ?? a.true_heading ?? null, vr: a.baro_rate ?? a.geom_rate ?? null,
    squawk: a.squawk || '', seen: a.seen_pos ?? a.seen ?? null, src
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
  const j = await r.json();
  osToken = j.access_token; osExp = Date.now() + ((j.expires_in || 1800) - 60) * 1000;
  return osToken;
}
async function openSky(env, { lat, lon, r }) {
  const dLat = r / 60, dLon = r / (60 * Math.cos(lat * Math.PI / 180));
  const tok = await openSkyToken(env).catch(() => null);
  const j = await getJson(`https://opensky-network.org/api/states/all?lamin=${(lat - dLat).toFixed(3)}&lamax=${(lat + dLat).toFixed(3)}&lomin=${(lon - dLon).toFixed(3)}&lomax=${(lon + dLon).toFixed(3)}`,
    tok ? { headers: { Authorization: `Bearer ${tok}` } } : {});
  return (j.states || []).filter(s => s[5] != null && s[6] != null).map(s => ({
    hex: s[0], flight: (s[1] || '').trim(), reg: '', type: '', lat: s[6], lon: s[5], ground: !!s[8],
    alt: s[8] ? 0 : (s[7] != null ? s[7] * 3.28084 : (s[13] != null ? s[13] * 3.28084 : null)),
    gs: s[9] != null ? s[9] * 1.94384 : null, track: s[10], vr: s[11] != null ? s[11] * 196.85 : null,
    squawk: s[14] || '', seen: s[4] != null ? Math.max(0, Date.now() / 1000 - s[4]) : null, src: 'OpenSky'
  }));
}
async function getTraffic(q, env) {
  const { lat, lon, r } = q;
  const sources = [
    ['adsb.lol', () => getJson(`https://api.adsb.lol/v2/point/${lat}/${lon}/${r}`).then(j => readsb(j.ac, 'adsb.lol'))],
    ['airplanes.live', () => getJson(`https://api.airplanes.live/v2/point/${lat}/${lon}/${r}`).then(j => readsb(j.ac, 'airplanes.live'))],
    ['adsb.fi', () => getJson(`https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${r}`).then(j => readsb(j.ac || j.aircraft, 'adsb.fi'))],
    ['OpenSky', () => openSky(env, q)]
  ];
  const errors = [];
  for (const [name, fn] of sources) {
    try { return { ok: true, aircraft: await fn(), source: name, errors }; }
    catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  return { ok: false, errors };
}

// ───────── NOTAM 수집 정시 실행 요청 (GitHub workflow_dispatch) ─────────
const ghRepo = env => env.GH_REPO || 'wdp2j569cc-sys/notam-traffic';
const ghWorkflow = env => env.GH_WORKFLOW || 'notam-fetch.yml';
const ghHeaders = env => ({ 'Authorization': `Bearer ${env.GH_TOKEN}`, 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'notam-traffic-relay/2.1' });

/** 수집 1회 실행 요청. 실패해도 다시 시도하지 않음(다음 예약 시각에 다시 요청) */
export async function dispatchWorkflow(env, fetchImpl = fetch) {
  const at = new Date().toISOString();
  if (!env.GH_TOKEN) return { at, ok: false, error: 'GH_TOKEN 없음 — Worker Settings → Variables and Secrets에 Secret으로 추가' };
  try {
    const r = await fetchImpl(`https://api.github.com/repos/${ghRepo(env)}/actions/workflows/${ghWorkflow(env)}/dispatches`, {
      method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(env)), body: JSON.stringify({ ref: env.GH_REF || 'main' })
    });
    if (r.status === 204 || r.status === 200) return { at, ok: true };
    const t = (await r.text().catch(() => '')).slice(0, 160);
    const hint = r.status === 401 ? ' (토큰이 틀렸거나 만료됨)' : r.status === 403 || r.status === 404 ? ' (토큰 권한: 이 저장소 + Actions Read and write 필요)' : '';
    return { at, ok: false, error: `HTTP ${r.status}${hint} ${t}`.trim() };
  } catch (e) {
    return { at, ok: false, error: e.message || String(e) };
  }
}
async function saveDispatch(env, r) {
  lastDispatch = r;
  if (env.NOTAM_KV) { try { await env.NOTAM_KV.put('lastDispatch', JSON.stringify(r)); } catch (e) { /* 무시 */ } }
  return r;
}
/** /status 용: 마지막 실행 요청 결과 + GitHub의 최근 수집 실행 상태(토큰이 있을 때) */
async function loadDispatch(env) {
  let last = lastDispatch;
  if (env.NOTAM_KV) { try { last = JSON.parse(await env.NOTAM_KV.get('lastDispatch')) || last; } catch (e) { /* 무시 */ } }
  return last;
}
async function collectStatus(env, fetchImpl = fetch) {
  const out = { tokenSet: !!env.GH_TOKEN, lastDispatch: await loadDispatch(env) };
  // 누구나 열 수 있는 주소이므로 GitHub 조회는 5분에 한 번만 (같은 인스턴스·같은 지역 캐시)
  if (runsCache && Date.now() - runsCache.t < STATUS_CACHE_MS) return Object.assign(out, runsCache.v, { cached: true });
  const ck = new Request('https://cache.local/collect-status');
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) { try { const h = await cache.match(ck); if (h) return Object.assign(out, await h.json(), { cached: true }); } catch (e) { /* 무시 */ } }
  if (env.GH_TOKEN) {
    try {
      const r = await fetchImpl(`https://api.github.com/repos/${ghRepo(env)}/actions/workflows/${ghWorkflow(env)}/runs?per_page=3`, { headers: ghHeaders(env) });
      if (r.ok) out.recentRuns = ((await r.json()).workflow_runs || []).map(x => ({ at: x.created_at, event: x.event, status: x.status, result: x.conclusion }));
      else out.recentRunsError = 'HTTP ' + r.status;
    } catch (e) { out.recentRunsError = e.message; }
    const v = out.recentRuns ? { recentRuns: out.recentRuns } : { recentRunsError: out.recentRunsError };
    runsCache = { t: Date.now(), v };
    if (cache) { try { await cache.put(ck, new Response(JSON.stringify(v), { headers: { 'Cache-Control': 'max-age=300' } })); } catch (e) { /* 무시 */ } }
  }
  return out;
}
