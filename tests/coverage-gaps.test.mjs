// 검토에서 시험이 없다고 나온 부분: 붙여넣기 분리, 고정 공역·항로 충돌, 알림 설정 읽기, 점·다각형
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const N = require('../notam.js'); globalThis.NOTAM = N;
const C = require('../nearby-core.js');
const { pushConfig } = await import('../scripts/collect.mjs');

const Q = 'Q) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005';
test('붙여넣기 분리: 머리글 있는 형식 — 번호별로 나뉘고 끝 ")" 제거', () => {
  const t = `(A0001/27 NOTAMN\n${Q}\nA) RKRR B) 2701010000 C) 2701310000\nE) ONE)\n(A0002/27 NOTAMR A0001/27\n${Q}\nA) RKRR B) 2701020000 C) 2701310000\nE) TWO)`;
  const p = N.splitNotams(t);
  assert.equal(p.length, 2);
  assert.match(p[0], /^A0001\/27 NOTAMN/); assert.ok(!p[0].endsWith(')'));
  assert.match(p[1], /^A0002\/27 NOTAMR A0001\/27/); assert.doesNotMatch(p[0], /TWO/);
});
test('붙여넣기 분리: 머리글 없이 Q) 만 있는 형식 — 앞 줄 번호를 함께', () => {
  const t = `A0003/27\n${Q}\nA) RKRR B) 2701010000 C) 2701310000\nE) THREE\nA0004/27\n${Q}\nA) RKRR B) 2701010000 C) 2701310000\nE) FOUR`;
  const p = N.splitNotams(t);
  assert.equal(p.length, 2); assert.match(p[0], /A0003\/27/); assert.match(p[1], /A0004\/27/); assert.doesNotMatch(p[0], /FOUR/);
});
test('붙여넣기 분리: 번호 없는 빈 줄 구분 형식, 관계없는 문단은 버림', () => {
  const p = N.splitNotams(`메모입니다\n\nA) RKSI E) RWY CLSD\n\n\nA) RKSS E) TWY CLSD`);
  assert.deepEqual(p.map(x => x.slice(0, 8)), ['A) RKSI ', 'A) RKSS ']);
});
test('점·다각형: 안·밖·경계 근처', () => {
  const sq = [[37, 127], [37, 127.2], [37.2, 127.2], [37.2, 127]];
  assert.equal(N.pointInPolygon(37.1, 127.1, sq), true);
  assert.equal(N.pointInPolygon(37.3, 127.1, sq), false);
  assert.equal(N.pointInPolygon(37.1, 126.99, sq), false);
});

const ref = { kind: 'point', pts: [{ lat: 37, lon: 127 }], buffer: 10 };
const box = (lat, lon, d = 0.05) => [{ kind: 'polygon', pts: [[lat - d, lon - d], [lat - d, lon + d], [lat + d, lon + d], [lat + d, lon - d]] }];
const AIP = {
  airspaces: [
    { id: 'R1', type: 'R', name: 'R1', geoms: box(37, 127), lower: { ft: 0 }, upper: { ft: 5000 } },                 // 기준이 안
    { id: 'P1', type: 'P', name: 'P1', geoms: box(37.1, 127), lower: { ft: 0 }, upper: { ft: 500, agl: true } },      // 6NM, AGL 상한
    { id: 'D1', type: 'D', name: 'D1', geoms: box(37.12, 127), lower: null, upper: { ft: 9000 } },                     // 고도 모름
    { id: 'R9', type: 'R', name: 'FAR', geoms: box(38, 128), lower: { ft: 0 }, upper: { unl: true } }                  // 여유폭 밖
  ],
  routes: [{ id: 'G597', spec: 'RNAV', points: [{ lat: 36.9, lon: 126.8 }, { lat: 36.9, lon: 127.2 }, { lat: 37.5, lon: 127.2 }],
    segs: [{ from: 0, to: 1, meaFt: 4000, upperFt: 20000 }, { from: 1, to: 2, meaFt: 9000 }] }]
};
test('고정 공역·항로: 여유폭 안만, P → R → D → 항로 순, AGL 상한에 지형고도, 고도 모르면 altOk null, 항로는 가장 가까운 구간', () => {
  const r = C.aipConflicts(AIP, { ref, altLo: 1000, altHi: 3000, terrainFt: 800 });
  assert.deepEqual(r.map(x => x.id), ['P1', 'R1', 'D1', 'G597']);
  const by = Object.fromEntries(r.map(x => [x.id, x]));
  assert.equal(by.R1.inside, true); assert.equal(by.R1.altOk, true);
  assert.equal(by.P1.hi, 1300); assert.equal(by.P1.altOk, true);          // 500ft AGL + 지형 800ft
  assert.equal(by.D1.altOk, null);
  assert.equal(by.G597.seg.meaFt, 4000); assert.equal(by.G597.altOk, false);   // 가까운 구간(6NM 남쪽) MEA 4,000ft > 시험 상한 3,000ft
  assert.ok(by.G597.distNm > 5 && by.G597.distNm < 7);
});

test('알림 설정(PUSH_TARGETS): 없으면 null, 배열·단일 객체, 형식 오류는 비밀값 조각을 찍지 않음', () => {
  const logs = [], orig = [console.log, console.error];
  console.log = console.error = m => logs.push(String(m));
  try {
    assert.equal(pushConfig({}), null);
    assert.equal(pushConfig({ PUSH_TARGETS: '[{"sub":{}}]' }), null);                  // 키 없음
    assert.equal(pushConfig({ PUSH_TARGETS: '{"sub":{"endpoint":"e"}}', VAPID_PRIVATE_KEY: 'k' }).targets.length, 1);
    assert.equal(pushConfig({ PUSH_TARGETS: '[{"a":1},{"b":2}]', VAPID_PRIVATE_KEY: 'k' }).targets.length, 2);
    assert.equal(pushConfig({ PUSH_TARGETS: 'x{"sub":{"endpoint":"https://secret.example/abc"', VAPID_PRIVATE_KEY: 'k' }), null);
  } finally { [console.log, console.error] = orig; }
  const all = logs.join('\n');
  assert.doesNotMatch(all, /secret|endpoint|abc/); assert.match(all, /PUSH_TARGETS JSON 형식 오류/);
});
