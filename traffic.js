/* traffic.js — 실시간 항공기 추적 (브라우저·Node 공용)
 * createTracker().poll(q) 한 번 = 받기(traffic-core) → 근접 판정 → 항적 → 경보 전이(새로 경보가 된 항공기만 알림)
 * 브라우저에서 막힌 소스(CORS)는 이번 실행 동안 건너뛰고(중계 주소가 바뀌면 초기화), 마지막 성공 소스를 먼저 시도
 */
(function (root) {
  'use strict';
  const CORE = root.TRAFFIC_CORE || (typeof require !== 'undefined' ? require('./traffic-core.js') : null);
  const near = () => root.NEAR || (typeof require !== 'undefined' ? require('./nearby-core.js') : null);
  const EMERG = { '7500': '불법간섭(7500)', '7600': '무선고장(7600)', '7700': '비상(7700)' };

  /** 기준 형상을 덮는 조회 원(중심·반경 NM). 반경은 형상 크기 + max(기준 여유폭, 근접 경보 수평) + 여유, 최소 10NM·최대 250NM(소스 한도) */
  function queryCircle(ref, extraNm, alertNm) {
    const n = ref.pts.length;
    const c = ref.pts.reduce((a, p) => [a[0] + p.lat / n, a[1] + p.lon / n], [0, 0]);
    let span = 0;
    for (const p of ref.pts) span = Math.max(span, distNm(c[0], c[1], p.lat, p.lon));
    return { lat: c[0], lon: c[1], r: Math.min(250, Math.max(10, span + Math.max(ref.buffer || 0, +alertNm || 0) + (extraNm || 0))) };
  }
  function distNm(a, b, c, d) {
    const R = 3440.065, t = x => x * Math.PI / 180;
    const h = Math.sin(t(c - a) / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(t(d - b) / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /**
   * 근접 판정. 각 항공기에 distNm(기준 형상까지), inside, altIn, alert, emergency 를 붙여 비상 → 근접 → 가까운 순으로 정렬
   * opts: {alertNm, altLo, altHi} — 고도 범위가 없으면 alertFt 이하(기본 10,000ft)만 경보
   */
  function assess(aircraft, ref, opts) {
    const o = Object.assign({ alertNm: 5, altLo: -Infinity, altHi: Infinity, alertFt: 10000 }, opts);
    if (o.altLo == null) o.altLo = -Infinity; if (o.altHi == null) o.altHi = Infinity;
    const altSet = o.altLo !== -Infinity || o.altHi !== Infinity;
    const NEAR = near();
    return aircraft.map(a => {
      const rel = NEAR.relation({ geoms: [{ kind: 'point', center: [a.lat, a.lon] }], text: '' }, ref);
      const d = rel.distNm == null ? Infinity : rel.distNm;
      const altIn = a.ground ? false : a.alt == null ? true : altSet ? (a.alt >= o.altLo - 1000 && a.alt <= o.altHi + 1000) : a.alt <= o.alertFt;
      return Object.assign({}, a, {
        distNm: d, inside: d === 0, altIn,
        alert: !a.ground && d <= o.alertNm && altIn,
        emergency: EMERG[a.squawk] || null
      });
    }).sort((x, y) => (!!y.emergency - !!x.emergency) || (y.alert - x.alert) || (x.distNm - y.distNm));
  }
  /** 같은 hex 가 두 번 오면 최근 위치(seen 작은 것) 하나만. hex 가 없으면 이름으로 임시 키(~이름), 이름도 없으면 순번 */
  function dedupe(list) {
    const by = new Map();
    list.forEach((a, i) => {
      const hex = typeof a.hex === 'string' && /^[~\w-]{1,16}$/.test(a.hex) ? a.hex : '';
      const key = hex || '~' + (a.flight || a.reg || 'n' + i);
      const x = Object.assign({}, a, { hex: key });
      const prev = by.get(key);
      if (!prev || (x.seen != null && (prev.seen == null || x.seen < prev.seen))) by.set(key, x);
    });
    return [...by.values()];
  }
  /** 화면·알림에 쓰는 이름: 호출부호 → 등록기호 → hex(대문자). hex 가 임시 키(~)면 '?' */
  const labelOf = a => a.flight || a.reg || (a.hex && a.hex[0] !== '~' ? a.hex.toUpperCase() : '') || '?';

  /** 항적 색: 고도(ft) 구간별. 낮을수록 따뜻한 색, 높을수록 차가운 색 */
  const ALT_COLORS = {
    ground: '#9e9e9e', unknown: '#bdbdbd',
    bands: [{ below: 1000, color: '#ff5722' }, { below: 3000, color: '#ff9800' }, { below: 6000, color: '#ffeb3b' }, { below: 10000, color: '#8bc34a' },
      { below: 20000, color: '#00bcd4' }, { below: 30000, color: '#2979ff' }, { below: Infinity, color: '#d500f9' }]
  };
  function altColor(alt, ground) {
    if (ground) return ALT_COLORS.ground;
    if (alt == null || !Number.isFinite(+alt)) return ALT_COLORS.unknown;
    if (+alt <= 0) return ALT_COLORS.bands[0].color;
    return ALT_COLORS.bands.find(b => +alt < b.below).color;
  }
  /** 항적 [[lat,lon,alt]…] → 같은 색끼리 묶은 선 [{color, pts:[[lat,lon]…]}]. 두 점 사이 선은 나중 점의 고도 색, 조각끼리 끝점 공유 */
  function trailSegments(trail) {
    const out = [];
    for (let i = 1; i < (trail || []).length; i++) {
      const color = altColor(trail[i][2], trail[i][2] === 0), last = out[out.length - 1];   // 0 = 지상(추적기가 지상이면 0으로 기록)
      const p = [trail[i][0], trail[i][1]];
      if (last && last.color === color) last.pts.push(p);
      else out.push({ color, pts: [[trail[i - 1][0], trail[i - 1][1]], p] });
    }
    return out;
  }

  function altText(a) {
    if (a.ground) return '지상';
    if (a.alt == null) return '고도 ?';
    return a.alt >= 18000 ? 'FL' + String(Math.round(a.alt / 100)).padStart(3, '0') : Math.round(a.alt).toLocaleString() + 'ft';
  }
  function alertTextOf(list) {
    if (!list.length) return null;
    return '⚠︎ ' + list.slice(0, 3).map(a => `${a.emergency ? a.emergency + ' ' : '근접 '}${labelOf(a)} ${a.inside ? '기준 안' : a.distNm.toFixed(1) + 'NM'} ${altText(a)}`).join(' / ') +
      (list.length > 3 ? ` 외 ${list.length - 3}` : '');
  }

  /**
   * 추적기. deps: {fetch?, now?, prefStore?: {get(), set(name)}, init?, trailMax=180, trailTtlMs=1800e3, staleMs=60e3, dropMs=300e3, marginNm=5, jumpKt=1500}
   * 자료가 dropMs(5분) 넘게 갱신되지 않으면 목록을 비움 (오래된 위치를 실시간처럼 두지 않게)
   * 항적: 두 점 사이 속도가 jumpKt 를 넘으면(위치 오류·다른 기체) 선을 잇지 않고 새로 시작
   * 항적: 10초마다 받으면 180점 = 약 30분. 점 = [lat, lon, 고도ft(지상이면 0, 모르면 null)]
   * poll(q) q = {ref, relayUrl?, alertNm, showNm?, alertFt, altLo?, altHi?, active=true} → Snapshot (거부하지 않음)
   *   받는 반경은 max(근접 경보 수평, 표시 반경 showNm) 기준
   * Snapshot = {aircraft[{…, trail}], counts{total,alert,emergency}, newAlerts, alertText, source, relay, t, ageSec, stale, error, errors}
   */
  function createTracker(deps) {
    const d = Object.assign({ now: Date.now, trailMax: 180, trailTtlMs: 1800e3, staleMs: 60e3, dropMs: 300e3, marginNm: 5, jumpKt: 1500, init: { cache: 'no-store' } }, deps);
    const fetchImpl = d.fetch || ((...a) => fetch(...a));
    let st, mem, relay = null, inflight = null;
    function reset() {
      st = { list: [], trails: {}, alerted: new Set(), source: '', relay: false, t: 0, error: null, errors: [], newAlerts: [] };
      mem = { blocked: new Set(), pref: null };
    }
    reset();
    function snapshot(active = true) {
      const now = d.now(), ageSec = st.t ? Math.round((now - st.t) / 1000) : null;
      const drop = ageSec != null && ageSec * 1000 > d.dropMs;
      const list = active && !drop ? st.list.map(a => Object.assign({}, a, { trail: (st.trails[a.hex] || []).map(p => [p[0], p[1], p[3]]) })) : [];
      return {
        aircraft: list, counts: { total: list.length, alert: list.filter(a => a.alert).length, emergency: list.filter(a => a.emergency).length },
        newAlerts: st.newAlerts, alertText: alertTextOf(st.newAlerts), source: st.source, relay: st.relay, t: st.t, ageSec,
        stale: ageSec == null || ageSec * 1000 > d.staleMs, error: st.error, errors: st.errors
      };
    }
    async function run(q) {
      st.newAlerts = [];
      if (q.active === false || !q.ref) return snapshot(false);
      if ((q.relayUrl || '') !== relay) { relay = q.relayUrl || ''; mem.blocked.clear(); }   // 주소가 바뀌면 차단 기억 초기화
      if (d.prefStore && mem.pref == null) mem.pref = d.prefStore.get() || null;
      try {
        const qc = queryCircle(q.ref, d.marginNm, Math.max(+q.alertNm || 0, +q.showNm || 0));   // 근접 경보 수평·표시 반경 중 큰 쪽까지 받음
        const res = await CORE.fetchTraffic(qc, { fetch: fetchImpl, now: d.now, relayUrl: q.relayUrl, memory: mem, init: d.init });
        if (!res.relay) { mem.pref = res.source; if (d.prefStore) d.prefStore.set(res.source); }
        const dataT = d.now() - (res.savedAgeSec || 0) * 1000;   // 중계 서버 저장본이면 실제 자료 시각
        // 이미 받은 것보다 오래된 저장본이면 쓰지 않음 (항적이 거꾸로 가지 않게). 목록은 그대로 두고 지연으로 알림
        // 5초 여유: 저장본 나이는 서버 기준·초 단위라 같은 자료도 1초 안팎 어긋남
        if (st.t && dataT < st.t - 5000) { const e = new Error(`오래된 저장본(${res.savedAgeSec}초 전)이라 건너뜀`); e.errors = res.errors || []; throw e; }
        st.list = assess(dedupe(res.aircraft), q.ref, { alertNm: +q.alertNm || 5, altLo: q.altLo, altHi: q.altHi, alertFt: +q.alertFt || 10000 }).filter(a => a.distNm <= qc.r);
        // 'N초 전' 표시와 60초 넘으면 회색(stale)은 실제 자료 시각 기준
        Object.assign(st, { source: res.source, relay: res.relay, t: dataT, error: null, errors: res.errors || [] });
        const now = st.t;
        for (const a of st.list) {
          const tr = st.trails[a.hex] || (st.trails[a.hex] = []);
          const last = tr[tr.length - 1];
          // 속도가 비현실적이면(위치 튐) 이전 항적을 끊고 새로 시작
          if (last && now > last[2] && distNm(last[0], last[1], a.lat, a.lon) / ((now - last[2]) / 3600e3) > d.jumpKt) tr.length = 0;
          const prev = tr[tr.length - 1];
          if (!prev || prev[0] !== a.lat || prev[1] !== a.lon) tr.push([a.lat, a.lon, now, a.ground ? 0 : a.alt == null ? null : a.alt]);
          if (tr.length > d.trailMax) tr.shift();
          if ((a.alert || a.emergency) && !st.alerted.has(a.hex)) { st.alerted.add(a.hex); st.newAlerts.push(a); }
        }
        for (const h of [...st.alerted]) if (!st.list.some(a => a.hex === h && (a.alert || a.emergency))) st.alerted.delete(h);
        for (const k of Object.keys(st.trails)) { const tr = st.trails[k]; if (now - tr[tr.length - 1][2] > d.trailTtlMs) delete st.trails[k]; }
      } catch (e) {
        st.error = e.message; st.errors = e.errors || [];   // 마지막 목록은 유지
      }
      return snapshot(true);
    }
    return {
      poll(q) {
        if (inflight) return inflight;
        inflight = run(q || {}).finally(() => { inflight = null; });
        return inflight;
      },
      snapshot: () => snapshot(true),
      reset
    };
  }

  const api = { createTracker, assess, dedupe, labelOf, queryCircle, altText, altColor, trailSegments, ALT_COLORS, EMERG };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TRAFFIC = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
