// worker/relay.src.js + traffic-core.js + feed.js → worker/traffic-worker.js (Cloudflare에 붙여넣는 단일 파일)
// 사용: node scripts/build-worker.mjs        (생성)
//       node scripts/build-worker.mjs --check (커밋된 파일이 최신인지 확인, 아니면 exit 1)
import { readFileSync, writeFileSync } from 'node:fs';

const at = p => new URL('../' + p, import.meta.url);
const MARK = '//@@TRAFFIC_CORE@@', MARK_FEED = '//@@FEED@@';
export const OUT = at('worker/traffic-worker.js');

export function buildWorker() {
  const src = readFileSync(at('worker/relay.src.js'), 'utf8'), core = readFileSync(at('traffic-core.js'), 'utf8'), feed = readFileSync(at('feed.js'), 'utf8');
  for (const m of [MARK, MARK_FEED]) if (src.split(m).length !== 2) throw new Error('relay.src.js 에 ' + m + ' 가 정확히 1번 있어야 함');
  const banner = '// ⚠︎ 자동 생성 파일 — 직접 고치지 마세요. worker/relay.src.js·traffic-core.js·feed.js 를 고친 뒤 node scripts/build-worker.mjs\n';
  const wrap = (name, code) => `// ── ${name} 시작 ──\n${code.trimEnd()}\n// ── ${name} 끝 ──`;
  return banner + src.replace(MARK, () => wrap('traffic-core.js', core)).replace(MARK_FEED, () => wrap('feed.js', feed));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = buildWorker();
  if (process.argv.includes('--check')) {
    const same = readFileSync(OUT, 'utf8') === out;
    console.log(same ? 'worker/traffic-worker.js 최신' : 'worker/traffic-worker.js 가 낡음 — node scripts/build-worker.mjs 실행 필요');
    process.exit(same ? 0 : 1);
  }
  writeFileSync(OUT, out);
  console.log('생성: worker/traffic-worker.js (' + out.split('\n').length + '줄)');
}
