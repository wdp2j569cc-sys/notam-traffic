// 2026 → 2027 연도 넘김 점검 (UTC 12/31 → 01/01, 한국 시각으로는 12/31 09:00 KST 에 UTC 날짜가 먼저 바뀜)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const N = require('../notam.js'); globalThis.NOTAM = N;
const C = require('../nearby-core.js');
const F = require('../feed.js');

const U = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
const mk = (id, B, Cc, D) => N.parseNotam(`${id} NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) ${B} C) ${Cc}\n${D ? 'D) ' + D + '\n' : ''}E) TEST`);

test('연도 넘김: B)·C) 시각이 2026 → 2027 로 걸쳐도 정확', () => {
  const n = mk('A0001/27', '2612312300', '2701010200');
  assert.equal(n.id, 'A0001/27');
  assert.equal(n.start.getTime(), U(2026, 12, 31, 23));
  assert.equal(n.end.getTime(), U(2027, 1, 1, 2));
  assert.equal(N.parseNotamTime('2701010000').getTime(), U(2027, 1, 1));
  assert.equal(N.parseNotamTime('2712312359').getTime(), U(2027, 12, 31, 23, 59));
  // 지금(01/01 00:30Z) 운용 중, 끝은 02:00Z
  const s = C.nowState(n, U(2027, 1, 1, 0, 30));
  assert.equal(s.active, true); assert.equal(s.until, U(2027, 1, 1, 2));
});

test('연도 넘김: D) 운용 시간대가 12/31 → 01/01 에 걸쳐도', () => {
  // 매일 2300-0100 (자정 넘김)
  let iv = C.activeIntervals(mk('A0002/26', '2612300000', '2701030000', 'DAILY 2300-0100'), U(2026, 12, 31), U(2027, 1, 2));
  assert.ok(iv.some(([a, b]) => a === U(2026, 12, 31, 23) && b === U(2027, 1, 1, 1)));
  // 날짜 걸침 "31 2300-01 0200" (월 없음) → 다음 달 = 다음 해 1월
  iv = C.activeIntervals(mk('A0003/26', '2612300000', '2701050000', '31 2300-01 0200'), U(2026, 12, 30), U(2027, 1, 5));
  assert.deepEqual(iv, [[U(2026, 12, 31, 23), U(2027, 1, 1, 2)]]);
  // 월 이름 "DEC 31 JAN 01 0800-1700"
  iv = C.activeIntervals(mk('A0004/26', '2612300000', '2701050000', 'DEC 31 JAN 01 0800-1700'), U(2026, 12, 30), U(2027, 1, 5));
  assert.deepEqual(iv.map(([a]) => new Date(a).toISOString().slice(0, 10)), ['2026-12-31', '2027-01-01']);
  // 요일 (2027-01-01 은 금요일)
  iv = C.activeIntervals(mk('A0005/26', '2612280000', '2701100000', 'FRI 0100-0200'), U(2026, 12, 28), U(2027, 1, 10));
  assert.deepEqual(iv.map(([a]) => new Date(a).toISOString().slice(0, 10)), ['2027-01-01', '2027-01-08']);
  // 다음 운용 시작 (12/31 에 보면 1월 1일)
  const st = C.nowState(mk('A0006/26', '2612300000', '2701100000', 'JAN 01-03 0000-0600'), U(2026, 12, 31, 12));
  assert.equal(st.active, false); assert.equal(st.next[0], U(2027, 1, 1));
});

test('연도 넘김: 번호가 /26 → /27 로 바뀌어도 서로 다른 NOTAM 으로, NOTAMR 대체는 정상', () => {
  const a = mk('A5000/26', '2612010000', '2701310000'), b = mk('A0001/27', '2701010000', '2702010000');
  assert.notEqual(C.keyOf(a), C.keyOf(b));
  const r = N.parseNotam('A0002/27 NOTAMR A5000/26\nQ) RKRR/QRTCA/IV/BO/W/000/100/3634N12731E005\nA) RKRR B) 2701010000 C) 2701310000\nE) TEST');
  assert.equal(r.id, 'A0002/27'); assert.equal(r.type, 'NOTAMR'); assert.equal(r.refId, 'A5000/26');
});

test('연도 넘김: AIP 나이 계산·AIRAC 패키지 이름 2027', async () => {
  const { effOf } = await import('../scripts/aip-run.mjs');
  assert.equal(effOf('2027-01-20-AIRAC'), U(2027, 1, 21));
  assert.ok(['2026-12-23-AIRAC', '2027-01-20-AIRAC', '2026-12-10'].sort().pop() === '2027-01-20-AIRAC');
  const age = F.assess('aip', { effective: '2026-12-24T00:00:00Z', generated: '2026-12-30T23:44:13Z' }, U(2027, 1, 1));
  assert.equal(age.ageDays, 8); assert.equal(age.stale, false);
  // NOTAM 신선도도 연도 넘김과 무관 (12/31 23:01Z 수집본을 01/01 00:00Z 에 보면 59분)
  const f = F.assess('notams', { updated: '2026-12-31T23:01:00Z', failed: [] }, U(2027, 1, 1));
  assert.equal(Math.round(f.ageMin), 59); assert.equal(f.level, 0);
});
