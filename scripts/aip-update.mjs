// GitHub Actions(aip-update.yml)가 실행하는 eAIP 갱신 1회 진입점. 반복·자기 재실행 없음.
// 환경변수: GH_PUSH_URL(aip-data 푸시 주소, 토큰 포함)
import { runAipUpdate } from './aip-run.mjs';
import { gitBranchStore } from './git-store.mjs';

const BASE = 'https://aim.koca.go.kr/eaipPub/Package/';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const INDEX_PAGES = [BASE + 'history-en-GB.html', BASE, 'https://aim.koca.go.kr/eaipPub/', BASE + 'index.html',
  'https://aim.koca.go.kr/aim/viewCatalog.do?gubun=2'];

/** AIM Korea eAIP 원문 HTML 어댑터. 실패는 null (예외 없음) */
export function httpEaipSource({ fetch: f = fetch, log = console.log, timeoutMs = 30000 } = {}) {
  const get = async url => {
    try {
      const r = await f(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      const t = await r.text();
      log(`${r.status} ${t.length}B ${url}`);
      return r.ok ? t : null;
    } catch (e) { log(`ERR ${url} ${e.cause ? e.cause.code || e.cause.message : e.message}`); return null; }
  };
  return {
    async listPackages() {
      const pages = await Promise.all(INDEX_PAGES.map(get));
      return [...new Set(pages.filter(Boolean).join('\n').match(/20\d\d-\d\d-\d\d(?:-AIRAC)?/g) || [])].sort();
    },
    chapter: (pkg, sec) => get(`${BASE}${pkg}/html/eAIP/KR-ENR-${sec}-en-GB.html`)
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await runAipUpdate({
    source: httpEaipSource(),
    store: gitBranchStore({ pushUrl: process.env.GH_PUSH_URL, branch: 'aip-data', files: { aipJson: 'aip.json' }, message: 'eAIP' }),
    now: Date.now, log: console.log
  });
  for (const w of r.warnings) console.log('::warning::' + w);
  for (const e of r.errors) console.log('::error::' + e);
  console.log(`결과: ${r.outcome}${r.package ? ` · ${r.package} (발효 ${r.effective})` : ''}${r.counts ? ' · ' + JSON.stringify(r.counts) : ''}`);
  process.exit(r.exitCode);
}
