// NOTAM 수집 1회 실행 — 불러오기 → 수집 → 알림 → 저장 (각 1번). 반복하거나 다음 실행을 예약하지 않는다.
// 바깥 세계(git 브랜치·HTTP·푸시·시계)는 deps로 받는다 → 테스트는 메모리 저장소로 여러 회차를 그대로 돌림.
// 운영 진입점: scripts/collect.mjs
import { fetchAll, assemble, prevCountsOf } from './fetch-notams.mjs';
import { notifyTargets } from './notify.mjs';
import { createRequire } from 'node:module';
const FEED = createRequire(import.meta.url)('../feed.js');   // 앱과 같은 형식 검사

/**
 * @typedef {{ notamsJson: string|null, notifiedJson: string|null }} Snapshot
 * @typedef {{ load(): Promise<Snapshot|null>, save(s: { notamsJson: string, notifiedJson: string|null }): Promise<void> }} DataStore
 *   load: null = 저장된 것 없음(첫 실행), throw = 있는데 읽을 수 없음 → 이번 실행 중단(덮어쓰지 않음)
 *   save: 저장 내용을 통째로 바꿈
 * @typedef {'saved'|'aborted-prev-unreadable'|'no-notams'|'invalid'|'save-failed'} Outcome
 */

/**
 * @param {{ store: DataStore, http: typeof fetch, sendPush: (sub, payload: string, opts) => Promise<void>,
 *           now: () => number, log?: (line: string) => void }} deps
 * @param {{ locations: string[], push: { targets: object[], vapidPrivateKey: string }|null,
 *           testPush?: boolean, deadlineMs?: number }} config
 * @returns {Promise<{ outcome: Outcome, published?: object, notify?: object|null, errors: string[] }>}
 */
export async function runCollection(deps, config) {
  const { store, http, sendPush, now, log = console.log } = deps;
  const { locations, push = null, testPush = false, deadlineMs } = config;

  // 1) 직전 수집본·알림 기록
  let prior;
  try { prior = await store.load(); }
  catch (e) { return { outcome: 'aborted-prev-unreadable', errors: ['직전 수집본을 읽지 못함: ' + (e.message || e)] }; }
  let prev = null;
  if (prior && prior.notamsJson) {
    try { prev = JSON.parse(prior.notamsJson); } catch (e) { log('직전 notams.json 형식 오류 — 없는 것으로 봄'); }
  }

  // 2) 수집 (실패 위치는 직전 것 유지)
  const a = await fetchAll(locations, http, log, prevCountsOf(prev), deadlineMs);
  const errors = a.errors.slice();
  if (!a.notams.length) return { outcome: 'no-notams', errors: [...errors, 'NOTAM을 하나도 받지 못함 — 기존 데이터 유지'] };
  const published = assemble(a, prev, locations, new Date(now()).toISOString());
  // 앱이 거부할 파일은 알림도 저장도 하지 않음
  const chk = FEED.check('notams', published);
  if (!chk.ok) return { outcome: 'invalid', published, errors: ['수집 결과 형식 오류: ' + chk.problems.join(', ')] };
  if (published.reused) log(`실패한 위치 ${a.failed.join(',')} — 직전 수집본 NOTAM ${published.reused}건 유지`);
  log(`수집: ${published.count}건${a.failed.length ? `, 실패 위치 ${a.failed.length}개` : ''}`);

  // 3) 알림 — 알림 설정이 없거나 이 단계가 실패하면 알림 기록은 그대로 둠
  let notifiedJson = prior ? prior.notifiedJson : null, notify = null;
  if (push) {
    try {
      const r = await notifyTargets({
        prevNotams: prev && Array.isArray(prev.notams) ? prev.notams : null, cur: published,
        stateText: notifiedJson, targets: push.targets, secret: push.vapidPrivateKey,
        send: sendPush, now: now(), testPush, log
      });
      published.push = r.push; notifiedJson = r.stateText;
      notify = { sent: r.sent, failed: r.failed, deferred: r.deferred };
    } catch (e) { errors.push('알림 단계 오류: ' + (e.message || e)); }
  }

  // 4) 저장 — 알림을 보낸 뒤에 저장 (저장이 실패하면 다음 회차에 같은 알림이 다시 갈 수 있음: 누락보다 중복)
  try { await store.save({ notamsJson: JSON.stringify(published), notifiedJson }); }
  catch (e) { return { outcome: 'save-failed', published, notify, errors: [...errors, '저장 실패: ' + (e.message || e)] }; }
  return { outcome: 'saved', published, notify, errors };
}

/** 결과 → 작업 종료 코드: 직전 수집본을 못 읽음·저장 실패는 실패(메일 알림), FAA 전부 실패는 성공+경고 */
export const exitCodeOf = outcome => (outcome === 'saved' || outcome === 'no-notams' ? 0 : 1);
