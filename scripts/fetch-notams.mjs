// GitHub Actions에서 주기적으로 실행: FAA NOTAM Search(키 불필요)에서 NOTAM 원문을 받아 notams.json으로 저장.
// 사용: node scripts/fetch-notams.mjs [locations.txt] [out.json]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
// @@CORE-START — 수집 핵심 (Node 전용 기능 없이 작성: 다른 실행 환경으로 옮기기 쉽게)

const SEARCH_URL = 'https://notams.aim.faa.gov/notamSearch/search';
const BATCH = 10;        // 한 번에 묻는 위치지시자 수
const PAGE = 30;         // FAA 검색 페이지 크기
const MAX_PAGES = 40;
const REQ_TIMEOUT = 30000;                                      // 요청 하나당 최대 30초
const DEADLINE_MS = +((typeof process !== 'undefined' && process.env && process.env.FETCH_DEADLINE_MS) || 8 * 60000); // 한 회차 전체 최대 8분

/** 시간 제한을 건 fetch (응답이 멈춰도 30초 뒤 실패 처리) */
function withTimeout(fetchImpl) {
  return (url, opts = {}) => fetchImpl(url, Object.assign({}, opts, { signal: AbortSignal.timeout(REQ_TIMEOUT) }));
}

export function readLocations(text) {
  return [...new Set(text.split('\n').map(l => l.replace(/#.*/, '')).join(' ')
    .split(/[\s,]+/).map(s => s.trim().toUpperCase()).filter(s => /^[A-Z]{4}$/.test(s)))];
}

function formBody(designators, offset) {
  const p = new URLSearchParams({
    searchType: '0', designatorsForLocation: designators.join(','), designatorForAccountable: '',
    latDegrees: '', latMinutes: '0', latSeconds: '0', longDegrees: '', longMinutes: '0', longSeconds: '0',
    radius: '10', sortColumns: '5 false', sortDirection: 'true', designatorForNotamNumberSearch: '',
    notamNumber: '', radiusSearchOnDesignator: 'false', radiusSearchDesignator: '', latitudeDirection: 'N',
    longitudeDirection: 'W', freeFormText: '', flightPathText: '', flightPathDivertAirfields: '',
    flightPathBuffer: '4', flightPathIncludeNavaids: 'true', flightPathIncludeArtcc: 'false',
    flightPathIncludeTfr: 'true', flightPathIncludeRegulatory: 'false', flightPathResultsType: 'All NOTAMs',
    archiveDate: '', archiveDesignator: '', offset: String(offset), notamsOnly: 'false', filters: '',
    minRunwayLength: '', minRunwayWidth: '', runwaySurfaceTypes: '', predefinedAbraka: '', predefinedDabra: '',
    flightPathAddlBuffer: '', recaptchaToken: ''
  });
  return p.toString();
}

/** FAA 응답의 한 항목 → ICAO 원문 문자열 (없으면 null) */
export function itemToText(it) {
  const icao = (it.icaoMessage || '').trim();
  if (/Q\)|E\)/.test(icao)) return icao;
  const trad = (it.traditionalMessageFrom4thWord || it.traditionalMessage || '').trim();
  if (!trad) return null;
  // ICAO 형식이 아닌 경우(미국 국내형 등): 최소 항목을 붙여 파서가 읽을 수 있게 함
  const id = it.notamNumber && /^[A-Z]\d{4}\/\d{2}$/.test(it.notamNumber) ? it.notamNumber + ' NOTAMN\n' : '';
  return `${id}A) ${it.facilityDesignator || it.icaoId || ''}\nE) ${trad}`;
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

async function errDetail(res) {
  let body = '';
  try { body = (await res.text()).replace(/\s+/g, ' ').slice(0, 200); } catch (e) {}
  return `HTTP ${res.status} ${res.headers && res.headers.get ? (res.headers.get('server') || '') : ''} ${body}`.trim();
}

/** 검색 페이지를 먼저 열어 세션 쿠키를 받음 (없으면 빈 문자열) */
async function warmup(fetchImpl) {
  try {
    const r = await fetchImpl('https://notams.aim.faa.gov/notamSearch/nsapp.html', { headers: { 'User-Agent': UA, 'Accept': 'text/html' } });
    const raw = r.headers && r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    return raw.map(c => c.split(';')[0]).join('; ');
  } catch (e) { return ''; }
}

/** 한 묶음(위치지시자 최대 10개)을 모든 페이지까지 받음. 한 페이지라도 실패하거나 끝까지 못 받으면 묶음 전체를 실패로 봄 */
async function fetchBatch(group, fetchImpl, cookie) {
  const texts = [];
  for (let page = 0, offset = 0; page < MAX_PAGES; page++) {
    let data;
    try {
      const res = await fetchImpl(SEARCH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
          'Origin': 'https://notams.aim.faa.gov',
          'Referer': 'https://notams.aim.faa.gov/notamSearch/nsapp.html',
          'User-Agent': UA,
          ...(cookie ? { 'Cookie': cookie } : {})
        },
        body: formBody(group, offset)
      });
      if (!res.ok) throw new Error(await errDetail(res));
      data = await res.json();
    } catch (e) {
      return { texts, error: `offset ${offset}: ${e.message}` };
    }
    if (data.error) return { texts, error: String(data.error) };
    if (!Array.isArray(data.notamList)) return { texts, error: '응답 형식 오류(notamList 없음)' };
    const list = data.notamList;
    for (const it of list) { const t = itemToText(it); if (t) texts.push(t); }
    const total = Number.isFinite(+data.totalNotamCount) && data.totalNotamCount !== '' && data.totalNotamCount != null ? +data.totalNotamCount : null;
    offset += list.length;
    if (total != null && offset >= total) return { texts, error: null };
    if (!list.length) return total == null || total === 0 ? { texts, error: null } : { texts, error: `불완전(${offset}/${total})` };
    if (total == null && list.length < PAGE) return { texts, error: null };
  }
  return { texts, error: `페이지 상한 초과(${MAX_PAGES * PAGE}건 이상) — 잘림` };
}

/** 위치지시자별 NOTAM 건수 */
export function countByLocation(raws) {
  const m = new Map();
  for (const r of raws) for (const l of locationsOf(r)) m.set(l, (m.get(l) || 0) + 1);
  return m;
}
/**
 * 직전 건수와 비교해 의심스러운 위치: 직전 5건 이상인데 0건, 또는 직전 20건 이상인데 절반 미만
 * (서버가 오류 대신 빈 목록·일부만 돌려주는 경우를 잡기 위함)
 */
/**
 * 다음 회차 비교 기준 건수. 직전 회차에 '건수 급감'으로 보류된 위치는 합친 건수(옛것+새것) 대신
 * 그때 서버가 실제로 준 건수(got)를 기준으로 삼는다 → 두 번 연속 같은 결과면 진짜 변화로 받아들임
 * (일괄 취소·동시 만료 뒤 위치가 계속 '실패'에 갇히는 것 방지)
 */
export function prevCountsOf(prev) {
  if (!prev || !Array.isArray(prev.notams)) return null;
  const m = countByLocation(prev.notams);
  for (const [l, st] of Object.entries(prev.locStatus || {})) if (st && st.suspect && typeof st.got === 'number') m.set(l, st.got);
  return m;
}
export function suspiciousLocations(group, raws, prevCounts) {
  if (!prevCounts) return [];
  const cur = countByLocation(raws);
  return group.filter(l => {
    const p = prevCounts.get(l) || 0, c = cur.get(l) || 0;
    return (p >= 5 && c === 0) || (p >= 20 && c < p * 0.5);
  });
}

/**
 * 전체 수집. 묶음마다: NOTAM Search(실패·의심 시 한 번 재시도) → DINS → 그래도 안 되면 failed에 기록
 * prevCounts(Map 위치→직전 건수)가 있으면 갑자기 비거나 크게 줄어든 위치도 실패로 처리
 * 반환 {notams, errors, failed:[위치지시자], sources:Set}
 */
export async function fetchAll(locations, fetchImpl = fetch, log = console.log, prevCounts = null, deadlineMs = DEADLINE_MS) {
  const f = withTimeout(fetchImpl);
  const t0 = Date.now();
  const texts = new Map();
  const errors = [], failed = [], suspect = [], sources = new Set();
  const cookie = await warmup(f);
  const add = arr => arr.forEach(t => texts.set(t.replace(/\s+/g, ' '), t));
  for (let i = 0; i < locations.length; i += BATCH) {
    const group = locations.slice(i, i + BATCH);
    if (Date.now() - t0 > deadlineMs) { errors.push(`${group.join(',')} 회차 시간 초과로 건너뜀`); failed.push(...group); continue; }
    let r = await fetchBatch(group, f, cookie);
    let sus = r.error ? [] : suspiciousLocations(group, r.texts, prevCounts);
    if (r.error || sus.length) {
      errors.push(`${group.join(',')} ${r.error || '건수 급감 ' + sus.join(',')} (재시도)`);
      r = await fetchBatch(group, f, cookie);
      sus = r.error ? [] : suspiciousLocations(group, r.texts, prevCounts);
    }
    if (!r.error) {
      add(r.texts); sources.add('FAA NOTAM Search');
      if (sus.length) { errors.push(`${sus.join(',')} 건수 급감 — 직전 수집본 유지`); failed.push(...sus); suspect.push(...sus); }
      log(`${group.join(',')}: 누적 ${texts.size}건${sus.length ? ` (의심 ${sus.join(',')})` : ''}`);
      continue;
    }
    errors.push(`${group.join(',')} ${r.error}`);
    const d = await fetchDins(group, f, () => {});
    if (!d.errors.length && d.notams.length) {
      const dsus = suspiciousLocations(group, d.notams, prevCounts);
      add(d.notams); sources.add('FAA DINS');
      if (dsus.length) { errors.push(`DINS ${dsus.join(',')} 누락 — 직전 수집본 유지`); failed.push(...dsus); suspect.push(...dsus); }
      log(`${group.join(',')}: DINS로 대체, 누적 ${texts.size}건`);
      continue;
    }
    errors.push(...d.errors);
    failed.push(...group);
    log(`${group.join(',')}: 실패`);
  }
  return { notams: [...texts.values()], errors, failed, suspect, sources };
}

/** NOTAM 원문의 A) 위치지시자 목록 */
export function locationsOf(raw) {
  const m = String(raw).match(/(?:^|\s)A\)\s*([A-Z]{4}(?:\s+[A-Z]{4})*)/);
  return m ? m[1].split(/\s+/).filter(l => l !== 'PART') : []; // "A) RKSW PART 1 OF 2"
}

// ---- 보조 소스: FAA DINS (ICAO 원문을 <PRE> 블록으로 돌려줌) ----
const DINS_URL = 'https://www.notams.faa.gov/dinsQueryWeb/queryRetrievalMapAction.do';

export function parseDinsHtml(html) {
  const out = [];
  const re = /<pre[^>]*>([\s\S]*?)<\/pre>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const t = m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&').replace(/\r/g, '').trim();
    if (/Q\)|E\)/.test(t)) out.push(t);
  }
  return out;
}

export async function fetchDins(locations, fetchImpl = fetch, log = console.log) {
  const texts = new Map();
  const errors = [];
  for (let i = 0; i < locations.length; i += BATCH) {
    const group = locations.slice(i, i + BATCH);
    const q = new URLSearchParams({ reportType: 'Raw', retrieveLocId: group.join(' '), actionType: 'notamRetrievalByICAOs', submit: 'View NOTAMs' });
    try {
      const res = await fetchImpl(DINS_URL + '?' + q, { headers: { 'User-Agent': UA, 'Accept': 'text/html' } });
      if (!res.ok) throw new Error(await errDetail(res));
      for (const t of parseDinsHtml(await res.text())) texts.set(t.replace(/\s+/g, ' '), t);
    } catch (e) {
      errors.push(`DINS ${group.join(',')}: ${e.message}`);
    }
    log(`DINS ${group.join(',')}: 누적 ${texts.size}건`);
  }
  return { notams: [...texts.values()], errors };
}

/** 수집 결과 + 직전 데이터 → 게시할 notams.json 객체 (실패 위치는 직전 것 유지, 위치별 마지막 정상 수집 시각) */
export function assemble(a, prev, locations, nowIso) {
  const failedSet = new Set(a.failed);
  const notams = a.notams.slice();   // 받은 것 + 실패 위치의 직전 것 (합집합, 보수적)
  let reused = 0;
  if (failedSet.size && prev) {
    const keep = (prev.notams || []).filter(r => locationsOf(r).some(l => failedSet.has(l)));
    const seen = new Set(notams.map(t => t.replace(/\s+/g, ' ')));
    for (const r of keep) if (!seen.has(r.replace(/\s+/g, ' '))) { notams.push(r); reused++; }
  }
  const prevStatus = (prev && prev.locStatus) || {};
  const counts = countByLocation(notams), gotCounts = countByLocation(a.notams);
  const suspectSet = new Set(a.suspect || []);
  const locStatus = {};
  for (const l of locations) {
    locStatus[l] = failedSet.has(l) ? { lastOk: prevStatus[l] ? prevStatus[l].lastOk : (prev ? prev.updated : null), count: counts.get(l) || 0, failed: true }
      : { lastOk: nowIso, count: counts.get(l) || 0 };
    if (suspectSet.has(l)) Object.assign(locStatus[l], { suspect: true, got: gotCounts.get(l) || 0 });
  }
  return { updated: nowIso, source: [...a.sources].join(' + ') || 'FAA', locations, failedLocations: a.failed, reused, locStatus, count: notams.length, errors: a.errors, notams };
}
// @@CORE-END

if (import.meta.url === `file://${process.argv[1]}`) {
  const locFile = process.argv[2] || 'notam-locations.txt';
  const out = process.argv[3] || 'notams.json';
  const prevFile = process.argv[4];
  const locations = readLocations(readFileSync(locFile, 'utf8'));
  let prev = null;
  try { if (prevFile && existsSync(prevFile)) prev = JSON.parse(readFileSync(prevFile, 'utf8')); } catch (e) { prev = null; }
  const prevCounts = prevCountsOf(prev);
  const a = await fetchAll(locations, fetch, console.log, prevCounts);
  a.errors.forEach(e => console.error('오류:', e));
  if (!a.notams.length) {
    console.error('NOTAM을 하나도 받지 못했습니다. 기존 데이터를 유지합니다.');
    process.exit(1);
  }
  const data = assemble(a, prev, locations, new Date().toISOString());
  if (data.reused) console.error(`실패한 위치 ${a.failed.join(',')} — 직전 수집본(${prev.updated}) NOTAM ${data.reused}건 유지`);
  writeFileSync(out, JSON.stringify(data));
  const notams = data.notams;
  console.log(`저장: ${out} (${notams.length}건${a.failed.length ? `, 실패 위치 ${a.failed.length}개` : ''})`);
}
