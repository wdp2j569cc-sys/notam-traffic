// eAIP 해석기 회귀 테스트 — 실제 AIM Korea 장 HTML(tests/fixtures/eaip/<pkg>/, trim-aip-fixture.mjs로 줄인 것)
// 새 패키지를 녹화하면 폴더가 하나 늘고, 각 폴더의 expected.json과 대조한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { assembleAip, countsOf, SECTIONS } from '../scripts/parse-aip.mjs';
import { runAipUpdate } from '../scripts/aip-run.mjs';
import { trimChapter, digestsOf, routeSummary } from '../scripts/trim-aip-fixture.mjs';

const FEED = createRequire(import.meta.url)('../feed.js');
const ROOT = new URL('./fixtures/eaip/', import.meta.url).pathname;
const PKGS = readdirSync(ROOT).filter(p => /^20\d\d-\d\d-\d\d(-AIRAC)?$/.test(p)).sort();
const chaptersOf = pkg => Object.fromEntries(SECTIONS.map(s => [s, readFileSync(`${ROOT}${pkg}/KR-ENR-${s}.html`, 'utf8')]));
const expectedOf = pkg => JSON.parse(readFileSync(`${ROOT}${pkg}/expected.json`, 'utf8'));

test('fixture: 녹화된 패키지가 하나 이상 있음', () => assert.ok(PKGS.length >= 1));

for (const pkg of PKGS) {
  const ch = chaptersOf(pkg), exp = expectedOf(pkg), d = assembleAip(ch);

  test(`fixture ${pkg}: 유형별 개수·항로 목록이 고정값과 같음`, () => {
    assert.deepEqual(countsOf(d), exp.counts);
    assert.deepEqual(d.routes.map(r => r.id), exp.routeIds);
  });

  test(`fixture ${pkg}: 대표 공역(두 원·군사분계선·원·호 근사·TMA·CATA·UA·MOA) 전체 값`, () => {
    for (const [id, a] of Object.entries(exp.airspaces)) assert.deepEqual(d.airspaces.find(x => x.id === id), a, id);
  });

  test(`fixture ${pkg}: 대표 항로(RNAV·재래식) 지점·첫 구간`, () => {
    for (const [id, r] of Object.entries(exp.routes)) {
      const x = d.routes.find(y => y.id === id);
      assert.ok(x, id);
      assert.deepEqual(routeSummary(x), r, id);
    }
  });

  test(`fixture ${pkg}: 모든 형상이 한반도 주변 범위 안, 다각형 3점 이상, 원 반경 양수, 식별자 중복 없음`, () => {
    const inBox = (la, lo) => la > 28 && la < 42 && lo > 118 && lo < 137;
    const seen = new Set();
    for (const a of d.airspaces) {
      assert.ok(a.geoms.length, a.id);
      for (const g of a.geoms) {
        if (g.kind === 'circle') { assert.ok(inBox(...g.center), a.id); assert.ok(g.radiusNm > 0 && g.radiusNm < 50, a.id); }
        else { assert.equal(g.kind, 'polygon', a.id); assert.ok(g.pts.length >= 3, a.id); g.pts.forEach(p => assert.ok(inBox(...p), a.id)); }
      }
      const k = a.type + '|' + a.id;
      assert.ok(!seen.has(k), k); seen.add(k);
      if (a.upper?.ft != null && a.lower?.ft != null && a.upper.agl === a.lower.agl) assert.ok(a.upper.ft > a.lower.ft, a.id);
    }
    for (const r of d.routes) {
      assert.ok(r.points.length >= 2, r.id);
      r.points.forEach(p => assert.ok(inBox(p.lat, p.lon), `${r.id} ${p.name}`));
      r.segs.forEach(s => assert.ok(s.from >= 0 && s.to < r.points.length && s.to === s.from + 1, r.id));
    }
  });

  test(`fixture ${pkg}: 유형별 전체 결과 요약값(digest)이 고정값과 같음`, () => {
    assert.deepEqual(digestsOf(d), exp.digests);
  });

  test(`fixture ${pkg}: 개정 삭제 표시(AmdtDeleted)가 실제로 있고, 무시하면 결과가 달라짐`, () => {
    assert.ok(Object.values(ch).some(h => /AmdtDeleted/.test(h)), 'fixture에 삭제 표시 행이 있어야 함');
    const ignored = Object.fromEntries(Object.entries(ch).map(([s, h]) => [s, h.replace(/AmdtDeleted/g, 'AmdtX')]));
    const x = assembleAip(ignored);
    assert.notDeepEqual(digestsOf(x), digestsOf(d));
  });

  test(`fixture ${pkg}: 앱 형식 검사(FEED.check) 통과, JSON 왕복 같음`, () => {
    const data = { package: pkg, effective: pkg.slice(0, 10), generated: new Date().toISOString(), ...d };
    assert.equal(FEED.check('aip', data).ok, true);
    assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
  });

  test(`fixture ${pkg}: 다시 줄여도 해석 결과 같음(trimChapter 멱등)`, () => {
    const again = Object.fromEntries(Object.entries(ch).map(([s, h]) => [s, trimChapter(h)]));
    assert.deepEqual(assembleAip(again), d);
  });

  test(`fixture ${pkg}: runAipUpdate 전체 흐름 — 저장 후 같은 패키지면 unchanged`, async () => {
    const source = { listPackages: async () => [pkg], chapter: async (p, s) => (p === pkg ? ch[s] : null) };
    let snap = null;
    const store = { load: async () => snap, save: async v => { snap = { ...v }; } };
    const now = () => Date.parse(pkg.slice(0, 10) + 'T12:00:00Z') + 2 * 864e5;
    let r = await runAipUpdate({ source, store, now });
    assert.equal(r.outcome, 'saved', r.errors.join());
    assert.deepEqual(r.counts, exp.counts);
    r = await runAipUpdate({ source, store, now });
    assert.equal(r.outcome, 'unchanged');
  });
}
