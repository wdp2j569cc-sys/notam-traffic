// 수집 1회 실행(runCollection)을 메모리 저장소·가짜 FAA·기록용 푸시로 여러 회차 돌려 보는 시나리오 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
const require = createRequire(import.meta.url);
globalThis.NOTAM = require('../notam.js');
const { runCollection, exitCodeOf } = await import('../scripts/collection-run.mjs');
const { openState, targetId } = await import('../scripts/notify.mjs');
const { gitBranchStore } = await import('../scripts/collect.mjs');

const H = 3600e3, T0 = Date.UTC(2026, 11, 1);
// 위치: 빈 위치 10개 + RKSO (RKSO만 두 번째 묶음 → 묶음 실패를 따로 흉내 낼 수 있음)
const LOCS = [...'0123456789'.split('').map(c => 'RKA' + c), 'RKSO'];
const raw = (id, loc = 'RKSO', b = '2611010000', d = '', q = '3634N12731E005') =>
  `${id} NOTAMN\nQ) RKRR/QRTCA/IV/BO/W/000/100/${q}\nA) ${loc} B) ${b} C) 2712312359\n${d ? 'D) ' + d + '\n' : ''}E) TEST ${id}`;
const many = n => Array.from({ length: n }, (_, i) => raw(`M${1000 + i}/26`));
const TARGET = { sub: { endpoint: 'https://push.test/1' }, refs: [{ kind: 'point', pts: [{ lat: 36.57, lon: 127.52 }], name: '시험장', buffer: 10 }] };
const SECRET = 'vapid-private-test';

/** 시험 환경: world[위치] = 원문 목록, down = 응답하지 않는 위치 */
function rig({ targets = [TARGET] } = {}) {
  // RKA0: 시험장에서 먼 NOTAM 1건 (실제처럼 다른 위치에도 NOTAM이 있음)
  const world = { RKSO: [], RKA0: [raw('F0001/26', 'RKA0', '2611010000', '', '3300N12500E005')] }, down = new Set(), sent = [], sendFail = [];
  let snap = null, saves = 0, loadFail = false, saveFail = false, t = T0;
  const store = {
    load: async () => { if (loadFail) throw new Error('network'); return snap; },
    save: async s => { if (saveFail) throw new Error('push rejected'); saves++; snap = JSON.parse(JSON.stringify(s)); }
  };
  const http = async (url, o = {}) => {
    if (url.includes('nsapp.html')) return { ok: true, headers: { getSetCookie: () => [] } };
    const fail = { ok: false, status: 500, headers: new Map(), text: async () => '' };
    if (url.includes('dinsQueryWeb')) return fail;
    const locs = new URLSearchParams(o.body).get('designatorsForLocation').split(',');
    if (locs.some(l => down.has(l))) return fail;
    const list = locs.flatMap(l => world[l] || []).map(r => ({ icaoMessage: r }));
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ notamList: list, totalNotamCount: list.length }) };
  };
  const sendPush = async (sub, payload) => { const f = sendFail.shift(); if (f) throw Object.assign(new Error('push ' + f), { statusCode: f }); sent.push(JSON.parse(payload)); };
  const cfg = { locations: LOCS, push: { targets, vapidPrivateKey: SECRET } };
  const logs = [];
  const run = (over = {}) => runCollection({ store, http, sendPush, now: () => t, log: m => logs.push(String(m)) }, Object.assign({}, cfg, over));
  return {
    world, down, sent, sendFail, cfg, run, logs,
    tick: (h = 1) => { t += h * H; },
    get snap() { return snap; }, get saves() { return saves; },
    set loadFail(v) { loadFail = v; }, set saveFail(v) { saveFail = v; },
    published: () => JSON.parse(snap.notamsJson),
    state: () => openState(snap.notifiedJson, SECRET)
  };
}

test('첫 실행은 기준만 잡고 알림 없음, 이후 새 NOTAM만 1번 알림', async () => {
  const r = rig(); r.world.RKSO = many(3);
  assert.equal((await r.run()).outcome, 'saved');
  assert.equal(r.sent.length, 0); assert.equal(r.published().count, 4);
  r.tick(); r.world.RKSO.push(raw('A0001/26'));
  const r2 = await r.run();
  assert.equal(r2.notify.sent, 1); assert.match(r.sent[0].body, /A0001\/26/);
  r.tick(); await r.run();
  assert.equal(r.sent.length, 1, '같은 NOTAM을 다시 보내지 않음');
  assert.equal(r.published().push.targets[0].id, targetId(TARGET));
});

test('수집 실패 위치: 직전 NOTAM 유지, 복구 후 새 NOTAM 알림', async () => {
  const r = rig(); r.world.RKSO = many(3); await r.run();
  r.tick(); r.world.RKSO.push(raw('A0002/26')); r.down.add('RKSO');
  const res = await r.run();
  assert.equal(res.outcome, 'saved');
  assert.deepEqual(r.published().failedLocations, ['RKSO']);
  assert.equal(r.published().count, 4, '직전 RKSO 3건 유지 + 먼 1건'); assert.equal(r.sent.length, 0);
  r.tick(); r.down.clear(); await r.run();
  assert.equal(r.sent.length, 1); assert.match(r.sent[0].body, /A0002\/26/);
});

test('건수 급감: 1회차는 직전 것과 합쳐 보류(새 NOTAM 알림도 보류), 같은 결과 2회차에 받아들이고 알림', async () => {
  const r = rig(); r.world.RKSO = many(24); await r.run();
  r.tick(); r.world.RKSO = [...many(9), raw('A0003/26')];   // 24 → 10 (일괄 취소 + 새 1건)
  await r.run();
  assert.deepEqual(r.published().failedLocations, ['RKSO']); assert.equal(r.published().count, 26);
  assert.equal(r.sent.length, 0, '의심 위치의 새 NOTAM은 보류');
  r.tick(); await r.run();
  assert.deepEqual(r.published().failedLocations, []); assert.equal(r.published().count, 11);
  assert.equal(r.sent.length, 1); assert.match(r.sent[0].body, /A0003\/26/);
});

test('전송 실패는 다음 회차에 다시 보냄, 404/410은 구독 만료 표시', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  r.tick(); r.world.RKSO.push(raw('A0004/26')); r.sendFail.push(500);
  const a = await r.run();
  assert.deepEqual([a.notify.sent, a.notify.failed], [0, 1]);
  r.tick(); await r.run();
  assert.equal(r.sent.length, 1); assert.match(r.sent[0].body, /A0004\/26/);
  r.tick(); r.world.RKSO.push(raw('A0005/26')); r.sendFail.push(410);
  await r.run();
  assert.equal(r.published().push.targets[0].expired, true);
});

test('B)·D) 첫 활동이 7일 넘게 남은 NOTAM은 기다렸다가 7일 안에 들어오면 알림', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  r.tick(); r.world.RKSO.push(raw('A0006/26', 'RKSO', '2612200000'), raw('A0007/26', 'RKSO', '2612020000', 'DEC 20 0000-0900'));
  const a = await r.run();
  assert.equal(r.sent.length, 0); assert.equal(a.notify.deferred, 2);
  r.tick(24 * 14); await r.run();   // 12/15
  assert.equal(r.sent.length, 1); assert.match(r.sent[0].body, /A0006\/26/); assert.match(r.sent[0].body, /A0007\/26/);
});

test('직전 수집본을 읽지 못하면 중단하고 아무것도 저장하지 않음 (작업 실패)', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  const before = r.saves; r.loadFail = true; r.tick();
  const a = await r.run();
  assert.equal(a.outcome, 'aborted-prev-unreadable'); assert.equal(r.saves, before); assert.equal(exitCodeOf(a.outcome), 1);
});

test('FAA에서 하나도 못 받으면 저장하지 않음 (작업은 성공 + 경고)', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  const before = r.saves; r.tick(); LOCS.forEach(l => r.down.add(l));
  const a = await r.run();
  assert.equal(a.outcome, 'no-notams'); assert.equal(r.saves, before); assert.equal(exitCodeOf(a.outcome), 0);
});

test('저장 실패는 작업 실패, 보낸 알림은 다음 회차에 다시 감 (누락보다 중복)', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  r.tick(); r.world.RKSO.push(raw('A0008/26')); r.saveFail = true;
  const a = await r.run();
  assert.equal(a.outcome, 'save-failed'); assert.equal(exitCodeOf(a.outcome), 1); assert.equal(r.sent.length, 1);
  r.saveFail = false; r.tick(); await r.run();
  assert.equal(r.sent.length, 2); assert.match(r.sent[1].body, /A0008\/26/);
});

test('알림 기록은 암호문으로 저장, 등록에서 빠진 대상은 정리', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  assert.ok(!r.snap.notifiedJson.includes('RKSO')); assert.ok(!r.snap.notifiedJson.includes('M1000'));
  const other = { sub: { endpoint: 'https://push.test/2' }, refs: TARGET.refs };
  r.tick(); await r.run({ push: { targets: [other], vapidPrivateKey: SECRET } });
  assert.deepEqual(Object.keys(r.state().targets), [targetId(other)]);
});

test('알림 설정이 없으면 알림 기록은 그대로 두고 NOTAM만 저장', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  const kept = r.snap.notifiedJson;
  r.tick(); r.world.RKSO.push(raw('A0009/26'));
  await r.run({ push: null });
  assert.equal(r.snap.notifiedJson, kept); assert.equal(r.sent.length, 0); assert.equal(r.published().count, 4);
});

test('시험 알림: 시험 메시지를 보내고 평소 판단도 그대로', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  r.tick(); r.world.RKSO.push(raw('A0010/26'));
  await r.run({ testPush: true });
  assert.deepEqual(r.sent.map(m => m.title.startsWith('🔔')), [true, false]);
});

test('git 저장소 어댑터: 없으면 null, 저장 후 다시 읽기', async () => {
  const dir = mkdtempSync(tmpdir() + '/nd-'), bare = dir + '/remote.git', work = dir + '/work';
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['init', '-q', work]);
  execFileSync('git', ['-C', work, 'remote', 'add', 'origin', bare]);
  const cwd = process.cwd(); process.chdir(work);
  try {
    const s = gitBranchStore({ pushUrl: bare, wait: async () => {} });
    assert.equal(await s.load(), null);
    await s.save({ notamsJson: '{"count":1}', notifiedJson: '{"enc":"x"}' });
    assert.deepEqual(await s.load(), { notamsJson: '{"count":1}', notifiedJson: '{"enc":"x"}' });
    await s.save({ notamsJson: '{"count":2}', notifiedJson: null });
    assert.deepEqual(await s.load(), { notamsJson: '{"count":2}', notifiedJson: null });
    // notams.json 옆에 같은 내용의 .gz (Worker 보관 작업이 압축 없이 씀). notified.json 은 압축본 없음
    const ls = execFileSync('git', ['--git-dir', bare, 'ls-tree', '--name-only', 'notam-data'], { encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(ls, ['notams.json', 'notams.json.gz']);
    const gz = execFileSync('git', ['--git-dir', bare, 'show', 'notam-data:notams.json.gz']);
    assert.equal(gunzipSync(gz).toString(), '{"count":2}');
    const bad = gitBranchStore({ remote: dir + '/nope.git', pushUrl: bare, wait: async () => {} });
    await assert.rejects(bad.load());
    // 같은 어댑터로 aip-data: 파일 목록만 다르고 notam-data와 서로 간섭하지 않음
    const aip = gitBranchStore({ pushUrl: bare, branch: 'aip-data', files: { aipJson: 'aip.json' }, message: 'eAIP', wait: async () => {} });
    assert.equal(await aip.load(), null);
    await aip.save({ aipJson: '{"routes":[]}' });
    assert.deepEqual(await aip.load(), { aipJson: '{"routes":[]}' });
    assert.deepEqual(await s.load(), { notamsJson: '{"count":2}', notifiedJson: null });
    assert.match(execFileSync('git', ['--git-dir', bare, 'log', '-1', '--format=%s', 'aip-data'], { encoding: 'utf8' }), /^eAIP /);
  } finally { process.chdir(cwd); }
});

test('수집 결과: 건수(count)·실패 위치가 파일 앞부분(4 KB 안)에 있어 중계 서버가 전체를 해석하지 않고 보관', async () => {
  const { assemble } = await import('../scripts/fetch-notams.mjs');
  const locs = Array.from({ length: 29 }, (_, i) => 'RK' + String.fromCharCode(65 + (i % 26)) + i);
  const out = assemble({ notams: ['A1/26 NOTAMN Q) RKRR/QMRLC/IV/NBO/A/000/999/3730N12650E005 A) RKSI'], failed: [locs[3]], sources: new Set(['FAA']), errors: [] }, null, locs, '2026-12-30T00:00:00.000Z');
  const head = JSON.stringify(out).slice(0, 4096);
  assert.match(head, /"count":1[,}]/); assert.match(head, /"failedLocations":\[[^\]]*\]/);
});


test('공개 기록(실행 로그·notams.json)에는 대상별 전송 여부·기준 이름·마지막 전송 시각이 없음', async () => {
  const r = rig(); r.world.RKSO = many(2); await r.run();
  r.tick(); r.world.RKSO.push(raw('A0009/26')); await r.run();
  assert.equal(r.sent.length, 1);
  const pub = r.published().push.targets[0];
  assert.deepEqual(Object.keys(pub).sort(), ['expired', 'id']);
  const all = r.logs.join('\n');
  assert.doesNotMatch(all, /시험장/); assert.doesNotMatch(all, /대상 1:/); assert.doesNotMatch(all, /전송|보냄/);
});
