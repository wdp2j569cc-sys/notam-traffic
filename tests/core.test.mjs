// 실행: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const N = require('../notam.js'); globalThis.NOTAM = N;
const C = require('../nearby-core.js');

const U = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
const mk = (D, extra = '') => N.parseNotam(`A0001/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) 2611010000 C) 2612312359\n${D ? 'D) ' + D + '\n' : ''}E) TEST ${extra}`);
const days = iv => iv && iv.map(a => new Date(a[0]).getUTCDate());
const W = [U(2026, 11, 16), U(2026, 11, 22, 23)];

test('D항목: 일일·날짜·월·걸침·요일·EXC', () => {
  assert.equal(C.activeIntervals(mk('0000-0900'), U(2026, 11, 19), U(2026, 11, 20, 23)).length, 2);
  assert.deepEqual(days(C.activeIntervals(mk('12-13 20 0640-0740'), U(2026, 11, 1), U(2026, 11, 30))), [12, 13, 20]);
  assert.equal(C.activeIntervals(mk('19 2300-20 0100'), U(2026, 11, 1), U(2026, 11, 30))[0][1] - U(2026, 11, 19, 23), 2 * 3600e3);
  assert.deepEqual(days(C.activeIntervals(mk('MON-FRI 0000-0800'), ...W)), [16, 17, 18, 19, 20]);
  assert.deepEqual(days(C.activeIntervals(mk('0000-0800 EXC SAT SUN'), ...W)), [16, 17, 18, 19, 20]);
});
test('D항목: TO 범위, 해석 불가는 null', () => {
  assert.deepEqual(days(C.activeIntervals(mk('MON TO FRI 0100-0300'), ...W)), [16, 17, 18, 19, 20]);
  assert.deepEqual(days(C.activeIntervals(mk('20 TO 22 0100-0300'), ...W)), [20, 21, 22]);
  for (const bad of ['TO 0100-0300', '20 TO 0100-0300', 'DEC 20 TO JAN 05 0100-0300', 'SR-SS']) assert.equal(C.activeIntervals(mk(bad), ...W), null, bad);
});
test('EST 종료는 지나도 유효로 유지', () => {
  const n = N.parseNotam('A2/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) 2611010000 C) 2611150000 EST\nE) X');
  assert.equal(C.nowState(n, U(2026, 11, 20)).active, true);
});
test('EITHER SIDE OF LINE: 선과의 거리 − 반폭', () => {
  const n = N.parseNotam('A3/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/030/060/3704N12518E027\nA) RKRR B) 2611010000 C) 2612312359\nE) TEMPO RESTRICTED AREA ACT AS FLW: 1NM EITHER SIDE OF LINE 370348N1254811E-370317N1244744E');
  const mid = { lat: 37.059, lon: 125.3 };
  assert.equal(C.relation(n, { kind: 'point', pts: [mid], buffer: 10 }).distNm, 0);
  assert.ok(Math.abs(C.relation(n, { kind: 'point', pts: [{ lat: mid.lat + 3 / 60, lon: mid.lon }], buffer: 10 }).distNm - 2) < 0.15);
});
test('점만 있는 형상은 Q원과 비교, 좌표 없으면 비행장 위치', () => {
  const n = N.parseNotam('A4/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3700N12700E020\nA) RKRR B) 2611010000 C) 2612312359\nE) AREA CENTERED ON 371500N1271500E');
  assert.equal(C.relation(n, { kind: 'point', pts: [{ lat: 36.9, lon: 126.9 }], buffer: 0 }).distNm, 0);
  const ad = N.parseNotam('A5/26 NOTAMN\nQ) RKRR/QMXLC//////\nA) RKPK B) 2611010000 C) 2612312359\nE) TWY CLSD');
  assert.equal(C.relation(ad, { kind: 'point', pts: [{ lat: 35.18, lon: 128.94 }], buffer: 5 }).basis, 'location');
  const none = N.parseNotam('A6/26 NOTAMN\nQ) RKRR/QXXXX//////\nA) ZZZZ B) 2611010000 C) 2612312359\nE) X');
  assert.equal(C.relation(none, { kind: 'point', pts: [{ lat: 35, lon: 128 }], buffer: 5 }).basis, 'unknown');
});
test('기준 경로·구역과 다각형', () => {
  const poly = N.parseNotam('A7/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3605N12705E010\nA) RKRR B) 2611010000 C) 2612312359\nE) AREA 360000N1270000E 360000N1271000E 361000N1271000E 361000N1270000E');
  assert.equal(C.relation(poly, { kind: 'route', pts: [{ lat: 35.9, lon: 127.08 }, { lat: 36.3, lon: 127.08 }], buffer: 0 }).distNm, 0);
  assert.ok(Math.abs(C.relation(poly, { kind: 'route', pts: [{ lat: 35.9, lon: 127.3 }, { lat: 36.3, lon: 127.3 }], buffer: 0 }).distNm - 6.46) < 0.1);
});
test('고도 해석', () => {
  assert.equal(C.parseAlt('FL250').ft, 25000);
  assert.equal(C.parseAlt('UNL').ft, Infinity);
  assert.equal(Math.round(C.parseAlt('300M AMSL').ft), 984);
  const n = N.parseNotam('A8/26 NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) 2611010000 C) 2612312359\nE) X\nF) SFC G) 500FT AGL');
  assert.deepEqual(C.altRange(n, 1000), { lo: 0, hi: 1500, agl: true });
});
test('좌표 입력', () => {
  assert.deepEqual(C.parsePoint('36.514, 127.247'), { lat: 36.514, lon: 127.247 });
  assert.equal(C.parsePoint('rktu').name, 'RKTU 청주');
  assert.equal(C.parsePoint('95, 10'), null);
  assert.equal(C.parsePointList('363406N1273157E 363500N1274000E 363000N1274000E').length, 3);
});
