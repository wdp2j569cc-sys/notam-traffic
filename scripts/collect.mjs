// GitHub Actions(notam-fetch.yml)가 실행하는 수집 1회 진입점. 반복·자기 재실행 없음.
// 환경변수: GH_PUSH_URL(notam-data 푸시 주소, 토큰 포함), PUSH_TARGETS·VAPID_PRIVATE_KEY(선택), TEST_PUSH(true면 시험 알림)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runCollection, exitCodeOf } from './collection-run.mjs';
import { gitBranchStore } from './git-store.mjs';
import { readLocations } from './fetch-notams.mjs';
import { VAPID_PUBLIC } from './notify.mjs';

export { gitBranchStore };

/** PUSH_TARGETS·VAPID_PRIVATE_KEY → 알림 설정 (없거나 형식 오류면 null = 알림 건너뜀) */
export function pushConfig(env) {
  if (!env.PUSH_TARGETS || !env.VAPID_PRIVATE_KEY) { console.log('알림 설정 없음 — 알림은 건너뜀'); return null; }
  try {
    const t = JSON.parse(env.PUSH_TARGETS);
    return { targets: Array.isArray(t) ? t : [t], vapidPrivateKey: env.VAPID_PRIVATE_KEY };
  } catch (e) {
    // 오류 문구(e.message)에는 입력 일부가 인용되므로 찍지 않음 (공개 실행 기록에 비밀값 조각이 남지 않게)
    console.error(`::warning::PUSH_TARGETS JSON 형식 오류(${e.name}) — 알림은 건너뜀. GitHub Secret 값을 확인하세요`); return null;
  }
}

function webPushSender(privateKey) {
  if (!privateKey) return async () => { throw new Error('알림 설정 없음'); };
  const webpush = createRequire(import.meta.url)('web-push');
  webpush.setVapidDetails('https://github.com/notam-traffic', VAPID_PUBLIC, privateKey);
  return (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = process.env;
  const push = pushConfig(env);
  const r = await runCollection(
    { store: gitBranchStore({ pushUrl: env.GH_PUSH_URL }), http: fetch,
      sendPush: webPushSender(push && push.vapidPrivateKey), now: Date.now, log: console.log },
    { locations: readLocations(readFileSync(new URL('../notam-locations.txt', import.meta.url), 'utf8')),
      push, testPush: env.TEST_PUSH === 'true' });
  for (const e of r.errors) console.error('오류:', e);
  const code = exitCodeOf(r.outcome);
  if (r.outcome === 'no-notams') console.log('::warning::FAA에서 NOTAM을 받지 못함 — 기존 데이터 유지');
  else if (code) console.log(`::error::${r.outcome === 'save-failed' ? '저장 실패' : r.outcome === 'invalid' ? '수집 결과 형식 오류 — 저장 안 함' : '직전 수집본(notam-data)을 받지 못함 — 덮어쓰지 않고 중단'}`);
  console.log(`결과: ${r.outcome}`);
  process.exit(code);
}
