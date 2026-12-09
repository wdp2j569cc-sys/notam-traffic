// worker/traffic-worker.js 는 relay.src.js + traffic-core.js 로 생성됨 — 낡은 파일·정규화 차이를 잡음
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildWorker, OUT } from '../scripts/build-worker.mjs';
const C = createRequire(import.meta.url)('../traffic-core.js');

test('생성된 Worker 파일이 최신 (relay.src.js·traffic-core.js 수정 후 node scripts/build-worker.mjs)', () => {
  assert.equal(readFileSync(OUT, 'utf8'), buildWorker());
});
test('Worker /traffic 응답이 앱과 같은 정규화 규칙 (hex 소문자·ground·alt 대체)', async () => {
  const W = (await import('../worker/traffic-worker.js')).default;
  const raw = [{ hex: 'ABC', flight: 'T1 ', lat: 36.5, lon: 127.2, alt: 1500, ground: false, baro_rate: 300 }, { hex: 'DEF', lat: 36.5, lon: 127.2, alt_baro: 'ground' }];
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ac: raw }) });
  try {
    const res = await W.fetch(new Request('https://relay.test/traffic?lat=36.5&lon=127.2&r=11'), {}, {});
    const j = await res.json();
    assert.deepEqual(j.aircraft, C.normalize.readsb(raw, 'adsb.lol'));
    assert.deepEqual(j.aircraft.map(a => [a.hex, a.alt, a.ground]), [['abc', 1500, false], ['def', 0, true]]);
  } finally { globalThis.fetch = real; }
});
