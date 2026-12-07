// 실시간 항공기 — 실행: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.NOTAM = require('../notam.js');
globalThis.NEAR = require('../nearby-core.js');
const T = require('../traffic.js');

const ok = d => ({ ok: true, status: 200, json: async () => d });
const ac = (hex, lat, lon, alt, extra = {}) => Object.assign({ hex, flight: 'KAL123 ', r: 'HL7700', t: 'B738', lat, lon, alt_baro: alt, gs: 300, track: 90, baro_rate: 0, squawk: '1234' }, extra);

test('readsb·OpenSky 형식 정리', () => {
  const a = T.normalizeReadsb([ac('ABC', 37, 127, 5000), ac('g', 37, 127, 'ground'), { hex: 'x' }], 's');
  assert.equal(a.length, 2);
  assert.deepEqual([a[0].hex, a[0].flight, a[0].alt, a[1].ground, a[1].alt], ['abc', 'KAL123', 5000, true, 0]);
  const o = T.openSkyStates({ states: [['h1', 'AAR1 ', 'KR', 0, Date.now() / 1000, 127, 37, 1000, false, 100, 45, 5, null, null, '7700']] });
  assert.equal(Math.round(o[0].alt), 3281); assert.equal(Math.round(o[0].gs), 194); assert.equal(o[0].squawk, '7700');
});
test('브라우저 차단 소스는 건너뛰고 다음 소스 사용, 차단 기억', async () => {
  const calls = [];
  const f = async url => { calls.push(url); if (url.includes('adsb.lol')) throw new TypeError('Load failed'); return ok({ ac: [ac('a1', 37, 127, 3000)] }); };
  const blocked = new Set();
  const r = await T.fetchTraffic({ lat: 37, lon: 127, r: 20, fetchImpl: f, blocked });
  assert.equal(r.source, 'airplanes.live'); assert.ok(blocked.has('adsb.lol'));
  calls.length = 0;
  await T.fetchTraffic({ lat: 37, lon: 127, r: 20, fetchImpl: f, blocked });
  assert.ok(!calls[0].includes('api.adsb.lol/v2'));
});
test('중계 서버가 있으면 먼저 사용, 실패하면 공개 소스로', async () => {
  const f = async url => url.startsWith('https://relay.example') ? ok({ aircraft: [{ hex: 'r1', flight: 'X', lat: 37, lon: 127, alt: 2000, ground: false }], source: 'adsb.fi' }) : ok({ ac: [] });
  const r = await T.fetchTraffic({ lat: 37, lon: 127, r: 20, fetchImpl: f, relayUrl: 'https://relay.example/' });
  assert.equal(r.relay, true); assert.equal(r.aircraft[0].alt, 2000);
  const f2 = async url => { if (url.startsWith('https://relay.example')) throw new Error('HTTP 500'); return ok({ ac: [ac('p', 37, 127, 1000)] }); };
  const r2 = await T.fetchTraffic({ lat: 37, lon: 127, r: 20, fetchImpl: f2, relayUrl: 'https://relay.example' });
  assert.equal(r2.relay, false); assert.match(r2.errors[0], /중계 서버/);
});
test('모든 소스 실패 시 오류와 사유 목록', async () => {
  await assert.rejects(T.fetchTraffic({ lat: 37, lon: 127, r: 20, fetchImpl: async () => ({ ok: false, status: 429 }), blocked: new Set() }), e => e.errors.length === T.SOURCES.length);
});
test('근접 판정: 수평 거리·고도 범위·비상 스쿼크', () => {
  const ref = { kind: 'area', pts: [{ lat: 37, lon: 127 }, { lat: 37, lon: 127.2 }, { lat: 37.2, lon: 127.2 }, { lat: 37.2, lon: 127 }], buffer: 5 };
  const list = T.normalizeReadsb([ac('in', 37.1, 127.1, 4000), ac('near', 37.1, 127.28, 4000), ac('high', 37.1, 127.1, 30000), ac('far', 38, 128, 4000), ac('em', 38, 128, 4000, { squawk: '7700' }), ac('gnd', 37.1, 127.1, 'ground')], 's');
  const r = T.assess(list, ref, { alertNm: 5, altLo: 0, altHi: 5000 });
  const by = Object.fromEntries(r.map(a => [a.hex, a]));
  assert.equal(by.in.inside, true); assert.equal(by.in.alert, true);
  assert.equal(by.near.alert, true); assert.ok(by.near.distNm > 3 && by.near.distNm < 5);
  assert.equal(by.high.alert, false); assert.equal(by.far.alert, false); assert.equal(by.gnd.alert, false);
  assert.equal(by.em.emergency, '비상(7700)');
  assert.equal(r[0].alert, true);
});
test('조회 원: 기준 형상 + 여유폭, 최소 10NM', () => {
  const c = T.queryCircle({ kind: 'point', pts: [{ lat: 37, lon: 127 }], buffer: 2 }, 5);
  assert.equal(c.r, 10);
  const c2 = T.queryCircle({ kind: 'route', pts: [{ lat: 36, lon: 127 }, { lat: 37, lon: 127 }], buffer: 10 }, 5);
  assert.ok(c2.r > 44 && c2.r < 46);
});

test('중계 서버가 "없음"·빈 목록을 주면 성공으로 보지 않음', async () => {
  const f = async url => url.startsWith('https://relay.example') ? ok({ aircraft: [], source: '없음', errors: ['a: x'] }) : ok({ ac: [ac('p', 37, 127, 1000)] });
  const r = await T.fetchTraffic({ lat: 37, lon: 127, r: 20, fetchImpl: f, relayUrl: 'https://relay.example' });
  assert.equal(r.relay, false); assert.match(r.errors[0], /모든 소스 실패/);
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
    assert.equal((await call('/traffic?lat=36.5&lon=127.2&r=25')).status, 502);
    assert.equal((await call('/traffic?lat=36.5&lon=127.2&r=25', 'https://evil.example')).status, 403);
    assert.equal((await call('/traffic?lat=999&lon=127.2')).status, 400);
    assert.equal((await call('/', null)).status, 200);
    assert.equal((await call('/traffic?lat=1&lon=1', ORIGIN, 'OPTIONS')).status, 204);
  } finally { globalThis.fetch = real; }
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
