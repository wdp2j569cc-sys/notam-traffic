/* traffic.js — 실시간 항공기(ADS-B) 받기·정리·근접 판정 (브라우저·Node 공용)
 * 소스 순서: (중계 서버가 설정돼 있으면) 중계 서버 → adsb.lol → airplanes.live → adsb.fi → OpenSky → 공개 CORS 중계(allorigins)
 * 브라우저에서 막힌 소스(CORS)는 이번 실행 동안 건너뛰고, 마지막 성공 소스를 먼저 시도
 */
(function (root) {
  'use strict';
  const NEAR = root.NEAR || (typeof require !== 'undefined' ? require('./nearby-core.js') : null);
  const EMERG = { '7500': '불법간섭(7500)', '7600': '무선고장(7600)', '7700': '비상(7700)' };

  /** readsb 형식(adsb.lol·airplanes.live·adsb.fi·중계 서버) → 공통 형식 */
  function normalizeReadsb(ac, src) {
    return (ac || []).filter(a => a && a.lat != null && a.lon != null).map(a => ({
      hex: String(a.hex || '').toLowerCase(), flight: String(a.flight || '').trim(), reg: a.r || a.reg || '', type: a.t || a.type || '',
      lat: +a.lat, lon: +a.lon, ground: a.alt_baro === 'ground' || a.ground === true,
      alt: a.alt_baro === 'ground' ? 0 : (typeof a.alt_baro === 'number' ? a.alt_baro : (typeof a.alt === 'number' ? a.alt : (typeof a.alt_geom === 'number' ? a.alt_geom : null))),
      gs: a.gs != null ? +a.gs : null, track: a.track != null ? +a.track : (a.true_heading != null ? +a.true_heading : null),
      vr: a.baro_rate != null ? +a.baro_rate : (a.geom_rate != null ? +a.geom_rate : (a.vr != null ? +a.vr : null)),
      squawk: String(a.squawk || ''), seen: a.seen_pos != null ? +a.seen_pos : (a.seen != null ? +a.seen : null), src: a.src || src
    }));
  }
  /** OpenSky states → 공통 형식 (미터·m/s 를 ft·kt·fpm 으로) */
  function openSkyStates(j) {
    return (j && j.states || []).filter(s => s[5] != null && s[6] != null).map(s => ({
      hex: String(s[0] || ''), flight: String(s[1] || '').trim(), reg: '', type: '', lat: s[6], lon: s[5], ground: !!s[8],
      alt: s[8] ? 0 : (s[7] != null ? s[7] * 3.28084 : (s[13] != null ? s[13] * 3.28084 : null)),
      gs: s[9] != null ? s[9] * 1.94384 : null, track: s[10], vr: s[11] != null ? s[11] * 196.85 : null,
      squawk: String(s[14] || ''), seen: s[4] != null ? Math.max(0, Date.now() / 1000 - s[4]) : null, src: 'OpenSky'
    }));
  }

  async function getJson(fetchImpl, url, ms) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 10000);
    try {
      const r = await fetchImpl(url, { signal: ac.signal, cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const viaAllOrigins = u => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`;
  const SOURCES = [
    ['adsb.lol', (f, la, lo, r) => getJson(f, `https://api.adsb.lol/v2/point/${la}/${lo}/${r}`).then(j => normalizeReadsb(j.ac, 'adsb.lol'))],
    ['airplanes.live', (f, la, lo, r) => getJson(f, `https://api.airplanes.live/v2/point/${la}/${lo}/${r}`).then(j => normalizeReadsb(j.ac, 'airplanes.live'))],
    ['adsb.fi', (f, la, lo, r) => getJson(f, `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${r}`).then(j => normalizeReadsb(j.ac || j.aircraft, 'adsb.fi'))],
    ['OpenSky', (f, la, lo, r) => {
      const dLat = r / 60, dLon = r / (60 * Math.cos(la * Math.PI / 180));
      return getJson(f, `https://opensky-network.org/api/states/all?lamin=${(la - dLat).toFixed(3)}&lamax=${(la + dLat).toFixed(3)}&lomin=${(lo - dLon).toFixed(3)}&lomax=${(lo + dLon).toFixed(3)}`).then(openSkyStates);
    }],
    // 공개 CORS 중계 — 분당 요청 제한·가용성 보장 없음 (불안정하면 중계 서버 설정 권장)
    ['adsb.lol·공개중계', (f, la, lo, r) => getJson(f, viaAllOrigins(`https://api.adsb.lol/v2/point/${la}/${lo}/${r}`), 15000).then(j => normalizeReadsb(j.ac, 'adsb.lol·공개중계'))],
    ['airplanes.live·공개중계', (f, la, lo, r) => getJson(f, viaAllOrigins(`https://api.airplanes.live/v2/point/${la}/${lo}/${r}`), 15000).then(j => normalizeReadsb(j.ac, 'airplanes.live·공개중계'))]
  ];

  /**
   * 항공기 목록 받기.
   * opts: {lat, lon, r(NM), relayUrl, fetchImpl, blocked:Set(이번 실행 차단 소스), pref(먼저 시도할 소스)}
   * 반환 {aircraft, source, errors, relay:boolean}
   */
  async function fetchTraffic(opts) {
    const f = opts.fetchImpl || fetch;
    const la = +(+opts.lat).toFixed(4), lo = +(+opts.lon).toFixed(4), r = Math.min(250, Math.max(1, Math.round(opts.r)));
    const errors = [];
    if (opts.relayUrl) {
      try {
        const j = await getJson(f, `${opts.relayUrl.replace(/\/$/, '')}/traffic?lat=${la}&lon=${lo}&r=${r}`, 12000);
        if (!j || !Array.isArray(j.aircraft)) throw new Error('응답 형식 오류');
        // 예전 중계 서버는 모든 소스 실패 시 빈 목록 + source '없음'을 돌려줌 → '항공기 없음'으로 오해하지 않게 실패로 처리
        if (!j.aircraft.length && (!j.source || j.source === '없음')) throw new Error('중계 서버의 모든 소스 실패' + (j.errors && j.errors.length ? ' (' + j.errors.slice(0, 2).join(', ') + ')' : ''));
        return { aircraft: normalizeReadsb(j.aircraft.map(a => Object.assign({ alt_baro: a.ground ? 'ground' : a.alt }, a)), j.source || '중계 서버'), source: `중계 서버(${j.source || '?'})`, errors: j.errors || [], relay: true };
      } catch (e) {
        errors.push(`중계 서버: ${e.name === 'AbortError' ? '시간초과' : e.message}`);
      }
    }
    const blocked = opts.blocked || new Set();
    const order = SOURCES.filter(s => !blocked.has(s[0])).sort((a, b) => (b[0] === opts.pref) - (a[0] === opts.pref));
    for (const [name, fn] of order) {
      try {
        const aircraft = await fn(f, la, lo, r);
        return { aircraft, source: name, errors, relay: false };
      } catch (e) {
        const cors = /Failed to fetch|Load failed|NetworkError|CORS/i.test(e.message);
        if (cors) blocked.add(name);
        errors.push(`${name}: ${e.name === 'AbortError' ? '시간초과' : cors ? '브라우저 차단' : e.message}`);
      }
    }
    const err = new Error(order.length ? '모든 소스 실패' : '공개 소스가 모두 브라우저에서 차단됨');
    err.errors = errors;
    throw err;
  }

  /** 기준 형상을 덮는 조회 원(중심·반경 NM). 반경은 기준 여유폭 + 형상 크기, 최소 10NM·최대 250NM */
  function queryCircle(ref, extraNm) {
    const n = ref.pts.length;
    const c = ref.pts.reduce((a, p) => [a[0] + p.lat / n, a[1] + p.lon / n], [0, 0]);
    let span = 0;
    for (const p of ref.pts) span = Math.max(span, distNm(c[0], c[1], p.lat, p.lon));
    return { lat: c[0], lon: c[1], r: Math.min(250, Math.max(10, span + (ref.buffer || 0) + (extraNm || 0))) };
  }
  function distNm(a, b, c, d) {
    const R = 3440.065, t = x => x * Math.PI / 180;
    const h = Math.sin(t(c - a) / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(t(d - b) / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /**
   * 근접 판정. 각 항공기에 distNm(기준 형상까지), inside, alert, emergency 를 붙여 가까운 순으로 정렬
   * opts: {alertNm, altLo, altHi} — 고도 범위가 없으면 alertFt 이하(기본 10,000ft)만 경보
   */
  function assess(aircraft, ref, opts) {
    const o = Object.assign({ alertNm: 5, altLo: -Infinity, altHi: Infinity, alertFt: 10000 }, opts);
    const altSet = o.altLo !== -Infinity || o.altHi !== Infinity;
    return aircraft.map(a => {
      const rel = NEAR.relation({ geoms: [{ kind: 'point', center: [a.lat, a.lon] }], text: '' }, ref);
      const d = rel.distNm == null ? Infinity : rel.distNm;
      const altIn = a.ground ? false : a.alt == null ? true : altSet ? (a.alt >= o.altLo - 1000 && a.alt <= o.altHi + 1000) : a.alt <= o.alertFt;
      return Object.assign({}, a, {
        distNm: d, inside: d === 0, altIn,
        alert: !a.ground && d <= o.alertNm && altIn,
        emergency: EMERG[a.squawk] || null
      });
    }).sort((x, y) => (y.alert - x.alert) || (x.distNm - y.distNm));
  }

  const api = { normalizeReadsb, openSkyStates, fetchTraffic, queryCircle, assess, SOURCES, EMERG };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TRAFFIC = api;
})(typeof self !== 'undefined' ? self : this);
