// 개발용: eAIP 원문 HTML → 테스트 fixture(tests/fixtures/eaip/<pkg>/). 파서가 읽는 표만 남기고 줄인다.
// 사용: node scripts/trim-aip-fixture.mjs <원문폴더> <패키지>
//   원문은 수동 워크플로(aip-fixture.yml)가 aip-raw 브랜치에 올린 것(fetch-aip-raw.mjs 결과).
// 줄인 결과가 원문과 똑같이 해석되는지 확인하고, 다르면 아무것도 쓰지 않는다. expected.json(고정값)도 함께 쓴다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { assembleAip, countsOf, SECTIONS, topLevel } from './parse-aip.mjs';

// 파서가 보는 class 이름 (그 외 class·속성은 지움)
const KEEP_CLASS = /^(Amdt\w*|Table-row-type-\d|Route-designator|Upper|Lower)$/;

/** 최상위 표만, 쓰는 class 외 속성 제거, 꾸밈 태그(class 없는 span·strong 등) 풀기, 태그 사이 공백 제거 */
export function trimChapter(html) {
  return topLevel(html, 'table').map(t => `<table${t.attrs}>${t.inner}</table>`).join('\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<([a-zA-Z][\w-]*)\b([^>]*?)(\/?)>/g, (m, tag, attrs, sc) => {
      const keep = ((attrs.match(/\bclass="([^"]*)"/) || [, ''])[1]).split(/\s+/).filter(c => KEEP_CLASS.test(c));
      return `<${tag}${keep.length ? ` class="${keep.join(' ')}"` : ''}${sc}>`;
    })
    .replace(/<(span|strong|em|b|i|a|font|u|cite|sup|sub)>([^<]*)<\/\1>/gi, '$2')
    .replace(/<(col|colgroup)\b[^>]*>(?:<\/\1>)?/gi, '')
    .replace(/>\s+</g, '><')
    .replace(/[ \t]*\n[ \t\n]*/g, '\n');
}

/** 유형별 결과 요약값 — 어디가 바뀌었는지 유형 단위로 보이게 */
export function digestsOf(d) {
  const h = v => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
  const out = {};
  for (const k of ['conv', 'rnav']) out['ROUTE:' + k] = h(d.routes.filter(r => r.kind === k));
  for (const t of [...new Set(d.airspaces.map(a => a.type))].sort()) out[t] = h(d.airspaces.filter(a => a.type === t));
  return out;
}

// 대표로 값 전체를 고정할 공역·항로 (두 원, 군사분계선 근사, 원, 호 근사, TMA, 첫 줄 좌표 CATA, UA 원, MOA / RNAV·재래식)
const REP_AIRSPACES = ['RK P73', 'RK P518', 'RK R17', 'RK R155B', 'Seoul TMA T 01', 'Seoul TMA T 07', 'CATA 1', '(UA 2)', 'MOA 2H'];
const REP_ROUTES = ['L512', 'A582'];
export const routeSummary = r => ({ kind: r.kind, spec: r.spec, points: r.points.map(p => p.name), firstSeg: r.segs[0] });

/** expected.json 내용 (녹화 당시 해석 결과). 사람이 원문과 대조해 확인한 뒤 커밋 */
export function expectedOf(pkg, d) {
  const pick = (list, ids, f = x => x) => Object.fromEntries(ids.map(i => [i, list.find(x => x.id === i)]).filter(([, x]) => x).map(([i, x]) => [i, f(x)]));
  return {
    package: pkg, note: 'assembleAip 결과 고정값. 파서를 바꿔 값이 달라지면 원문(fixture)과 대조해 맞는 쪽으로 고친다.',
    counts: countsOf(d), digests: digestsOf(d), routeIds: d.routes.map(r => r.id),
    airspaces: pick(d.airspaces, REP_AIRSPACES), routes: pick(d.routes, REP_ROUTES, routeSummary)
  };
}

const read = dir => Object.fromEntries(SECTIONS.map(s => {
  try { return [s, readFileSync(`${dir}/KR-ENR-${s}.html`, 'utf8')]; } catch { return [s, null]; }
}));

if (import.meta.url === `file://${process.argv[1]}`) {
  const [src, pkg] = process.argv.slice(2);
  if (!src || !/^20\d\d-\d\d-\d\d(-AIRAC)?$/.test(pkg || '')) { console.error('사용: node scripts/trim-aip-fixture.mjs <원문폴더> <패키지>'); process.exit(2); }
  const raw = read(src);
  const trimmed = Object.fromEntries(Object.entries(raw).map(([s, h]) => [s, h && trimChapter(h)]));
  const a = JSON.stringify(assembleAip(raw)), b = JSON.stringify(assembleAip(trimmed));
  if (a !== b) { console.error('줄인 결과가 원문과 다르게 해석됨 — 중단'); process.exit(1); }
  const out = new URL(`../tests/fixtures/eaip/${pkg}/`, import.meta.url).pathname;
  mkdirSync(out, { recursive: true });
  for (const [s, h] of Object.entries(trimmed)) if (h) writeFileSync(`${out}KR-ENR-${s}.html`, h + '\n');
  writeFileSync(`${out}expected.json`, JSON.stringify(expectedOf(pkg, JSON.parse(b)), null, 1) + '\n');
  const before = Object.values(raw).reduce((n, h) => n + (h ? h.length : 0), 0);
  const after = Object.values(trimmed).reduce((n, h) => n + (h ? h.length : 0), 0);
  console.log(`${pkg}: ${before}B → ${after}B · ${JSON.stringify(countsOf(JSON.parse(b)))} → ${out}`);
}
