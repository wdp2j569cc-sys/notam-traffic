// eAIP(AIM Korea) 원문 HTML 내려받기 → 출력 폴더에 저장 (파서 개발·갱신용)
// 사용: node scripts/fetch-aip-raw.mjs <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
const out = process.argv[2] || 'aip-raw';
mkdirSync(out, { recursive: true });
const BASE = 'https://aim.koca.go.kr/eaipPub/Package/';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const log = [];
async function get(url, file) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*' }, redirect: 'follow' });
    const buf = Buffer.from(await r.arrayBuffer());
    log.push(`${r.status} ${buf.length}B ${url} -> ${r.url}`);
    if (file && r.ok) writeFileSync(`${out}/${file}`, buf);
    return r.ok ? buf.toString('utf8') : null;
  } catch (e) { log.push(`ERR ${url} ${e.cause ? e.cause.code || e.cause.message : e.message}`); return null; }
}
// 1) 패키지 목록 찾기
const idx = [];
for (const [u, f] of [[BASE + 'history-en-GB.html', 'history-en-GB.html'], [BASE, 'package-root.html'],
  ['https://aim.koca.go.kr/eaipPub/', 'eaippub-root.html'], [BASE + 'index.html', 'package-index.html'],
  ['https://aim.koca.go.kr/aim/viewCatalog.do?gubun=2', 'catalog.html']]) {
  const t = await get(u, f); if (t) idx.push(t);
}
const dates = [...new Set(idx.join('\n').match(/20\d\d-\d\d-\d\d(?:-AIRAC)?/g) || [])].sort();
log.push('package dates found: ' + dates.slice(-15).join(' '));
// 2) 발효된 패키지 중 가장 최근 것. "YYYY-MM-DD-AIRAC" 폴더는 발효일(AIRAC 목요일) 전날 날짜로 붙어 있어 하루 뒤부터 사용
//    오래된 패키지(75일 초과)나 임의의 옛 패키지로 대체하지 않음 — 못 받으면 실패로 끝내 기존 데이터를 유지
const effOf = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) + (/AIRAC/.test(d) ? 864e5 : 0);
const nowMs = Date.now();
const cands = dates.filter(d => effOf(d) <= nowMs && nowMs - effOf(d) < 75 * 864e5).sort((a, b) => effOf(b) - effOf(a)).slice(0, 3);
let pkg = null;
for (const d of cands) {
  const t = await get(`${BASE}${d}/html/eAIP/KR-ENR-3.1-en-GB.html`, null);
  if (t) { pkg = d; break; }
}
log.push('using package: ' + pkg);
const REQUIRED = ['2.1', '3.1', '3.3', '5.1', '5.2'];
const missing = [];
if (pkg) {
  log.push('effective: ' + new Date(effOf(pkg)).toISOString().slice(0, 10));
  for (const s of ['2.1', '2.2', '3.1', '3.2', '3.3', '3.5', '4.1', '4.4', '5.1', '5.2', '5.3', '5.5', '5.6']) {
    let t = await get(`${BASE}${pkg}/html/eAIP/KR-ENR-${s}-en-GB.html`, `KR-ENR-${s}.html`);
    if (!t) t = await get(`${BASE}${pkg}/html/eAIP/KR-ENR-${s}-en-GB.html`, `KR-ENR-${s}.html`); // 한 번 재시도
    if (!t && REQUIRED.includes(s)) missing.push(s);
  }
  await get(`${BASE}${pkg}/html/index-en-GB.html`, 'pkg-index-en-GB.html');
  await get(`${BASE}${pkg}/html/eAIP/KR-menu-en-GB.html`, 'pkg-menu-en-GB.html');
}
if (missing.length) log.push('필수 장 다운로드 실패: ENR ' + missing.join(', '));
writeFileSync(`${out}/_log.txt`, log.join('\n') + '\n');
console.log(log.join('\n'));
if (!pkg) { console.error('발효된 eAIP 패키지를 받지 못했습니다 — 기존 데이터 유지'); process.exit(1); }
if (missing.length) { console.error('필수 장을 받지 못했습니다 — 기존 데이터 유지'); process.exit(1); }
