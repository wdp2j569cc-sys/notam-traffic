// 실시간 항공기 — 실행: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.NOTAM = require('../notam.js');
globalThis.NEAR = require('../nearby-core.js');
const T = require('../traffic.js');
const C = require('../traffic-core.js');

const ok = d => ({ ok: true, status: 200, json: async () => d });
const ac = (hex, lat, lon, alt, extra = {}) => Object.assign({ hex, flight: 'KAL123 ', r: 'HL7700', t: 'B738', lat, lon, alt_baro: alt, gs: 300, track: 90, baro_rate: 0, squawk: '1234' }, extra);
const fetchT = (q, deps) => C.fetchTraffic({ lat: 37, lon: 127, r: 20, ...q }, deps);

test('readsb·OpenSky 형식 정리 (한 곳의 규칙: hex 소문자, alt/vr 대체, ground, 유한한 track)', () => {
  const a = C.normalize.readsb([ac('ABC', 37, 127, 5000), ac('g', 37, 127, 'ground'), { hex: 'x' }, { hex: 'R', lat: '37', lon: 127, alt: 2000, vr: -500, ground: false, track: 'x' }, { hex: 'G', lat: 37, lon: 127, ground: true, alt: 900 }], 's');
  assert.equal(a.length, 4);
  assert.deepEqual([a[0].hex, a[0].flight, a[0].alt, a[1].ground, a[1].alt], ['abc', 'KAL123', 5000, true, 0]);
  assert.deepEqual([a[2].hex, a[2].lat, a[2].alt, a[2].vr, a[2].track], ['r', 37, 2000, -500, null]);
  assert.deepEqual([a[3].ground, a[3].alt], [true, 0]);
  assert.throws(() => C.normalize.readsb(undefined, 's'), /형식/);
  const o = C.normalize.openSky({ states: [['H1', 'AAR1 ', 'KR', 0, 1000, 127, 37, 1000, false, 100, 'NaN', 5, null, null, '7700']] }, 1030);
  assert.equal(Math.round(o[0].alt), 3281); assert.equal(Math.round(o[0].gs), 194); assert.equal(o[0].squawk, '7700');
  assert.deepEqual([o[0].hex, o[0].track, o[0].seen], ['h1', null, 30]);
});
test('브라우저 차단 소스는 건너뛰고 다음 소스 사용, 차단 기억', async () => {
  const calls = [];
  const f = async url => { calls.push(url); if (url.includes('adsb.lol')) throw new TypeError('Load failed'); return ok({ ac: [ac('a1', 37, 127, 3000)] }); };
  const memory = { blocked: new Set() };
  const r = await fetchT({}, { fetch: f, memory });
  assert.equal(r.source, 'airplanes.live'); assert.ok(memory.blocked.has('adsb.lol'));
  calls.length = 0;
  await fetchT({}, { fetch: f, memory });
  assert.ok(!calls[0].includes('api.adsb.lol/v2'));
});
test('중계 서버가 있으면 먼저 사용, 실패하면 공개 소스로', async () => {
  const f = async url => url.startsWith('https://relay.example') ? ok({ aircraft: [{ hex: 'R1', flight: 'X', lat: 37, lon: 127, alt: 2000, ground: false }], source: 'adsb.fi' }) : ok({ ac: [] });
  const r = await fetchT({}, { fetch: f, relayUrl: 'https://relay.example/' });
  assert.equal(r.relay, true); assert.equal(r.aircraft[0].alt, 2000); assert.equal(r.aircraft[0].hex, 'r1');
  const f2 = async url => { if (url.startsWith('https://relay.example')) throw new Error('HTTP 500'); return ok({ ac: [ac('p', 37, 127, 1000)] }); };
  const r2 = await fetchT({}, { fetch: f2, relayUrl: 'https://relay.example' });
  assert.equal(r2.relay, false); assert.match(r2.errors[0], /중계 서버/);
});
test('모든 소스 실패 시 오류와 사유 목록, 형식이 틀린 응답도 실패', async () => {
  await assert.rejects(fetchT({}, { fetch: async () => ({ ok: false, status: 429 }) }), e => e.errors.length === C.SOURCES.length);
  await assert.rejects(fetchT({}, { fetch: async () => ok({ ac: 'x', aircraft: 'x', states: 'x' }) }), e => e.errors.length === 4 && e.errors.every(x => /형식/.test(x)));
});
test('OpenSky 전용 헤더(Worker 토큰)는 OpenSky에만, 공통 헤더는 모두에', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push([url, init.headers]); return url.includes('opensky') ? ok({ states: [] }) : { ok: false, status: 503 }; };
  await fetchT({}, { fetch: f, headers: { 'User-Agent': 'x' }, headersFor: async n => n === 'OpenSky' ? { Authorization: 'Bearer t' } : null });
  assert.equal(seen.length, 4);
  assert.ok(seen.every(([, h]) => h['User-Agent'] === 'x'));
  assert.deepEqual(seen.map(([, h]) => !!h.Authorization), [false, false, false, true]);
});
test('브라우저 기본: 사용자 정의 헤더 없음(CORS 사전 요청 방지)', async () => {
  let init;
  await fetchT({}, { fetch: async (u, i) => { init = i; return ok({ ac: [] }); }, init: { cache: 'no-store' } });
  assert.equal(init.headers, undefined); assert.equal(init.cache, 'no-store');
});
test('근접 판정: 수평 거리·고도 범위·비상 스쿼크', () => {
  const ref = { kind: 'area', pts: [{ lat: 37, lon: 127 }, { lat: 37, lon: 127.2 }, { lat: 37.2, lon: 127.2 }, { lat: 37.2, lon: 127 }], buffer: 5 };
  const list = C.normalize.readsb([ac('in', 37.1, 127.1, 4000), ac('near', 37.1, 127.28, 4000), ac('high', 37.1, 127.1, 30000), ac('far', 38, 128, 4000), ac('em', 38, 128, 4000, { squawk: '7700' }), ac('gnd', 37.1, 127.1, 'ground')], 's');
  const r = T.assess(list, ref, { alertNm: 5, altLo: 0, altHi: 5000 });
  const by = Object.fromEntries(r.map(a => [a.hex, a]));
  assert.equal(by.in.inside, true); assert.equal(by.in.alert, true);
  assert.equal(by.near.alert, true); assert.ok(by.near.distNm > 3 && by.near.distNm < 5);
  assert.equal(by.high.alert, false); assert.equal(by.far.alert, false); assert.equal(by.gnd.alert, false);
  assert.equal(by.em.emergency, '비상(7700)');
  assert.equal(r[0].hex, 'em');          // 비상이 먼저 (멀어도 목록·알림 앞에)
  assert.equal(r[1].alert, true);
});
test('조회 원: 기준 형상 + 여유폭, 최소 10NM', () => {
  const c = T.queryCircle({ kind: 'point', pts: [{ lat: 37, lon: 127 }], buffer: 2 }, 5);
  assert.equal(c.r, 10);
  const c2 = T.queryCircle({ kind: 'route', pts: [{ lat: 36, lon: 127 }, { lat: 37, lon: 127 }], buffer: 10 }, 5);
  assert.ok(c2.r > 44 && c2.r < 46);
});
test('중계 서버가 "없음"·빈 목록을 주면 성공으로 보지 않음', async () => {
  const f = async url => url.startsWith('https://relay.example') ? ok({ aircraft: [], source: '없음', errors: ['a: x'] }) : ok({ ac: [ac('p', 37, 127, 1000)] });
  const r = await fetchT({}, { fetch: f, relayUrl: 'https://relay.example' });
  assert.equal(r.relay, false); assert.match(r.errors[0], /모든 소스 실패/);
});

// ───────── 추적기(createTracker): 여러 번 poll ─────────
const REF = { kind: 'point', pts: [{ lat: 37, lon: 127 }], buffer: 0 };
function trackerRig() {
  const w = { ac: [], fail: false, calls: 0, urls: [] };
  let clock = Date.UTC(2026, 11, 9, 3);
  const pref = { v: null, get() { return this.v; }, set(x) { this.v = x; } };
  const fetch = async url => {
    w.calls++; w.urls.push(url);
    if (w.fail) return { ok: false, status: 503 };
    if (url.includes('adsb.lol') && w.lolBlocked) throw new TypeError('Load failed');
    return ok({ ac: w.ac.slice() });
  };
  const tr = T.createTracker({ fetch, now: () => clock, prefStore: pref });
  const q = (x = {}) => ({ ref: REF, alertNm: 5, alertFt: 10000, ...x });
  return { w, tr, pref, q, tick: ms => { clock += ms; } };
}
test('추적기: 경보는 진입할 때 한 번만, 벗어났다 다시 들어오면 다시', async () => {
  const r = trackerRig();
  r.w.ac = [ac('a', 37.02, 127, 3000), ac('far', 37.1, 127, 3000)];   // 조회 원(10NM) 안, 경보(5NM) 밖
  let s = await r.tr.poll(r.q());
  assert.match(s.alertText, /^⚠︎ 근접 KAL123 1\.2NM 3,000ft$/); assert.equal(s.counts.alert, 1); assert.equal(s.counts.total, 2);
  r.tick(10e3); s = await r.tr.poll(r.q());
  assert.equal(s.alertText, null);
  r.w.ac = [ac('a', 37.12, 127, 3000)]; r.tick(10e3); s = await r.tr.poll(r.q());
  assert.equal(s.alertText, null); assert.equal(s.counts.alert, 0);
  r.w.ac = [ac('a', 37.01, 127, 3000, { squawk: '7700' })]; r.tick(10e3); s = await r.tr.poll(r.q());
  assert.match(s.alertText, /비상\(7700\)/);
});
test('추적기: 여러 대가 한꺼번에 경보면 3대 + "외 N"', async () => {
  const r = trackerRig();
  r.w.ac = [1, 2, 3, 4, 5].map(i => ac('h' + i, 37 + i / 1000, 127, 2000, { flight: 'F' + i }));
  const s = await r.tr.poll(r.q());
  assert.equal(s.newAlerts.length, 5); assert.match(s.alertText, / 외 2$/);
});
test('추적기: 항적은 움직일 때만 추가, 180점(10초마다 30분) 제한, 30분 넘게 안 보이면 삭제, 점마다 고도', async () => {
  const r = trackerRig();
  for (let i = 0; i < 190; i++) { r.w.ac = [ac('a', 37 + i / 10000, 127, 3000 + i * 10), ac('b', 37.12, 127, 3000)]; await r.tr.poll(r.q()); r.tick(10e3); }
  let s = r.tr.snapshot();
  const by = Object.fromEntries(s.aircraft.map(a => [a.hex, a]));
  assert.equal(by.a.trail.length, 180); assert.equal(by.b.trail.length, 1);
  assert.deepEqual(by.a.trail[179], [37.0189, 127, 4890]);                 // [lat, lon, 고도]
  r.w.ac = [ac('b', 37.12, 127, 3000)]; r.tick(25 * 60e3); s = await r.tr.poll(r.q());
  r.w.ac = [ac('a', 37.13, 127, 3000)]; r.tick(10e3); s = await r.tr.poll(r.q());
  assert.equal(s.aircraft[0].trail.length, 180);                            // 25분 뒤엔 아직 남아 있음 (새 점 +1, 오래된 점 -1)
  r.w.ac = [ac('b', 37.12, 127, 3000)]; r.tick(31 * 60e3); s = await r.tr.poll(r.q());
  r.w.ac = [ac('a', 37.14, 127, 3000)]; r.tick(10e3); s = await r.tr.poll(r.q());
  assert.equal(s.aircraft[0].trail.length, 1);   // 30분 넘게 안 보였으면 예전 항적은 지워짐
});
test('항적 색: 고도 구간별 색, 지상·고도 모름은 회색', () => {
  const c = T.altColor;
  assert.equal(c(500), c(999)); assert.notEqual(c(999), c(1000));
  assert.equal(c(30000), c(45000)); assert.notEqual(c(29999), c(30000));
  assert.equal(new Set([0, 2000, 5000, 8000, 15000, 25000, 35000].map(x => c(x))).size, 7);
  assert.equal(c(null), T.ALT_COLORS.unknown); assert.equal(c(0, true), T.ALT_COLORS.ground);
  assert.ok(T.ALT_COLORS.bands.every(b => /^#[0-9a-f]{6}$/.test(b.color)));
});
test('항적 조각: 같은 색 구간은 한 선으로, 색이 바뀌는 곳은 끝점을 나눠 이어짐', () => {
  const tr = [[37, 127, 500], [37.01, 127, 800], [37.02, 127, 1500], [37.03, 127, 2500], [37.04, 127, 4000], [37.05, 127, 3500]];
  const seg = T.trailSegments(tr);
  // 두 점 사이 선은 나중 점의 고도 색 → 주황 [0,1], 노랑 [1,2,3], 초록 [3,4,5]
  assert.deepEqual(seg.map(x => x.pts.length), [2, 3, 3]);
  assert.deepEqual(seg.map(x => x.color), [T.altColor(800), T.altColor(1500), T.altColor(4000)]);
  for (let i = 1; i < seg.length; i++) assert.deepEqual(seg[i].pts[0], seg[i - 1].pts[seg[i - 1].pts.length - 1]);   // 끊김 없음
  assert.deepEqual(seg[0].pts[0], [37, 127]);
  assert.deepEqual(T.trailSegments([[37, 127, 500]]), []);                 // 점 하나는 선 없음
  assert.deepEqual(T.trailSegments([]), []);
});
test('추적기: 받기 실패면 마지막 목록 유지 + 오류, 오래되면 stale', async () => {
  const r = trackerRig();
  r.w.ac = [ac('a', 37.1, 127, 3000)];
  let s = await r.tr.poll(r.q());
  assert.equal(s.error, null); assert.equal(s.stale, false); assert.equal(s.source, 'adsb.lol'); assert.equal(r.pref.v, 'adsb.lol');
  r.w.fail = true; r.tick(70e3); s = await r.tr.poll(r.q());
  assert.equal(s.aircraft.length, 1); assert.match(s.error, /모든 소스 실패/); assert.equal(s.stale, true); assert.equal(s.ageSec, 70);
});
test('추적기: 비활성(기간이 현재 아님)·기준 없음이면 받지 않음, 동시 poll은 한 번만 받음', async () => {
  const r = trackerRig();
  r.w.ac = [ac('a', 37.3, 127, 3000)];
  let s = await r.tr.poll(r.q({ active: false }));
  assert.equal(r.w.calls, 0); assert.equal(s.aircraft.length, 0);
  await r.tr.poll({ alertNm: 5 }); assert.equal(r.w.calls, 0);
  const [a, b] = await Promise.all([r.tr.poll(r.q()), r.tr.poll(r.q())]);
  assert.equal(r.w.calls, 1); assert.equal(a, b);
});
test('추적기: 차단 소스 기억, 중계 주소가 바뀌면 초기화, 마지막 성공 소스를 먼저', async () => {
  const r = trackerRig();
  r.w.lolBlocked = true;
  await r.tr.poll(r.q());
  assert.equal(r.pref.v, 'airplanes.live');
  r.w.urls.length = 0; await r.tr.poll(r.q());
  assert.ok(r.w.urls[0].includes('airplanes.live') && !r.w.urls.some(u => u.includes('adsb.lol')));
  // 다른 소스가 모두 실패할 때: 차단된 adsb.lol은 같은 주소에서는 다시 시도하지 않고, 중계 주소가 바뀌면 다시 시도
  const urls = [];
  const t2 = T.createTracker({ fetch: async u => { urls.push(u); if (u.includes('adsb.lol')) throw new TypeError('Load failed'); return { ok: false, status: 503 }; }, now: () => 0 });
  await t2.poll(r.q());
  urls.length = 0; await t2.poll(r.q());
  assert.ok(!urls.some(u => u.includes('adsb.lol')));
  urls.length = 0; await t2.poll(r.q({ relayUrl: 'https://relay.example' }));
  assert.ok(urls.some(u => u.includes('adsb.lol')));
});

// ───────── 중계 서버(worker/traffic-worker.js) ─────────
const W = (await import('../worker/traffic-worker.js')).default;
const ORIGIN = 'https://wdp2j569cc-sys.github.io';
const call = (path, origin = ORIGIN, method = 'GET') => W.fetch(new Request('https://relay.test' + path, { method, headers: origin ? { Origin: origin } : {} }), {}, {});
test('중계 서버: 첫 소스 실패 시 다음 소스, 허용 출처 CORS', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async url => String(url).includes('adsb.lol') ? { ok: false, status: 503 } : ok({ ac: [ac('w1', 36.5, 127.2, 3500)] });
  try {
    const res = await call('/traffic?lat=36.5&lon=127.2&r=25');
    assert.equal(res.status, 200); assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
    const j = await res.json();
    assert.equal(j.source, 'airplanes.live'); assert.equal(j.aircraft[0].alt, 3500); assert.match(j.errors[0], /adsb.lol/);
  } finally { globalThis.fetch = real; }
});
test('중계 서버: 모두 실패하면 502, 다른 출처 403, 잘못된 값 400', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 500 });
  try {
    assert.equal((await call('/traffic?lat=36.49&lon=127.19&r=25')).status, 502);   // 앞 시험의 저장본이 없는 위치
    assert.equal((await call('/traffic?lat=36.5&lon=127.2&r=25', 'https://evil.example')).status, 403);
    assert.equal((await call('/traffic?lat=999&lon=127.2')).status, 400);
    assert.equal((await call('/', null)).status, 200);
    assert.equal((await call('/traffic?lat=1&lon=1', ORIGIN, 'OPTIONS')).status, 204);
  } finally { globalThis.fetch = real; }
});
test('중계 서버: 모든 소스 실패(429 등) 때 90초 안의 마지막 성공 결과를 저장본으로, 그보다 오래되면 502', async () => {
  const real = globalThis.fetch, realCaches = globalThis.caches, realNow = Date.now;
  const store = new Map();       // 가짜 caches.default (max-age 지원)
  globalThis.caches = { default: {
    async match(req) { const e = store.get(req.url); if (!e || Date.now() > e.exp) return undefined; return new Response(e.body); },
    async put(req, res) { const sec = +((res.headers.get('Cache-Control') || '').match(/max-age=(\d+)/) || [])[1] || 0; store.set(req.url, { body: await res.text(), exp: Date.now() + sec * 1000 }); }
  } };
  let t = 1_800_000_000_000, up = true;
  Date.now = () => t;
  globalThis.fetch = async url => up ? ok({ ac: [ac('w1', 36.5, 127.2, 3500)] }) : { ok: false, status: 429 };
  try {
    let j = await (await call('/traffic?lat=36.5&lon=127.2&r=25')).json();
    assert.equal(j.source, 'adsb.lol');
    up = false; t += 20e3;                                            // 20초 뒤 모두 실패
    let res = await call('/traffic?lat=36.5&lon=127.2&r=25');
    assert.equal(res.status, 200); assert.equal(res.headers.get('x-cache'), 'LAST');
    j = await res.json();
    assert.equal(j.aircraft.length, 1); assert.equal(j.savedAgeSec, 20); assert.match(j.source, /adsb\.lol, 20초 전 저장본/); assert.match(j.errors[0], /429/);
    // 앱 쪽: 저장본도 정상 응답으로 받고 출처에 저장본 표시
    const app = await C.fetchTraffic({ lat: 36.5, lon: 127.2, r: 25 }, { relayUrl: 'https://relay.test', fetch: (u, i) => W.fetch(new Request(u, { headers: { Origin: ORIGIN } }), {}, {}) });
    assert.equal(app.relay, true); assert.match(app.source, /저장본/); assert.equal(app.aircraft.length, 1);
    t += 60e3; assert.equal((await call('/traffic?lat=36.5&lon=127.2&r=25')).headers.get('x-cache'), 'LAST');   // 80초 뒤: 아직 저장본
    t += 15e3;                                                        // 마지막 성공 95초 뒤 → 실패로 알림
    assert.equal((await call('/traffic?lat=36.5&lon=127.2&r=25')).status, 502);
    assert.equal((await call('/traffic?lat=35.1&lon=129.0&r=25')).status, 502);   // 다른 위치는 저장본 없음
  } finally { globalThis.fetch = real; globalThis.caches = realCaches; Date.now = realNow; }
});
test('중계 서버: OpenSky 키가 없으면 OpenSky 건너뜀(매번 시간초과로 9초 지연), adsb.lol 429면 잠시 뒤 한 번 더', async () => {
  const real = globalThis.fetch, urls = [];
  let lol = 0;
  globalThis.fetch = async url => { url = String(url); urls.push(url);
    if (url.includes('adsb.lol')) return ++lol === 1 ? { ok: false, status: 429 } : ok({ ac: [ac('w1', 36.5, 127.2, 3500)] });
    return { ok: false, status: 403 }; };
  try {
    const t0 = Date.now();
    let res = await call('/traffic?lat=36.51&lon=127.2&r=25');
    assert.equal(res.status, 200); const j = await res.json();
    assert.equal(j.source, 'adsb.lol'); assert.equal(j.aircraft.length, 1);
    assert.equal(urls.filter(u => u.includes('adsb.lol')).length, 2);
    assert.ok(!urls.some(u => /opensky/.test(u)));
    assert.ok(Date.now() - t0 < 4000);
    // 계속 429면: adsb.lol 두 번, OpenSky 없이 502
    urls.length = 0; lol = -100;
    globalThis.fetch = async url => { urls.push(String(url)); return { ok: false, status: String(url).includes('adsb.lol') ? 429 : 403 }; };
    res = await call('/traffic?lat=36.52&lon=127.2&r=25');
    assert.equal(res.status, 502);
    assert.equal(urls.filter(u => u.includes('adsb.lol')).length, 2); assert.ok(!urls.some(u => /opensky/.test(u)));
    // 키가 있으면 OpenSky도 시도
    urls.length = 0;
    await W.fetch(new Request('https://relay.test/traffic?lat=36.53&lon=127.2&r=25', { headers: { Origin: ORIGIN } }), { OPENSKY_CLIENT_ID: 'id', OPENSKY_CLIENT_SECRET: 's' }, {});
    assert.ok(urls.some(u => /opensky-network\.org\/api/.test(u)));
  } finally { globalThis.fetch = real; }
});
test('받기 핵심: timeoutFor 로 소스마다 기다리는 시간을 다르게', async () => {
  const delayFor = { 'adsb.lol': 150 };
  const fetch = (url, init) => new Promise((res, rej) => {
    const name = /adsb\.lol/.test(url) ? 'adsb.lol' : 'x';
    const t = setTimeout(() => res(ok({ ac: [ac('t1', 37, 127, 3000)] })), delayFor[name] ?? 1000);
    init.signal.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
  });
  const q = { lat: 37, lon: 127, r: 10 };
  const out = await C.fetchTraffic(q, { fetch, timeoutMs: 100, timeoutFor: n => n === 'adsb.lol' ? 300 : 50 });
  assert.equal(out.source, 'adsb.lol');                               // 150ms 걸려도 300ms 까지 기다림
  await assert.rejects(C.fetchTraffic(q, { fetch, timeoutMs: 100 }));  // timeoutFor 없으면 모두 100ms → adsb.lol 도 시간초과
});
test('조회 반경: 근접 경보 수평이 기준 여유폭보다 크면 그만큼 넓게 받음 (최대 250NM)', async () => {
  const ref = { kind: 'point', pts: [{ lat: 37, lon: 127 }], buffer: 25 };
  assert.equal(T.queryCircle(ref, 5).r, 30);                 // 예전과 같음
  assert.equal(T.queryCircle(ref, 5, 10).r, 30);             // 경보 폭이 작으면 그대로
  assert.equal(T.queryCircle(ref, 5, 100).r, 105);           // 100NM 경보 → 105NM 까지 받음
  assert.equal(T.queryCircle(ref, 5, 400).r, 250);           // 소스 한도
  // 추적기가 실제로 넓은 반경으로 요청하고, 먼 항공기도 목록에 남김
  const urls = [];
  const fetch = async u => { urls.push(String(u)); return ok({ ac: [ac('n1', 37.1, 127, 3000), ac('f1', 38.5, 127, 30000)] }); };   // f1 은 약 90NM
  const tr = T.createTracker({ fetch, now: () => Date.UTC(2026, 11, 31, 14) });
  const s = await tr.poll({ ref, alertNm: 100, alertFt: 40000 });
  assert.match(urls[0], /\/105\b|dist\/105|r=105/);
  assert.deepEqual(s.aircraft.map(a => a.hex).sort(), ['f1', 'n1']);
  assert.equal(s.aircraft.find(a => a.hex === 'f1').alert, true);
});
test('추적기: 중계 서버 저장본은 실제 자료 시각으로 (N초 전 표시, 60초 넘으면 stale)', async () => {
  let clock = Date.UTC(2026, 11, 29, 11), saved = 0;
  const fetch = async () => ok({ aircraft: [{ hex: 'a1', lat: 37.0, lon: 127.0, alt: 3000, gs: 200, track: 90 }], source: saved ? `adsb.lol, ${saved}초 전 저장본` : 'adsb.lol', errors: [], time: clock - saved * 1000, savedAgeSec: saved || undefined });
  const tr = T.createTracker({ fetch, now: () => clock });
  const q = { ref: REF, alertNm: 5, alertFt: 10000, relayUrl: 'https://relay.test' };
  let s = await tr.poll(q);
  assert.equal(s.ageSec, 0); assert.equal(s.stale, false);
  clock += 40e3; saved = 40; s = await tr.poll(q);                    // 같은 자료(40초 전 저장본)
  assert.equal(s.ageSec, 40); assert.equal(s.stale, false); assert.match(s.source, /40초 전 저장본/);
  clock += 35e3; saved = 75; s = await tr.poll(q);
  assert.equal(s.ageSec, 75); assert.equal(s.stale, true);
});
test('중계 서버: 시간 예산 — 앱이 기다리는 12초 안에 끝나도록 재시도는 남은 시간이 있을 때만', async () => {
  const M = await import('../worker/traffic-worker.js');
  const B = M.TRAFFIC_BUDGET;
  assert.equal(B.timeoutFor('adsb.lol'), 6000);             // 실제로 받는 유일한 소스는 넉넉히(일시적으로 3초 넘게 걸린 적 있음)
  assert.equal(B.timeoutFor('airplanes.live'), 2000); assert.equal(B.timeoutFor('adsb.fi'), 2000);   // Worker 에서는 늘 403
  assert.ok(B.timeoutFor('adsb.lol') + 2 * B.timeoutFor('adsb.fi') <= B.totalMs);   // 셋 다 시간초과여도 10초 안
  assert.ok(B.totalMs < 12000);                             // 앱이 중계 서버를 기다리는 12초 안
  assert.equal(M.retryAllowed(500), true);                  // 빨리 실패(429·403)했으면 재시도 (0.5+1.5+6 = 8초)
  assert.equal(M.retryAllowed(3000), false);                // 재시도까지 하면 10초를 넘음 → 바로 저장본/실패
});
test('중계 서버: Cache API 가 동작하지 않아도(workers.dev) 같은 실행 환경 안의 마지막 성공 결과를 저장본으로', async () => {
  const real = globalThis.fetch, realCaches = globalThis.caches;
  globalThis.caches = { default: { async match() { return undefined; }, async put() {} } };   // 아무 효과 없는 캐시
  let up = true;
  globalThis.fetch = async url => up ? ok({ ac: [ac('m1', 36.6, 127.3, 2500)] }) : { ok: false, status: 403 };
  try {
    assert.equal((await call('/traffic?lat=36.61&lon=127.31&r=20')).status, 200);
    up = false;
    const res = await call('/traffic?lat=36.61&lon=127.31&r=20');
    assert.equal(res.status, 200); assert.equal(res.headers.get('x-cache'), 'LAST');
    assert.equal((await res.json()).aircraft[0].hex, 'm1');
  } finally { globalThis.fetch = real; globalThis.caches = realCaches; }
});
test('추적기: 이미 받은 것보다 오래된 중계 저장본은 쓰지 않음 (항적이 거꾸로 가지 않게)', async () => {
  let clock = Date.UTC(2026, 11, 29, 12), saved = 0, lat = 37.0;
  const fetch = async () => ok({ aircraft: [{ hex: 'a1', lat, lon: 127.0, alt: 3000 }], source: 'adsb.lol', errors: [], savedAgeSec: saved || undefined });
  const tr = T.createTracker({ fetch, now: () => clock });
  const q = { ref: REF, alertNm: 5, alertFt: 10000, relayUrl: 'https://relay.test' };
  await tr.poll(q);
  clock += 10e3; lat = 37.01; let s = await tr.poll(q);                 // 새 위치
  clock += 10e3; lat = 37.0; saved = 20; s = await tr.poll(q);          // 20초 전(첫 위치) 저장본 → 무시
  assert.equal(s.aircraft[0].lat, 37.01); assert.equal(s.aircraft[0].trail.length, 2); assert.equal(s.ageSec, 10);
  assert.match(s.error, /오래된 저장본/);
});
test('추적기: 방금 받은 것과 같은 자료의 저장본은 초 단위 반올림·응답 지연 차이(1초 안팎)로 거절하지 않음', async () => {
  let clock = Date.UTC(2026, 11, 29, 13), saved = 0;
  const fetch = async () => ok({ aircraft: [{ hex: 'a1', lat: 37.0, lon: 127.0, alt: 3000 }], source: 'adsb.lol', errors: [], savedAgeSec: saved || undefined });
  const tr = T.createTracker({ fetch, now: () => clock });
  const q = { ref: REF, alertNm: 5, alertFt: 10000, relayUrl: 'https://relay.test' };
  await tr.poll(q);                                       // 새 자료, 앱이 받은 시각 = clock
  clock += 10e3; saved = 11; const s = await tr.poll(q);  // 같은 자료인데 서버 기준 나이가 11초(응답 지연 차이)
  assert.equal(s.error, null); assert.equal(s.ageSec, 11);
});
test('중계 서버: 예약 실행이 GitHub 수집을 1회 요청, 토큰 없으면 요청 안 함, /status 표시', async () => {
  const M = await import('../worker/traffic-worker.js');
  const calls = [];
  const f = async (url, init) => { calls.push({ url: String(url), init }); return { status: 204, ok: true, text: async () => '' }; };
  const r = await M.dispatchWorkflow({ GH_TOKEN: 't0k' }, f);
  assert.equal(r.ok, true); assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/wdp2j569cc-sys/notam-traffic/actions/workflows/notam-fetch.yml/dispatches');
  assert.equal(calls[0].init.method, 'POST'); assert.equal(JSON.parse(calls[0].init.body).ref, 'main');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer t0k'); assert.ok(calls[0].init.headers['User-Agent']);
  const none = await M.dispatchWorkflow({}, f);
  assert.equal(none.ok, false); assert.equal(calls.length, 1); assert.match(none.error, /GH_TOKEN/);
  const bad = await M.dispatchWorkflow({ GH_TOKEN: 'x' }, async () => ({ status: 403, ok: false, text: async () => 'Resource not accessible' }));
  assert.equal(bad.ok, false); assert.match(bad.error, /403.*권한/);
  // scheduled → KV에 기록 → /status 에서 보임 (토큰 값은 노출 안 함)
  const kv = new Map(), env = { GH_TOKEN: 'secret-token', NOTAM_KV: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } } };
  const real = globalThis.fetch;
  globalThis.fetch = async url => String(url).includes('/dispatches') ? { status: 204, ok: true, text: async () => '' }
    : { ok: true, status: 200, json: async () => ({ workflow_runs: [{ created_at: '2026-12-02T00:00:05Z', event: 'workflow_dispatch', status: 'completed', conclusion: 'success' }] }) };
  try {
    await M.default.scheduled({}, env, {});
    const res = await M.default.fetch(new Request('https://relay.test/status'), env, {});
    const txt = await res.text(), j = JSON.parse(txt);
    assert.equal(j.collect.tokenSet, true); assert.equal(j.collect.lastDispatch.ok, true);
    assert.equal(j.collect.recentRuns[0].result, 'success'); assert.ok(!txt.includes('secret-token'));
    // 예약이 바로 또 와도(설정 실수로 매분 등) 50분 안에는 다시 요청하지 않음
    let n = 0; const f0 = globalThis.fetch; globalThis.fetch = async (u, i) => { if (String(u).includes('/dispatches')) n++; return f0(u, i); };
    await M.default.scheduled({}, env, {}); assert.equal(n, 0);
    // /status 를 여러 번 열어도 GitHub 조회는 5분에 한 번
    let q = 0; globalThis.fetch = async (u, i) => { q++; return f0(u, i); };
    for (let k = 0; k < 5; k++) await M.default.fetch(new Request('https://relay.test/status'), env, {});
    assert.equal(q, 0);
  } finally { globalThis.fetch = real; }
});

test('항공기 자료 정리: 숫자 문자열 고도, 객체 hex, 같은 hex 중복, hex 없음', () => {
  const list = C.normalize.readsb([ac('s1', 37, 127, '35000'), ac({ a: 1 }, 37, 127, 1000, { flight: ['x'] }), ac('d1', 37, 127, 4000, { seen: 5 }), ac('d1', 37.5, 127, 8000, { seen: 1 }),
    ac('', 37, 127, 2000, { flight: '', r: '' }), ac('', 37.1, 127, 2000, { flight: '', r: '' })], 's');
  assert.equal(list[0].alt, 35000);
  assert.equal(list[1].hex, ''); assert.equal(list[1].flight, '');
  const u = T.dedupe(list);
  const d1 = u.filter(a => a.hex === 'd1'); assert.equal(d1.length, 1); assert.equal(d1[0].alt, 8000);   // 더 최근(seen 작은) 위치
  const keys = u.map(a => a.hex); assert.equal(new Set(keys).size, keys.length);                         // hex 없는 것도 서로 다른 키
  assert.equal(T.labelOf(u.find(a => a.hex.startsWith('~n'))), '?');
  assert.equal(T.labelOf({ hex: 'abc', flight: '', reg: '' }), 'ABC');
});
test('추적기: 표시 반경(showNm)으로 받는 범위만 넓히고 경보는 그대로', async () => {
  const urls = [], ref = { kind: 'point', pts: [{ lat: 37, lon: 127 }], buffer: 5 };
  const fetch = async u => { urls.push(String(u)); return ok({ ac: [ac('n1', 37.02, 127, 3000), ac('f1', 38.5, 127, 3000)] }); };
  const tr = T.createTracker({ fetch, now: () => Date.UTC(2027, 0, 1) });
  const s = await tr.poll({ ref, alertNm: 5, showNm: 100, alertFt: 10000 });
  assert.match(urls[0], /105/);
  assert.deepEqual(s.aircraft.map(a => [a.hex, a.alert]), [['n1', true], ['f1', false]]);
});
test('추적기: 5분 넘게 갱신이 없으면 목록을 비움, 위치가 튀면 항적을 새로 시작', async () => {
  let t = Date.UTC(2027, 0, 1), fail = false, lat = 37;
  const fetch = async () => { if (fail) throw new Error('x'); return ok({ ac: [ac('a1', lat, 127, 3000)] }); };
  const tr = T.createTracker({ fetch, now: () => t });
  const ref = { kind: 'point', pts: [{ lat: 37, lon: 127 }], buffer: 100 };
  await tr.poll({ ref, alertNm: 5 }); t += 10e3; lat = 37.01; await tr.poll({ ref, alertNm: 5 });
  assert.equal(tr.snapshot().aircraft[0].trail.length, 2);
  t += 10e3; lat = 38; await tr.poll({ ref, alertNm: 5 });        // 10초에 약 60NM = 21,000kt → 튐
  assert.equal(tr.snapshot().aircraft[0].trail.length, 1);
  fail = true; t += 120e3; const s1 = await tr.poll({ ref, alertNm: 5 });
  assert.equal(s1.stale, true); assert.equal(s1.aircraft.length, 1);   // 2분: 흐리게 유지
  t += 200e3; const s2 = await tr.poll({ ref, alertNm: 5 });
  assert.equal(s2.aircraft.length, 0);                                 // 5분 넘음: 비움
});
test('중계 서버 실패 문구: 공개 소스 차단보다 중계 서버를 먼저 알림', async () => {
  const fetch = async u => { if (/fake/.test(u)) return { ok: false, status: 500, json: async () => ({}) }; throw new TypeError('Load failed'); };
  await assert.rejects(fetchT({}, { fetch, relayUrl: 'https://fake.workers.dev', memory: { blocked: new Set(['adsb.lol', 'airplanes.live', 'adsb.fi', 'OpenSky']) } }), /^Error: 중계 서버 실패/);
});

test('중계 서버: 저장본이 깨져 있어도 500 이 아니라 502', async () => {
  const M = await import('../worker/traffic-worker.js');
  const real = globalThis.fetch, realCaches = globalThis.caches;
  globalThis.caches = { default: { match: async k => /traffic-last/.test(k.url) ? new Response('{broken') : undefined, put: async () => {} } };
  globalThis.fetch = async () => new Response('x', { status: 503 });
  try {
    const res = await M.default.fetch(new Request('https://relay.test/traffic?lat=33.11&lon=126.22&r=25', { headers: { Origin: 'https://wdp2j569cc-sys.github.io' } }), {}, {});
    assert.equal(res.status, 502);
  } finally { globalThis.fetch = real; if (realCaches === undefined) delete globalThis.caches; else globalThis.caches = realCaches; }
});
