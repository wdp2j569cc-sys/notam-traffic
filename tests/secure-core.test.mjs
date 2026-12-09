// 보안 저장소(secure-core.js): 금고·키 선언·공유 링크·푸시 식별 — 메모리 저장소, 낮은 반복 횟수(시험 전용)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../secure-core.js');
const { targetId: nodeTargetId, VAPID_PUBLIC } = await import('../scripts/notify.mjs');

const PW = 'Str0ng!Passw0rd#', PW2 = 'An0ther#Good!Pass';
const FAST = { iterations: 1000, test: true, debounceMs: 0 };
function mem(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, failSet: false, getItem: k => (m.has(k) ? m.get(k) : null), removeItem: k => { m.delete(k); },
    setItem(k, v) { if (this.failSet) throw new Error('QuotaExceededError'); m.set(k, String(v)); } };
}
const sub = globalThis.crypto.subtle, te = new TextEncoder();
const b64 = u8 => Buffer.from(u8).toString('base64');
/** 예전 lock.js 방식 그대로 만든 금고 (호환 확인용) */
async function oldVault(pw, data, iter) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await sub.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await sub.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await sub.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(data))));
  return JSON.stringify({ v: 1, iter, salt: b64(salt), iv: b64(iv), ct: b64(ct) });
}

test('민감 값은 저장소에 평문으로 남지 않고, 다시 열면 그대로', async () => {
  const st = mem();
  assert.equal(S.status(st), 'none');
  const v = await S.create(st, PW, FAST);
  v.set('nn_ref', { name: '시험장 알파', pts: [{ lat: 36.123, lon: 127.456 }] }); v.set('nn_map', false);
  await v.flush();
  assert.equal(S.status(st), 'locked');
  const raw = [...st.m.values()].join('|');
  assert.ok(!raw.includes('시험장') && !raw.includes('36.123') && !st.m.has('nn_ref'));
  assert.equal(st.getItem('nn_map'), 'false');                     // 평문 키는 평문
  const v2 = await S.unlock(st, PW, FAST);
  assert.equal(v2.get('nn_ref').name, '시험장 알파'); assert.equal(v2.get('nn_map', true), false);
  assert.equal(v2.get('nn_pos', 'd'), 'd');
});

test('선언 안 된 키는 오류(오타로 평문 키가 생기지 않게), 닫은 뒤 민감 키는 LOCKED', async () => {
  const v = await S.create(mem(), PW, FAST);
  assert.throws(() => v.set('nn_raduis', 5), e => e.code === 'UNKNOWN_KEY');
  assert.throws(() => v.get('nn_vault'), e => e.code === 'UNKNOWN_KEY');
  await v.close();
  assert.throws(() => v.get('nn_ref'), e => e.code === 'LOCKED');
  assert.throws(() => S.publicStore(mem()).get('nn_pos'), e => e.code === 'LOCKED');
  assert.equal(S.publicStore(mem()).get('nn_lockcfg', 7), 7);
});

test('틀린 암호 WRONG_PASSWORD, 깨진 금고 CORRUPT, 약한 암호·낮은 반복 횟수 거부', async () => {
  const st = mem(); await S.create(st, PW, FAST);
  await assert.rejects(S.unlock(st, 'Wrong!Passw0rd#', FAST), e => e.code === 'WRONG_PASSWORD');
  await assert.rejects(S.unlock(mem({ nn_vault: '{x' }), PW, FAST), e => e.code === 'CORRUPT');
  await assert.rejects(S.create(mem(), 'short', FAST), e => e.code === 'WEAK_PASSWORD');
  await assert.rejects(S.create(mem(), PW, { iterations: 1000 }), e => e.code === 'WEAK_KDF');
});

test('예전 lock.js 금고를 그대로 열고, 옛 반복 횟수면 다시 암호화, 평문 잔재·옛 키도 금고로', async () => {
  const st = mem({ nn_vault: await oldVault(PW, { nn_radius: 40 }, 500), nn_pos: '{"lat":1}', nn_point: '{"lat":2}' });
  const v = await S.unlock(st, PW, FAST);
  assert.equal(v.upgraded, true); assert.deepEqual(v.migrated.sort(), ['nn_point', 'nn_pos']);
  assert.equal(JSON.parse(st.getItem('nn_vault')).iter, 1000);
  assert.ok(!st.m.has('nn_pos') && !st.m.has('nn_point'));
  const v2 = await S.unlock(st, PW, FAST);
  assert.equal(v2.upgraded, false);
  assert.deepEqual([v2.get('nn_radius'), v2.get('nn_pos').lat, v2.get('nn_point').lat], [40, 1, 2]);
});

test('암호 변경: 현재 암호 확인, 저장 실패면 기존 암호 유지(롤백)', async () => {
  const st = mem(); const v = await S.create(st, PW, FAST);
  v.set('nn_checks', { a: 1 }); await v.flush();
  await assert.rejects(v.changePassword('nope-Nope-123', PW2), e => e.code === 'WRONG_PASSWORD');
  st.failSet = true;
  await assert.rejects(v.changePassword(PW, PW2), e => e.code === 'SAVE_FAILED');
  st.failSet = false; await v.flush();
  assert.deepEqual((await S.unlock(st, PW, FAST)).get('nn_checks'), { a: 1 });
  await assert.rejects(S.unlock(st, PW2, FAST), e => e.code === 'WRONG_PASSWORD');
  await v.changePassword(PW, PW2);
  assert.deepEqual((await S.unlock(st, PW2, FAST)).get('nn_checks'), { a: 1 });
});

test('연속 저장은 순서대로 — 마지막 값이 남음, 저장 실패는 알리고 다음 저장에서 다시 시도', async () => {
  const st = mem(); const errs = [];
  const v = await S.create(st, PW, { ...FAST, onSaveError: e => errs.push(e) });
  for (let i = 0; i < 20; i++) v.set('nn_radius', i);
  await v.flush();
  st.failSet = true; v.set('nn_radius', 99); await v.flush();
  assert.equal(errs.length, 1); assert.ok(v.lastError());
  assert.equal((await S.unlock(st, PW, FAST)).get('nn_radius'), 19);
  st.failSet = false; await v.flush();
  assert.equal((await S.unlock(st, PW, FAST)).get('nn_radius'), 99);
  assert.equal(v.set('nn_map', 1), true); st.failSet = true; assert.equal(v.set('nn_map', 2), false);   // 평문 저장 실패는 false
});

test('큰 값(수 MB)도 저장·복원 (Safari 인자 개수 한도 회피)', async () => {
  const st = mem(); const v = await S.create(st, PW, FAST);
  const big = 'Q'.repeat(3e6); v.set('nn_paste', big); await v.flush();
  assert.equal((await S.unlock(st, PW, FAST)).get('nn_paste').length, 3e6);
});

test('공유 링크: #e2= 왕복, 예전 #e=(200,000회) 링크 열기, 링크 아님 null, 틀린 암호', async () => {
  const h = await S.link.encode('p=36.1,127.2&n=A', 'Link!Pass123');
  assert.match(h, /^#e2=[\w-]+$/);
  assert.equal(await S.link.decode(h, 'Link!Pass123'), 'p=36.1,127.2&n=A');
  await assert.rejects(S.link.decode(h, 'nope'), e => e.code === 'WRONG_PASSWORD');
  assert.equal(await S.link.decode('#p=1', 'x'), null);
  // 예전 형식 (200,000회) 직접 만들기
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await sub.importKey('raw', te.encode('old'), 'PBKDF2', false, ['deriveKey']);
  const key = await sub.deriveKey({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await sub.encrypt({ name: 'AES-GCM', iv }, key, te.encode('legacy')));
  const all = Buffer.concat([salt, iv, ct]).toString('base64url');
  assert.deepEqual(S.link.detect('#e=' + all), { ver: 1, token: all });
  assert.equal(await S.link.decode('#e=' + all, 'old'), 'legacy');
});

test('푸시 식별: 브라우저용 targetId가 수집 스크립트(notify.mjs)와 같은 값, VAPID 공개키 한 곳', async () => {
  const ep = 'https://web.push.apple.com/abc123';
  assert.equal(await S.push.targetId(ep), nodeTargetId({ sub: { endpoint: ep } }));
  assert.equal(VAPID_PUBLIC, S.push.VAPID_PUBLIC);
});

test('app.js·lock.js·feed.js에 나오는 모든 nn_ 키가 KEYS에 선언됨 (새 키가 조용히 평문으로 저장되지 않게)', () => {
  const used = new Set();
  for (const f of ['app.js', 'lock.js', 'feed.js']) for (const m of readFileSync(new URL('../' + f, import.meta.url), 'utf8').matchAll(/['"`](nn_\w+)['"`]/g)) used.add(m[1]);
  const missing = [...used].filter(k => !S.KEYS[k]);
  assert.deepEqual(missing, []);
  assert.ok(used.size >= 25);
  // 예전 lock.js의 민감 목록은 모두 민감으로 유지
  for (const k of ['nn_pos', 'nn_mode', 'nn_ref', 'nn_saved2', 'nn_saved', 'nn_point', 'nn_checks', 'nn_paste', 'nn_altLo', 'nn_altHi', 'nn_terrain', 'nn_win', 'nn_radius', 'nn_unchk'])
    assert.equal(S.KEYS[k].sensitive, true, k);
});
