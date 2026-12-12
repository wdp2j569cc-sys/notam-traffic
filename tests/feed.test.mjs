// 데이터 피드(feed.js): 받기·검사·오래된 파일 거부·신선도 — 가짜 fetch·메모리 캐시·고정 시계
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const F = createRequire(import.meta.url)('../feed.js');

const T = Date.UTC(2026, 11, 9, 10);
const iso = ms => new Date(ms).toISOString();
const PAGES = { hostname: 'me.github.io', pathname: '/notam-traffic/', search: '' };
const json = d => ({ ok: true, status: 200, json: async () => d });
const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { m, get: k => m.has(k) ? m.get(k) : null, set: (k, v) => m.set(k, v) }; };
const file = (min, extra = {}) => ({ updated: iso(T - min * 60e3), notams: ['x'], ...extra });
const env = (fetch, cache = mem(), more = {}) => ({ fetch, cache, now: () => T, location: PAGES, online: () => true, ...more });

test('주소: GitHub Pages → raw 브랜치, localhost → 같은 폴더, 그 밖 → 없음, ?data= 는 같은 사이트 상대 경로만', () => {
  assert.equal(F.urlFor('notams', PAGES), 'https://raw.githubusercontent.com/me/notam-traffic/notam-data/notams.json');
  assert.equal(F.urlFor('aip', PAGES), 'https://raw.githubusercontent.com/me/notam-traffic/aip-data/aip.json');
  assert.equal(F.urlFor('notams', { hostname: 'localhost', pathname: '/', search: '' }), 'notams.json');
  assert.equal(F.urlFor('notams', { hostname: 'example.com', pathname: '/a/', search: '' }), null);
  const q = s => F.urlFor('notams', { ...PAGES, search: '?data=' + encodeURIComponent(s) });
  assert.equal(q('mc/notams.json'), 'mc/notams.json');
  for (const bad of ['../x.json', '/abs.json', 'https://evil.example/n.json', '//evil.example/n.json']) assert.notEqual(q(bad), bad);
});

test('받기: 정상 → 정규화·캐시 저장·changed, 캐시 깨기 1분 단위', async () => {
  const cache = mem(); let url;
  const s = await F.refresh('notams', env(async u => { url = u; return json(file(5, { failedLocations: ['RKSI'], reused: 3 })); }, cache));
  assert.equal(s.error, null); assert.equal(s.changed, true);
  assert.deepEqual([s.data.failed, s.data.reused, s.data.push], [['RKSI'], 3, null]);
  assert.deepEqual(cache.get('nn_data'), s.data);
  assert.match(url, /notams\.json\?t=\d+$/); assert.equal(+url.split('t=')[1], Math.floor(T / 60e3));
  const again = await F.refresh('notams', env(async () => json(file(5)), cache));
  assert.equal(again.changed, false); assert.equal(again.error, null);
});

test('받기: 더 오래된 파일(CDN 캐시)은 거부하고 저장본 유지 — 앱을 새로 열어도(캐시 기준)', async () => {
  const cache = mem({ nn_data: { ...file(10), notams: ['new'] } });
  const s = await F.refresh('notams', env(async () => json({ ...file(70), notams: ['old'] }), cache));
  assert.equal(s.error, 'older'); assert.deepEqual(s.data.notams, ['new']); assert.deepEqual(cache.get('nn_data').notams, ['new']);
});

test('받기 실패: 오프라인·네트워크·시간초과·404·HTTP·깨진 JSON·빈 목록 → 코드, 저장본은 그대로 돌려줌', async () => {
  const saved = file(30);
  const run = (fetch, more) => F.refresh('notams', env(fetch, mem({ nn_data: saved }), more));
  const cases = [
    [async () => { throw new TypeError('Load failed'); }, 'offline', { online: () => false }],
    [async () => { throw new TypeError('Failed to fetch'); }, 'network'],
    [(u, i) => new Promise((_, rej) => i.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))), 'timeout', { timeoutMs: 20 }],
    [async () => ({ ok: false, status: 404 }), 'http-404'],
    [async () => ({ ok: false, status: 502 }), 'http'],
    [async () => ({ ok: true, status: 200, json: async () => JSON.parse('{x') }), 'bad-file'],
    [async () => json({ updated: iso(T), notams: [] }), 'bad-file'],
    [async () => json({ updated: 'x', notams: ['a'] }), 'bad-file']
  ];
  for (const [f, code, more] of cases) {
    const s = await run(f, more);
    assert.equal(s.error, code); assert.deepEqual(s.data, saved); assert.equal(s.changed, false);
  }
});

test('주소 없음(다른 호스트)은 받지 않고 no-url', async () => {
  let n = 0;
  const s = await F.refresh('notams', env(async () => { n++; return json(file(1)); }, mem(), { location: { hostname: 'example.com', pathname: '/', search: '' } }));
  assert.equal(s.error, 'no-url'); assert.equal(n, 0); assert.equal(s.data, null);
});

test('캐시 저장이 실패해도(저장 공간 부족) 받기는 성공', async () => {
  const cache = { get: () => null, set: () => { throw new Error('QuotaExceededError'); } };
  const s = await F.refresh('notams', env(async () => json(file(1)), cache));
  assert.equal(s.error, null); assert.equal(s.changed, true);
});

test('AIP: generated가 바뀔 때만 교체, 캐시 깨기 5분 단위, 형식 검사', async () => {
  const cache = mem(); let url;
  const a = { generated: iso(T - 864e5), routes: [1], airspaces: [1], effective: '2026-11-26' };
  let s = await F.refresh('aip', env(async u => { url = u; return json(a); }, cache));
  assert.equal(s.changed, true); assert.equal(+url.split('t=')[1], Math.floor(T / 300e3));
  s = await F.refresh('aip', env(async () => json({ ...a }), cache));
  assert.equal(s.changed, false); assert.equal(s.error, null);
  s = await F.refresh('aip', env(async () => json({ ...a, routes: [] }), cache));
  assert.equal(s.error, 'bad-file'); assert.equal(s.data.routes.length, 1);
});

test('신선도: 90분 초과 1, 180분 초과 2, 실패 지점 있으면 2와 가장 오래된 정상 수집, 미래 시각은 0분', () => {
  const lv = min => F.assess('notams', { updated: iso(T - min * 60e3), failed: [] }, T).level;
  assert.deepEqual([lv(10), lv(91), lv(179), lv(181)], [0, 1, 1, 2]);
  const f = F.assess('notams', { updated: iso(T - 60e3), failed: ['RKSI', 'RKSS'], reused: 7,
    locStatus: { RKSI: { lastOk: iso(T - 5 * 3600e3) }, RKSS: { lastOk: iso(T - 2 * 3600e3) } } }, T);
  assert.equal(f.level, 2); assert.equal(f.oldestLastOk, T - 5 * 3600e3); assert.equal(f.reused, 7);
  assert.equal(F.assess('notams', { updated: iso(T + 3600e3), failed: [] }, T).ageMin, 0);
  assert.equal(F.assess('notams', { updated: 'x', failed: [] }, T).level, 2);
});

test('AIP 신선도: 발효일(없으면 생성일)로부터 35일 초과면 stale', () => {
  assert.equal(F.assess('aip', { effective: '2026-11-26', generated: iso(T) }, T).stale, false);
  assert.equal(F.assess('aip', { effective: '2026-10-29', generated: iso(T) }, T).stale, true);
  assert.equal(F.assess('aip', { generated: iso(T - 40 * 864e5) }, T).stale, true);
});

test('형식 검사는 수집 스크립트와 공유 — 빈 목록·시각 이상 거부', () => {
  assert.equal(F.check('notams', { updated: iso(T), notams: ['a'] }).ok, true);
  assert.deepEqual(F.check('notams', { updated: 'x', notams: [] }).problems, ['notams 비었음', 'updated 시각 이상']);
  assert.equal(F.check('aip', { generated: iso(T), routes: [], airspaces: [1] }).ok, false);
});

test('예비 경로: GitHub 실패 때만 중계 서버 사본을 받음 (via), 오프라인이면 시도 안 함, 둘 다 실패면 기본 주소 오류', async () => {
  const B = 'https://relay.example/notams.json', calls = [];
  const backupUrl = k => (k === 'aip' ? 'https://relay.example/aip.json' : B);
  const f = ok => async u => { calls.push(u.split('?')[0]); if (u.startsWith(B)) return ok ? json(file(8)) : { ok: false, status: 503 }; return { ok: false, status: 500 }; };
  let s = await F.refresh('notams', env(f(true), mem(), { backupUrl }));
  assert.deepEqual([s.error, s.via, s.url, s.data.notams], [null, 'backup', B, ['x']]);
  assert.equal(calls.length, 2);
  calls.length = 0;
  s = await F.refresh('notams', env(async u => { calls.push(u); return json(file(3)); }, mem(), { backupUrl }));
  assert.deepEqual([s.via, calls.length], ['primary', 1]);                 // 정상이면 예비 주소를 부르지 않음
  s = await F.refresh('notams', env(f(false), mem(), { backupUrl }));
  assert.deepEqual([s.error, s.via, s.data], ['http', null, null]);
  calls.length = 0;
  s = await F.refresh('notams', env(f(true), mem(), { backupUrl, online: () => false }));
  assert.equal(s.error, 'offline'); assert.ok(!calls.includes(B));
  s = await F.refresh('notams', env(async () => json({ notams: [] }), mem(), { backupUrl: () => null }));
  assert.deepEqual([s.error, s.via], ['bad-file', null]);                  // 예비 주소가 없으면 예전과 같음
});
