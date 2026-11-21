// GitHub Actions에서 주기적으로 실행: FAA NOTAM Search(키 불필요)에서 NOTAM 원문을 받아 notams.json으로 저장.
// 사용: node scripts/fetch-notams.mjs [locations.txt] [out.json]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const SEARCH_URL = 'https://notams.aim.faa.gov/notamSearch/search';
const BATCH = 10;        // 한 번에 묻는 위치지시자 수
const PAGE = 30;         // FAA 검색 페이지 크기
const MAX_PAGES = 40;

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

/** 한 묶음(위치지시자 최대 10개)을 모든 페이지까지 받음. 한 페이지라도 실패하면 묶음 전체를 실패로 봄 */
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
    const list = data.notamList || [];
    for (const it of list) { const t = itemToText(it); if (t) texts.push(t); }
    const total = +data.totalNotamCount || 0;
    offset += list.length;
    if (!list.length || offset >= total || list.length < PAGE) break;
  }
  return { texts, error: null };
}

/**
 * 전체 수집. 묶음마다: NOTAM Search → 실패 시 한 번 재시도 → 그래도 실패하면 DINS → 그래도 실패하면 failed에 기록
 * 반환 {notams, errors, failed:[위치지시자], sources:Set}
 */
export async function fetchAll(locations, fetchImpl = fetch, log = console.log) {
  const texts = new Map();
  const errors = [], failed = [], sources = new Set();
  const cookie = await warmup(fetchImpl);
  const add = arr => arr.forEach(t => texts.set(t.replace(/\s+/g, ' '), t));
  for (let i = 0; i < locations.length; i += BATCH) {
    const group = locations.slice(i, i + BATCH);
    let r = await fetchBatch(group, fetchImpl, cookie);
    if (r.error) { errors.push(`${group.join(',')} ${r.error} (재시도)`); r = await fetchBatch(group, fetchImpl, cookie); }
    if (!r.error) { add(r.texts); sources.add('FAA NOTAM Search'); log(`${group.join(',')}: 누적 ${texts.size}건`); continue; }
    errors.push(`${group.join(',')} ${r.error}`);
    const d = await fetchDins(group, fetchImpl, () => {});
    if (!d.errors.length && d.notams.length) { add(d.notams); sources.add('FAA DINS'); log(`${group.join(',')}: DINS로 대체, 누적 ${texts.size}건`); continue; }
    errors.push(...d.errors);
    failed.push(...group);
    log(`${group.join(',')}: 실패`);
  }
  return { notams: [...texts.values()], errors, failed, sources };
}

/** NOTAM 원문의 A) 위치지시자 목록 */
export function locationsOf(raw) {
  const m = String(raw).match(/(?:^|\s)A\)\s*([A-Z]{4}(?:\s+[A-Z]{4})*)/);
  return m ? m[1].split(/\s+/) : [];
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const locFile = process.argv[2] || 'notam-locations.txt';
  const out = process.argv[3] || 'notams.json';
  const prevFile = process.argv[4];
  const locations = readLocations(readFileSync(locFile, 'utf8'));
  const a = await fetchAll(locations);
  a.errors.forEach(e => console.error('오류:', e));
  let notams = a.notams, reused = 0;
  // 실패한 위치지시자는 직전 수집본의 NOTAM을 그대로 유지 (사라진 것처럼 보이지 않게) — 앱에 경고 표시
  if (a.failed.length && prevFile && existsSync(prevFile)) {
    const failed = new Set(a.failed);
    const prev = JSON.parse(readFileSync(prevFile, 'utf8'));
    const keep = (prev.notams || []).filter(r => locationsOf(r).some(l => failed.has(l)));
    const seen = new Set(notams.map(t => t.replace(/\s+/g, ' ')));
    for (const r of keep) if (!seen.has(r.replace(/\s+/g, ' '))) { notams.push(r); reused++; }
    console.error(`실패한 위치 ${a.failed.join(',')} — 직전 수집본(${prev.updated}) NOTAM ${reused}건 유지`);
  }
  if (!a.notams.length) {
    console.error('NOTAM을 하나도 받지 못했습니다. 기존 데이터를 유지합니다.');
    process.exit(1);
  }
  writeFileSync(out, JSON.stringify({
    updated: new Date().toISOString(), source: [...a.sources].join(' + ') || 'FAA',
    locations, failedLocations: a.failed, reused, count: notams.length, errors: a.errors, notams
  }));
  console.log(`저장: ${out} (${notams.length}건${a.failed.length ? `, 실패 위치 ${a.failed.length}개` : ''})`);
}
