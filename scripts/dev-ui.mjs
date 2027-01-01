// 개발용: 화면 점검 서버 (배포되지 않는 로컬 전용). 데모/최악/없음/1건/대량 데이터를 바꿔 가며 본다.
// 사용: node scripts/dev-ui.mjs [포트=8770] → http://localhost:8770/?data=dev-data/worst.json
// 데이터는 앱의 원래 입구(?data= → FEED.refresh)로 들어간다. 화면 아래의 전환 버튼은 이 서버가 index.html에 끼워 넣을 뿐,
// 저장소의 index.html에는 없다. 모든 NOTAM은 가짜(시험용)이며, 기준 위치는 37.45N 126.45E 근처를 가정한다.
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { assembleAip, SECTIONS } from './parse-aip.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const STATES = { demo: '데모', worst: '최악', empty: '주변 없음', one: '1건', huge: '1,200건', zero: '0건 파일' };

// ───────── 가짜 NOTAM ─────────
const pad = n => String(n).padStart(2, '0');
const ts = ms => { const d = new Date(ms); return `${pad(d.getUTCFullYear() % 100)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`; };
const H = 3600e3, D = 24 * H;
function notam({ id, q = 'QRDCA', lim = '000/100', at = '3727N12627E005', a = 'RKRR', b = -D, c = 10 * D, est = false, perm = false, d, e, f, g, kind = 'NOTAMN', ref }) {
  const now = Date.now();
  return [`${id} ${kind}${ref ? ' ' + ref : ''}`, `Q)RKRR/${q}/IV/BO/W/${lim}/${at}`,
    `A)${a} B)${ts(now + b)} C)${perm ? 'PERM' : ts(now + c) + (est ? 'EST' : '')}`, d && `D)${d}`, `E)${e}`, f && `F)${f} G)${g}`]
    .filter(Boolean).join('\r\n');
}
const demo = () => [
  notam({ id: 'D1001/26', e: 'TEMPO DANGER AREA ACT\r\nA CIRCLE RADIUS 1NM CENTERED ON 372700N1262700E', f: 'SFC', g: '1000FT AMSL' }),
  notam({ id: 'A1002/26', q: 'QMRLC', a: 'RKSI', at: '3728N12626E005', e: 'RWY 15L/33R CLSD DUE TO MAINT' }),
  notam({ id: 'D1003/26', d: '0000-0600', e: 'UAV FLT WILL TAKE PLACE\r\nWI 1NM OF 372500N1262500E', f: 'SFC', g: '400FT AGL' })
];
const worst = () => [
  // 띄어쓰기 없는 좌표 줄 (실제 NOTAM에 흔함)
  notam({ id: 'D2001/26', e: 'TEMPO RESTRICTED AREA ACT WI 372700N1262700E-372900N1263300E-373400N1263500E-373600N1262900E-373100N1262400E-372700N1262700E(BOUNDED BY STRAIGHT LINES CONNECTING THE POINTS)', f: 'SFC', g: 'FL200' }),
  // 비행장 12곳, 교체(NOTAMR)·EST·AGL·긴 D) 일정
  notam({ id: 'A2002/26', kind: 'NOTAMR', ref: 'A1999/26', q: 'QFAXX', a: 'RKSI RKSS RKSM RKSO RKSW RKSG RKTH RKPK RKPC RKJJ RKNY RKTU', est: true, c: -2 * H,
    d: 'MON-FRI 0000-0800 2300-2359, SAT 0100-0500 1300-1700 2200-2359, SUN 0000-0300 1500-2100, DEC 24 25 31 H24', e: 'AD OPR HR CHANGED. SEE INDIVIDUAL AD NOTAM FOR DETAILS', f: 'SFC', g: '500FT AGL' }),
  // 긴 URL
  notam({ id: 'B2003/26', q: 'QXXXX', e: 'REF HTTPS://AIM.KOCA.GO.KR/EAIPPUB/PACKAGE/2026-12-10-AIRAC/HTML/EAIP/KR-ENR-5.1-EN-GB.HTML#ENR-5.1-RESTRICTED-AREAS-AMENDMENT-AIRAC-2026-13' }),
  // 해석할 수 없는 일정
  notam({ id: 'D2004/26', d: 'SR-SS EXC HOL AND WHEN WX PERMITS, COORD WITH INCHEON ACC 1 HR PRIOR', e: 'GLIDER FLT', f: 'SFC', g: '3000FT AMSL' }),
  // 아주 긴 본문
  notam({ id: 'C2005/26', q: 'QARAU', perm: true, e: Array.from({ length: 18 }, (_, i) => `${i + 1}.ATS ROUTE SEGMENT Y${700 + i} BTN WAYPOINT ${'ABCDEFGHIJKLMNOPQRS'[i]}ANKO AND ${'ABCDEFGHIJKLMNOPQRS'[i]}EKSO NOT AVBL DUE TO MIL ACT, TRAFFIC WILL BE RE-ROUTED VIA Z${80 + i}.`).join('\r\n') }),
  // 한 글자 수준의 짧은 값
  notam({ id: 'Z1/26', q: 'QOBCE', a: 'RKSI', at: '3727N12627E001', e: 'NIL' })
];
const huge = () => Array.from({ length: 1200 }, (_, i) => notam({ id: `D${3000 + i}/26`, at: `37${pad(20 + (i % 15))}N126${pad(20 + (i % 17))}E00${1 + (i % 9)}`,
  e: `TEMPO DANGER AREA ${i + 1} ACT WI ${1 + (i % 5)}NM OF 37${pad(20 + (i % 15))}00N126${pad(20 + (i % 17))}00E`, f: 'SFC', g: `${1 + (i % 9)}000FT AMSL`, b: -D + (i % 48) * H }));

function feed(state) {
  // empty = 전국 수집본은 있으나 기준 주변엔 없음(제주). zero = 0건 파일(형식 검사에서 거부되는 경우)
  const far = () => [notam({ id: 'D1101/26', at: '3330N12630E005', a: 'RKPC', e: 'TEMPO DANGER AREA ACT\r\nA CIRCLE RADIUS 1NM CENTERED ON 333000N1263000E', f: 'SFC', g: '1000FT AMSL' }),
    notam({ id: 'A1102/26', q: 'QMRLC', a: 'RKPC', at: '3331N12629E005', e: 'RWY 07/25 CLSD DUE TO MAINT' })];
  const n = { demo, worst, empty: far, one: () => demo().slice(0, 1), huge, zero: () => [] }[state]();
  const out = { updated: new Date(Date.now() - (state === 'worst' ? 3 * H : 5 * 60e3)).toISOString(), source: 'DEV FAKE',
    locations: ['RKRR', 'RKSI', 'RKSS'], failedLocations: [], reused: 0, count: n.length, errors: [], notams: n };
  if (state === 'worst') { out.failedLocations = ['RKPC', 'RKPK', 'RKJJ', 'RKNY', 'RKTU', 'RKTH', 'RKSO']; out.errors = ['RKPC: HTTP 503 Service Temporarily Unavailable (FAA NOTAM Search gateway timeout after 30000 ms)']; }
  return out;
}
let aipCache = null;
function aip() {
  if (aipCache) return aipCache;
  const dir = join(ROOT, 'tests/fixtures/eaip'), pkg = readdirSync(dir).filter(x => /^20\d\d/.test(x)).sort().pop();   // 최신 녹화본
  const ch = Object.fromEntries(SECTIONS.map(s => [s, readFileSync(join(dir, pkg, `KR-ENR-${s}.html`), 'utf8')]));
  return (aipCache = { package: pkg, effective: pkg.slice(0, 10), generated: new Date().toISOString(), source: 'tests/fixtures/eaip', ...assembleAip(ch) });
}

// ───────── 전환 버튼 (이 서버가 끼워 넣음) ─────────
const TOGGLE = `<div id="devData" style="position:fixed;left:50%;bottom:calc(8px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:9999;
display:flex;gap:2px;padding:3px;background:#d0d4d9;border-radius:10px;font:12px -apple-system,system-ui,sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.3)">
${Object.entries(STATES).map(([k, v]) => `<a href="?data=dev-data/${k}.json" data-k="${k}" style="padding:5px 8px;border-radius:7px;color:#222;text-decoration:none">${v}</a>`).join('')}</div>
<script src="/dev-toggle.js"></script>`;
// 인라인 <script>는 index.html의 CSP(script-src 'self')에 막히므로 따로 파일로 내보낸다
const TOGGLE_JS = `(()=>{const k=(new URLSearchParams(location.search).get('data')||'dev-data/demo.json').replace(/^dev-data\\/|\\.json$/g,'');
document.querySelectorAll('#devData a').forEach(a=>{if(a.dataset.k===k)a.style.background='#fff'});})();`;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
export function handler(req, res) {
  const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname);
  const send = (code, body, type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  const m = p.match(/^\/dev-data\/(\w+)\.json$/);
  if (m && STATES[m[1]]) return send(200, JSON.stringify(feed(m[1])), TYPES['.json']);
  if (p === '/notams.json') return send(200, JSON.stringify(feed('demo')), TYPES['.json']);
  if (p === '/aip.json') return send(200, JSON.stringify(aip()), TYPES['.json']);
  if (p === '/dev-toggle.js') return send(200, TOGGLE_JS, TYPES['.js']);
  if (p === '/sw.js') return send(404, '');                       // 개발 중 캐시 혼선 방지
  const f = normalize(join(ROOT, p === '/' ? 'index.html' : p));
  if (!f.startsWith(ROOT) || !existsSync(f) || !statSync(f).isFile()) return send(404, 'not found');
  let body = readFileSync(f);
  if (f.endsWith('index.html')) body = String(body).replace('</body>', TOGGLE + '</body>');
  send(200, body, TYPES[extname(f)] || 'application/octet-stream');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = +process.argv[2] || 8770;
  createServer(handler).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/?data=dev-data/worst.json  (상태: ${Object.keys(STATES).join(', ')})`));
}
