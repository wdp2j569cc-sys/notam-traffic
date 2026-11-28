// Cloudflare 중계 서버(빌드 결과) — 실행: node scripts/build-cloudflare.mjs && node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
const built = new URL('../cloudflare/out/relay-worker.js', import.meta.url).pathname;
const skip = !existsSync(built);
let W;
if (!skip) { const p = mkdtempSync(tmpdir() + '/w-') + '/w.mjs'; writeFileSync(p, readFileSync(built)); W = (await import(p)).default; }

const kv = () => { const m = new Map(); return { m, async get(k, t) { const v = m.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, async put(k, v) { m.set(k, v); } }; };
const mk = (id, loc) => `${id} NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) ${loc} B) 2611010000 C) 2712312359\nE) T`;
const ORIGIN = 'https://notam-app.pages.dev';
const req = (path, origin = ORIGIN) => new Request('https://relay.test' + path, { headers: origin ? { Origin: origin } : {} });
function faaMock(perLoc = 3) {
  let calls = 0;
  const f = async (url, o = {}) => {
    calls++;
    if (String(url).includes('nsapp.html')) return { ok: true, headers: { getSetCookie: () => ['JSESSIONID=x; Path=/'] } };
    const p = new URLSearchParams(o.body), g = (p.get('designatorsForLocation') || '').split(','), off = +p.get('offset');
    const all = g.flatMap(l => Array.from({ length: perLoc }, (_, i) => ({ icaoMessage: mk(`A${String(1000 + i).padStart(4, '0')}/26`, l) })));
    const page = all.slice(off, off + 30);
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ notamList: page, totalNotamCount: all.length }) };
  };
  return { f, count: () => calls };
}

test('중계 서버: 처음 /collect → 수집·저장, /notams.json 제공, 다시 /collect는 거부', { skip }, async () => {
  const env = { NOTAM_KV: kv() }, m = faaMock(), real = globalThis.fetch; globalThis.fetch = m.f;
  try {
    assert.equal((await W.fetch(req('/notams.json'), env, {})).status, 503);
    const c = await (await W.fetch(req('/collect', null), env, {})).json();
    assert.equal(c.ok, true); assert.equal(c.count, 29 * 3);
    const r = await W.fetch(req('/notams.json'), env, {});
    assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
    const d = await r.json(); assert.equal(d.notams.length, 87); assert.ok(d.locStatus.RKRR.lastOk);
    assert.equal((await W.fetch(req('/collect', null), env, {})).status, 403);
    const st = await (await W.fetch(req('/status', null), env, {})).json(); assert.equal(st.lastCollect.ok, true);
  } finally { globalThis.fetch = real; }
});
test('중계 서버: 예약 실행(Cron), 외부 요청 수가 무료 한도(50) 안', { skip }, async () => {
  const env = { NOTAM_KV: kv() }, m = faaMock(20), real = globalThis.fetch; globalThis.fetch = m.f;   // 위치당 20건 → 실제(약 580건)와 비슷한 규모
  try {
    let p; await W.scheduled({}, env, { waitUntil: x => { p = x; } }); await p;
    const d = JSON.parse(env.NOTAM_KV.m.get('notams'));
    assert.equal(d.count, 29 * 20);
    assert.ok(m.count() <= 50, '외부 요청 ' + m.count());
  } finally { globalThis.fetch = real; }
});
test('중계 서버: 직전 대비 급감 위치는 직전 데이터 유지', { skip }, async () => {
  const env = { NOTAM_KV: kv() }, real = globalThis.fetch;
  globalThis.fetch = faaMock(10).f; await W.fetch(req('/collect', null), env, {});
  globalThis.fetch = async (url, o = {}) => {
    if (String(url).includes('nsapp.html')) return { ok: true, headers: { getSetCookie: () => [] } };
    if (String(url).includes('dins')) return { ok: false, status: 500, text: async () => '', headers: new Map() };
    const g = new URLSearchParams(o.body).get('designatorsForLocation').split(',');
    const list = g.filter(l => l !== 'RKRR').flatMap(l => Array.from({ length: 10 }, (_, i) => ({ icaoMessage: mk(`B${String(2000 + i).padStart(4, '0')}/26`, l) })));
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ notamList: list.slice(+new URLSearchParams(o.body).get('offset'), +new URLSearchParams(o.body).get('offset') + 30), totalNotamCount: list.length }) };
  };
  try {
    let p; await W.scheduled({}, env, { waitUntil: x => { p = x; } }); await p;
    const d = JSON.parse(env.NOTAM_KV.m.get('notams'));
    assert.deepEqual(d.failedLocations, ['RKRR']); assert.equal(d.reused, 10);
  } finally { globalThis.fetch = real; }
});
test('중계 서버: 허용 출처·미리보기 주소·다른 출처·KV 없음', { skip }, async () => {
  assert.equal((await W.fetch(req('/', 'https://abc123.notam-app.pages.dev'), {}, {})).status, 200);
  assert.equal((await W.fetch(req('/', 'https://wdp2j569cc-sys.github.io'), {}, {})).status, 200);
  assert.equal((await W.fetch(req('/', 'https://evil.pages.dev'), {}, {})).status, 403);
  assert.equal((await W.fetch(req('/', 'https://notam-app-3x9.pages.dev'), {}, {})).status, 200);
  assert.equal((await W.fetch(req('/', 'https://notam-app.pages.dev.evil.com'), {}, {})).status, 403);
  assert.equal((await W.fetch(req('/', 'https://my.custom'), { ALLOWED_ORIGIN: 'https://my.custom' }, {})).status, 200);
  assert.equal((await W.fetch(req('/notams.json'), {}, {})).status, 503);
});
test('중계 서버: /traffic 은 소스 순차 시도, 모두 실패 시 502', { skip }, async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async url => String(url).includes('adsb.lol') ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => ({ ac: [{ hex: 'a', lat: 36.5, lon: 127.2, alt_baro: 3000 }] }) };
  try {
    const j = await (await W.fetch(req('/traffic?lat=36.5&lon=127.2&r=20'), {}, {})).json();
    assert.equal(j.source, 'airplanes.live');
    globalThis.fetch = async () => ({ ok: false, status: 500 });
    assert.equal((await W.fetch(req('/traffic?lat=36.5&lon=127.2&r=20'), {}, {})).status, 502);
    assert.equal((await W.fetch(req('/traffic?lat=99&lon=1'), {}, {})).status, 400);
  } finally { globalThis.fetch = real; }
});
