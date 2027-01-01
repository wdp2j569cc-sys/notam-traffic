// Worker 보관(매시 30분): GitHub 수집본 → KV 최신본·압축 기록본, 예비 경로(/notams.json)·기록 조회 — 가짜 fetch·메모리 KV
import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';

const W = await import('../worker/traffic-worker.js');
const ORIGIN = 'https://wdp2j569cc-sys.github.io';
function kv() {
  const m = new Map(), puts = [];
  return { m, puts,
    async get(k, type) { const e = m.get(k); if (!e) return null; return type === 'arrayBuffer' ? e.v : typeof e.v === 'string' ? e.v : new TextDecoder().decode(e.v); },
    async put(k, v, o = {}) { puts.push({ k, o }); m.set(k, { v, metadata: o.metadata }); },
    async list({ prefix }) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name, metadata: m.get(name).metadata })), list_complete: true }; } };
}
const notams = (updated, n = 3) => JSON.stringify({ updated, source: 'T', locations: ['RKSI'], failedLocations: [], notams: Array.from({ length: n }, (_, i) => 'A' + i) });
const aip = generated => JSON.stringify({ package: '2026-12-10', generated, routes: [{ id: 'G1' }], airspaces: [{ id: 'R1' }] });
// files: { notams, aip, notamsGz?, aipGz? } — .gz 주소는 *Gz 가 없으면 404
const src = (files, seen = []) => async u => { seen.push(String(u)); const k = (/aip-data/.test(u) ? 'aip' : 'notams') + (/\.gz$/.test(u) ? 'Gz' : ''); const f = files[k] ?? (k.endsWith('Gz') ? 404 : undefined); return f instanceof Error ? Promise.reject(f) : typeof f === 'number' ? new Response('x', { status: f }) : new Response(f); };

test('보관: 처음엔 둘 다 저장(기록본은 gzip, notams 400일), 같은 내용이면 다시 쓰지 않음, 바뀐 것만 저장', async () => {
  const env = { NOTAM_KV: kv() };
  let r = await W.archiveData(env, src({ notams: notams('2026-12-12T02:05:31.123Z'), aip: aip('2026-12-09T18:30:00Z') }));
  assert.equal(r.notams.stamp, '2026-12-12T02:05:31Z'); assert.equal(r.notams.count, 3); assert.equal(r.aip.package, '2026-12-10');
  const hist = env.NOTAM_KV.m.get('notams:hist:2026-12-12T02:05:31Z');
  assert.equal(JSON.parse(gunzipSync(Buffer.from(hist.v)).toString()).notams.length, 3);
  assert.equal(env.NOTAM_KV.puts.find(p => p.k.startsWith('notams:hist:')).o.expirationTtl, 400 * 86400);
  assert.equal(env.NOTAM_KV.puts.find(p => p.k.startsWith('aip:hist:')).o.expirationTtl, undefined);
  const n0 = env.NOTAM_KV.puts.length;
  r = await W.archiveData(env, src({ notams: notams('2026-12-12T02:05:31.123Z'), aip: aip('2026-12-09T18:30:00Z') }));
  assert.equal(env.NOTAM_KV.puts.length, n0 + 1);                       // 상태(archive:last)만 씀
  r = await W.archiveData(env, src({ notams: notams('2026-12-12T03:05:00Z', 5), aip: aip('2026-12-09T18:30:00Z') }));
  assert.deepEqual(env.NOTAM_KV.puts.slice(n0 + 1).map(p => p.k), ['notams:hist:2026-12-12T03:05:00Z', 'notams:latest', 'archive:last']);
});

test('보관: 형식 검사(feed.js) 실패·HTTP 오류는 저장하지 않고 이전 보관본 유지, 오류를 상태에 기록', async () => {
  const env = { NOTAM_KV: kv() };
  await W.archiveData(env, src({ notams: notams('2026-12-12T02:00:00Z'), aip: aip('2026-12-09T18:30:00Z') }));
  const r = await W.archiveData(env, src({ notams: JSON.stringify({ updated: '2026-12-12T03:00:00Z', notams: [] }), aip: 503 }));
  assert.match(r.notams.error, /형식 검사 실패/); assert.equal(r.notams.stamp, '2026-12-12T02:00:00Z');
  assert.match(r.aip.error, /HTTP 503/);
  assert.equal(JSON.parse(await env.NOTAM_KV.get('notams:latest')).updated, '2026-12-12T02:00:00Z');
  assert.equal((await W.archiveData({}, src({}))).error, 'KV(NOTAM_KV) 연결 없음');
});

test('예약 실행: 30분 Cron은 보관만 하고 GitHub 수집 요청은 안 함, 정각 Cron은 수집 요청', async () => {
  const env = { NOTAM_KV: kv(), GH_TOKEN: 't' }, seen = [], real = globalThis.fetch;
  globalThis.fetch = async (u, i) => { seen.push(String(u)); return /api\.github\.com/.test(u) ? new Response(null, { status: 204 }) : /aip-data/.test(u) ? new Response(aip('2026-12-09T18:30:00Z')) : new Response(notams('2026-12-12T02:00:00Z')); };
  try {
    await W.default.scheduled({ cron: W.ARCHIVE_CRON }, env, {});
    assert.ok(seen.every(u => /raw\.githubusercontent\.com/.test(u)) && seen.length >= 2);
    seen.length = 0;
    await W.default.scheduled({ cron: '0 * * * *' }, env, {});
    assert.deepEqual(seen.map(u => /dispatches$/.test(u)), [true]);
  } finally { globalThis.fetch = real; }
});

test('예비 경로·기록 조회: /notams.json 최신본(CORS), /archive 목록·한 시각, 다른 사이트는 거부', async () => {
  const env = { NOTAM_KV: kv() };
  await W.archiveData(env, src({ notams: notams('2026-12-12T02:00:00Z'), aip: aip('2026-12-09T18:30:00Z') }));
  await W.archiveData(env, src({ notams: notams('2026-12-12T03:00:00Z', 4), aip: aip('2026-12-09T18:30:00Z') }));
  const get = (p, origin = ORIGIN) => W.default.fetch(new Request('https://relay.test' + p, { headers: origin ? { Origin: origin } : {} }), env, {});
  let r = await get('/notams.json');
  assert.equal(r.status, 200); assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal((await r.json()).notams.length, 4);
  assert.equal((await (await get('/aip.json')).json()).package, '2026-12-10');
  r = await get('/archive?kind=notams&date=2026-12-12');
  const list = await r.json();
  assert.deepEqual(list.items.map(x => [x.at, x.count]), [['2026-12-12T02:00:00Z', 3], ['2026-12-12T03:00:00Z', 4]]);
  r = await get('/archive/notams/2026-12-12T02:00:00Z');
  assert.equal((await r.json()).notams.length, 3);
  assert.equal((await get('/archive/notams/2026-12-12T09:00:00Z')).status, 404);
  assert.equal((await get('/archive?kind=x')).status, 400);
  assert.equal((await get('/notams.json', 'https://evil.example')).status, 403);
  assert.equal((await W.default.fetch(new Request('https://relay.test/notams.json'), {}, {})).status, 503);
  const st = await (await get('/status')).json();
  assert.equal(st.archive.notams.stamp, '2026-12-12T03:00:00Z');
});

test('보관 CPU 줄이기: GitHub가 올린 .gz 를 그대로 기록본으로, 맞지 않는 .gz 는 버리고 Worker가 압축', async () => {
  const env = { NOTAM_KV: kv() };
  const n1 = notams('2026-12-12T02:00:00Z'), a1 = aip('2026-12-09T18:30:00Z');
  const ghGz = gzipSync(n1, { level: 9 });
  let r = await W.archiveData(env, src({ notams: n1, aip: a1, notamsGz: ghGz }));
  assert.equal(r.notams.gzBy, 'github'); assert.equal(r.aip.gzBy, 'worker');        // aip.json.gz 없음(404) → 직접 압축
  assert.deepEqual(Buffer.from(env.NOTAM_KV.m.get('notams:hist:2026-12-12T02:00:00Z').v), ghGz);
  // 다른 파일의 .gz(길이 다름)·gzip 아닌 내용은 쓰지 않음
  const n2 = notams('2026-12-12T03:00:00Z', 6);
  r = await W.archiveData(env, src({ notams: n2, aip: a1, notamsGz: gzipSync(n1) }));
  assert.equal(r.notams.gzBy, 'worker');
  assert.equal(JSON.parse(gunzipSync(Buffer.from(env.NOTAM_KV.m.get('notams:hist:2026-12-12T03:00:00Z').v)).toString()).notams.length, 6);
  // 길이는 같지만 내용이 다른 .gz (GitHub 캐시에 남은 이전 판) → CRC 가 달라 버림
  const n2b = notams('2026-12-12T03:30:00Z', 6), n2old = notams('2026-12-12T03:00:00Z', 6);
  assert.equal(n2b.length, n2old.length);
  r = await W.archiveData(env, src({ notams: n2b, aip: a1, notamsGz: gzipSync(n2old) }));
  assert.equal(r.notams.gzBy, 'worker');
  assert.equal(JSON.parse(gunzipSync(Buffer.from(env.NOTAM_KV.m.get('notams:hist:2026-12-12T03:30:00Z').v)).toString()).updated, '2026-12-12T03:30:00Z');
  const n3 = notams('2026-12-12T04:00:00Z', 2);
  r = await W.archiveData(env, src({ notams: n3, aip: a1, notamsGz: n3 }));
  assert.equal(r.notams.gzBy, 'worker');
});

test('보관 CPU 줄이기: 머리에 건수가 있고 GitHub .gz 가 CRC까지 맞으면 전체 해석 없이 받은 그대로 저장', async () => {
  const env = { NOTAM_KV: kv() };
  const big = (updated, n, failed = []) => JSON.stringify({ updated, source: 'T', count: n, locations: ['RKSI', 'RKSO'], failedLocations: failed, reused: 0, locStatus: { RKSI: { lastOk: updated, count: n } }, errors: [], notams: Array.from({ length: n }, (_, i) => 'A' + i + ' NOTAMN '.repeat(20)) });
  const a1 = aip('2026-12-09T18:30:00Z');
  const n1 = big('2026-12-12T02:00:00Z', 50, ['RKSO']);
  const realParse = JSON.parse; let bigParses = 0;
  JSON.parse = function (t, ...r) { if (typeof t === 'string' && t.length > 2000) bigParses++; return realParse.call(this, t, ...r); };
  let r;
  try { r = await W.archiveData(env, src({ notams: n1, aip: a1, notamsGz: gzipSync(n1) })); }
  finally { JSON.parse = realParse; }
  assert.equal(bigParses, 0);
  assert.equal(r.notams.gzBy, 'github'); assert.equal(r.notams.fast, true);
  assert.equal(r.notams.count, 50); assert.equal(r.notams.failed, 1); assert.equal(r.notams.stamp, '2026-12-12T02:00:00Z');
  assert.equal(await env.NOTAM_KV.get('notams:latest'), n1);
  assert.equal(env.NOTAM_KV.m.get('notams:latest').metadata.count, 50);
  // 예전 형식(전체 건수가 위치별 상태 뒤): 위치별 count 를 전체 건수로 잘못 읽지 않음 → 전체 검사로 정확히
  const old = JSON.stringify({ updated: '2026-12-12T02:30:00Z', source: 'T', locations: ['RKSI'], failedLocations: [], reused: 0, locStatus: { RKSI: { lastOk: 'x', count: 7 } }, count: 9, errors: [], notams: Array.from({ length: 9 }, (_, i) => 'B' + i) });
  r = await W.archiveData(env, src({ notams: old, aip: a1, notamsGz: gzipSync(old) }));
  assert.equal(r.notams.count, 9); assert.ok(!r.notams.fast);
  // .gz 가 없으면 예전처럼 전체 검사·Worker 압축
  const n2 = big('2026-12-12T03:00:00Z', 40);
  r = await W.archiveData(env, src({ notams: n2, aip: a1 }));
  assert.equal(r.notams.gzBy, 'worker'); assert.ok(!r.notams.fast); assert.equal(r.notams.count, 40);
  // 끝이 잘린 파일은 .gz 가 그 잘린 내용과 맞아도 빠른 길로 받지 않음 → 전체 검사에서 걸림
  const cut = big('2026-12-12T04:00:00Z', 40).slice(0, -30);
  r = await W.archiveData(env, src({ notams: cut, aip: a1, notamsGz: gzipSync(cut) }));
  assert.ok(r.notams.error); assert.equal(r.notams.stamp, '2026-12-12T03:00:00Z');
});
test('보관 CPU 줄이기: 갱신 시각이 그대로면 앞부분만 보고 끝(뒷부분은 읽지도 검사하지도 않음, .gz 도 안 받음)', async () => {
  const env = { NOTAM_KV: kv() };
  await W.archiveData(env, src({ notams: notams('2026-12-12T02:00:00.5Z'), aip: aip('2026-12-09T18:30:00Z') }));
  const seen = [], n0 = env.NOTAM_KV.puts.length;
  const r = await W.archiveData(env, src({ notams: notams('2026-12-12T02:00:00.5Z').slice(0, 80) + '<<깨진 뒷부분', aip: aip('2026-12-09T18:30:00Z').slice(0, 70) }, seen));
  assert.equal(r.notams.error, null); assert.equal(r.aip.error, null);
  assert.equal(r.notams.stamp, '2026-12-12T02:00:00Z');
  assert.equal(env.NOTAM_KV.puts.length, n0 + 1);                                  // 상태만
  assert.ok(!seen.some(u => /\.gz$/.test(u)));
  // 시각이 바뀌었는데 뒷부분이 깨졌으면 전체 검사에서 걸림
  const bad = await W.archiveData(env, src({ notams: notams('2026-12-12T05:00:00Z').slice(0, 80), aip: aip('2026-12-09T18:30:00Z') }));
  assert.ok(bad.notams.error); assert.equal(bad.notams.stamp, '2026-12-12T02:00:00Z');
});

test('보관 조회 보호: 범위 밖 날짜는 KV 목록 조회 없이 400, KV 오류는 CORS 붙은 503, 잘린 목록 표시', async () => {
  const env = { NOTAM_KV: kv() };
  let lists = 0; const realList = env.NOTAM_KV.list.bind(env.NOTAM_KV);
  env.NOTAM_KV.list = async o => { lists++; return realList(o); };
  const get = p => W.default.fetch(new Request('https://relay.test' + p, { headers: { Origin: ORIGIN } }), env, {});
  for (const d of ['1999', '2025-12-31', '9999', '2026-13', '2026-12-32', '2026-00-10']) assert.equal((await get('/archive?kind=notams&date=' + d)).status, 400, d);
  assert.equal(lists, 0);
  assert.equal((await get('/archive?kind=notams&date=2026-12')).status, 200);
  env.NOTAM_KV.list = async () => { throw new Error('KV list limit exceeded'); };
  const r = await get('/archive?kind=aip&date=2026-11');
  assert.equal(r.status, 503); assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN); assert.match((await r.json()).error, /잠시 뒤/);
  let page = 0;
  env.NOTAM_KV.list = async () => ({ keys: Array.from({ length: 1000 }, (_, i) => ({ name: `notams:hist:2026-10-01T00:${page}:${i}Z` })), list_complete: false, cursor: 'c' + ++page });
  const big = await (await get('/archive?kind=notams&date=2026-10')).json();
  assert.equal(big.count, 5000); assert.equal(big.truncated, true);
});

test('보관 빠른 길: 갱신 시각이 그대로면(앞 512바이트 밖에 있어도) 다시 쓰지 않음', async () => {
  const env = { NOTAM_KV: kv() };
  const pad = JSON.stringify({ source: 'T'.repeat(600), updated: '2026-12-12T02:00:00Z', count: 3, failedLocations: [], locStatus: {}, notams: ['A0', 'A1', 'A2'] });
  const files = { notams: pad, notamsGz: gzipSync(pad), aip: aip('2026-12-09T18:30:00Z') };
  await W.archiveData(env, src(files));
  const n0 = env.NOTAM_KV.puts.length;
  await W.archiveData(env, src(files));
  assert.deepEqual(env.NOTAM_KV.puts.slice(n0).map(p => p.k), ['archive:last']);
});
