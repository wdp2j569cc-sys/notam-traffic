// 신뢰성 검토(2차)에서 나온 시나리오 — 실행: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
const require = createRequire(import.meta.url);
const N = require('../notam.js'); globalThis.NOTAM = N;
const C = require('../nearby-core.js');
const F = await import('../scripts/fetch-notams.mjs');
const P = await import('../scripts/notify.mjs');

const mkRaw = (id, loc, extra = '', q = '3634N12731E005') => `${id} NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/${q}\nA) ${loc} B) 2611010000 C) 2712312359\nE) TEST ${extra}`;
const json = d => ({ ok: true, status: 200, headers: new Map(), json: async () => d });

// ───────── 수집(C1, I2) ─────────
const LOCS = ['RKRR', ...'ABCDEFGHI'.split('').map(c => 'RKA' + c)];
const cookieOk = url => url.includes('nsapp.html') ? { ok: true, headers: { getSetCookie: () => [] } } : null;

test('빈 응답: 직전 5건 이상이던 위치가 0건이면 실패로 처리', async () => {
  const fetchImpl = async (url) => cookieOk(url) || (url.includes('dins') ? { ok: false, status: 500, headers: new Map(), text: async () => '' } : json({ notamList: [], totalNotamCount: 0 }));
  const prevCounts = new Map([['RKRR', 40]]);
  const r = await F.fetchAll(LOCS, fetchImpl, () => {}, prevCounts);
  assert.deepEqual(r.failed, ['RKRR']);
});
test('totalNotamCount 없이도 끝 페이지까지 받음', async () => {
  const fetchImpl = async (url, o) => {
    const c = cookieOk(url); if (c) return c;
    const off = +new URLSearchParams(o.body).get('offset');
    return json({ notamList: Array.from({ length: off === 0 ? 30 : 5 }, (_, i) => ({ icaoMessage: mkRaw(`A${off + i}/26`, 'RKRR') })) });
  };
  const r = await F.fetchAll(LOCS, fetchImpl, () => {});
  assert.equal(r.notams.length, 35); assert.deepEqual(r.failed, []);
});
test('total보다 적게 받고 끝나면 불완전 → 재시도 후 실패', async () => {
  const fetchImpl = async (url, o) => cookieOk(url) || (url.includes('dins') ? { ok: false, status: 500, headers: new Map(), text: async () => '' }
    : json({ notamList: +new URLSearchParams(o.body).get('offset') === 0 ? [{ icaoMessage: mkRaw('A1/26', 'RKRR') }] : [], totalNotamCount: 50 }));
  const r = await F.fetchAll(LOCS, fetchImpl, () => {});
  assert.deepEqual(r.failed, LOCS);
});
test('DINS가 일부 위치만 돌려주면 빠진 위치는 실패', async () => {
  const fetchImpl = async (url) => cookieOk(url) || (url.includes('dinsQueryWeb')
    ? { ok: true, status: 200, headers: new Map(), text: async () => `<pre>${mkRaw('X1/26', 'RKAA')}</pre>` }
    : { ok: false, status: 403, headers: new Map(), text: async () => '' });
  const r = await F.fetchAll(LOCS, fetchImpl, () => {}, new Map([['RKRR', 30], ['RKAA', 1]]));
  assert.deepEqual(r.failed, ['RKRR']);
});
test('회차 시간 초과 시 남은 묶음은 실패로 넘김', async () => {
  const fetchImpl = async (url) => cookieOk(url) || json({ notamList: [], totalNotamCount: 0 });
  const r = await F.fetchAll([...LOCS, 'RKSI'], fetchImpl, () => {}, null, -1);
  assert.equal(r.failed.length, 11);
});
test('A) PART 표기는 위치에서 제외', () => {
  assert.deepEqual(F.locationsOf('A1/26 NOTAMN\nA) RKSW PART 1 OF 2 B) 1'), ['RKSW']);
  assert.deepEqual(N.parseNotam('A1/26 NOTAMN\nQ) RKRR/QMRLC/IV/NBO/A/000/999/3714N12701E005\nA) RKSW PART 1 OF 2\nB) 2611010000 C) 2612312359\nE) X').locations, ['RKSW']);
});

// ───────── 판정(C2 등) ─────────
const corridor = N.parseNotam(`D3623/26 NOTAMN\nQ) RKRR/QWMLW/IV/BO/W/000/999/3300N12500E150\nA) RKRR B) 2611010000 C) 2712312359\nE) MULTIPLE U.S. MIL ACT AS FLW: 5NM EITHER SIDE OF CENTER LINE 314314N1253948E-324700N1243300E-335000N1241000E-353200N1241000E`);
test('3점 이상 회랑: 선 + 반폭으로 판정', () => {
  assert.equal(corridor.geoms[0].kind, 'line');
  assert.equal(corridor.geoms[0].halfWidthNm, 5);
  const [a, b] = corridor.geoms[0].pts, mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const k = Math.cos(mid[0] * Math.PI / 180), dx = (b[1] - a[1]) * k, dy = b[0] - a[0], L = Math.hypot(dx, dy);
  const at = o => C.relation(corridor, { kind: 'point', pts: [{ lat: mid[0] + dx / L * o / 60, lon: mid[1] - dy / L * o / 60 / k }], buffer: 0 }).distNm;
  assert.equal(at(4), 0);
  assert.ok(Math.abs(at(7) - 2) < 0.1);
});
test('호(ARC) 경계 다각형은 Q원과 비교해 누락 없음', () => {
  const n = N.parseNotam('E4739/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/050/3601N12810E003\nA) RKRR B) 2611010000 C) 2712312359\nE) AREA : A SEMICIRCLE, 360118N1281017E - A CLOCKWISE 3NM RADIUS ARC CENTERED ON 360018N1281017E - 355918N1281017E - TO BEGINNING');
  assert.ok(n.geoms[0].arc);
  assert.equal(C.relation(n, { kind: 'point', pts: [{ lat: 36.005, lon: 128.205 }], buffer: 0 }).distNm, 0);
});
test('여러 중심의 RADIUS: 원을 모두 만듦', () => {
  const n = N.parseNotam('A9/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/050/3601N12810E010\nA) RKRR B) 2611010000 C) 2712312359\nE) RADIUS 2NM CENTERED ON 360000N1280000E AND 361000N1281000E');
  assert.equal(n.geoms.filter(g => g.kind === 'circle').length, 2);
});
test('D항목 2359는 자정까지 (다음 날 0000과 틈 없음)', () => {
  const n = N.parseNotam('A2/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) 2611010000 C) 2612312359\nD) DAILY 2200-2359\nE) X');
  const iv = C.activeIntervals(n, Date.UTC(2026, 10, 20, 23, 59, 30), Date.UTC(2026, 10, 21, 0, 1));
  assert.ok(iv.length && iv[0][1] >= Date.UTC(2026, 10, 21));
});
test('NOTAMR/C는 같은 번호라도 위치가 다르면 숨기지 않음', () => {
  const list = [
    N.parseNotam('M0300/26 NOTAMN\nQ) RKRR/QMRLC/IV/NBO/A/000/999/3714N12701E005\nA) RKSW B) 2611010000 C) 2712312359\nE) RWY CLSD'),
    N.parseNotam('M0300/26 NOTAMN\nQ) RKRR/QMRLC/IV/NBO/A/000/999/3705N12702E005\nA) RKSO B) 2611010000 C) 2712312359\nE) TWY CLSD'),
    N.parseNotam('M0301/26 NOTAMC M0300/26\nQ) RKRR/QMRXX/IV/NBO/A/000/999/3714N12701E005\nA) RKSW B) 2611020000\nE) CNL')
  ];
  const r = C.evaluate(list, { ref: { kind: 'point', pts: [{ lat: 37.1, lon: 127.02 }], buffer: 50 }, from: Date.UTC(2026, 10, 25), to: Date.UTC(2026, 10, 26), altLo: -Infinity, altHi: Infinity, terrainFt: 0 });
  assert.deepEqual(r.map(x => x.n.locations[0]), ['RKSO']);
});

// ───────── 알림(I3) ─────────
const target = { sub: { endpoint: 'https://x/1' }, refs: [{ kind: 'point', pts: [{ lat: 36.57, lon: 127.52 }], name: 'S', buffer: 10 }] };
const list = raws => raws.map(r => N.parseNotam(r));
test('알림: 수집 실패 위치의 새 NOTAM은 보류했다가 복구 후 보냄', () => {
  const cur = list([mkRaw('A0001/26', 'RKRR'), mkRaw('M0002/26', 'RKSO')]);
  const handled = new Set(['A0001/26|RKRR']);
  const p1 = P.planTarget(target, cur, handled, Date.now(), new Set(['RKSO']));
  assert.equal(p1.msg, null); assert.equal(p1.deferred, 1);
  const p2 = P.planTarget(target, cur, handled, Date.now(), new Set());
  assert.ok(p2.msg); assert.deepEqual(p2.hitKeys, ['M0002/26|RKSO']);
});
test('알림: 7일 뒤 시작은 보류, 7일 안으로 들어오면 보냄', () => {
  const far = `A3/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) 2612200000 C) 2612312359\nE) X`;
  const cur = list([far]);
  assert.equal(P.planTarget(target, cur, new Set(), Date.UTC(2026, 10, 28)).deferred, 1);
  assert.ok(P.planTarget(target, cur, new Set(), Date.UTC(2026, 11, 15)).msg);
});
test('알림: B)는 가깝지만 D) 시간표상 첫 활동이 7일 뒤면 처리하지 않고 기다렸다가 보냄', () => {
  const sch = `A4/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) 2612080000 C) 2701312359\nD) DEC 20 0000-0900, JAN 10 0000-0900\nE) X`;
  const cur = list([sch]);
  const p1 = P.planTarget(target, cur, new Set(), Date.UTC(2026, 11, 7));
  assert.equal(p1.msg, null); assert.ok(!p1.handleKeys.includes(C.keyOf(cur[0])));
  const p2 = P.planTarget(target, cur, new Set(p1.handleKeys), Date.UTC(2026, 11, 15));
  assert.ok(p2.msg);
});
test('수집: 건수 급감으로 보류된 위치도 같은 결과가 두 번 오면 받아들임 (계속 실패에 갇히지 않음)', () => {
  const locs = ['RKSO'];
  const old = Array.from({ length: 24 }, (_, i) => mkRaw(`M${1000 + i}/26`, 'RKSO'));
  let prev = F.assemble({ notams: old, failed: [], suspect: [], errors: [], sources: new Set(['x']) }, null, locs, '2026-12-07T00:00:00Z');
  const now10 = old.slice(0, 10);
  // 1회차: 24 → 10 은 의심 → 직전 것 유지
  let sus = F.suspiciousLocations(locs, now10, F.prevCountsOf(prev));
  assert.deepEqual(sus, ['RKSO']);
  prev = F.assemble({ notams: now10, failed: sus, suspect: sus, errors: [], sources: new Set(['x']) }, prev, locs, '2026-12-07T01:00:00Z');
  assert.equal(prev.count, 24); assert.equal(prev.locStatus.RKSO.got, 10);
  // 2회차: 또 10 → 진짜 변화로 받아들임
  sus = F.suspiciousLocations(locs, now10, F.prevCountsOf(prev));
  assert.deepEqual(sus, []);
  prev = F.assemble({ notams: now10, failed: sus, suspect: sus, errors: [], sources: new Set(['x']) }, prev, locs, '2026-12-07T02:00:00Z');
  assert.equal(prev.count, 10); assert.deepEqual(prev.failedLocations, []);
});
test('파싱: 반경 표현 "1NM RAD OF", "RADIUS: 60M", "RADIUS: 180FT/55M"', () => {
  assert.equal(N.extractRadiusNm('DRONE 1NM RAD OF 364251.5N 1273104.5E'), 1);
  assert.ok(Math.abs(N.extractRadiusNm('RADIUS: 60M') - 0.0324) < 0.001);
  assert.ok(Math.abs(N.extractRadiusNm('RADIUS: 180FT/55M') - 0.0297) < 0.001);
  assert.equal(N.extractRadiusNm('RADAR UNSERVICEABLE 5NM'), null);
});
test('알림: 구독 식별자는 주소 해시 16자리', () => {
  assert.match(P.targetId(target), /^[0-9a-f]{16}$/);
});

// ───────── eAIP 검사(I1) ─────────
test('eAIP: 필수 장이 빠지면 해석 실패(기존 데이터 유지)', () => {
  const dir = mkdtempSync(tmpdir() + '/aip-');
  writeFileSync(dir + '/KR-ENR-3.1.html', '<table></table>');
  let code = 0;
  try { execFileSync('node', [new URL('../scripts/parse-aip.mjs', import.meta.url).pathname, dir, dir + '/out.json', 'X'], { stdio: 'pipe' }); }
  catch (e) { code = e.status; }
  assert.equal(code, 1);
});

// ───────── 항로 상세(ENR 3.1/3.3) ─────────
test('항로 구간: 고도·MEA·방향별 순항고도·측방한계·비고 해석', async () => {
  const A = await import('../scripts/parse-aip.mjs');
  const ul = (u, l) => `<div class="UpperAndLower"><table><tbody><tr><td class="Upper"><span>${u}</span></td></tr><tr><td class="Lower"><span>${l}</span></td></tr></tbody></table></div>`;
  const conv = `<table class="ENR-table"><tfoot><tr><td><span class="Remark-title">Point/Segment Remarks:</span><p>(1) AAA - BBB</p><p>Daegu ACC</p><p>FREQ : 128.70 MHz</p></td></tr></tfoot><tbody>
    <tr class="Table-row-type-1"><td colspan="2"><p class="Route-designator line ">G597</p></td><td colspan="9">Route availability: </td></tr>
    <tr class="Table-row-type-2 "><td>▲</td><td>AAA</td><td colspan="3">371000N 1240000E</td><td colspan="5"> </td><td> </td></tr>
    <tr class="Table-row-type-3 "><td colspan="2"> </td><td>${ul('096°', '276°')}</td><td><span>19.9</span></td><td><span/></td><td>${ul('UNL', 'FL 150')}</td><td><p>1 500 ft AMSL</p></td><td><span>10</span></td><td><span></span></td><td><span>Even</span></td><td><p>(1)</p></td></tr>
    <tr class="Table-row-type-2 "><td>∆</td><td>BBB</td><td colspan="3">371048N 1242453E</td><td colspan="5"> </td><td> </td></tr>
    <tr class="Table-row-type-3 AmdtDeleted"><td colspan="2"> </td><td>${ul('1°', '2°')}</td><td><span>9</span></td><td></td><td>${ul('UNL', 'FL 100')}</td><td><p>1 ft AMSL</p></td><td>10</td><td>Odd</td><td>Even</td><td>(1)</td></tr>
    </tbody></table>`;
  const [r] = A.parseRoutes(conv, 'conv');
  const s = r.segs[0];
  assert.equal(r.id, 'G597');
  assert.deepEqual([s.track, s.trackRev, s.dist, s.upper, s.lower, s.mea, s.lateral, s.flFwd, s.flRev, s.remark], ['096°', '276°', 19.9, 'UNL', 'FL 150', '1 500 ft AMSL', '10', null, 'Even', '1']);
  assert.equal(s.lowerFt, 15000); assert.equal(s.meaFt, 1500);
  assert.deepEqual(r.remarks['1'], ['AAA - BBB', 'Daegu ACC', 'FREQ : 128.70 MHz']);
  assert.equal(r.points[0].type, 'compulsory');
});

test('알림 기록(notified.json) 암호화: 왕복·평문 호환·다른 키 거부', () => {
  const st = { v: 1, targets: { abc: { keys: ['A1234/26|RKSI'] } } };
  const sealed = P.sealState(st, 'secret-1');
  assert.ok(!sealed.includes('RKSI'));
  assert.deepEqual(P.openState(sealed, 'secret-1'), st);
  assert.deepEqual(P.openState(JSON.stringify(st), 'whatever'), st);
  assert.throws(() => P.openState(sealed, 'secret-2'));
});
