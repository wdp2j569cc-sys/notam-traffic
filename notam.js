/* notam.js — ICAO NOTAM 파서 + 시간창/지역 필터 (브라우저·Node 공용) */
(function (root) {
  'use strict';

  const NM_PER_KM = 1 / 1.852;
  const R_NM = 3440.065; // 지구 반지름 [NM]

  function toRad(d) { return d * Math.PI / 180; }
  function toDeg(r) { return r * 180 / Math.PI; }

  /** 두 점 사이 거리 [NM] (대권) */
  function distNm(lat1, lon1, lat2, lon2) {
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  /** 방위각 [deg, 진북 기준] */
  function bearingDeg(lat1, lon1, lat2, lon2) {
    const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
      Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  /** YYMMDDhhmm (UTC) → Date */
  function parseNotamTime(s) {
    if (!s) return null;
    const m = String(s).match(/(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
    if (!m) return null;
    return new Date(Date.UTC(2000 + +m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  }

  /** Q) 라인 좌표 "3702N12727E005" → {lat, lon, radiusNm} */
  function parseQCoord(s) {
    const m = String(s).match(/(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])(\d{3})?/);
    if (!m) return null;
    let lat = +m[1] + +m[2] / 60, lon = +m[4] + +m[5] / 60;
    if (m[3] === 'S') lat = -lat;
    if (m[6] === 'W') lon = -lon;
    return { lat, lon, radiusNm: m[7] ? +m[7] : null };
  }

  /** 본문(E) 좌표 추출: 370003N1262713E, 370003.5N1262713.2E, 3700N12700E */
  const COORD_RE = /(\d{2})(\d{2})(\d{2}(?:\.\d+)?)?\s?([NS])\s?(\d{3})(\d{2})(\d{2}(?:\.\d+)?)?\s?([EW])/g;
  function extractCoords(text) {
    const pts = [];
    if (!text) return pts;
    // FAA 원문은 약 70자마다 줄을 바꿔 좌표 중간이 잘림("35140\n0N1272400E") → 숫자 사이 줄바꿈은 이어 붙임
    text = String(text).replace(/(\d)[ \t]*\n[ \t]*(?=\d)/g, '$1');
    let m;
    COORD_RE.lastIndex = 0;
    while ((m = COORD_RE.exec(text)) !== null) {
      let lat = +m[1] + +m[2] / 60 + (m[3] ? +m[3] / 3600 : 0);
      let lon = +m[5] + +m[6] / 60 + (m[7] ? +m[7] / 3600 : 0);
      if (m[4] === 'S') lat = -lat;
      if (m[8] === 'W') lon = -lon;
      if (lat <= 90 && lon <= 180) pts.push([lat, lon]);
    }
    return pts;
  }

  /** 반경 표현 → NM ("RADIUS 5NM", "RADIUS OF 2KM", "500M RADIUS") */
  function extractRadiusNm(text) {
    if (!text) return null;
    const m = text.match(/RADIUS(?:\s+OF)?\s*:?\s*(\d+(?:\.\d+)?)\s*(NM|KM|M)\b/) ||
      text.match(/RADIUS(?:\s+OF)?\s*:?\s*\d+(?:\.\d+)?\s*FT\s*\/\s*(\d+(?:\.\d+)?)\s*(M)\b/) ||  // RADIUS: 180FT/55M
      text.match(/(\d+(?:\.\d+)?)\s*(NM|KM|M)\s+(?:RADIUS|RAD\b)/);  // 500M RADIUS, 1NM RAD OF
    if (!m) return null;
    const v = +m[1];
    if (m[2] === 'NM') return v;
    if (m[2] === 'KM') return v * NM_PER_KM;
    return v / 1000 * NM_PER_KM;
  }

  /**
   * 원문 NOTAM 한 건 파싱.
   * 반환: { id, type, qcode, fir, q:{lat,lon,radiusNm}, lowerFL, upperFL, locations[], start, end,
   *        perm, est, schedule, text, lower, upper, geoms:[{kind:'polygon',pts}|{kind:'circle',center,radiusNm}], raw }
   */
  function parseNotam(raw) {
    const t = String(raw).replace(/\r/g, '').trim();
    const flat = t.replace(/\s*\n\s*/g, ' ');
    const n = { raw: t, geoms: [] };

    const head = flat.match(/\b([A-Z]\d{4}\/\d{2})\s+(NOTAM[NRC])(?:\s+([A-Z]\d{4}\/\d{2}))?/);
    if (head) { n.id = head[1]; n.type = head[2]; n.refId = head[3] || null; }
    else {
      // 머리글 없이 번호만 있는 경우: Q) 앞부분에서 번호를 찾음
      const pre = flat.split(/\bQ\)/)[0];
      const idm = pre.match(/\b([A-Z]\d{4}\/\d{2})\b/);
      if (idm) n.id = idm[1];
      n.type = 'NOTAMN';
    }

    // 항목 분리: " Q) ", " A) " ...
    const items = {};
    const re = /(?:^|\s)([QABCDEFG])\)\s*/g;
    const marks = [];
    let m;
    while ((m = re.exec(flat)) !== null) marks.push({ k: m[1], i: m.index, j: re.lastIndex });
    for (let x = 0; x < marks.length; x++) {
      const end = x + 1 < marks.length ? marks[x + 1].i : flat.length;
      if (!(marks[x].k in items)) items[marks[x].k] = flat.slice(marks[x].j, end).trim();
    }
    // E는 원래 줄바꿈 유지본도 보관
    const eIdx = t.search(/(?:^|\s)E\)\s*/);
    if (eIdx >= 0) {
      let eTxt = t.slice(eIdx).replace(/^\s*E\)\s*/, '');
      const fIdx = eTxt.search(/(?:^|\s)[FG]\)\s/);
      if (fIdx >= 0) eTxt = eTxt.slice(0, fIdx);
      n.text = eTxt.trim();
    } else {
      n.text = items.E || flat;
    }

    if (items.Q) {
      const parts = items.Q.split('/').map(s => s.trim());
      n.fir = parts[0] || null;
      n.qcode = parts[1] || null;
      n.lowerFL = parts[5] != null && /^\d{3}$/.test(parts[5]) ? +parts[5] : null;
      n.upperFL = parts[6] != null && /^\d{3}$/.test(parts[6]) ? +parts[6] : null;
      n.q = parseQCoord(parts[7] || items.Q);
    }
    // "A) RKSW PART 1 OF 2" 같은 분할 표기는 위치지시자만 남김
    n.locations = items.A ? items.A.split(/\s+/).filter(t => /^[A-Z]{4}$/.test(t) && t !== 'PART') : [];
    n.start = parseNotamTime(items.B);
    if (items.C) {
      n.perm = /PERM/.test(items.C);
      n.est = /EST/.test(items.C);
      n.end = n.perm ? null : parseNotamTime(items.C);
    } else {
      n.end = null;
    }
    n.schedule = items.D || null;
    n.lower = items.F || null;
    n.upper = items.G || null;

    // 형상 추출
    const pts = extractCoords(n.text);
    const rad = extractRadiusNm(n.text);
    // "N NM EITHER SIDE OF LINE A-B-C…": 점 개수와 상관없이 선 + 반폭(회랑)
    const side = /(\d+(?:\.\d+)?)\s*NM\s+EITHER\s+SIDES?\s+OF\s+(?:THE\s+)?(?:CENT(?:ER|RE)\s*)?(?:LINE|ROUTE|RTE|TRACK|TRK|AXIS)/i.exec(n.text || '');
    if (side && pts.length >= 2) {
      n.geoms.push({ kind: 'line', pts, halfWidthNm: +side[1] });
    } else if (pts.length >= 3) {
      // 닫힌 다각형(첫점=끝점) 중복 제거
      const last = pts[pts.length - 1];
      if (Math.abs(last[0] - pts[0][0]) < 1e-6 && Math.abs(last[1] - pts[0][1]) < 1e-6) pts.pop();
      // 호(ARC)·원 중심이 섞인 경계는 직선 다각형이 실제보다 작을 수 있음 → 표시해 두고 판정 때 Q원과 비교
      n.geoms.push({ kind: 'polygon', pts, arc: /\bARC\b|CENTERED|CENTRED|RADIUS/i.test(n.text || '') });
    } else if (pts.length >= 1 && rad) {
      pts.forEach(p => n.geoms.push({ kind: 'circle', center: p, radiusNm: rad })); // 원이 둘 이상이면 모두
    } else if (pts.length >= 1) {
      pts.forEach(p => n.geoms.push({ kind: 'point', center: p }));
    }
    return n;
  }

  /** 여러 건이 붙어있는 텍스트를 개별 NOTAM으로 분리 */
  function splitNotams(text) {
    const t = String(text).replace(/\r/g, '');
    const idxs = [];
    const re = /(?:^|\n|\s)\(?([A-Z]\d{4}\/\d{2})\s+NOTAM[NRC]/g;
    let m;
    while ((m = re.exec(t)) !== null) idxs.push(m.index + m[0].indexOf(m[1]));
    // "NOTAMN" 머리글이 없는 형식(사이트 복사본 등): Q) 기준으로 나누되, 바로 앞 줄에 번호가 있으면 포함
    const qCount = (t.match(/(?:^|\s)Q\)\s*[A-Z]{4}\//g) || []).length;
    if (qCount > idxs.length) {
      const qIdx = [];
      const qre = /(?:^|\s)Q\)\s*[A-Z]{4}\//g;
      while ((m = qre.exec(t)) !== null) {
        let st = m.index + m[0].indexOf('Q)');
        const lineStart = t.lastIndexOf('\n', st - 1) + 1;
        const prevStart = t.lastIndexOf('\n', lineStart - 2) + 1;
        const before = t.slice(lineStart, st);
        const prevLine = t.slice(prevStart, Math.max(prevStart, lineStart - 1));
        if (/[A-Z]\d{4}\/\d{2}/.test(before)) st = lineStart;
        else if (/[A-Z]\d{4}\/\d{2}/.test(prevLine) && !/[BCE]\)/.test(prevLine)) st = prevStart;
        qIdx.push(st);
      }
      return qIdx.map((s, i) => t.slice(s, i + 1 < qIdx.length ? qIdx[i + 1] : t.length).trim());
    }
    if (idxs.length === 0) {
      return t.split(/\n\s*\n/).map(s => s.trim()).filter(s => /Q\)|E\)/.test(s));
    }
    const out = [];
    for (let i = 0; i < idxs.length; i++) {
      out.push(t.slice(idxs[i], i + 1 < idxs.length ? idxs[i + 1] : t.length).trim().replace(/\)\s*$/, ''));
    }
    return out;
  }

  function pointInPolygon(lat, lon, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const yi = pts[i][0], xi = pts[i][1], yj = pts[j][0], xj = pts[j][1];
      if (((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  /** Q코드 2·3번째 글자 → 간단 분류 */
  function qCategory(qcode) {
    if (!qcode || qcode.length < 3) return '기타';
    const s = qcode.slice(1, 3);
    const map = {
      RD: '위험구역', RR: '제한구역', RP: '금지구역', RT: '임시제한구역', RA: '공역예약',
      RM: '군작전구역', AE: '관제구역', AF: 'FIR', AT: 'TMA', AC: '관제권', AR: '항로', AH: '상층관제구역',
      MR: '활주로', MX: '유도로', MA: '이동지역', FA: '비행장', OB: '장애물', OL: '장애물등',
      WU: '무인기', WE: '훈련', WM: '사격', WP: '낙하산', WL: '풍선/연', WA: '에어쇼', WB: '곡예비행',
      WF: '공중급유', WJ: '견인', WZ: '모형항공기', WV: '편대비행', WW: '중요화산활동',
      NA: '항행안전시설', NV: 'VOR', ND: 'DME', IC: 'ILS', IG: 'GP', IL: 'LOC', GA: 'GNSS', GW: 'GNSS',
      PI: '계기접근', PD: 'SID', PA: 'STAR', CA: '공지통신', CT: '감시레이더', CS: 'SSR'
    };
    return map[s] || (qcode[1] === 'W' ? '항행경고' : qcode[1] === 'R' ? '공역제한' : '기타');
  }

  /** 지오메트리 문자열(NMS GeoJSON 등)에서 NOTAM 원문 후보를 재귀로 찾아냄 */
  function findIcaoTexts(obj, out, depth) {
    out = out || []; depth = depth || 0;
    if (depth > 8 || obj == null) return out;
    if (typeof obj === 'string') {
      if (/Q\)\s*[A-Z]{4}\//.test(obj) && /E\)/.test(obj)) out.push(obj);
      return out;
    }
    if (Array.isArray(obj)) { obj.forEach(v => findIcaoTexts(v, out, depth + 1)); return out; }
    if (typeof obj === 'object') { Object.values(obj).forEach(v => findIcaoTexts(v, out, depth + 1)); }
    return out;
  }

  const api = {
    distNm, bearingDeg, parseNotamTime, parseQCoord, extractCoords, extractRadiusNm,
    parseNotam, splitNotams, pointInPolygon,
    qCategory, findIcaoTexts
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NOTAM = api;
})(typeof self !== 'undefined' ? self : this);
