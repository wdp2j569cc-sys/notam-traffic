// 콘텐츠 보안 정책(CSP): 화면 글 속 코드가 다시 들어오지 않았는지, 앱이 쓰는 서버가 정책에 있는지
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const PAGES = ['index.html', 'worker-copy.html'];
const JS = ['app.js', 'lock.js', 'secure-core.js', 'notam.js', 'nearby-core.js', 'sections.js', 'feed.js', 'traffic-core.js', 'traffic.js', 'worker-copy.js'];
const policy = html => Object.fromEntries((html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] || '')
  .split(';').map(s => s.trim().split(/\s+/)).filter(a => a[0]).map(([k, ...v]) => [k, v]));

test('CSP: 두 화면 모두 정책이 있고 스크립트는 자기 파일만', () => {
  for (const f of PAGES) {
    const html = read(f), p = policy(html);
    assert.deepEqual(p['script-src'], ["'self'"], f);
    assert.deepEqual(p['default-src'], ["'none'"], f);
    assert.ok(html.indexOf('Content-Security-Policy') < html.search(/<(script|style|link)\b/), f + ': 정책이 스크립트보다 먼저');
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), f + ': 글 속 <script> 없음');
  }
});
test('CSP: 화면 글 속 onclick 같은 코드가 없음 (data-act 로)', () => {
  for (const f of [...PAGES, ...JS]) assert.ok(!/[\s"'`]on(click|load|error|change|input|submit|touch\w+|pointer\w+)="/.test(read(f)), f);
  const app = read('app.js'), used = new Set([...app.matchAll(/data-act="(\w+)"/g)].map(m => m[1]));
  const table = app.match(/const ACTS = \{([\s\S]*?)\n\};/)[1];
  assert.ok(used.size >= 7);
  for (const a of used) assert.ok(new RegExp(`\\b${a}: `).test(table), 'ACTS 에 없음: ' + a);
});
test('CSP: 항공기 · NOTAM 서버가 connect-src 에 있음', () => {
  const c = policy(read('index.html'))['connect-src'];
  for (const f of ['traffic-core.js', 'feed.js', 'app.js']) for (const [, host] of read(f).matchAll(/(https:\/\/(?:api\.|opendata\.|opensky|raw\.)[\w.-]+)/g)) assert.ok(c.includes(host), `${f}: ${host}`);
});
