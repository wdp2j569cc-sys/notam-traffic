// eAIP 주간 갱신 1회: 직전 데이터 읽기 → 발효 패키지 찾기 → 장 받기 → 해석 → 검사 → 저장.
// 반복·자기 재실행 없음. 네트워크(source)·저장소(store)·시계(now)는 주입.
import { assembleAip, countsOf, REQUIRED, SECTIONS } from './parse-aip.mjs';
import { createRequire } from 'node:module';
const FEED = createRequire(import.meta.url)('../feed.js');   // 앱과 같은 형식 검사

const DAY = 864e5;
/** 유형별 최소 개수 — 한 장이 통째로 빠지거나 형식이 바뀐 경우를 잡음 */
export const MIN_COUNTS = { ROUTE: 40, P: 3, R: 30, D: 30, MOA: 30, TMA: 20 };
const MAX_AGE_DAYS = 75, MAX_DROP = 0.25, CANDIDATES = 3;

/** 패키지 폴더 이름 → 발효 시각. "YYYY-MM-DD-AIRAC" 폴더는 발효일 전날 날짜로 붙어 있어 하루 뒤 */
export const effOf = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) + (/AIRAC/.test(d) ? DAY : 0);

/** 발효됐고 75일 이내인 패키지, 최신 순 최대 3개. 오래된 판으로 대체하지 않음 */
export function pickCandidates(ids, nowMs) {
  return [...new Set(ids)].filter(d => /^20\d\d-\d\d-\d\d(-AIRAC)?$/.test(d))
    .filter(d => effOf(d) <= nowMs && nowMs - effOf(d) < MAX_AGE_DAYS * DAY)
    .sort((a, b) => effOf(b) - effOf(a)).slice(0, CANDIDATES);
}

/** 최소 개수·직전 대비 급감 검사 → 문제 목록 (빈 배열 = 통과) */
export function validate(counts, prevCounts) {
  const low = Object.entries(MIN_COUNTS).filter(([k, v]) => (counts[k] || 0) < v).map(([k, v]) => `${k} ${counts[k] || 0}<${v}`);
  const drop = prevCounts ? Object.keys(prevCounts).filter(k => prevCounts[k] >= 4 && (counts[k] || 0) < prevCounts[k] * (1 - MAX_DROP))
    .map(k => `${k} ${prevCounts[k]}→${counts[k] || 0}`) : [];
  return [...(low.length ? ['부족: ' + low.join(', ')] : []), ...(drop.length ? ['급감: ' + drop.join(', ')] : [])];
}

/**
 * @typedef {'saved'|'unchanged'|'no-package'|'missing-chapters'|'validation-failed'|'aborted-prev-unreadable'|'save-failed'} AipOutcome
 * @param {{ source: { listPackages(): Promise<string[]>, chapter(pkg: string, sec: string): Promise<string|null> },
 *           store: { load(): Promise<{aipJson: string|null}|null>, save(v: {aipJson: string}): Promise<void> },
 *           now: () => number, log?: (s: string) => void }} deps
 * @returns {Promise<{ outcome: AipOutcome, exitCode: 0|1, package?: string, effective?: string, counts?: object,
 *                     errors: string[], warnings: string[] }>}
 */
export async function runAipUpdate({ source, store, now, log = () => {} }) {
  const errors = [], warnings = [];
  const done = (outcome, extra = {}) => ({ outcome, exitCode: outcome === 'saved' || outcome === 'unchanged' ? 0 : 1, ...extra, errors, warnings });

  // 1) 직전 데이터: 못 받으면 중단(덮어쓰지 않음), 받았는데 깨졌으면 없는 것으로 보고 경고
  let prior;
  try { prior = await store.load(); }
  catch (e) { errors.push('직전 aip.json을 받지 못함: ' + (e.message || e)); return done('aborted-prev-unreadable'); }
  let prev = null;
  if (prior && prior.aipJson) {
    try { prev = JSON.parse(prior.aipJson); if (!prev || !Array.isArray(prev.routes) || !Array.isArray(prev.airspaces)) throw new Error('형식'); }
    catch (e) { prev = null; warnings.push('직전 aip.json 형식 오류 — 없는 것으로 보고 급감 검사 생략'); }
  }

  // 2) 발효 패키지: 후보마다 ENR 3.1을 받아 보아 실제로 있는 것
  let ids = [];
  try { ids = await source.listPackages(); } catch (e) { errors.push('패키지 목록 오류: ' + (e.message || e)); }
  const cands = pickCandidates(ids, now());
  log('패키지 후보: ' + (cands.join(' ') || '없음'));
  const chapters = {};
  let pkg = null;
  for (const d of cands) {
    const t = await source.chapter(d, '3.1');
    if (t) { pkg = d; chapters['3.1'] = t; break; }
  }
  if (!pkg) { errors.push('발효된 eAIP 패키지를 받지 못함 — 기존 데이터 유지'); return done('no-package'); }
  const effective = new Date(effOf(pkg)).toISOString().slice(0, 10);
  log(`패키지 ${pkg} (발효 ${effective})`);

  // 3) 장 받기 (한 번 재시도), 필수 장이 빠지면 중단
  for (const s of SECTIONS) {
    if (chapters[s]) continue;
    chapters[s] = (await source.chapter(pkg, s)) || (await source.chapter(pkg, s));
  }
  const missing = REQUIRED.filter(s => !chapters[s]);
  if (missing.length) { errors.push('필수 장을 받지 못함: ENR ' + missing.join(', ') + ' — 기존 데이터 유지'); return done('missing-chapters', { package: pkg, effective }); }

  // 4) 해석·검사
  const { routes, airspaces } = assembleAip(chapters);
  const counts = countsOf({ routes, airspaces });
  log('개수: ' + JSON.stringify(counts));
  const problems = validate(counts, prev ? countsOf(prev) : null);
  if (problems.length) { errors.push('해석 결과 이상 — 기존 데이터 유지. ' + problems.join(' / ')); return done('validation-failed', { package: pkg, effective, counts }); }

  // 5) 같은 패키지·같은 내용이면 저장 생략
  const same = prev && prev.package === pkg && prev.effective === effective &&
    JSON.stringify(prev.routes) === JSON.stringify(routes) && JSON.stringify(prev.airspaces) === JSON.stringify(airspaces);
  if (same) return done('unchanged', { package: pkg, effective, counts });

  const data = { package: pkg, generated: new Date(now()).toISOString(), source: 'AIM Korea eAIP (aim.koca.go.kr)', routes, airspaces, effective };
  const chk = FEED.check('aip', data);
  if (!chk.ok) { errors.push('형식 오류 — 저장 안 함: ' + chk.problems.join(', ')); return done('validation-failed', { package: pkg, effective, counts }); }
  try { await store.save({ aipJson: JSON.stringify(data) }); }
  catch (e) { errors.push('저장 실패: ' + (e.message || e)); return done('save-failed', { package: pkg, effective, counts }); }
  return done('saved', { package: pkg, effective, counts });
}
