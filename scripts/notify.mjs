// 새 NOTAM 푸시 알림
// 대상(기기)별로 '이미 처리한 NOTAM' 목록(notified.json)을 유지하고, 아직 처리하지 않은 NOTAM 중
// 등록된 기준 근처·7일 안에 유효한 것을 알림으로 보냄.
//  - 수집이 실패한 위치의 NOTAM, 7일 뒤에 시작하는 NOTAM은 '보류'로 두었다가 나중에 다시 판단 (영영 빠지지 않게)
//  - 첫 실행(대상의 기록이 없을 때)은 현재 목록을 기준으로 삼고 알림을 보내지 않음 (한꺼번에 쏟아지지 않게)
//  - 전송 결과(성공 시각, 구독 만료)는 cur.json의 push 항목에 기록 → 앱에서 표시
// 사용: node scripts/notify.mjs [--test] prev.json cur.json [notified.json]
// 환경변수: PUSH_TARGETS (앱 '🔔 새 NOTAM 알림'에서 만든 등록 정보 1개 또는 배열), VAPID_PRIVATE_KEY
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const N = require('../notam.js');
globalThis.NOTAM = N;
const C = require('../nearby-core.js');

export const VAPID_PUBLIC = 'BAD9VkAR9bCqI_1ssG26vBTq5G4qvh5gfQvUN70rpbKELZG3bid5gG3CsBB01m0A-EpKFjr7HxEpdfzb57w-xno';
const DAY = 864e5, HORIZON = 7 * DAY;

// notified.json은 공개 브랜치(notam-data)에 저장되므로 암호화 — 알린 NOTAM 목록으로 저장한 기준 위치를 짐작할 수 없게.
// 키: VAPID 개인키(GitHub Secret)에서 유도. 예전 평문 파일도 읽음(다음 저장부터 암호화).
const stateKey = secret => createHash('sha256').update('notam-traffic/notified/v1\0' + secret).digest();
export function sealState(obj, secret) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', stateKey(secret), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return JSON.stringify({ enc: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') });
}
export function openState(text, secret) {
  const j = JSON.parse(text);
  if (!j.enc) return j; // 예전 평문
  const d = createDecipheriv('aes-256-gcm', stateKey(secret), Buffer.from(j.iv, 'base64'));
  d.setAuthTag(Buffer.from(j.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(j.ct, 'base64')), d.final()]).toString('utf8'));
}

const pad = n => String(n).padStart(2, '0');
const kst = ms => { const d = new Date(ms + 9 * 3600e3); return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
/** 구독 식별자: 주소의 해시 앞 16자리 (앱도 같은 방식으로 계산해 자기 상태를 찾음) */
export const targetId = t => createHash('sha256').update(String(t && t.sub && t.sub.endpoint || '')).digest('hex').slice(0, 16);

/**
 * 한 대상에 대한 알림 계획.
 * handled: 이미 처리한 NOTAM 키 Set. skipLocs: 이번 수집에서 실패한 위치지시자.
 * 반환 {msg|null, hitKeys:[], handleKeys:[] (보낸 뒤 처리 완료로 표시할 키), deferred:n}
 */
export function planTarget(target, curList, handled, now = Date.now(), skipLocs = new Set()) {
  const cand = curList.filter(n => !handled.has(C.keyOf(n)));
  const handleKeys = [], deferred = [];
  const ready = [];
  for (const n of cand) {
    const k = C.keyOf(n);
    const B = n.start ? n.start.getTime() : -Infinity;
    if ((n.locations || []).some(l => skipLocs.has(l)) || B > now + HORIZON) { deferred.push(k); continue; }
    ready.push(n); handleKeys.push(k);
  }
  const hits = [];
  for (const ref of target.refs || []) {
    const r = Object.assign({ buffer: 10 }, ref);
    const all = C.evaluate(ready, { ref: r, from: now, to: now + HORIZON, altLo: -Infinity, altHi: Infinity, terrainFt: 0 })
      .filter(x => x.rel.basis !== 'wide');
    // 기준에 걸리지만 D) 시간표상 7일 안에 활동이 없으면 처리 완료로 표시하지 않고 다음에 다시 봄
    for (const x of all) if (x.inWindow === false) { const i = handleKeys.indexOf(x.key); if (i >= 0) { handleKeys.splice(i, 1); deferred.push(x.key); } }
    const res = all.filter(x => x.inWindow !== false);
    for (const x of res) if (!hits.some(h => h.x.key === x.key)) hits.push({ x, ref: r });
  }
  if (!hits.length) return { msg: null, hitKeys: [], handleKeys, deferred: deferred.length };
  hits.sort((a, b) => (a.x.rel.distNm || 0) - (b.x.rel.distNm || 0));
  const names = [...new Set(hits.map(h => h.ref.name || '기준'))];
  const lines = hits.slice(0, 3).map(({ x, ref }) => {
    const n = x.n, B = n.start ? n.start.getTime() : null;
    const where = x.rel.basis === 'inside' ? '겹침' : x.rel.distNm === 0 ? '범위 안' : `${x.rel.distNm.toFixed(1)}NM`;
    return `${C.category(n)} ${n.id || ''} · ${ref.name || ''} ${where}${B ? ' · ' + kst(B) + ' KST~' : ''}`;
  });
  if (hits.length > 3) lines.push(`외 ${hits.length - 3}건`);
  return {
    msg: { title: `새 NOTAM ${hits.length}건 — ${names.join(', ')}`, body: lines.join('\n'), tag: 'notam-' + now },
    hitKeys: hits.map(h => h.x.key), handleKeys, deferred: deferred.length
  };
}

/** 예전 방식 호환(테스트용): 직전 목록에 없던 것만 대상으로 계획 */
export function buildMessage(target, prevRaws, curRaws, now = Date.now(), skipLocs = new Set()) {
  const handled = new Set(prevRaws.map(r => C.keyOf(N.parseNotam(r))));
  return planTarget(target, curRaws.map(r => N.parseNotam(r)), handled, now, skipLocs).msg;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const testMode = args.includes('--test');
  const [prevFile, curFile, stateFile] = args.filter(a => a !== '--test');
  const raw = process.env.PUSH_TARGETS, priv = process.env.VAPID_PRIVATE_KEY;
  if (!raw || !priv) { console.log('PUSH_TARGETS 또는 VAPID_PRIVATE_KEY가 없어 알림을 건너뜁니다.'); process.exit(0); }
  let targets;
  try { targets = JSON.parse(raw); } catch (e) { console.error('PUSH_TARGETS JSON 형식 오류:', e.message); process.exit(1); }
  if (!Array.isArray(targets)) targets = [targets];
  const curJ = JSON.parse(readFileSync(curFile, 'utf8'));
  const curList = (curJ.notams || []).map(r => N.parseNotam(r));
  const curKeys = new Set(curList.map(C.keyOf));
  const skipLocs = new Set(curJ.failedLocations || []);
  if (skipLocs.size) console.log(`수집 실패 위치는 보류: ${[...skipLocs].join(',')}`);

  // 상태: notified.json이 없으면 직전 수집본으로 초기화 (기존 동작과 같게)
  let state = { v: 1, targets: {} };
  if (stateFile && existsSync(stateFile)) { try { state = openState(readFileSync(stateFile, 'utf8'), priv); } catch (e) { console.log('알림 기록을 읽지 못해 새로 시작:', e.message); } }
  let prevKeys = null;
  if (prevFile && existsSync(prevFile)) { try { prevKeys = (JSON.parse(readFileSync(prevFile, 'utf8')).notams || []).map(r => C.keyOf(N.parseNotam(r))); } catch (e) { /* 없음 */ } }

  const webpush = require('web-push');
  webpush.setVapidDetails('https://github.com/notam-traffic', VAPID_PUBLIC, priv);
  const now = Date.now(), status = [];
  let sent = 0;
  for (const [i, t] of targets.entries()) {
    const id = targetId(t);
    const st = state.targets[id] || (state.targets[id] = { keys: prevKeys || [...curKeys], first: new Date(now).toISOString() });
    const handled = new Set(st.keys);
    let plan = testMode
      ? { msg: { title: '🔔 NOTAM 알림 시험', body: `알림 설정이 정상입니다. 감시 대상: ${(t.refs || []).map(r => r.name).join(', ') || '없음'}`, tag: 'notam-test-' + now }, hitKeys: [], handleKeys: [] }
      : planTarget(t, curList, handled, now, skipLocs);
    if (plan.msg) {
      try {
        await webpush.sendNotification(t.sub, JSON.stringify(plan.msg), { TTL: 6 * 3600, urgency: 'high' });
        sent++; st.lastSent = new Date().toISOString(); st.expired = false; st.lastError = null;
        console.log(`대상 ${i + 1}: 알림 보냄 — ${plan.msg.title}`);
      } catch (e) {
        const gone = e.statusCode === 404 || e.statusCode === 410;
        st.lastError = `${e.statusCode || ''} ${gone ? '구독 만료' : (e.message || '').slice(0, 80)}`.trim();
        if (gone) st.expired = true;
        console.error(`대상 ${i + 1}: 전송 실패 ${st.lastError}${gone ? ' — 앱에서 알림을 다시 켜고 PUSH_TARGETS를 새로 등록해야 함' : ''}`);
        plan = Object.assign({}, plan, { handleKeys: plan.handleKeys.filter(k => !plan.hitKeys.includes(k)) }); // 보내지 못한 것은 다음에 다시
      }
    } else if (!testMode) console.log(`대상 ${i + 1}: 새 NOTAM 없음${plan.deferred ? ` (보류 ${plan.deferred}건)` : ''}`);
    // 처리 완료 표시 + 현재 목록에 없는 키는 정리
    for (const k of plan.handleKeys) handled.add(k);
    st.keys = [...handled].filter(k => curKeys.has(k));
    st.checked = new Date().toISOString();
    status.push({ id, lastSent: st.lastSent || null, expired: !!st.expired, lastError: st.lastError || null, refs: (t.refs || []).length });
  }
  // 등록에서 빠진 대상 정리
  const ids = new Set(targets.map(targetId));
  for (const id of Object.keys(state.targets)) if (!ids.has(id)) delete state.targets[id];
  state.updated = new Date().toISOString();
  if (stateFile) writeFileSync(stateFile, sealState(state, priv));
  curJ.push = { checked: state.updated, targets: status };
  writeFileSync(curFile, JSON.stringify(curJ));
  console.log(`알림 ${sent}건 전송`);
}
