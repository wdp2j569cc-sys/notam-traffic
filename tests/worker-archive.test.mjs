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
