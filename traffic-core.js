/* traffic-core.js — ADS-B 소스 받기·형식 통일 (브라우저·Node·Cloudflare Worker 공용, 의존성 없음)
 * Worker 파일(worker/traffic-worker.js)에는 scripts/build-worker.mjs 가 이 파일을 그대로 끼워 넣는다.
 * 소스 순서: (중계 서버가 설정돼 있으면) 중계 서버 → adsb.lol → airplanes.live → adsb.fi → OpenSky
 * (공개 CORS 중계는 쓰지 않음: 기준 위치가 제3자 중계를 거치지 않게)
 */
(function (root) {
  'use strict';
  const num = v => (v != null && v !== '' && isFinite(+v) ? +v : null);
  /** 글자·숫자만 문자열로 (객체·배열이 "[object Object]" 로 보이지 않게) */
  const str = v => (typeof v === 'string' ? v : typeof v === 'number' && isFinite(v) ? String(v) : '');

  /** readsb 형식(adsb.lol·airplanes.live·adsb.fi·중계 서버) → 공통 형식. 배열이 아니면 형식 오류 */
  function readsb(ac, src) {
    if (!Array.isArray(ac)) throw new Error('응답 형식 오류');
    return ac.filter(a => a && num(a.lat) != null && num(a.lon) != null).map(a => {
      const ground = a.alt_baro === 'ground' || a.ground === true;
      return {
        hex: str(a.hex).toLowerCase(), flight: str(a.flight).trim(), reg: str(a.r || a.reg), type: str(a.t || a.type),
        lat: +a.lat, lon: +a.lon, ground,
        alt: ground ? 0 : (num(a.alt_baro) ?? num(a.alt) ?? num(a.alt_geom)),   // "35000" 같은 숫자 문자열도 고도로
        gs: num(a.gs), track: num(a.track) ?? num(a.true_heading),
        vr: num(a.baro_rate) ?? num(a.geom_rate) ?? num(a.vr),
        squawk: str(a.squawk), seen: num(a.seen_pos) ?? num(a.seen), src: str(a.src) || src
      };
    });
  }
  /** OpenSky states → 공통 형식 (미터·m/s 를 ft·kt·fpm 으로). nowSec: 현재 시각(초) */
  function openSky(j, nowSec) {
    if (!j || (j.states != null && !Array.isArray(j.states))) throw new Error('응답 형식 오류');
    return (j.states || []).filter(s => num(s[5]) != null && num(s[6]) != null).map(s => ({
      hex: String(s[0] || '').toLowerCase(), flight: String(s[1] || '').trim(), reg: '', type: '', lat: +s[6], lon: +s[5], ground: !!s[8],
      alt: s[8] ? 0 : (num(s[7]) != null ? s[7] * 3.28084 : num(s[13]) != null ? s[13] * 3.28084 : null),
      gs: num(s[9]) != null ? s[9] * 1.94384 : null, track: num(s[10]), vr: num(s[11]) != null ? s[11] * 196.85 : null,
      squawk: String(s[14] || ''), seen: num(s[4]) != null ? Math.max(0, nowSec - s[4]) : null, src: 'OpenSky'
    }));
  }

  async function getJson(d, url, ms, extra) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
    try {
      const headers = Object.assign({}, d.headers || {}, extra || {});
      const init = Object.assign({ signal: ac.signal }, d.init || {}, Object.keys(headers).length ? { headers } : {});
      const r = await d.fetch(url, init);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const bbox = (la, lo, r) => { const dLat = r / 60, dLon = r / (60 * Math.cos(la * Math.PI / 180)); return `lamin=${(la - dLat).toFixed(3)}&lamax=${(la + dLat).toFixed(3)}&lomin=${(lo - dLon).toFixed(3)}&lomax=${(lo + dLon).toFixed(3)}`; };
  /** [이름, url(la,lo,r), 해석(json, nowSec)] */
  const SOURCES = [
    ['adsb.lol', (la, lo, r) => `https://api.adsb.lol/v2/point/${la}/${lo}/${r}`, j => readsb(j && j.ac, 'adsb.lol')],
    ['airplanes.live', (la, lo, r) => `https://api.airplanes.live/v2/point/${la}/${lo}/${r}`, j => readsb(j && j.ac, 'airplanes.live')],
    ['adsb.fi', (la, lo, r) => `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${r}`, j => readsb(j && (j.ac || j.aircraft), 'adsb.fi')],
    ['OpenSky', (la, lo, r) => `https://opensky-network.org/api/states/all?${bbox(la, lo, r)}`, openSky]
  ];
  const why = e => e && e.name === 'AbortError' ? '시간초과' : (e && e.message) || String(e);
  const isCors = e => /Failed to fetch|Load failed|NetworkError|CORS/i.test(e && e.message || '');

  /**
   * 항공기 목록 받기 (첫 성공 소스).
   * q: {lat, lon, r(NM)}
   * deps: {fetch, now?, timeoutMs?, timeoutFor?: name => ms, relayUrl?, memory?: {blocked:Set, pref?}, headers?, init?, headersFor?: async name => 헤더|null}
   * 반환 {aircraft, source, errors, relay}. 모두 실패하면 Error(.errors) throw
   */
  async function fetchTraffic(q, deps) {
    const d = Object.assign({ timeoutMs: 10000, now: Date.now }, deps);
    const la = +(+q.lat).toFixed(4), lo = +(+q.lon).toFixed(4), r = Math.min(250, Math.max(1, Math.round(q.r)));
    const errors = [];
    if (d.relayUrl) {
      try {
        const j = await getJson(d, `${d.relayUrl.replace(/\/$/, '')}/traffic?lat=${la}&lon=${lo}&r=${r}`, Math.max(d.timeoutMs, 12000));
        if (!j || !Array.isArray(j.aircraft)) throw new Error('응답 형식 오류');
        // 예전 중계 서버는 모든 소스 실패 시 빈 목록 + source '없음'을 돌려줌 → '항공기 없음'으로 오해하지 않게 실패로 처리
        if (!j.aircraft.length && (!j.source || j.source === '없음')) throw new Error('중계 서버의 모든 소스 실패' + (j.errors && j.errors.length ? ' (' + j.errors.slice(0, 2).join(', ') + ')' : ''));
        return { aircraft: readsb(j.aircraft, j.source || '중계 서버'), source: `중계 서버(${j.source || '?'})`, errors: Array.isArray(j.errors) ? j.errors : [], relay: true,
          savedAgeSec: Math.max(0, +j.savedAgeSec || 0) };   // 중계 서버가 준 저장본의 나이(초)
      } catch (e) { errors.push(`중계 서버: ${why(e)}`); }
    }
    const mem = d.memory || { blocked: new Set() };
    const order = SOURCES.filter(s => !mem.blocked.has(s[0])).sort((a, b) => (b[0] === mem.pref) - (a[0] === mem.pref));
    for (const [name, url, parse] of order) {
      try {
        const extra = d.headersFor ? await Promise.resolve(d.headersFor(name)).catch(() => null) : null;
        const aircraft = parse(await getJson(d, url(la, lo, r), (d.timeoutFor && d.timeoutFor(name)) || d.timeoutMs, extra), d.now() / 1000);   // 소스별 대기 시간(중계 서버용)
        return { aircraft, source: name, errors, relay: false };
      } catch (e) {
        const cors = isCors(e);
        if (cors && d.memory) mem.blocked.add(name);
        errors.push(`${name}: ${cors ? '브라우저 차단' : why(e)}`);
      }
    }
    // 중계 서버가 있는데 실패했으면 그것이 주된 원인 (공개 소스는 iPhone Safari 에서 대개 막혀 있음)
    const err = new Error(d.relayUrl ? '중계 서버 실패' + (order.length ? ', 공개 소스도 실패' : ', 공개 소스는 브라우저 차단') : order.length ? '모든 소스 실패' : '공개 소스가 모두 브라우저에서 차단됨');
    err.errors = errors;
    throw err;
  }

  const api = { fetchTraffic, normalize: { readsb, openSky }, SOURCES: SOURCES.map(s => s[0]) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TRAFFIC_CORE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
