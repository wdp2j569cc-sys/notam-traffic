// Cloudflare 배포 묶음 만들기
// 출력: cloudflare/out/relay-worker.js (Worker에 붙여넣을 한 파일), cloudflare/out/site/ (Pages에 올릴 앱 파일), cloudflare/out/notam-app.zip
// 사용: node scripts/build-cloudflare.mjs [aip.json 경로]
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { readLocations } from './fetch-notams.mjs';
const root = new URL('..', import.meta.url).pathname;
const out = root + 'cloudflare/out';
rmSync(out, { recursive: true, force: true });
mkdirSync(out + '/site', { recursive: true });

// 1) Worker: 템플릿 + 수집 핵심 코드 + 위치지시자
const src = readFileSync(root + 'scripts/fetch-notams.mjs', 'utf8');
const core = src.slice(src.indexOf('// @@CORE-START'), src.indexOf('// @@CORE-END')).replace(/^export /gm, '');
const locations = readLocations(readFileSync(root + 'notam-locations.txt', 'utf8'));
const build = new Date().toISOString().slice(0, 16) + 'Z';
const worker = readFileSync(root + 'cloudflare/worker-template.js', 'utf8')
  .replace('/*@@CORE@@*/', core).replace('/*@@LOCATIONS@@*/', JSON.stringify(locations)).replace('/*@@BUILD@@*/', build);
writeFileSync(out + '/relay-worker.js', worker);

// 2) 앱 파일 (GitHub 전용 파일 제외)
const files = ['index.html', 'app.js', 'lock.js', 'notam.js', 'nearby-core.js', 'traffic.js', 'sw.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-512.png'];
for (const f of files) cpSync(root + f, out + '/site/' + f);
cpSync(root + 'vendor', out + '/site/vendor', { recursive: true });
const aip = process.argv[2] || root + 'cloudflare/aip.json';
if (!existsSync(aip)) throw new Error('aip.json 없음: ' + aip);
cpSync(aip, out + '/site/aip.json');
// Pages 헤더: 앱 파일은 항상 새로 확인
writeFileSync(out + '/site/_headers', '/*\n  Cache-Control: no-cache\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n');
execFileSync('zip', ['-qr', '../notam-app.zip', '.'], { cwd: out + '/site' });
console.log(`완료: build ${build}\n - ${out}/relay-worker.js (${Math.round(worker.length / 1024)}KB)\n - ${out}/notam-app.zip`);
