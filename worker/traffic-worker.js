// ⚠︎ 자동 생성 파일 — 직접 고치지 마세요. worker/relay.src.js·traffic-core.js·feed.js 를 고친 뒤 node scripts/build-worker.mjs
/**
 * 실시간 항공기 중계 서버 (Cloudflare Workers 무료 플랜) — worker/traffic-worker.js 하나를 그대로 붙여넣으면 됩니다.
 * (이 원본 worker/relay.src.js 에 traffic-core.js 를 끼워 넣어 scripts/build-worker.mjs 가 생성)
 *
 * 왜 필요한가: 아이폰 Safari가 공개 ADS-B 서버(adsb.lol 등)에 직접 묻는 것을 막아서(CORS),
 *            이 서버가 대신 받아 앱에 전달합니다.
 *
 * GET /traffic?lat=36.5&lon=127.2&r=25
 *   → 200 { aircraft:[{hex, flight, reg, type, lat, lon, alt, ground, gs, track, vr, squawk, src}], source, errors, time }
 *   → 502 { error, errors }   모든 소스가 실패하면 (빈 목록을 '항공기 없음'으로 오해하지 않도록 오류로 돌려줌)
 *     단, 같은 위치의 마지막 성공 결과가 90초 안이면 그것을 200으로 줌 (source 에 "N초 전 저장본", savedAgeSec)
 * GET /  (또는 /status) → 상태 확인 + NOTAM 수집 예약 상태 + 보관 상태
 * GET /notams.json, /aip.json → 보관한 최신 사본 (앱이 GitHub에서 못 받을 때 쓰는 예비 경로)
 * GET /archive?kind=notams&date=2026-12-12 → 그날 보관한 사본 시각 목록
 * GET /archive/notams/<시각> (또는 /archive/aip/<시각>) → 그 사본
 *
 * 보관(KV NOTAM_KV 필요): 매시 30분 예약 실행(Cron 30 * * * *)마다 GitHub의 notams.json·aip.json을 받아
 *   앱과 같은 형식 검사(feed.js)를 통과하면 최신본과 압축한 기록본을 저장. 바뀌지 않았으면 저장하지 않음.
 *   기록본: notams 400일 보관, aip는 계속 보관 (KV 무료 한도 1GB 안)
 *
 * NOTAM 수집 정시 실행(선택): Cloudflare 예약 실행(Cron 0 * * * *)이 올 때마다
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
// 소스별로 기다리는 최대 시간. Worker 에서 실제로 받는 소스는 adsb.lol 뿐(airplanes.live·adsb.fi 는 늘 403)이라
// adsb.lol 은 넉넉히(평소 1초 안, 가끔 3초 넘음), 나머지는 짧게. 6 + 2 + 2 = 10초 < 앱이 중계 서버를 기다리는 12초
const TIMEOUT_MS = 2000;
const LOL_TIMEOUT_MS = 6000;
const timeoutFor = name => name === 'adsb.lol' ? LOL_TIMEOUT_MS : TIMEOUT_MS;
const CACHE_SEC = 8;          // 같은 위치 요청은 8초 동안 저장본 (앱은 10초마다 요청 → 상위 서버 요청 수 줄이기)
const LAST_GOOD_SEC = 90;     // 모든 소스 실패 때 대신 줄 마지막 성공 결과의 최대 나이 (그 이상이면 실패로 알림). 앱은 60초 넘으면 회색(지연)으로 표시
const RETRY_MS = 1500;        // adsb.lol 이 429(요청 제한)면 이만큼 기다렸다 한 번 더
const TOTAL_MS = 10000;       // /traffic 한 번에 쓸 시간 예산 (앱은 12초 뒤 포기). 재시도는 이 안에 끝날 때만
export const TRAFFIC_BUDGET = { timeoutFor, retryMs: RETRY_MS, totalMs: TOTAL_MS };
export const retryAllowed = elapsedMs => elapsedMs + RETRY_MS + LOL_TIMEOUT_MS <= TOTAL_MS;   // 재시도는 adsb.lol 만
// Cache API 가 효과 없는 환경(문서상 workers.dev 일부)에서도 쓰도록, 같은 실행 환경(isolate) 안에 마지막 성공 결과도 둠
const lastGoodMem = new Map();
let osToken = null, osExp = 0;
let lastDispatch = null; // KV가 없을 때 같은 인스턴스 안에서만 유지
const MIN_GAP_MS = 50 * 60 * 1000;     // 수집 요청 최소 간격
const STATUS_CACHE_MS = 5 * 60 * 1000; // /status 의 GitHub 조회 결과 재사용 (토큰 요청 한도 보호)
let runsCache = null;
const STATUS_BODY_MS = 60 * 1000;      // /status 응답 전체 재사용
let statusCache = null;

export default {
  async scheduled(event, env = {}, ctx = {}) {
    statusCache = null;   // 예약 실행이 상태를 바꾸므로 /status 재사용 내용 비움
    if (event && event.cron === ARCHIVE_CRON) {   // 매시 30분: 보관만 (GitHub Actions는 건드리지 않음)
      // 실패는 KV 기록 외에 로그(Workers Logs)에도 남김 → 대시보드·로그 검색으로 알아챌 수 있게
      const a = archiveData(env).then(r => { if (r.error || (r.notams && r.notams.error) || (r.aip && r.aip.error)) console.error('archive 실패', JSON.stringify({ error: r.error, notams: r.notams && r.notams.error, aip: r.aip && r.aip.error })); return r; });
      if (ctx.waitUntil) ctx.waitUntil(a); else await a;
      return;
    }
    // 예약 주기를 실수로 짧게(예: 매분) 넣어도 50분에 한 번만 요청 → Actions 연속 사용 방지
    const p = loadDispatch(env).then(last => {
      if (last && last.ok && Date.now() - Date.parse(last.at) < MIN_GAP_MS) return last;
      return dispatchWorkflow(env).then(r => { if (!r.ok) console.error('수집 요청 실패', r.error); return saveDispatch(env, r); });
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
      // 누구나 열 수 있는 주소라 KV 읽기(하루 무료 10만 회)를 지키려고 60초 동안 같은 내용 재사용 (같은 실행 환경 안)
      if (!statusCache || Date.now() - statusCache.t > STATUS_BODY_MS) {
        statusCache = { t: Date.now(), v: { ok: true, service: 'notam-traffic relay', endpoints: ['/traffic', '/status', '/notams.json', '/aip.json', '/archive'], allowedOrigins: allowed,
          collect: await collectStatus(env), archive: await loadArchiveState(env) } };
      }
      return json(statusCache.v, 200, cors);
    }
    // 다른 사이트가 이 중계 서버를 쓰지 못하게 (주소창에서 직접 열어 보는 시험은 허용)
    if (origin && !okOrigin) return json({ error: '허용되지 않은 출처: ' + origin }, 403, cors);
    if (url.pathname === '/notams.json' || url.pathname === '/aip.json') return serveLatest(env, url.pathname.slice(1, -5), cors);
    if (url.pathname === '/archive' || url.pathname.startsWith('/archive/')) return serveArchive(env, url, cors);
    if (url.pathname !== '/traffic') return json({ error: 'not found' }, 404, cors);
    let q;
    try { q = params(url); } catch (e) { return json({ error: e.message }, 400, cors); }

    // 같은 조건의 요청은 CACHE_SEC 동안 저장본 사용 (상위 서버 부담·요청 제한 회피)
    const cacheKey = new Request(`https://cache.local/traffic/${q.lat.toFixed(2)}/${q.lon.toFixed(2)}/${q.r}`);
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) { const body = await hit.text(); return new Response(body, { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'HIT' }, cors) }); }
    }
    // 마지막 성공 결과: 모든 소스가 실패하면(adsb.lol 요청 제한 429 등) LAST_GOOD_SEC 안의 것을 대신 줌
    const lastKey = new Request(cacheKey.url.replace('/traffic/', '/traffic-last/'));
    const out = await getTraffic(q, env);
    if (!out.ok) {
      const hit = cache ? await cache.match(lastKey) : null;
      const lastText = hit ? await hit.text() : lastGoodMem.get(lastKey.url);
      let j = null;
      try { j = lastText ? JSON.parse(lastText) : null; } catch (e) { j = null; }   // 저장본이 깨졌으면 없는 것으로 (500 대신 502)
      if (j && Array.isArray(j.aircraft)) {
        const age = Math.round((Date.now() - j.time) / 1000);
        if (age <= LAST_GOOD_SEC) {
          const body = JSON.stringify({ aircraft: j.aircraft, source: `${j.source}, ${age}초 전 저장본`, errors: out.errors, time: j.time, savedAgeSec: age });
          return new Response(body, { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'LAST' }, cors) });
        }
      }
      return json({ error: '모든 ADS-B 소스 실패', errors: out.errors, time: Date.now() }, 502, cors);
    }
    const body = JSON.stringify({ aircraft: out.aircraft, source: out.source, errors: out.errors, time: Date.now() });
    lastGoodMem.delete(lastKey.url); lastGoodMem.set(lastKey.url, body);
    if (lastGoodMem.size > 50) lastGoodMem.delete(lastGoodMem.keys().next().value);   // 오래된 위치부터 버림
    if (cache) {
      const put = Promise.all([
        cache.put(cacheKey, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${CACHE_SEC}` } })),
        cache.put(lastKey, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${LAST_GOOD_SEC + 30}` } }))
      ]);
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
// ───────── 데이터 형식 검사: feed.js(앱과 같은 코드)를 그대로 끼워 넣음 ─────────
// ── feed.js 시작 ──
/* feed.js — 자동 수집 데이터(notams.json·aip.json) 받기·검사·신선도 판정 (브라우저·Node 공용, DOM 없음)
 * FEED.refresh(kind, env) → Snapshot   받기 + 형식 검사 + 더 오래된 파일 거부 + 캐시 저장. 실패해도 저장본을 돌려줌(거부 안 함)
 * FEED.assess(kind, data, now) → 상태   신선도(순수 함수, 렌더마다)
 * FEED.check(kind, data) → {ok, problems}   형식 검사 (수집 스크립트도 저장 전에 같은 검사를 씀)
 * 오류는 코드('offline'|'network'|'timeout'|'http-404'|'http'|'bad-file'|'older'|'no-url'), 한국어 문구는 앱이 정함
 */
(function (root) {
  'use strict';
  const KINDS = {
    notams: { branch: 'notam-data', file: 'notams.json', cacheKey: 'nn_data', bustMs: 60e3 },
    aip: { branch: 'aip-data', file: 'aip.json', cacheKey: 'nn_aip', bustMs: 300e3 }
  };
  const okTime = t => t != null && isFinite(new Date(t).getTime());

  function check(kind, d) {
    const p = [];
    if (!d || typeof d !== 'object') return { ok: false, problems: ['객체 아님'] };
    if (kind === 'notams') {
      if (!Array.isArray(d.notams) || !d.notams.length) p.push('notams 비었음');
      if (!okTime(d.updated)) p.push('updated 시각 이상');
    } else if (kind === 'aip') {
      if (!Array.isArray(d.routes) || !d.routes.length) p.push('routes 비었음');
      if (!Array.isArray(d.airspaces) || !d.airspaces.length) p.push('airspaces 비었음');
      if (!okTime(d.generated)) p.push('generated 시각 이상');
    } else p.push('알 수 없는 종류: ' + kind);
    return { ok: !p.length, problems: p };
  }

  /** 앱이 쓰는 형태로 (수집본의 failedLocations → failed 등). aip는 그대로 */
  function normalize(kind, d) {
    if (kind !== 'notams') return d;
    return { updated: d.updated, source: d.source, locations: d.locations, notams: d.notams,
      failed: Array.isArray(d.failedLocations) ? d.failedLocations : Array.isArray(d.failed) ? d.failed : [], reused: d.reused || 0,
      locStatus: d.locStatus || null, push: d.push || null };
  }

  /** 데이터 주소. ?data= 는 같은 사이트 안의 상대 경로만(다른 출처의 가짜 목록으로 바꿔치기 방지, notams만) */
  function urlFor(kind, loc) {
    const k = KINDS[kind];
    if (kind === 'notams') {
      const custom = new URLSearchParams(loc.search || '').get('data');
      if (custom && /^[\w./-]+$/.test(custom) && !custom.includes('..') && !custom.startsWith('/')) return custom;
    }
    const h = loc.hostname || '', seg = String(loc.pathname || '').split('/').filter(Boolean)[0];
    if (h.endsWith('.github.io') && seg) return `https://raw.githubusercontent.com/${h.split('.')[0]}/${seg}/${k.branch}/${k.file}`;
    if (/^(localhost|127\.0\.0\.1)$/.test(h)) return k.file;
    return kind === 'aip' ? k.file : null;
  }

  const errCode = e => e.code || (e.name === 'AbortError' ? 'timeout' : e instanceof SyntaxError || /JSON|Unexpected/i.test(e.message) ? 'bad-file' : 'network');

  /**
   * env = {fetch, cache:{get(k), set(k,v)}, now:()=>ms, location:{hostname,pathname,search}, online?:()=>bool, timeoutMs?,
   *        backupUrl?: kind => url|null}   ← 예비 주소(Cloudflare 중계 서버 보관본). 기본 주소가 실패했을 때만 씀
   * → {kind, data|null, changed, error|null, url, via:'primary'|'backup'|null}
   */
  async function refresh(kind, env) {
    const k = KINDS[kind];
    const now = env.now ? env.now() : Date.now();
    let prev = null;
    try { prev = env.cache.get(k.cacheKey) || null; } catch (e) { prev = null; }
    const url = urlFor(kind, env.location || {});
    let backup = null;
    try { backup = env.backupUrl ? env.backupUrl(kind) || null : null; } catch (e) { backup = null; }
    const out = (data, changed, error, via = null, u = url) => ({ kind, data, changed, error, url: u, via });
    if (!url && !backup) return out(prev, false, 'no-url');
    const get = async u => {
      const ac = new AbortController(), t = setTimeout(() => ac.abort(), env.timeoutMs || 15000);
      try {
        const r = await env.fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Math.floor(now / k.bustMs), { cache: 'no-store', signal: ac.signal });
        if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { code: r.status === 404 ? 'http-404' : 'http' });
        const raw = await r.json();
        if (!check(kind, raw).ok) throw Object.assign(new Error('형식'), { code: 'bad-file' });
        return normalize(kind, raw);
      } finally { clearTimeout(t); }
    };
    let d = null, via = null, err = null, used = url;
    if (url) { try { d = await get(url); via = 'primary'; } catch (e) { err = e; } }
    if (!d && backup && !(env.online && env.online() === false)) {
      try { d = await get(backup); via = 'backup'; used = backup; } catch (e) { err = err || e; }
    }
    if (!d) {
      const offline = env.online && env.online() === false;
      return out(prev, false, offline ? 'offline' : url ? errCode(err) : 'no-url');
    }
    if (kind === 'notams') {
      if (prev && okTime(prev.updated) && new Date(d.updated) < new Date(prev.updated)) return out(prev, false, 'older', via, used);
      const changed = !prev || prev.updated !== d.updated;
      save(env, k.cacheKey, d);
      return out(d, changed, null, via, used);
    }
    if (prev && prev.generated === d.generated) return out(prev, false, null, via, used);
    save(env, k.cacheKey, d);
    return out(d, true, null, via, used);
  }
  function save(env, key, d) { try { env.cache.set(key, d); } catch (e) { /* 저장 공간 부족이어도 받기는 성공 */ } }

  /**
   * 신선도. notams → {level 0|1|2, ageMin, failed[], oldestLastOk|null, reused}  (실패 지점 있거나 180분 초과 2, 90분 초과 1)
   *          aip   → {ageDays, stale}  (발효일, 없으면 생성일로부터 35일 초과면 stale — AIRAC 28일 주기)
   */
  function assess(kind, d, now) {
    if (!d) return null;
    if (kind === 'aip') {
      const effMs = d.effective ? Date.parse(d.effective) : new Date(d.generated).getTime(), ageDays = (now - effMs) / 864e5;
      return { ageDays, stale: !isFinite(ageDays) || ageDays > 35 };
    }
    const ageMin = Math.max(0, (now - new Date(d.updated).getTime()) / 60000);   // 기기 시계가 늦어도 음수 안 됨
    const failed = d.failed || [], ls = d.locStatus || {};
    const oks = failed.map(l => ls[l] && ls[l].lastOk).filter(Boolean).map(t => new Date(t).getTime()).filter(isFinite);
    return { level: failed.length || !(ageMin <= 180) ? 2 : ageMin > 90 ? 1 : 0, ageMin, failed, oldestLastOk: oks.length ? Math.min(...oks) : null, reused: d.reused || 0 };
  }

  const api = { refresh, assess, check, urlFor, KINDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FEED = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
// ── feed.js 끝 ──
const FEEDC = globalThis.FEED;

// ───────── ADS-B 받기: traffic-core.js(앱과 같은 코드)를 아래에 그대로 끼워 넣음 ─────────
// ── traffic-core.js 시작 ──
/* traffic-core.js — ADS-B 소스 받기·형식 통일 (브라우저·Node·Cloudflare Worker 공용, 의존성 없음)
 * Worker 파일(worker/traffic-worker.js)에는 scripts/build-worker.mjs 가 이 파일을 그대로 끼워 넣는다.
 * 소스 순서: (중계 서버가 설정돼 있으면) 중계 서버 → adsb.lol → airplanes.live → adsb.fi → OpenSky
 * (공개 CORS 중계는 쓰지 않음: 기준 위치가 제3자 중계를 거치지 않게)
 */
(function (root) {
  'use strict';
  const num = v => (v != null && v !== '' && isFinite(+v) ? +v : null);
  /** 글자·숫자만 문자열로 (객체·배열이 "[object Object]" 로 보이지 않게) */
  const str = v => (typeof v === 'string' ? v : typeof v === 'number' && isFinite(v) ? String(v) : '');

  /** readsb 형식(adsb.lol·airplanes.live·adsb.fi·중계 서버) → 공통 형식. 배열이 아니면 형식 오류 */
  function readsb(ac, src) {
    if (!Array.isArray(ac)) throw new Error('응답 형식 오류');
    return ac.filter(a => a && num(a.lat) != null && num(a.lon) != null).map(a => {
      const ground = a.alt_baro === 'ground' || a.ground === true;
      return {
        hex: str(a.hex).toLowerCase(), flight: str(a.flight).trim(), reg: str(a.r || a.reg), type: str(a.t || a.type),
        lat: +a.lat, lon: +a.lon, ground,
        alt: ground ? 0 : (num(a.alt_baro) ?? num(a.alt) ?? num(a.alt_geom)),   // "35000" 같은 숫자 문자열도 고도로
        gs: num(a.gs), track: num(a.track) ?? num(a.true_heading),
        vr: num(a.baro_rate) ?? num(a.geom_rate) ?? num(a.vr),
        squawk: str(a.squawk), seen: num(a.seen_pos) ?? num(a.seen), src: str(a.src) || src
      };
    });
  }
  /** OpenSky states → 공통 형식 (미터·m/s 를 ft·kt·fpm 으로). nowSec: 현재 시각(초) */
  function openSky(j, nowSec) {
    if (!j || (j.states != null && !Array.isArray(j.states))) throw new Error('응답 형식 오류');
    return (j.states || []).filter(s => num(s[5]) != null && num(s[6]) != null).map(s => ({
      hex: String(s[0] || '').toLowerCase(), flight: String(s[1] || '').trim(), reg: '', type: '', lat: +s[6], lon: +s[5], ground: !!s[8],
      alt: s[8] ? 0 : (num(s[7]) != null ? s[7] * 3.28084 : num(s[13]) != null ? s[13] * 3.28084 : null),
      gs: num(s[9]) != null ? s[9] * 1.94384 : null, track: num(s[10]), vr: num(s[11]) != null ? s[11] * 196.85 : null,
      squawk: String(s[14] || ''), seen: num(s[4]) != null ? Math.max(0, nowSec - s[4]) : null, src: 'OpenSky'
    }));
  }

  async function getJson(d, url, ms, extra) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
    try {
      const headers = Object.assign({}, d.headers || {}, extra || {});
      const init = Object.assign({ signal: ac.signal }, d.init || {}, Object.keys(headers).length ? { headers } : {});
      const r = await d.fetch(url, init);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const bbox = (la, lo, r) => { const dLat = r / 60, dLon = r / (60 * Math.cos(la * Math.PI / 180)); return `lamin=${(la - dLat).toFixed(3)}&lamax=${(la + dLat).toFixed(3)}&lomin=${(lo - dLon).toFixed(3)}&lomax=${(lo + dLon).toFixed(3)}`; };
  /** [이름, url(la,lo,r), 해석(json, nowSec)] */
  const SOURCES = [
    ['adsb.lol', (la, lo, r) => `https://api.adsb.lol/v2/point/${la}/${lo}/${r}`, j => readsb(j && j.ac, 'adsb.lol')],
    ['airplanes.live', (la, lo, r) => `https://api.airplanes.live/v2/point/${la}/${lo}/${r}`, j => readsb(j && j.ac, 'airplanes.live')],
    ['adsb.fi', (la, lo, r) => `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${r}`, j => readsb(j && (j.ac || j.aircraft), 'adsb.fi')],
    ['OpenSky', (la, lo, r) => `https://opensky-network.org/api/states/all?${bbox(la, lo, r)}`, openSky]
  ];
  const why = e => e && e.name === 'AbortError' ? '시간초과' : (e && e.message) || String(e);
  const isCors = e => /Failed to fetch|Load failed|NetworkError|CORS/i.test(e && e.message || '');

  /**
   * 항공기 목록 받기 (첫 성공 소스).
   * q: {lat, lon, r(NM)}
   * deps: {fetch, now?, timeoutMs?, timeoutFor?: name => ms, relayUrl?, memory?: {blocked:Set, pref?}, headers?, init?, headersFor?: async name => 헤더|null}
   * 반환 {aircraft, source, errors, relay}. 모두 실패하면 Error(.errors) throw
   */
  async function fetchTraffic(q, deps) {
    const d = Object.assign({ timeoutMs: 10000, now: Date.now }, deps);
    const la = +(+q.lat).toFixed(4), lo = +(+q.lon).toFixed(4), r = Math.min(250, Math.max(1, Math.round(q.r)));
    const errors = [];
    if (d.relayUrl) {
      try {
        const j = await getJson(d, `${d.relayUrl.replace(/\/$/, '')}/traffic?lat=${la}&lon=${lo}&r=${r}`, Math.max(d.timeoutMs, 12000));
        if (!j || !Array.isArray(j.aircraft)) throw new Error('응답 형식 오류');
        // 예전 중계 서버는 모든 소스 실패 시 빈 목록 + source '없음'을 돌려줌 → '항공기 없음'으로 오해하지 않게 실패로 처리
        if (!j.aircraft.length && (!j.source || j.source === '없음')) throw new Error('중계 서버의 모든 소스 실패' + (j.errors && j.errors.length ? ' (' + j.errors.slice(0, 2).join(', ') + ')' : ''));
        return { aircraft: readsb(j.aircraft, j.source || '중계 서버'), source: `중계 서버(${j.source || '?'})`, errors: Array.isArray(j.errors) ? j.errors : [], relay: true,
          savedAgeSec: Math.max(0, +j.savedAgeSec || 0) };   // 중계 서버가 준 저장본의 나이(초)
      } catch (e) { errors.push(`중계 서버: ${why(e)}`); }
    }
    const mem = d.memory || { blocked: new Set() };
    const order = SOURCES.filter(s => !mem.blocked.has(s[0])).sort((a, b) => (b[0] === mem.pref) - (a[0] === mem.pref));
    for (const [name, url, parse] of order) {
      try {
        const extra = d.headersFor ? await Promise.resolve(d.headersFor(name)).catch(() => null) : null;
        const aircraft = parse(await getJson(d, url(la, lo, r), (d.timeoutFor && d.timeoutFor(name)) || d.timeoutMs, extra), d.now() / 1000);   // 소스별 대기 시간(중계 서버용)
        return { aircraft, source: name, errors, relay: false };
      } catch (e) {
        const cors = isCors(e);
        if (cors && d.memory) mem.blocked.add(name);
        errors.push(`${name}: ${cors ? '브라우저 차단' : why(e)}`);
      }
    }
    // 중계 서버가 있는데 실패했으면 그것이 주된 원인 (공개 소스는 iPhone Safari 에서 대개 막혀 있음)
    const err = new Error(d.relayUrl ? '중계 서버 실패' + (order.length ? ', 공개 소스도 실패' : ', 공개 소스는 브라우저 차단') : order.length ? '모든 소스 실패' : '공개 소스가 모두 브라우저에서 차단됨');
    err.errors = errors;
    throw err;
  }

  const api = { fetchTraffic, normalize: { readsb, openSky }, SOURCES: SOURCES.map(s => s[0]) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TRAFFIC_CORE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
// ── traffic-core.js 끝 ──
const CORE = globalThis.TRAFFIC_CORE;

async function openSkyToken(env) {
  if (!env.OPENSKY_CLIENT_ID) return null;
  if (osToken && Date.now() < osExp) return osToken;
  const r = await fetch('https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.OPENSKY_CLIENT_ID, client_secret: env.OPENSKY_CLIENT_SECRET || '' }),
    signal: AbortSignal.timeout(2000)   // /traffic 시간 예산 안에서
  });
  if (!r.ok) return null;
  const j = await r.json();
  osToken = j.access_token; osExp = Date.now() + ((j.expires_in || 1800) - 60) * 1000;
  return osToken;
}
async function getTraffic(q, env) {
  const t0 = Date.now();
  // OpenSky 는 키 없이 Worker 에서 부르면 매번 시간초과(약 8초) → 키가 있을 때만 시도
  const skip = env.OPENSKY_CLIENT_ID ? [] : ['OpenSky'];
  const opts = memory => ({
    fetch: (u, i) => fetch(u, i), timeoutMs: TIMEOUT_MS, timeoutFor, memory,
    headers: { 'User-Agent': 'notam-traffic-relay/3.3', 'Accept': 'application/json' },
    headersFor: async name => { if (name !== 'OpenSky') return null; const t = await openSkyToken(env).catch(() => null); return t ? { Authorization: `Bearer ${t}` } : null; }
  });
  try {
    return Object.assign({ ok: true }, await CORE.fetchTraffic(q, opts({ blocked: new Set(skip), pref: null })));
  } catch (e) {
    const errors = e.errors || [e.message];
    // adsb.lol 요청 제한(429)은 잠깐이면 풀리는 때가 많음 → 한 번만 다시
    if (errors.some(x => /^adsb\.lol: HTTP 429/.test(x)) && retryAllowed(Date.now() - t0)) {
      await new Promise(r => setTimeout(r, RETRY_MS));
      try {
        const out = await CORE.fetchTraffic(q, opts({ blocked: new Set(CORE.SOURCES.filter(n => n !== 'adsb.lol')), pref: null }));
        return Object.assign({ ok: true }, out, { errors: errors.concat(out.errors || []) });
      } catch (e2) { errors.push(...(e2.errors || [e2.message]).map(x => x + ' (재시도)')); }
    }
    return { ok: false, errors };
  }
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
      method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(env)), body: JSON.stringify({ ref: env.GH_REF || 'main' }),
      signal: AbortSignal.timeout(10000)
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
      const r = await fetchImpl(`https://api.github.com/repos/${ghRepo(env)}/actions/workflows/${ghWorkflow(env)}/runs?per_page=3`, { headers: ghHeaders(env), signal: AbortSignal.timeout(5000) });
      if (r.ok) out.recentRuns = ((await r.json()).workflow_runs || []).map(x => ({ at: x.created_at, event: x.event, status: x.status, result: x.conclusion }));
      else out.recentRunsError = 'HTTP ' + r.status;
    } catch (e) { out.recentRunsError = e.message; }
    const v = out.recentRuns ? { recentRuns: out.recentRuns } : { recentRunsError: out.recentRunsError };
    runsCache = { t: Date.now(), v };
    if (cache) { try { await cache.put(ck, new Response(JSON.stringify(v), { headers: { 'Cache-Control': 'max-age=300' } })); } catch (e) { /* 무시 */ } }
  }
  return out;
}

// ───────── 보관: GitHub 수집본 → KV (예비 경로·기록) ─────────
export const ARCHIVE_CRON = '30 * * * *';
const KEEP_NOTAMS_SEC = 400 * 86400;
const SRC = {
  notams: env => `https://raw.githubusercontent.com/${ghRepo(env)}/notam-data/notams.json`,
  aip: env => `https://raw.githubusercontent.com/${ghRepo(env)}/aip-data/aip.json`
};
const stampOf = (kind, d) => kind === 'notams' ? d.updated : d.generated;
const keyStamp = s => new Date(s).toISOString().replace(/\.\d{3}Z$/, 'Z');   // 2026-12-12T02:05:31Z

async function gzip(text) {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}
async function gunzip(buf) {
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
async function loadArchiveState(env) {
  if (!env.NOTAM_KV) return { enabled: false };
  try { return Object.assign({ enabled: true }, JSON.parse(await env.NOTAM_KV.get('archive:last')) || {}); } catch (e) { return { enabled: true, error: e.message }; }
}

// 파일 앞부분에서 갱신 시각만 읽음 (수집 스크립트가 updated·generated 를 앞쪽에 씀). 못 찾으면 null → 전체 검사로
function peekStamp(buf) {
  const m = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(512, buf.byteLength))).match(/"(?:updated|generated)"\s*:\s*"([^"]+)"/);
  try { return m ? keyStamp(m[1]) : null; } catch (e) { return null; }
}
// 빠른 길에 필요한 것(갱신 시각·건수 등)을 파일 앞 4 KB 에서만 읽음. 하나라도 없거나 파일 끝이 '}' 가 아니면 null(전체 검사)
function peekHead(kind, buf) {
  const u8 = new Uint8Array(buf);
  let end = u8.length - 1;
  while (end >= 0 && (u8[end] === 0x20 || u8[end] === 0x0a || u8[end] === 0x0d || u8[end] === 0x09)) end--;
  if (end < 1 || u8[0] !== 0x7b || u8[end] !== 0x7d) return null;   // '{' … '}'
  const h = new TextDecoder().decode(u8.subarray(0, Math.min(4096, u8.length)));
  const st = h.match(/"(?:updated|generated)"\s*:\s*"([^"]+)"/);
  let stamp; try { stamp = st ? keyStamp(st[1]) : null; } catch (e) { stamp = null; }
  if (!stamp) return null;
  if (kind === 'notams') {
    // 전체 건수는 위치별 상태(locStatus) 앞에 있어야 함: 뒤에 있으면 위치별 count 를 잘못 읽을 수 있어 전체 검사로
    const cut = h.search(/"(?:locStatus|notams)"\s*:/);
    if (cut < 0) return null;
    const top = h.slice(0, cut);
    const c = top.match(/"count"\s*:\s*(\d+)\s*[,}]/), f = top.match(/"failedLocations"\s*:\s*\[([^\]]*)\]/);
    if (!c || !f) return null;
    return { stamp, meta: { count: +c[1], failed: (f[1].match(/"[^"]*"/g) || []).length } };
  }
  const p = h.match(/"package"\s*:\s*("[^"]*"|null)/);
  if (!p) return null;
  return { stamp, meta: { package: p[1] === 'null' ? null : p[1].slice(1, -1) } };
}
// GitHub Actions가 함께 올린 <파일>.gz 를 그대로 씀(압축 CPU 0). gzip 머리·원래 길이가 맞고, 풀었을 때 원본과 SHA-256 이 같을 때만. 아니면 null
async function githubGz(url, buf, fetchImpl) {
  try {
    const r = await fetchImpl(url + '.gz', { headers: { 'User-Agent': 'notam-traffic-relay/3.2' }, cf: { cacheTtl: 0 }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const z = await r.arrayBuffer(), b = new Uint8Array(z);
    if (b.length < 18 || b[0] !== 0x1f || b[1] !== 0x8b) return null;
    if (new DataView(z).getUint32(b.length - 4, true) !== buf.byteLength % 2 ** 32) return null;   // 원래 길이 먼저(싼 검사)
    // 길이가 같아도 이전 판일 수 있음(GitHub 캐시) → 내장 기능으로 풀어서 원본과 SHA-256 비교.
    // JS 로 CRC 를 직접 계산하면 매시 처음 실행(최적화 전)에 약 10 ms 가 들어 무료 CPU 한도를 넘김
    const raw = await new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    if (raw.byteLength !== buf.byteLength) return null;
    const [h1, h2] = await Promise.all([crypto.subtle.digest('SHA-256', raw), crypto.subtle.digest('SHA-256', buf)]);
    const x = new Uint8Array(h1), y = new Uint8Array(h2);
    for (let k = 0; k < 32; k++) if (x[k] !== y[k]) return null;
    return z;
  } catch (e) { return null; }
}

/**
 * 1회 보관. 종류마다 받기·(바뀌었으면) 검사·저장. 반복·재시도 없음. → {notams:{...}, aip:{...}}
 * 무료 요금제 CPU 한도(실행당 10 ms) 때문에: 갱신 시각이 그대로면 앞부분만 보고 끝, 압축은 GitHub가 만든 .gz 를 우선 사용.
 */
export async function archiveData(env, fetchImpl = fetch) {
  const at = new Date().toISOString();
  if (!env.NOTAM_KV) return { at, error: 'KV(NOTAM_KV) 연결 없음' };
  const state = await loadArchiveState(env);
  const next = { at };
  for (const kind of ['notams', 'aip']) {
    const prev = state[kind] || {};
    try {
      const url = SRC[kind](env);
      const r = await fetchImpl(url, { headers: { 'User-Agent': 'notam-traffic-relay/3.2' }, cf: { cacheTtl: 0 }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = await r.arrayBuffer();
      if (prev.stamp && peekStamp(buf) === prev.stamp) { next[kind] = Object.assign({}, prev, { checkedAt: at, error: null }); continue; }
      // 빠른 길: 수집기(GitHub Actions)가 이미 같은 형식 검사(feed.js)를 거쳐 올린 파일이고, 함께 올린 .gz 가
      // 받은 원본과 길이·CRC32 까지 같으면 전체 해석 없이 받은 그대로 저장 (무료 CPU 한도 10 ms 대비)
      const head = peekHead(kind, buf);
      if (head && prev.stamp === head.stamp) { next[kind] = Object.assign({}, prev, { checkedAt: at, error: null }); continue; }   // 갱신 시각이 512바이트 뒤에 있어도 다시 쓰지 않게
      if (head) {
        const gh = await githubGz(url, buf, fetchImpl);
        if (gh) {
          await env.NOTAM_KV.put(`${kind}:hist:${head.stamp}`, gh, Object.assign({ metadata: head.meta }, kind === 'notams' ? { expirationTtl: KEEP_NOTAMS_SEC } : {}));
          await env.NOTAM_KV.put(`${kind}:latest`, buf, { metadata: Object.assign({ stamp: head.stamp }, head.meta) });
          next[kind] = Object.assign({ stamp: head.stamp, savedAt: at, checkedAt: at, bytes: buf.byteLength, gzBytes: gh.byteLength, gzBy: 'github', fast: true, error: null }, head.meta);
          continue;
        }
      }
      const text = new TextDecoder().decode(buf);
      const d = JSON.parse(text);
      const chk = FEEDC.check(kind, d);
      if (!chk.ok) throw new Error('형식 검사 실패: ' + chk.problems.join(', '));
      const stamp = keyStamp(stampOf(kind, d));
      if (prev.stamp === stamp) { next[kind] = Object.assign({}, prev, { checkedAt: at, error: null }); continue; }
      const meta = kind === 'notams' ? { count: d.notams.length, failed: (d.failedLocations || []).length } : { package: d.package || null };
      const gh = await githubGz(url, buf, fetchImpl);
      const z = gh || await gzip(text);
      await env.NOTAM_KV.put(`${kind}:hist:${stamp}`, z, Object.assign({ metadata: meta }, kind === 'notams' ? { expirationTtl: KEEP_NOTAMS_SEC } : {}));
      await env.NOTAM_KV.put(`${kind}:latest`, text, { metadata: Object.assign({ stamp }, meta) });
      next[kind] = Object.assign({ stamp, savedAt: at, checkedAt: at, bytes: buf.byteLength, gzBytes: z.byteLength, gzBy: gh ? 'github' : 'worker', error: null }, meta);
    } catch (e) {
      next[kind] = Object.assign({}, prev, { checkedAt: at, error: e.message || String(e) });   // 이전 보관본은 그대로
    }
  }
  try { await env.NOTAM_KV.put('archive:last', JSON.stringify(next)); } catch (e) { next.error = e.message; }
  return next;
}

async function serveLatest(env, kind, cors) {
  if (!env.NOTAM_KV) return json({ error: '보관소 없음' }, 503, cors);
  const text = await env.NOTAM_KV.get(`${kind}:latest`);
  if (!text) return json({ error: '보관본 없음' }, 404, cors);
  return new Response(text, { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=60' }, cors) });
}
async function serveArchive(env, url, cors) {
  if (!env.NOTAM_KV) return json({ error: '보관소 없음' }, 503, cors);
  const one = url.pathname.match(/^\/archive\/(notams|aip)\/(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/);
  if (one) {
    const buf = await env.NOTAM_KV.get(`${one[1]}:hist:${one[2]}`, 'arrayBuffer');
    if (!buf) return json({ error: '그 시각의 보관본 없음' }, 404, cors);
    return new Response(await gunzip(buf), { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=86400' }, cors) });
  }
  const kind = url.searchParams.get('kind') || 'notams', date = url.searchParams.get('date') || '';
  if (url.pathname !== '/archive' || !/^(notams|aip)$/.test(kind) || !/^\d{4}(-\d\d(-\d\d)?)?$/.test(date)) return json({ error: '사용: /archive?kind=notams&date=2026-12-12' }, 400, cors);
  // 있을 수 없는 날짜로 KV 목록 조회(하루 무료 1,000회)를 쓰지 않게: 2026년 ~ 올해, 월 01~12, 일 01~31
  const [y, mo, dd] = date.split('-').map(Number);
  if (y < 2026 || y > new Date().getUTCFullYear() || (mo != null && (mo < 1 || mo > 12)) || (dd != null && (dd < 1 || dd > 31))) return json({ error: '보관 범위 밖의 날짜: ' + date }, 400, cors);
  // 목록 조회는 KV 무료 한도(하루 1,000회)를 쓰므로 5분 재사용
  const ck = new Request(`https://cache.local/archive/${kind}/${date}`);
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) { const h = await cache.match(ck); if (h) return new Response(await h.text(), { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'X-Cache': 'HIT' }, cors) }); }
  const items = [];
  let cursor;
  try {
    do {
      const r = await env.NOTAM_KV.list({ prefix: `${kind}:hist:${date}`, cursor, limit: 1000 });
      for (const k of r.keys) items.push(Object.assign({ at: k.name.slice(kind.length + 6) }, k.metadata || {}));
      cursor = r.list_complete ? null : r.cursor;
    } while (cursor && items.length < 5000);
  } catch (e) {
    return json({ error: '보관 목록을 지금 읽을 수 없음 (KV 한도 초과 등) — 잠시 뒤 다시', detail: String(e.message || e).slice(0, 120) }, 503, cors);
  }
  const body = JSON.stringify(Object.assign({ kind, date, count: items.length, items }, cursor ? { truncated: true } : {}));
  if (cache) { try { await cache.put(ck, new Response(body, { headers: { 'Cache-Control': 'max-age=300' } })); } catch (e) { /* 무시 */ } }
  return new Response(body, { status: 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors) });
}
