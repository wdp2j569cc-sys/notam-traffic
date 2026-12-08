// 화면 구역 판정(SECTIONS.classify) — 조건 → 구역 경계 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const N = require('../notam.js'); globalThis.NOTAM = N;
const NEAR = require('../nearby-core.js'); globalThis.NEAR = NEAR;
const S = require('../sections.js');

const NOW = Date.UTC(2026, 11, 7, 4, 0);   // 12/07 13:00 KST
const REF = { kind: 'point', pts: [{ lat: 36.57, lon: 127.52 }], buffer: 10 };
// q: Q항목 끝 (좌표+반경), alt: 하한/상한(FL), b: B) 시각, d: D) 시간표
const mk = (id, { q = '3634N12731E005', alt = '000/100', b = '2611010000', d = '', type = 'NOTAMN', ref = '', loc = 'RKTU' } = {}) =>
  N.parseNotam(`${id} ${type}${ref ? ' ' + ref : ''}\nQ) RKRR/QRTCA/IV/BO/W/${alt}/${q}\nA) ${loc} B) ${b} C) 2712312359\n${d ? 'D) ' + d + '\n' : ''}E) TEST ${id}`);
const keys = a => a.map(x => x.n.id);
const run = (list, o = {}) => S.classify(list, Object.assign({ ref: REF, window: { h: 0 }, now: NOW }, o));

test('구역 우선순위: 광역 → 위치 불명 → 고도 밖 → 시간 밖 → 해당', () => {
  const list = [
    mk('A0001/26'),                                         // 해당
    mk('A0002/26', { d: 'DEC 20 0000-0900' }),              // 시간표상 조회 시간에 운용 없음
    mk('A0003/26', { alt: '050/090' }),                     // FL050–090
    mk('A0004/26', { q: '3634N12731E999' }),                // 광역
  ];
  const v = run(list, { band: { lo: 0, hi: 3000 } });
  assert.deepEqual([keys(v.main), keys(v.noWin), keys(v.altOut), keys(v.wide)],
    [['A0001/26'], ['A0002/26'], ['A0003/26'], ['A0004/26']]);
});

test('시간표를 읽지 못한 NOTAM은 해당 구역에 (놓치지 않게)', () => {
  const v = run([mk('A0005/26', { d: 'SEE REMARKS ????' })]);
  assert.deepEqual(keys(v.main), ['A0005/26']);
  assert.equal(v.main[0].now.known, false);
});

test('고도 범위: 빈 값은 제한 없음', () => {
  const v = run([mk('A0006/26', { alt: '050/090' })], { band: { lo: '', hi: '' } });
  assert.deepEqual(keys(v.main), ['A0006/26']);
});

test('수행 모드: 운용 중·3시간 안 시작만 남기고 나머지는 개수로', () => {
  const list = [mk('A0007/26'), mk('A0008/26', { d: 'DEC 07 0500-0900' }), mk('A0009/26', { d: 'DEC 07 1000-1200' })];
  const v = run(list, { window: { h: 24 }, op: true });
  assert.deepEqual(keys(v.main), ['A0007/26', 'A0008/26']);
  assert.equal(v.counts.opHidden, 1);
});

test('새로 생김·변경: 직전 기록에 없는 키는 NEW, 직전 번호를 대체한 NOTAMR은 변경', () => {
  const old = mk('A0010/26');
  const list = [old, mk('A0011/26'), mk('A0012/26', { type: 'NOTAMR', ref: 'A0099/26' })];
  const base = { notams: [old, mk('A0099/26')] };
  const v = run(list, { baseline: base });
  const by = Object.fromEntries(v.main.map(x => [x.n.id, [x.isNew, x.changed]]));
  assert.deepEqual(by, { 'A0010/26': [false, false], 'A0011/26': [true, false], 'A0012/26': [true, true] });
  assert.equal(v.counts.new, 2);
});

test('곧 시작: 사전 설정 창이 6시간 미만일 때, B)가 지금+3시간 안인 것', () => {
  const later = mk('A0013/26', { b: '2612070600' });        // 15:00 KST 시작 (2시간 뒤)
  assert.deepEqual(keys(run([later]).soon), ['A0013/26']);
  assert.deepEqual(keys(run([later], { window: { h: 6 } }).soon), [], '6시간 창이면 이미 주 목록');
  assert.deepEqual(keys(run([later], { window: { h: 'c', from: NOW, to: NOW + 60e3 } }).soon), [], '사용자 지정 창이면 없음');
});

test('사라진 NOTAM: 직전 기록에 있고 지금 없는 것 (광역 제외)', () => {
  const a = mk('A0014/26'), b = mk('A0015/26'), w = mk('A0016/26', { q: '3634N12731E999' });
  const v = run([a], { baseline: { notams: [a, b, w] } });
  assert.deepEqual(keys(v.gone), ['A0015/26']);
});

test('조회 창: 잘못된 사용자 지정은 지금, 최소 1분', () => {
  assert.deepEqual(S.windowRange({ h: 'c', from: NOW + 10, to: NOW }, NOW), [NOW, NOW + 60e3]);
  assert.deepEqual(S.windowRange({ h: 6 }, NOW), [NOW, NOW + 6 * 3600e3]);
});

test('항목 부가 정보: 현재 상태·방위·EST 경과를 미리 계산', () => {
  const x = run([mk('A0017/26', { q: '3640N12731E001' })]).main[0];
  assert.equal(x.now.active, true);
  assert.ok(Math.min(x.bearingDeg, 360 - x.bearingDeg) < 10, '북쪽');
  assert.equal(x.estExpired, false);
});

// ── 이슈 #2 결정: 곧 시작·사라진 NOTAM 규칙 ──
test('곧 시작: D) 시간표상 1시간 뒤 시작하는 NOTAM도 곧 시작에 (시간 밖에서 옮김), NEW 표시', () => {
  const v = run([mk('A0018/26', { d: 'DEC 07 0500-0900' })], { baseline: { notams: [] } });
  assert.deepEqual([keys(v.noWin), keys(v.soon)], [[], ['A0018/26']]);
  assert.equal(v.soon[0].isNew, true);
  assert.equal(v.counts.noWin, 0, '시간 밖 개수도 옮긴 뒤 기준');
});
test('곧 시작: 3시간 넘게 남은 시간표는 그대로 시간 밖', () => {
  const v = run([mk('A0022/26', { d: 'DEC 07 1000-1200' })]);
  assert.deepEqual([keys(v.noWin), keys(v.soon)], [['A0022/26'], []]);
});
test('곧 시작·사라진 NOTAM: 고도 범위 밖은 제외', () => {
  const hi = { alt: '050/090' };
  const v1 = run([mk('A0019/26', Object.assign({ b: '2612070600' }, hi)), mk('A0023/26', Object.assign({ d: 'DEC 07 0500-0900' }, hi))], { band: { lo: 0, hi: 3000 } });
  assert.deepEqual(keys(v1.soon), []);
  const g = mk('A0020/26', hi);
  const v2 = run([mk('A0021/26')], { band: { lo: 0, hi: 3000 }, baseline: { notams: [g, mk('A0024/26')] } });
  assert.deepEqual(keys(v2.gone), ['A0024/26']);
});
