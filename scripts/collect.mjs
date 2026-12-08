// GitHub Actions(notam-fetch.yml)가 실행하는 수집 1회 진입점. 반복·자기 재실행 없음.
// 환경변수: GH_PUSH_URL(notam-data 푸시 주소, 토큰 포함), PUSH_TARGETS·VAPID_PRIVATE_KEY(선택), TEST_PUSH(true면 시험 알림)
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { runCollection, exitCodeOf } from './collection-run.mjs';
import { readLocations } from './fetch-notams.mjs';
import { VAPID_PUBLIC } from './notify.mjs';

const BRANCH = 'notam-data';
const git = (args, opts = {}) => spawnSync('git', args, Object.assign({ encoding: 'utf8' }, opts));

/** notam-data 브랜치 저장소: 없으면 null, 있는데 3번 시도해도 못 받으면 throw */
export function gitBranchStore({ pushUrl, remote = 'origin', branch = BRANCH, wait = sleep }) {
  const exists = () => git(['ls-remote', '--exit-code', '-q', remote, branch]).status;   // 0 있음, 2 없음, 그 밖 오류
  return {
    async load() {
      let rc = exists();
      if (rc === 2) { console.log(`${branch} 브랜치 없음 — 처음부터 시작`); return null; }
      for (let n = 1; n <= 3; n++) {
        if (rc === 0 && git(['fetch', '-q', '--depth=1', remote, branch]).status === 0) {
          const show = f => { const r = git(['show', 'FETCH_HEAD:' + f]); return r.status === 0 ? r.stdout : null; };
          return { notamsJson: show('notams.json'), notifiedJson: show('notified.json') };
        }
        if (n < 3) { await wait(n * 10000); rc = exists(); if (rc === 2) break; }
      }
      throw new Error(`${branch} 브랜치를 받지 못함`);
    },
    async save({ notamsJson, notifiedJson }) {
      if (!pushUrl) throw new Error('GH_PUSH_URL 없음');
      const dir = mkdtempSync(join(tmpdir(), 'notam-data-'));
      try {
        writeFileSync(join(dir, 'notams.json'), notamsJson);
        if (notifiedJson) writeFileSync(join(dir, 'notified.json'), notifiedJson);
        const run = (args) => { const r = git(args, { cwd: dir }); if (r.status !== 0) throw new Error(`git ${args[0]} 실패`); };  // 토큰이 든 주소는 출력하지 않음
        run(['init', '-q', '-b', branch]);
        run(['add', '-A']);
        run(['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
          'commit', '-q', '-m', `NOTAM ${new Date().toISOString().slice(0, 16)}Z`]);
        run(['push', '-q', '-f', pushUrl, branch]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  };
}

/** PUSH_TARGETS·VAPID_PRIVATE_KEY → 알림 설정 (없거나 형식 오류면 null = 알림 건너뜀) */
export function pushConfig(env) {
  if (!env.PUSH_TARGETS || !env.VAPID_PRIVATE_KEY) { console.log('알림 설정 없음 — 알림은 건너뜀'); return null; }
  try {
    const t = JSON.parse(env.PUSH_TARGETS);
    return { targets: Array.isArray(t) ? t : [t], vapidPrivateKey: env.VAPID_PRIVATE_KEY };
  } catch (e) { console.error('PUSH_TARGETS JSON 형식 오류 — 알림은 건너뜀:', e.message); return null; }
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
  else if (code) console.log(`::error::${r.outcome === 'save-failed' ? '저장 실패' : '직전 수집본(notam-data)을 받지 못함 — 덮어쓰지 않고 중단'}`);
  console.log(`결과: ${r.outcome}`);
  process.exit(code);
}
