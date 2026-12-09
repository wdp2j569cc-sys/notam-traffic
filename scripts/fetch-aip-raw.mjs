// 개발용: 현행 eAIP 장 HTML을 폴더에 저장 (파서 수정·fixture 녹화용). 운영 갱신은 aip-update.mjs
// 사용: node scripts/fetch-aip-raw.mjs <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { httpEaipSource } from './aip-update.mjs';
import { pickCandidates } from './aip-run.mjs';
import { SECTIONS } from './parse-aip.mjs';

const out = process.argv[2] || 'aip-raw';
mkdirSync(out, { recursive: true });
const src = httpEaipSource();
const cands = pickCandidates(await src.listPackages(), Date.now());
let pkg = null;
for (const d of cands) { const t = await src.chapter(d, '3.1'); if (t) { pkg = d; break; } }
if (!pkg) { console.error('발효된 패키지 없음'); process.exit(1); }
for (const s of SECTIONS) { const t = await src.chapter(pkg, s); if (t) writeFileSync(`${out}/KR-ENR-${s}.html`, t); }
console.log(`${pkg} → ${out}`);
