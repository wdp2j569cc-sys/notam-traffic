// eAIP 주간 갱신(runAipUpdate) 여러 회차 시나리오 — 합성 eAIP 표, 메모리 저장소, 가짜 시계
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAipUpdate, pickCandidates, effOf, validate } from '../scripts/aip-run.mjs';
import { assembleAip, countsOf } from '../scripts/parse-aip.mjs';

const DAY = 864e5;
const dms = (deg, min) => `${String(deg).padStart(deg >= 100 ? 3 : 2, '0')}${String(min).padStart(2, '0')}00`;
const pt = (i, j) => `${dms(36 + (i % 2), (j * 7) % 60)}N ${dms(126 + (i % 3), (j * 11) % 60)}E`;
const poly = i => [0, 1, 2].map(j => pt(i, j + i)).join(' - ');

/** 합성 장 HTML: n = 유형별 개수 */
function chaptersOf(n = {}) {
  const c = { ROUTE: 45, P: 4, R: 35, D: 35, MOA: 35, TMA: 25, ...n };
  const route = i => `<table><tbody>
    <tr class="Table-row-type-1"><td><p class="Route-designator line ">G${100 + i}</p></td><td>Route availability: H24</td></tr>
    <tr class="Table-row-type-2"><td>▲</td><td>A${i}</td><td>${pt(i, 0)}</td></tr>
    <tr class="Table-row-type-2"><td>▲</td><td>B${i}</td><td>${pt(i, 1)}</td></tr></tbody></table>`;
  const row = (id, i) => `<tr><td><p>${id}</p><p>${poly(i)}</p></td><td>FL 200 / GND</td><td>MIL</td></tr>`;
  const enr5 = (rows) => `<table><tbody>${rows.join('')}</tbody></table>`;
  const range = k => Array.from({ length: c[k] }, (_, i) => i);
  return {
    '3.1': range('ROUTE').map(route).join(''),
    '3.3': '<table></table>',
    '5.1': enr5([...range('P').map(i => row(`RK P${i + 1}`, i)), ...range('R').map(i => row(`RK R${i + 1}`, i)), ...range('D').map(i => row(`RK D${i + 1}`, i))]),
    '5.2': enr5(range('MOA').map(i => row(`MOA ${i + 1}`, i))),
    '2.1': enr5(range('TMA').map(i => `<tr><td><p>${i ? '' : 'Seoul Terminal Control Area'}</p><p>T ${String(i + 1).padStart(2, '0')}</p><p>${poly(i)}</p><p>FL 185 / 1 000 ft AMSL</p><p>Class D</p></td></tr>`))
  };
}

function rig() {
  const w = { packages: [], chapters: {}, fail: {}, calls: 0 };
  const source = {
    async listPackages() { return w.packages.slice(); },
    async chapter(pkg, sec) {
      w.calls++;
      const k = pkg + '/' + sec;
      if (w.fail[k] > 0) { w.fail[k]--; return null; }
      return (w.chapters[pkg] || {})[sec] || null;
    }
  };
  const st = { snapshot: null, saves: 0, loadFail: false, saveFail: false };
  const store = {
    async load() { if (st.loadFail) throw new Error('fetch 실패'); return st.snapshot ? { ...st.snapshot } : null; },
    async save(v) { if (st.saveFail) throw new Error('push 실패'); st.saves++; st.snapshot = { ...v }; }
  };
  let t = Date.UTC(2026, 10, 28, 18, 23);   // 목 03:23 KST
  const addPkg = (id, n) => { w.packages.push(id); w.chapters[id] = chaptersOf(n); };
  return { w, st, addPkg, tick: d => { t += d; }, run: () => runAipUpdate({ source, store, now: () => t }) };
}

test('AIP: 저장 → 같은 내용 unchanged → 급감 거부 → 필수 장 누락 → 읽기 실패 중단 → 오래된 판 거부', async () => {
  const r = rig();
  r.addPkg('2026-11-25-AIRAC');                    // 발효 11-26
  let x = await r.run();
  assert.equal(x.outcome, 'saved'); assert.equal(x.exitCode, 0);
  assert.equal(x.effective, '2026-11-26');
  const first = r.st.snapshot.aipJson, d = JSON.parse(first);
  assert.equal(d.package, '2026-11-25-AIRAC'); assert.equal(d.effective, '2026-11-26');
  assert.equal(d.generated, new Date(Date.UTC(2026, 10, 28, 18, 23)).toISOString());
  assert.deepEqual(countsOf(d), { ROUTE: 45, P: 4, R: 35, D: 35, MOA: 35, TMA: 25 });

  r.tick(7 * DAY);
  x = await r.run();
  assert.equal(x.outcome, 'unchanged'); assert.equal(x.exitCode, 0); assert.equal(r.st.saves, 1);

  r.addPkg('2026-12-23-AIRAC', { R: 15 }); r.tick(21 * DAY);   // 12-26: 새 AIRAC, R 절반 이하
  x = await r.run();
  assert.equal(x.outcome, 'validation-failed'); assert.equal(x.exitCode, 1);
  assert.match(x.errors.join(), /급감: R 35→15/);
  assert.equal(r.st.saves, 1); assert.equal(r.st.snapshot.aipJson, first);

  r.w.chapters['2026-12-23-AIRAC'] = chaptersOf(); r.w.fail['2026-12-23-AIRAC/5.2'] = 2;
  x = await r.run();
  assert.equal(x.outcome, 'missing-chapters'); assert.match(x.errors.join(), /ENR 5\.2/); assert.equal(r.st.saves, 1);

  r.w.fail['2026-12-23-AIRAC/5.2'] = 1;            // 한 번 실패는 재시도로 회복
  r.st.loadFail = true;
  x = await r.run();
  assert.equal(x.outcome, 'aborted-prev-unreadable'); assert.equal(r.st.saves, 1);
  r.st.loadFail = false;

  x = await r.run();
  assert.equal(x.outcome, 'saved'); assert.equal(x.package, '2026-12-23-AIRAC'); assert.equal(r.st.saves, 2);

  r.tick(80 * DAY);
  x = await r.run();
  assert.equal(x.outcome, 'no-package'); assert.equal(x.exitCode, 1); assert.equal(r.st.saves, 2);
});

test('AIP: 같은 패키지라도 해석 결과가 달라지면 저장(파서 개선 즉시 반영)', async () => {
  const r = rig();
  r.addPkg('2026-11-25-AIRAC');
  await r.run();
  r.w.chapters['2026-11-25-AIRAC'] = chaptersOf({ MOA: 36 });
  r.tick(DAY);
  const x = await r.run();
  assert.equal(x.outcome, 'saved'); assert.equal(r.st.saves, 2);
});

test('AIP: 직전 파일이 깨졌으면 경고 후 진행(급감 검사 생략, 최소 개수 검사는 유지)', async () => {
  const r = rig();
  r.st.snapshot = { aipJson: '{깨짐' };
  r.addPkg('2026-11-25-AIRAC', { R: 31 });
  let x = await r.run();
  assert.equal(x.outcome, 'saved'); assert.match(x.warnings.join(), /형식 오류/);
  r.st.snapshot = { aipJson: '{깨짐' };
  r.w.chapters['2026-11-25-AIRAC'] = chaptersOf({ TMA: 3 });
  x = await r.run();
  assert.equal(x.outcome, 'validation-failed'); assert.match(x.errors.join(), /부족: TMA 3<20/);
});

test('AIP: 저장 실패는 exit 1', async () => {
  const r = rig();
  r.addPkg('2026-11-25-AIRAC'); r.st.saveFail = true;
  const x = await r.run();
  assert.equal(x.outcome, 'save-failed'); assert.equal(x.exitCode, 1);
});

test('AIP: 패키지 선택 — 미발효 제외, AIRAC 폴더는 하루 뒤, 75일 초과 제외, 최신 3개, ENR 3.1 없는 후보는 건너뜀', async () => {
  const now = Date.UTC(2026, 11, 9);
  assert.equal(effOf('2026-11-25-AIRAC'), Date.UTC(2026, 10, 26));
  assert.deepEqual(pickCandidates(['2026-12-23-AIRAC', '2026-12-09', '2026-11-25-AIRAC', '2026-10-28-AIRAC', '2026-09-01', '2026-12-08-AIRAC', 'x'], now),
    ['2026-12-09', '2026-12-08-AIRAC', '2026-11-25-AIRAC']);   // 12-23은 미발효, 09-01은 75일 초과, 10-28은 4번째
  const r = rig();
  r.addPkg('2026-11-25-AIRAC'); r.w.packages.push('2026-11-27');   // 목록에는 있지만 장이 없음
  r.tick(-1 * DAY + 1);   // 11-27 18:23 이후
  const x = await r.run();
  assert.equal(x.package, '2026-11-25-AIRAC');
});

test('AIP: 검사 규칙 — 4개 미만 유형은 급감 검사 안 함', () => {
  assert.deepEqual(validate({ ROUTE: 40, P: 3, R: 30, D: 30, MOA: 30, TMA: 20, CATA: 1 }, { ROUTE: 40, P: 3, R: 30, D: 30, MOA: 30, TMA: 20, CATA: 3 }), []);
  assert.deepEqual(validate({ ROUTE: 40, P: 3, R: 30, D: 30, MOA: 30, TMA: 20, UA: 2 }, { ROUTE: 40, P: 3, R: 30, D: 30, MOA: 30, TMA: 20, UA: 8 }), ['급감: UA 8→2']);
});

test('AIP: 합성 표가 실제 해석기로 읽힘(UNL은 JSON 저장 가능 형태)', () => {
  const ch = chaptersOf({ ROUTE: 2, P: 1, R: 1, D: 1, MOA: 1, TMA: 2 });
  ch['5.1'] = ch['5.1'].replace('FL 200 / GND', 'UNL / GND');
  const d = assembleAip(ch);
  assert.deepEqual(countsOf(d), { ROUTE: 2, P: 1, R: 1, D: 1, MOA: 1, TMA: 2 });
  assert.deepEqual(d.airspaces[0].upper, { ft: null, agl: false, unl: true });
  assert.equal(d.airspaces.find(a => a.type === 'TMA').id, 'Seoul TMA T 01');
});
