// 데이터 브랜치(notam-data, aip-data) 저장소 어댑터: 브랜치 하나 = 커밋 하나(강제 push)
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';

const git = (args, opts = {}) => spawnSync('git', args, Object.assign({ encoding: 'utf8' }, opts));
const NOTAM_FILES = { notamsJson: 'notams.json', notifiedJson: 'notified.json' };

/**
 * files: { 키: 파일이름 } — load()는 { 키: 내용|null }, save({ 키: 내용 })은 비어 있지 않은 값만 기록.
 * load: 브랜치가 없으면 null, 있는데 3번 시도해도 못 받으면 throw.
 * gzip: 이 이름의 파일은 같은 내용의 <이름>.gz 도 함께 기록. Cloudflare Worker 보관 작업이 압축하지 않고 그대로 KV에 넣도록
 *       (Worker 무료 요금제 CPU 10 ms 한도, worker/relay.src.js archiveData)
 */
export function gitBranchStore({ pushUrl, remote = 'origin', branch = 'notam-data', files = NOTAM_FILES, message = 'NOTAM', gzip = ['notams.json', 'aip.json'], wait = sleep }) {
  const exists = () => git(['ls-remote', '--exit-code', '-q', remote, branch]).status;   // 0 있음, 2 없음, 그 밖 오류
  return {
    async load() {
      let rc = exists();
      if (rc === 2) { console.log(`${branch} 브랜치 없음 — 처음부터 시작`); return null; }
      for (let n = 1; n <= 3; n++) {
        if (rc === 0 && git(['fetch', '-q', '--depth=1', remote, branch]).status === 0) {
          const show = f => { const r = git(['show', 'FETCH_HEAD:' + f]); return r.status === 0 ? r.stdout : null; };
          return Object.fromEntries(Object.entries(files).map(([k, f]) => [k, show(f)]));
        }
        if (n < 3) { await wait(n * 10000); rc = exists(); if (rc === 2) break; }
      }
      throw new Error(`${branch} 브랜치를 받지 못함`);
    },
    async save(values) {
      if (!pushUrl) throw new Error('GH_PUSH_URL 없음');
      const dir = mkdtempSync(join(tmpdir(), branch + '-'));
      try {
        for (const [k, f] of Object.entries(files)) if (values[k]) {
          writeFileSync(join(dir, f), values[k]);
          if (gzip.includes(f)) writeFileSync(join(dir, f + '.gz'), gzipSync(values[k], { level: 9 }));
        }
        const run = (args) => { const r = git(args, { cwd: dir }); if (r.status !== 0) throw new Error(`git ${args[0]} 실패`); };  // 토큰이 든 주소는 출력하지 않음
        run(['init', '-q', '-b', branch]);
        run(['add', '-A']);
        run(['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
          'commit', '-q', '-m', `${message} ${new Date().toISOString().slice(0, 16)}Z`]);
        run(['push', '-q', '-f', pushUrl, branch]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  };
}
