/* sections.js — 조회 조건 → 화면 구역 판정 (브라우저·Node 공용, 순수 계산)
 * 화면(app.js render)과 푸시 알림(scripts/notify.mjs)이 같은 규칙을 쓰도록 한곳에 둠.
 * DOM·저장소·시계에 손대지 않음: 현재 시각은 now로 받음. */
(function (root) {
  'use strict';
  const NEAR = root.NEAR || (typeof require !== 'undefined' ? require('./nearby-core.js') : null);
  const N = root.NOTAM || (typeof require !== 'undefined' ? require('./notam.js') : null);
  const H = 3600e3;
  const POLICY = {
    OPS_AHEAD_MS: 3 * H,     // 수행 모드: 운용 중이거나 3시간 안에 시작하는 것만 주 목록에
    SOON_MAX_H: 6,           // '곧 시작'은 6시간 미만 사전 설정 창에서만
    SOON_AHEAD_MS: 3 * H,    // '곧 시작' 범위: 지금부터 3시간
    MIN_WINDOW_MS: 60e3      // '지금' 창의 최소 길이
  };

  /** 조회 창 {h: 0|6|24|72} | {h:'c', from, to} → [from, to] (사용자 지정이 잘못되면 '지금') */
  function windowRange(win, now) {
    win = win || { h: 0 };
    if (win.h === 'c' && win.from && win.to && win.to > win.from) return [win.from, win.to];
    const h = win.h === 'c' ? 0 : +win.h || 0;
    return [now, now + Math.max(h * H, POLICY.MIN_WINDOW_MS)];
  }
  const isCustom = win => !!win && win.h === 'c';
  /** 고도 범위: 빈 값·숫자 아님 = 제한 없음 */
  function band(b) {
    b = b || {};
    const f = (v, d) => (v === '' || v == null || !isFinite(+v) ? d : +v);
    return { lo: f(b.lo, -Infinity), hi: f(b.hi, Infinity) };
  }
  /** 직전 확인 기록(파싱된 목록) → 비교용 키·번호 집합 */
  function baselineSets(baseline) {
    if (!baseline) return null;
    if (baseline.keys && baseline.ids) return baseline;
    const list = baseline.notams || baseline.list || [];
    return { list, keys: new Set(list.map(NEAR.keyOf)), ids: new Set(list.map(n => n.id).filter(Boolean)) };
  }

  /**
   * @param {object[]} notams 파싱된 NOTAM
   * @param {{ ref: {kind, pts, buffer}, window, band?: {lo, hi}, terrainFt?: number, op?: boolean,
   *           baseline?: {notams:[]}|null, now: number }} o
   * @returns {{ range: {from, to, custom}, main, noWin, altOut, wide, unk, soon, gone, counts: {main, new, opHidden, noWin} }}
   *   항목: evaluate 결과 + { isNew, changed, now: nowState, estExpired, bearingDeg }
   */
  function classify(notams, o) {
    const now = o.now, ref = o.ref, [from, to] = windowRange(o.window, now), custom = isCustom(o.window);
    const b = band(o.band), terrainFt = +o.terrainFt || 0;
    const base = baselineSets(o.baseline);
    const ev = (list, f, t) => NEAR.evaluate(list, { ref, from: f, to: t, altLo: b.lo, altHi: b.hi, terrainFt });
    const rp = ref && ref.kind === 'point' && ref.pts && ref.pts[0];
    const decorate = x => {
      x.isNew = !!(base && !base.keys.has(x.key));
      x.changed = x.isNew && x.n.type === 'NOTAMR' && !!x.n.refId && base.ids.has(x.n.refId);
      x.now = NEAR.nowState(x.n, now);
      x.estExpired = !!(x.n.est && x.n.end && x.n.end.getTime() < now);
      const c = x.rel && x.rel.center;
      x.bearingDeg = rp && c && N ? N.bearingDeg(rp.lat, rp.lon, c[0], c[1]) : null;
      return x;
    };

    const res = ev(notams, from, to).map(decorate);
    const wide = res.filter(x => x.rel.basis === 'wide');
    const unk = res.filter(x => x.rel.basis === 'unknown');
    const local = res.filter(x => x.rel.basis !== 'wide' && x.rel.basis !== 'unknown');
    const altOut = local.filter(x => !x.altOk);
    let noWin = local.filter(x => x.altOk && x.inWindow === false);
    let main = local.filter(x => x.altOk && x.inWindow !== false);
    let opHidden = 0;
    if (o.op) {
      const all = main.length;
      main = main.filter(x => !x.now.known || x.now.active || (x.now.next && x.now.next[0] - now < POLICY.OPS_AHEAD_MS));
      opHidden = all - main.length;
    }

    // 곧 시작: 사전 설정 창이 짧을 때, 지금 창에는 운용이 없지만 지금+3시간 안에 운용이 시작되는 것
    //  - 유효기간(B)이 창 뒤에 시작하는 것뿐 아니라, D) 시간표상 곧 시작하는 것(시간 밖 구역에 있던 것)도 포함
    //  - 광역·고도 범위 밖은 제외
    let soon = [];
    if (!custom && windowHours(o.window) < POLICY.SOON_MAX_H) {
      const later = new Set(noWin.map(x => x.key));
      const shownKeys = new Set(res.filter(x => !later.has(x.key)).map(x => x.key));
      soon = ev(notams, from, now + POLICY.SOON_AHEAD_MS)
        .filter(x => !shownKeys.has(x.key) && x.rel.basis !== 'wide' && x.altOk && x.inWindow !== false).map(decorate);
      const soonKeys = new Set(soon.map(x => x.key));
      noWin = noWin.filter(x => !soonKeys.has(x.key));
    }

    // 직전 확인 이후 취소·대체된 것 (만료된 것은 유효기간이 창과 겹치지 않아 빠짐). 광역·고도 범위 밖 제외
    let gone = [];
    if (base) {
      const cur = new Set(notams.map(NEAR.keyOf));
      gone = ev(base.list.filter(n => !cur.has(NEAR.keyOf(n))), from, to).filter(x => x.rel.basis !== 'wide' && x.altOk).map(decorate);
      gone.forEach(x => { x.isNew = false; x.changed = false; });
    }

    return {
      range: { from, to, custom }, main, noWin, altOut, wide, unk, soon, gone,
      counts: { main: main.length, noWin: noWin.length, new: main.filter(x => x.isNew).length, opHidden }
    };
  }
  const windowHours = win => (win && win.h !== 'c' ? +win.h || 0 : 0);

  const api = { classify, windowRange, POLICY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SECTIONS = api;
})(typeof self !== 'undefined' ? self : this);
