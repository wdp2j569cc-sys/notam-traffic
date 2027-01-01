// 새 NOTAM 푸시 알림
// 대상(기기)별로 '이미 처리한 NOTAM' 목록(notified.json)을 유지하고, 아직 처리하지 않은 NOTAM 중
// 등록된 기준 근처·7일 안에 유효한 것을 알림으로 보냄.
//  - 수집이 실패한 위치의 NOTAM, 7일 뒤에 시작하는 NOTAM은 '보류'로 두었다가 나중에 다시 판단 (영영 빠지지 않게)
//  - 첫 실행(대상의 기록이 없을 때)은 현재 목록을 기준으로 삼고 알림을 보내지 않음 (한꺼번에 쏟아지지 않게)
//  - 전송 결과(성공 시각, 구독 만료)는 cur.json의 push 항목에 기록 → 앱에서 표시
// 실행은 scripts/collect.mjs → collection-run.mjs 가 notifyTargets를 호출
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const N = require('../notam.js');
globalThis.NOTAM = N;
const C = require('../nearby-core.js');
globalThis.NEAR = C;
const SECTIONS = require('../sections.js');

export const VAPID_PUBLIC = require('../secure-core.js').push.VAPID_PUBLIC;   // 앱과 같은 값 한 곳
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
    // 앱 화면과 같은 구역 판정 (7일 창, 고도 제한 없음). 광역은 알리지 않고, 위치 불명은 놓치지 않게 알림
    const v = SECTIONS.classify(ready, { ref: r, window: { h: 'c', from: now, to: now + HORIZON }, now });
    const later = [...v.noWin, ...v.unk.filter(x => x.inWindow === false)];
    const res = [...v.main, ...v.unk.filter(x => x.inWindow !== false)];
    // 기준에 걸리지만 D) 시간표상 7일 안에 활동이 없으면 처리 완료로 표시하지 않고 다음에 다시 봄
    for (const x of later) { const i = handleKeys.indexOf(x.key); if (i >= 0) { handleKeys.splice(i, 1); deferred.push(x.key); } }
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

/**
 * 등록된 모든 대상에 알림 판단·전송 (수집 1회 실행의 알림 단계 — collection-run.mjs에서 호출)
 * @param {{ prevNotams: string[]|null, cur: object, stateText: string|null, targets: object[], secret: string,
 *           send: (sub, payload: string, opts) => Promise<void>, now: number, testPush?: boolean, log?: Function }} o
 *   cur: 이번 notams.json 객체 (failedLocations로 보류 판단). send는 실패 시 {statusCode}를 담아 throw.
 * @returns {Promise<{ stateText: string, push: object, sent: number, failed: number, deferred: number }>}
 *   push: notams.json에 넣을 전송 상태(앱 표시용). stateText: 암호화된 새 notified.json
 */
export async function notifyTargets({ prevNotams, cur, stateText, targets, secret, send, now, testPush = false, log = console.log }) {
  const curList = (cur.notams || []).map(r => N.parseNotam(r));
  const curKeys = new Set(curList.map(C.keyOf));
  const skipLocs = new Set(cur.failedLocations || []);
  if (skipLocs.size) log(`수집 실패 위치는 보류: ${[...skipLocs].join(',')}`);
  const iso = () => new Date(now).toISOString();

  // 상태: 기록이 없는 대상은 직전 수집본(없으면 현재 목록)을 기준으로 시작 — 첫 실행에 한꺼번에 쏟아지지 않게
  let state = { v: 1, targets: {} };
  if (stateText) { try { state = openState(stateText, secret); } catch (e) { log('알림 기록을 읽지 못해 새로 시작: ' + e.message); } }
  const prevKeys = prevNotams ? prevNotams.map(r => C.keyOf(N.parseNotam(r))) : null;

  const status = [];
  let sent = 0, failed = 0, deferred = 0, expiredN = 0;   // 실행 기록(공개)에는 대상별 줄·기준 이름 없이 합계만
  const deliver = async (i, t, st, msg) => {
    try {
      await send(t.sub, JSON.stringify(msg), { TTL: 6 * 3600, urgency: 'high' });
      sent++; st.lastSent = iso(); st.expired = false; st.lastError = null;
      return true;
    } catch (e) {
      failed++;
      const gone = e.statusCode === 404 || e.statusCode === 410;
      st.lastError = `${e.statusCode || ''} ${gone ? '구독 만료' : (e.message || '').slice(0, 80)}`.trim();
      if (gone) st.expired = true;
      if (gone) expiredN++;
      return false;
    }
  };
  for (const [i, t] of targets.entries()) {
    const id = targetId(t);
    const st = state.targets[id] || (state.targets[id] = { keys: prevKeys || [...curKeys], first: iso() });
    const handled = new Set(st.keys);
    if (testPush) await deliver(i, t, st, { title: '🔔 NOTAM 알림 시험', body: `알림 설정이 정상입니다. 감시 대상: ${(t.refs || []).map(r => r.name).join(', ') || '없음'}`, tag: 'notam-test-' + now });
    let plan = planTarget(t, curList, handled, now, skipLocs);
    deferred += plan.deferred || 0;
    if (plan.msg) {
      // 보내지 못한 것은 처리 완료로 표시하지 않음 → 다음 회차에 다시 (중복은 허용, 누락은 없게)
      if (!(await deliver(i, t, st, plan.msg))) plan = Object.assign({}, plan, { handleKeys: plan.handleKeys.filter(k => !plan.hitKeys.includes(k)) });
    }
    for (const k of plan.handleKeys) handled.add(k);
    st.keys = [...handled].filter(k => curKeys.has(k));   // 현재 목록에 없는 키는 정리
    st.checked = iso();
    // 공개 파일(notams.json)에는 만료 여부만. 마지막 전송 시각·기준 개수는 암호화된 notified.json 에만 둠
    // (저장소가 공개라 시간별 전송 여부를 모으면 기준 위치 범위를 좁힐 수 있음)
    status.push({ id, expired: !!st.expired });
  }
  // 등록에서 빠진 대상 정리
  const ids = new Set(targets.map(targetId));
  for (const id of Object.keys(state.targets)) if (!ids.has(id)) delete state.targets[id];
  state.updated = iso();
  // 보낸 건수는 찍지 않음: 대상이 하나면 '보냄/안 보냄'만으로 새 NOTAM 이 기준 근처인지 드러남
  log(`알림 대상 ${targets.length}곳 확인${failed ? ` · 전송 실패 ${failed}건${expiredN ? `(구독 만료 ${expiredN} — 앱에서 알림을 다시 켜고 PUSH_TARGETS 갱신 필요)` : ''}` : ''}`);
  return { stateText: sealState(state, secret), push: { checked: state.updated, targets: status }, sent, failed, deferred };
}
