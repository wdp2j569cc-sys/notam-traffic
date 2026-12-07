/* app.js — 내 주변 NOTAM 본체 (lock.js가 잠금 해제 후 불러옴) */
'use strict';
const APP_VER = 'v31';
const VAPID_PUBLIC = 'BAD9VkAR9bCqI_1ssG26vBTq5G4qvh5gfQvUN70rpbKELZG3bid5gG3CsBB01m0A-EpKFjr7HxEpdfzb57w-xno';
const AIM_URL = 'https://aim.koca.go.kr';
const AIP_TYPES = {
  P: { ko: '금지구역', col: '#ff1744' }, R: { ko: '제한구역', col: '#ff6d00' }, D: { ko: '위험구역', col: '#ffd600' },
  MOA: { ko: '군작전구역', col: '#d500f9' }, UA: { ko: '초경량비행장치구역', col: '#00e676' }, CATA: { ko: '민간항공훈련구역', col: '#1de9b6' },
  TMA: { ko: '접근관제구역', col: '#2979ff' }, ROUTE: { ko: '항로', col: '#00b8d4' }
};
// 초기화 중 화면 요소가 없으면(옛 index.html이 캐시된 경우 등) 오류로 멈추지 않도록 빈 요소를 돌려주고 기록
const missingEls = new Set();
let appInitDone = false;
const $ = id => document.getElementById(id) || (appInitDone ? null : (missingEls.add(id), document.createElement('div')));
// 민감 항목은 lock.js의 암호화 금고(window.SECURE)로, 나머지(공개 데이터·화면 설정)는 localStorage로
const store = {
  get(k, d) {
    if (window.SECURE && SECURE.has(k)) return SECURE.get(k, d);
    try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
  },
  set(k, v) {
    if (window.SECURE && SECURE.has(k)) { SECURE.set(k, v); return; }
    try { localStorage.setItem(k, JSON.stringify(v)); }
    catch (e) { if (!store.warned) { store.warned = true; setTimeout(() => toast('기기 저장 공간이 부족해 일부 데이터를 저장하지 못했습니다'), 0); } }
  }
};
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function dataUrl() {
  // ?data= 는 같은 사이트 안의 상대 경로만 허용 (다른 출처의 가짜 목록으로 바꿔치기 방지)
  const custom = new URLSearchParams(location.search).get('data');
  if (custom && /^[\w./-]+$/.test(custom) && !custom.includes('..') && !custom.startsWith('/')) return custom;
  // GitHub Pages면 GitHub Actions 수집본(raw), 그 밖(Cloudflare 등)은 중계 서버, 둘 다 아니면 설정 필요(null)
  const h = location.hostname, seg = location.pathname.split('/').filter(Boolean)[0];
  if (h.endsWith('.github.io') && seg) return `https://raw.githubusercontent.com/${h.split('.')[0]}/${seg}/notam-data/notams.json`;
  if (state.relayUrl) return state.relayUrl.replace(/\/$/, '') + '/notams.json';
  if (/^(localhost|127\.0\.0\.1)$/.test(h)) return 'notams.json';
  return null;
}
const onGitHubPages = () => location.hostname.endsWith('.github.io');

// ───────── 상태 ─────────
const state = {
  pos: store.get('nn_pos', null),
  mode: store.get('nn_mode', 'gps'),            // 'gps' | 'ref'
  ref: store.get('nn_ref', null),               // {kind, pts:[{lat,lon}], name}
  saved: store.get('nn_saved2', null),
  radius: store.get('nn_radius', 25),
  win: store.get('nn_win', { h: 0 }),           // {h:0|6|24|72} 또는 {h:'c', from, to}
  altLo: store.get('nn_altLo', ''), altHi: store.get('nn_altHi', ''), terrain: store.get('nn_terrain', 1000),
  data: store.get('nn_data', null),
  pasted: store.get('nn_paste', ''),
  baseline: store.get('nn_base', null),         // {t, raws}
  checks: store.get('nn_checks', {}),
  onlyUnchecked: store.get('nn_unchk', false),
  showMap: store.get('nn_map', true),
  op: store.get('nn_op', false), night: store.get('nn_night', false),
  fetchErr: null, picking: null, kindSel: 'point'
};
// 이전 버전 지정 지점·저장 지점 이전
if (!state.saved) {
  state.saved = (store.get('nn_saved', []) || []).map(p => ({ kind: 'point', pts: [{ lat: p.lat, lon: p.lon }], name: p.name }));
  store.set('nn_saved2', state.saved);
}
if (!state.ref && store.get('nn_point', null)) {
  const p = store.get('nn_point'); state.ref = { kind: 'point', pts: [{ lat: p.lat, lon: p.lon }], name: p.name || '지정 지점' };
}
if (state.mode === 'point') state.mode = 'ref';

// ───────── 시간 표기 ─────────
const pad = n => String(n).padStart(2, '0');
function kstStr(ms, withDate = true) {
  const d = new Date(ms + 9 * 3600e3);
  return (withDate ? `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())} ` : '') + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
function zStr(ms, withDate = true) {
  const d = new Date(ms);
  return (withDate ? pad(d.getUTCDate()) + '/' : '') + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + 'Z';
}
const both = ms => `${kstStr(ms)} KST <span class="small">(${zStr(ms)})</span>`;
function span(a, b) {
  const sameDay = kstStr(a).slice(0, 5) === kstStr(b).slice(0, 5);
  return `${kstStr(a)}–${sameDay ? kstStr(b, false) : kstStr(b)} KST <span class="small">(${zStr(a)}–${zStr(b, !sameDay)})</span>`;
}
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return '방금'; if (m < 60) return m + '분 전';
  if (m < 1440) return Math.floor(m / 60) + '시간 전'; return Math.floor(m / 1440) + '일 전';
}
const toLocalInput = ms => { const d = new Date(ms + 9 * 3600e3); return d.toISOString().slice(0, 16); };
const fromLocalInput = v => { const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) - 9 * 3600e3 : null; };

/** 조회 시간창 [from, to] (ms) */
function windowRange() {
  const now = Date.now();
  if (state.win.h === 'c' && state.win.from && state.win.to && state.win.to > state.win.from) return [state.win.from, state.win.to];
  const h = state.win.h === 'c' ? 0 : state.win.h;
  return [now, now + Math.max(h * 3600e3, 60e3)];
}

// ───────── 기준 형상 ─────────
const fmtLL = p => `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;
const KIND_KO = { point: '지점', area: '구역', route: '경로' };
function refShape() {
  if (state.mode === 'ref' && state.ref && state.ref.pts.length) return Object.assign({}, state.ref, { buffer: state.radius });
  if (state.pos) return { kind: 'point', pts: [{ lat: state.pos.lat, lon: state.pos.lon }], name: '내 위치', buffer: state.radius };
  return null;
}
function refLabel() {
  const r = refShape(); if (!r) return '';
  if (state.mode !== 'ref') return `📍 내 위치 ${fmtLL(r.pts[0])}${state.pos ? ' (' + ago(state.pos.t) + ')' : ''}`;
  return `📌 <b>${esc(r.name || KIND_KO[r.kind])}</b> · ${KIND_KO[r.kind]}${r.kind === 'point' ? ' ' + fmtLL(r.pts[0]) : ' ' + r.pts.length + '점'}`;
}

// ───────── 표시 보조 ─────────
const DIRS = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
const dirName = deg => DIRS[Math.round(deg / 45) % 8];
function colorOf(x) {
  if (x.rel && x.rel.basis === 'inside') return '#ff4d4d';
  const q = x.n.qcode || '';
  if (q[1] === 'R') return '#ff9f43';
  if (q[1] === 'W') return '#f5c451';
  return '#4da3ff';
}
const pad3 = v => String(v).padStart(3, '0');
function altText(x) {
  const n = x.n;
  if (n.lower || n.upper) return `${n.lower || '?'} ~ ${n.upper || '?'}`;
  if (n.lowerFL != null && n.upperFL != null) return `FL${pad3(n.lowerFL)} ~ FL${pad3(n.upperFL)}`;
  return '';
}
function altFilter() {
  const lo = state.altLo === '' || !isFinite(+state.altLo) ? -Infinity : +state.altLo;
  const hi = state.altHi === '' || !isFinite(+state.altHi) ? Infinity : +state.altHi;
  return { lo, hi };
}

// ───────── 데이터 결합 ─────────
let parsedCache = { src: null, list: [] };
function allNotams() {
  const src = (state.data ? state.data.updated : '') + '|' + state.pasted;
  if (parsedCache.src === src) return parsedCache.list;
  const raws = [];
  if (state.data && state.data.notams) raws.push(...state.data.notams);
  if (state.pasted.trim()) raws.push(...NOTAM.splitNotams(state.pasted));
  parsedCache = { src, list: raws.map(r => { try { return NOTAM.parseNotam(r); } catch (e) { return null; } }).filter(Boolean) };
  return parsedCache.list;
}
let baseCache = { t: null };
function baselineInfo() {
  if (!state.baseline) return null;
  if (baseCache.t !== state.baseline.t) {
    const list = state.baseline.raws.map(r => { try { return NOTAM.parseNotam(r); } catch (e) { return null; } }).filter(Boolean);
    baseCache = { t: state.baseline.t, list, keys: new Set(list.map(NEAR.keyOf)), ids: new Set(list.map(n => n.id).filter(Boolean)) };
  }
  return baseCache;
}
function setBaseline() {
  state.baseline = { t: new Date().toISOString(), raws: state.data ? state.data.notams.slice() : [] };
  store.set('nn_base', state.baseline);
}

// ───────── 렌더링 ─────────
let keyMap = {};
function card(x, key) {
  const n = x.n, now = Date.now(), a = x.rel;
  keyMap[key] = x.key;
  const inside = a.basis === 'inside';
  const ns = NEAR.nowState(n, now);
  let b = '';
  if (x.isNew) b += `<span class="badge b-new">${x.changed ? '변경' : 'NEW'}</span>`;
  if (inside) b += `<span class="badge b-in">${state.mode !== 'ref' ? '현재 위치 포함' : state.ref.kind === 'point' ? '기준점 포함' : '기준과 겹침'}</span>`;
  if (!ns.known) b += '<span class="badge b-unk">시간대 확인 필요</span>';
  else if (ns.active) b += `<span class="badge b-act">운용 중${ns.until === Infinity ? (n.est ? ' (종료 미정)' : ' (PERM)') : ' ~' + kstStr(ns.until, ns.until - now > 20 * 3600e3)}</span>`;
  else if (ns.next) b += `<span class="badge b-soon">다음 ${kstStr(ns.next[0])}</span>`;
  else b += '<span class="badge b-off">7일 내 운용 없음</span>';
  if (x.alt.agl) b += '<span class="badge b-agl">AGL</span>';
  if (n.est && n.end && n.end.getTime() < now) b += '<span class="badge b-unk">예상 종료(EST) 경과 — 유효 여부 확인</span>';
  let dist = '';
  if (inside) dist = '겹침';
  else if (a.basis === 'qcircle' && a.distNm === 0) dist = 'Q원 범위 안';
  else if (a.basis === 'location') dist = a.distNm === 0 ? '비행장 범위 안' : `${a.distNm < 10 ? a.distNm.toFixed(1) : Math.round(a.distNm)} NM (비행장 기준)`;
  else if (a.basis === 'unknown') dist = '위치 미상';
  else if (a.distNm != null) {
    const r = refShape(), c = a.center, rp = r.kind === 'point' ? r.pts[0] : null;
    dist = `${a.distNm < 10 ? a.distNm.toFixed(1) : Math.round(a.distNm)} NM` +
      (c && rp ? ' ' + dirName(NOTAM.bearingDeg(rp.lat, rp.lon, c[0], c[1])) : '') + (a.basis === 'qcircle' ? ' (Q원)' : '');
  }
  const B = n.start ? n.start.getTime() : null, C = n.end ? n.end.getTime() : null;
  const valid = `${B ? both(B) : '?'} ~ ${n.perm ? 'PERM' : C ? both(C) : '?'}${n.est ? ' EST' : ''}`;
  let sched = '';
  if (n.schedule) {
    sched = `<br>⏱ ${esc(n.schedule.replace(/\s+/g, ' '))}`;
    if (x.intervals && x.intervals.length) {
      const shown = x.intervals.slice(0, 3).map(([s, e]) => span(s, e)).join('<br>&nbsp;&nbsp;&nbsp;');
      sched += `<br>▶ 조회 시간 내 운용: ${shown}${x.intervals.length > 3 ? ` 외 ${x.intervals.length - 3}회` : ''}`;
    } else if (x.intervals) sched += '<br>▶ 조회 시간 내 운용 없음';
    else sched += '<br><span class="warn">▶ 운용 시간 형식을 자동 해석하지 못함 — 원문 확인</span>';
  }
  const alt = altText(x);
  const text = n.text || n.raw, long = text.length > 160, done = !!state.checks[x.key];
  return `<div class="card${inside ? ' inside' : ''}${done ? ' done' : ''}" id="c-${key}">
    <div class="top" onclick="focusMap('${key}')"><span class="cat"><span class="sw" style="background:${colorOf(x)}"></span>${esc(NEAR.category(n))}</span><span class="dist">${esc(dist)}</span></div>
    <div class="meta">${b}${esc(n.id || '')} ${esc((n.locations || []).join(' '))}</div>
    <div class="meta">🕒 ${valid}${sched}${alt ? `<br>↕ <b>${esc(alt)}</b>` : ''}</div>
    <div class="txt${long && !state.printing ? ' clip' : ''}" onclick="this.classList.remove('clip')">${esc(text)}</div>
    <div class="foot"><button class="${done ? 'ok' : ''}" onclick="toggleCheck('${key}')">${done ? '✔ 확인함' : '☐ 확인'}</button></div>
  </div>`;
}

let lastCounts = { main: 0, noWin: 0 };
function render() {
  lastCounts = { main: 0, noWin: 0 };
  const [from, to] = windowRange();
  const now = Date.now();
  keyMap = {};
  const st = [];
  if (state.data) st.push(`데이터 ${ago(state.data.updated)} · ${state.data.notams.length}건`);
  if (state.fetchErr) st.push(`<span class="warn">갱신 실패(${esc(state.fetchErr)})${state.data ? ' — 저장된 데이터 표시' : ''}</span>`);
  const rl = refLabel(); if (rl) st.push(rl);
  st.push(`시간 ${span(from, to)}`);
  $('status').innerHTML = st.join(' · ');
  renderFresh();
  renderWinWarn(from, to);
  renderCondSum();

  const ref = refShape();
  if (!ref) {
    drawMap([]); $('summary').textContent = '';
    $('list').innerHTML = '<div class="empty">📍 버튼을 눌러 위치 사용을 허용하거나, 📌 기준에서 지점·구역·경로를 지정하세요.</div>';
    hideSections(); return;
  }
  const list = allNotams();
  if (!list.length && !dataUrl()) {
    drawMap([]); $('summary').textContent = '';
    $('fresh').className = 'lv1'; $('fresh').innerHTML = relaySetupCard(); bindRelaySetup();
    $('list').innerHTML = '<div class="empty">위에 중계 서버 주소를 넣으면 NOTAM을 받아 옵니다.</div>'; hideSections(); return;
  }
  if (!list.length) {
    drawMap([]); $('summary').textContent = '';
    $('list').innerHTML = `<div class="empty">NOTAM 데이터가 없습니다.<br>${state.fetchErr ? '자동 수집 데이터를 받지 못했습니다. 아래에 원문을 붙여넣을 수 있습니다.' : '불러오는 중…'}</div>`;
    hideSections(); return;
  }
  const af = altFilter();
  const res = NEAR.evaluate(list, { ref, from, to, altLo: af.lo, altHi: af.hi, terrainFt: +state.terrain || 0 });
  const base = baselineInfo();
  for (const x of res) {
    x.isNew = !!(base && !base.keys.has(x.key));
    x.changed = x.isNew && x.n.type === 'NOTAMR' && !!x.n.refId && base.ids.has(x.n.refId);
  }
  const wide = res.filter(x => x.rel.basis === 'wide');
  const unk = res.filter(x => x.rel.basis === 'unknown');
  const local = res.filter(x => x.rel.basis !== 'wide' && x.rel.basis !== 'unknown');
  const altOut = local.filter(x => !x.altOk);
  const noWin = local.filter(x => x.altOk && x.inWindow === false);
  let main = local.filter(x => x.altOk && x.inWindow !== false);
  let opHidden = 0;
  if (state.op) { const all = main.length; main = main.filter(x => { const s = NEAR.nowState(x.n, now); return !s.known || s.active || (s.next && s.next[0] - now < 3 * 3600e3); }); opHidden = all - main.length; }
  const unchecked = main.filter(x => !state.checks[x.key]).length;
  const shown = state.onlyUnchecked ? main.filter(x => !state.checks[x.key]) : main;
  const newCnt = main.filter(x => x.isNew).length;

  lastCounts = { main: main.length, noWin: noWin.length };
  $('summary').innerHTML = (state.win.h === 'c' ? `📅 <b>${kstStr(from)}–${kstStr(to)}</b> 기간 · ` : '') + `표시 <b>${shown.length}</b>건 · 확인 <b>${main.length - unchecked}/${main.length}</b>` +
    (newCnt ? ` · <span style="color:#b388ff">신규·변경 <b>${newCnt}</b></span>` : '') +
    (base ? ` <span class="small">(기준 ${kstStr(new Date(base.t).getTime())} KST)</span>` : '') +
    (state.onlyUnchecked ? ' · <span class="warn">미확인만</span>' : '') + (state.op ? ` · <b>수행 모드</b>(운용 중·3시간 내 시작${opHidden ? `, 나중 운용 ${opHidden}건 숨김` : ''})` : '');
  $('list').innerHTML = shown.length ? shown.map(x => card(x, 'm' + main.indexOf(x))).join('')
    : `<div class="empty">${main.length ? '모든 항목을 확인했습니다.' : `조건(${KIND_KO[ref.kind]} ±${state.radius} NM, 선택 시간, 고도)에 맞는 NOTAM이 없습니다.`}<br><span class="small">수집 대상 ${state.data ? (state.data.locations || []).length : 0}개 위치지시자 기준</span></div>`;
  section('noWin', noWin, '선택 시간대에 운용하지 않는 NOTAM (D항목 기준)', 'n');
  section('altOut', altOut, '시험 고도 범위 밖 NOTAM', 'a');
  section('wide', wide, '광역 NOTAM (FIR·레이더 범위 등)', 'w');
  section('unk', unk, '위치 확인 필요 NOTAM (좌표 없음 — 원문의 위치를 직접 확인)', 'u');
  // '지금'·수행 모드: 조회 시간 뒤 3시간 안에 시작하는 NOTAM을 따로 보여 줌 (출발 직전 확인에서 놓치지 않게)
  let soon = [];
  if (state.win.h !== 'c' && state.win.h < 6) {
    const shownKeys = new Set(res.map(x => x.key));
    soon = NEAR.evaluate(list, { ref, from: to, to: now + 3 * 3600e3, altLo: af.lo, altHi: af.hi, terrainFt: +state.terrain || 0 })
      .filter(x => !shownKeys.has(x.key) && x.rel.basis !== 'wide' && x.inWindow !== false);
  }
  section('soon', soon, '곧 시작 — 3시간 안에 운용이 시작되는 NOTAM', 's');
  renderAip(ref, af);
  if (typeof renderTraffic === 'function' && state.trafficOn) renderTraffic();
  renderGone(base, ref, from, to, af, list);
  drawMap(main.map((x, i) => ({ x, key: 'm' + i })));
  $('baseBtn').textContent = newCnt ? `✔ 지금까지 확인 (NEW ${newCnt})` : '✔ 지금까지 확인';
}
/** 처음 실행: 중계 서버 주소 입력 카드 */
function relaySetupCard() {
  return `<div><div class="cat">📡 중계 서버 주소를 넣어 주세요</div>
    <div class="meta" style="margin:8px 0">이 앱은 Cloudflare 중계 서버에서 NOTAM과 실시간 항공기를 받습니다. Worker를 만든 뒤 나온 주소(<code>https://notam-relay.○○.workers.dev</code>)를 붙여넣으세요.</div>
    <div class="row"><input id="relaySetup" class="grow" placeholder="https://notam-relay.○○.workers.dev" autocapitalize="off" autocorrect="off"><button id="relaySetupGo" class="main">저장</button></div>
    <div class="small" id="relaySetupMsg" style="margin-top:6px"></div></div>`;
}
function bindRelaySetup() {
  const go = document.getElementById('relaySetupGo'); if (!go) return;
  go.onclick = () => {
    const u = document.getElementById('relaySetup').value.trim().replace(/\/$/, '');
    if (!/^https:\/\/[\w.-]+(\/[\w./-]*)?$/.test(u)) { document.getElementById('relaySetupMsg').innerHTML = '<span class="warn">https://로 시작하는 주소를 넣어 주세요</span>'; return; }
    state.relayUrl = u; store.set('nn_relayUrl', u); $('relayUrl').value = u; traf.blocked.clear();
    document.getElementById('relaySetupMsg').textContent = '확인 중…';
    loadData(true); if (state.trafficOn) pollTraffic();
  };
}
function section(id, arr, title, p) {
  $(id + 'Box').hidden = !arr.length;
  $(id + 'Sum').textContent = `${title} ${arr.length}건`;
  $(id + 'Title').textContent = `${title} ${arr.length}건`;
  $(id).innerHTML = arr.map((x, i) => card(x, p + i)).join('');
}
function hideSections() { ['noWin', 'altOut', 'wide', 'unk', 'soon', 'gone'].forEach(id => $(id + 'Box').hidden = true); }
function renderGone(base, ref, from, to, af, list) {
  if (!base) { $('goneBox').hidden = true; return; }
  const cur = new Set(list.map(NEAR.keyOf));
  const gone = NEAR.evaluate(base.list.filter(n => !cur.has(NEAR.keyOf(n))), { ref, from, to, altLo: af.lo, altHi: af.hi, terrainFt: +state.terrain || 0 })
    .filter(x => x.rel.basis !== 'wide');
  $('goneBox').hidden = !gone.length;
  const t = `기준 이후 사라진 NOTAM (취소·대체·만료) ${gone.length}건`;
  $('goneSum').textContent = t; $('goneTitle').textContent = t;
  $('gone').innerHTML = gone.map((x, i) => card(x, 'g' + i)).join('');
}
function renderFresh() {
  const el = $('fresh');
  if (!state.data && !dataUrl()) return; // 설정 카드가 표시 중
  if (!state.data) { el.className = ''; return; }
  const m = (Date.now() - new Date(state.data.updated).getTime()) / 60000;
  const aim = `<a href="${AIM_URL}" target="_blank" rel="noopener">AIM Korea</a>`;
  const f = state.data.failed || [];
  if (f.length) {
    el.className = 'lv2';
    const ls = state.data.locStatus || {};
    const oks = f.map(l => ls[l] && ls[l].lastOk).filter(Boolean).map(t => new Date(t).getTime()).filter(isFinite);
    const oldest = oks.length ? Math.min(...oks) : null;
    const since = oldest ? `마지막 정상 수집 ${kstStr(oldest)} KST(${ago(new Date(oldest).toISOString())})` : '마지막 정상 수집 시각 모름';
    el.innerHTML = `⚠︎ 최근 수집에서 <b>${esc(f.slice(0, 4).join(', '))}${f.length > 4 ? ` 외 ${f.length - 4}곳` : ''}</b>의 NOTAM을 받지 못했습니다. 이 위치는 이전 수집본(${state.data.reused}건, ${since})을 표시 중이며 그 뒤 새로 나오거나 취소된 것이 빠져 있을 수 있습니다. 비행 전 ${aim}에서 확인하세요.` + (m > 90 ? ` (데이터 ${ago(state.data.updated)})` : '');
    return;
  }
  if (m > 180) { el.className = 'lv2'; el.innerHTML = `⚠︎ 데이터가 ${ago(state.data.updated)} 것입니다. 이후 발행·취소분이 빠져 있을 수 있습니다. 비행 전 ${aim}에서 최종 확인하세요.`; }
  else if (m > 90) { el.className = 'lv1'; el.innerHTML = `데이터 ${ago(state.data.updated)} · 자동 갱신이 지연되고 있습니다. 비행 전 ${aim} 최종 확인.`; }
  else if (state.op) { el.className = 'lv1'; el.innerHTML = `수행 전 ${aim} 최종 확인 · 데이터 ${ago(state.data.updated)}`; }
  else el.className = '';
}
function renderWinWarn(from, to) {
  const now = Date.now(), w = [];
  if (from > now + 7 * 864e5) w.push('⚠︎ NOTAM은 보통 비행 1~2주 전에 발행됩니다. 선택한 시간의 NOTAM은 아직 발행되지 않았을 수 있습니다. 가까워지면 다시 확인하세요.');
  if (to < now) w.push('⚠︎ 지난 시간입니다. 수집 데이터에는 현재 유효한 NOTAM만 있어 당시 NOTAM이 빠져 있을 수 있습니다.');
  $('winWarn').innerHTML = w.join('<br>');
  if (state.win.h === 'c') $('custZ').textContent = `UTC ${zStr(from)} ~ ${zStr(to)}`;
}
function renderCondSum() {
  const af = altFilter(), parts = [];
  if (af.lo !== -Infinity || af.hi !== Infinity) parts.push(`${af.lo === -Infinity ? 'SFC' : af.lo + 'ft'}~${af.hi === Infinity ? 'UNL' : af.hi + 'ft'}`);
  if (state.onlyUnchecked) parts.push('미확인만');
  $('condSum').textContent = parts.join(' · ');
}

// ───────── 확인 체크 ─────────
function toggleCheck(cardKey) {
  const key = keyMap[cardKey]; if (!key) return;
  if (state.checks[key]) delete state.checks[key]; else state.checks[key] = Date.now();
  store.set('nn_checks', state.checks); render();
}

// ───────── 지도 ─────────
let map = null, layers = null, shapes = {}, pickLayer = null;
function initMap() {
  if (map || typeof L === 'undefined') return;
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView([36.5, 127.8], 7);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 16, crossOrigin: true, attribution: '© OpenStreetMap' }).addTo(map);
  map.createPane('aip'); map.getPane('aip').style.zIndex = 350;
  layers = { ref: L.layerGroup().addTo(map), notam: L.layerGroup().addTo(map) };
  pickLayer = L.layerGroup().addTo(map);
  initAipLayers();
  map.on('zoomend', () => $('map').classList.toggle('zlow', map.getZoom() < 9));
  $('map').classList.toggle('zlow', map.getZoom() < 9);
  map.on('click', e => {
    if (!state.picking) return;
    state.picking.push({ lat: +e.latlng.lat.toFixed(5), lon: +e.latlng.lng.toFixed(5) });
    if (state.kindSel === 'point') { finishPick(); return; }
    drawPick();
  });
}
function applyMapVisibility() {
  const el = $('map');
  if (typeof L === 'undefined') {
    el.classList.remove('hide');
    el.innerHTML = '<div class="empty">지도 라이브러리를 불러오지 못했습니다.<br>새로고침하거나, 설정 › Safari › 콘텐츠 차단기를 확인하세요.</div>';
    return;
  }
  el.classList.toggle('hide', !state.showMap);
  $('mapBtn').style.opacity = state.showMap ? 1 : .5;
  if (state.showMap) { initMap(); setTimeout(() => map && map.invalidateSize(), 50); }
}
function popupHtml(x, key) {
  const n = x.n, B = n.start ? n.start.getTime() : null, C = n.end ? n.end.getTime() : null;
  const alt = altText(x);
  return `<b>${esc(NEAR.category(n))}</b> ${esc(n.id || '')}<br>${B ? kstStr(B) : '?'} ~ ${n.perm ? 'PERM' : C ? kstStr(C) : '?'} KST` +
    (alt ? `<br>↕ ${esc(alt)}` : '') + (n.schedule ? `<br>⏱ ${esc(n.schedule.slice(0, 60))}` : '') +
    `<br>${esc((n.text || '').slice(0, 90))}${(n.text || '').length > 90 ? '…' : ''}` +
    `<br><button onclick="showCard('${key}')">목록에서 보기</button>`;
}
function drawRef(group, r) {
  const ll = r.pts.map(p => [p.lat, p.lon]);
  if (r.kind === 'point') {
    if (r.buffer) L.circle(ll[0], { radius: r.buffer * 1852, color: '#4da3ff', weight: 1.5, fill: false, dashArray: '6 6', interactive: false }).addTo(group);
    if (state.mode === 'ref') L.circleMarker(ll[0], { radius: 8, color: '#fff', weight: 2, fillColor: '#ff4d4d', fillOpacity: 1 }).bindPopup(esc(r.name || '기준점')).addTo(group);
    return;
  }
  if (r.kind === 'area') L.polygon(ll, { color: '#e040fb', weight: 2.5, fillOpacity: .08 }).bindPopup(esc(r.name || '기준 구역')).addTo(group);
  else {
    L.polyline(ll, { color: '#e040fb', weight: 3 }).bindPopup(esc(r.name || '기준 경로')).addTo(group);
    ll.forEach(p => L.circleMarker(p, { radius: 4, color: '#e040fb', fillOpacity: 1 }).addTo(group));
  }
  if (r.buffer) ll.forEach(p => L.circle(p, { radius: r.buffer * 1852, color: '#e040fb', weight: 1, fill: false, dashArray: '3 6', interactive: false }).addTo(group));
}
function drawMap(items) {
  if (!state.showMap || typeof L === 'undefined') return;
  initMap();
  layers.ref.clearLayers(); layers.notam.clearLayers(); shapes = {};
  const r = refShape();
  if (state.pos) L.circleMarker([state.pos.lat, state.pos.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#1e88ff', fillOpacity: 1 }).bindPopup('현재 위치(GPS)').addTo(layers.ref);
  if (!r) return;
  drawRef(layers.ref, r);
  const size = n => n.geoms.length ? (n.geoms[0].radiusNm || (n.geoms[0].pts ? 5 : 0)) : (n.q ? n.q.radiusNm || 0 : 0);
  items.slice().sort((a, b) => size(b.x.n) - size(a.x.n)).forEach(({ x, key }) => {
    const n = x.n, col = colorOf(x), grp = [];
    for (const g of n.geoms) {
      if (g.kind === 'polygon') grp.push(L.polygon(g.pts, { color: col, weight: 2, fillOpacity: .18 }));
      else if (g.kind === 'line') {
        // 회랑: 중심선 + 양쪽 반폭을 근사 표시(끝점 원) — 판정은 '선 거리 − 반폭'
        grp.push(L.polyline(g.pts, { color: col, weight: 3, opacity: .9 }));
        if (g.halfWidthNm) {
          const w = g.halfWidthNm / 60; // 위도 1도 = 60NM
          for (let i = 0; i < g.pts.length - 1; i++) {
            const [a0, a1] = g.pts[i], [b0, b1] = g.pts[i + 1], k = Math.cos((a0 + b0) / 2 * Math.PI / 180);
            const dx = (b1 - a1) * k, dy = b0 - a0, len = Math.hypot(dx, dy) || 1, ox = -dy / len * w, oy = dx / len * w; // 선에 수직인 반폭
            grp.push(L.polygon([[a0 + oy, a1 + ox / k], [b0 + oy, b1 + ox / k], [b0 - oy, b1 - ox / k], [a0 - oy, a1 - ox / k]], { color: col, weight: 1, dashArray: '3 4', fillOpacity: .1 }));
          }
          g.pts.forEach(p => grp.push(L.circle(p, { radius: g.halfWidthNm * 1852, color: col, weight: 0, fillOpacity: .1 })));
        }
      }
      else if (g.kind === 'circle') grp.push(L.circle(g.center, { radius: g.radiusNm * 1852, color: col, weight: 2, fillOpacity: .18 }));
      else if (g.kind === 'point') grp.push(L.circleMarker(g.center, { radius: 6, color: col, fillOpacity: .7 }));
    }
    if (!grp.length && n.q) grp.push(L.circle([n.q.lat, n.q.lon], { radius: Math.max(n.q.radiusNm, 0.5) * 1852, color: col, weight: 1.5, dashArray: '4 5', fillOpacity: .06 }));
    if (!grp.length) return;
    shapes[key] = L.featureGroup(grp).bindPopup(popupHtml(x, key)).addTo(layers.notam);
  });
  const sig = JSON.stringify(r.pts) + '|' + state.radius;
  if (drawMap.fitted !== sig) {
    if (r.kind === 'point') map.fitBounds(L.latLng(r.pts[0].lat, r.pts[0].lon).toBounds(Math.max(state.radius, 2) * 1852 * 2), { padding: [10, 10] });
    else map.fitBounds(L.latLngBounds(r.pts.map(p => [p.lat, p.lon])).pad(0.15), { padding: [10, 10] });
    drawMap.fitted = sig;
  }
}
function focusMap(key) {
  if (!map) return;
  if (!state.showMap) { state.showMap = true; store.set('nn_map', true); applyMapVisibility(); render(); } // 숨겨져 있으면 먼저 그림
  const fg = shapes[key];
  if (!fg) return;
  $('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
  map.closePopup();
  map.once('moveend', () => fg.openPopup());
  map.fitBounds(fg.getBounds(), { paddingTopLeft: [20, 150], paddingBottomRight: [20, 20], maxZoom: 13, animate: false });
}
function showCard(key) {
  const el = $('c-' + key); if (!el) return;
  document.querySelectorAll('.card.focus').forEach(c => c.classList.remove('focus'));
  el.classList.add('focus');
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ───────── 기준 지정 ─────────
const REF_HINT = {
  point: '한 지점: 36.514, 127.247 · 363406N1273157E · RKTU',
  area: '구역 꼭짓점(3개 이상), 한 줄에 하나 또는 NOTAM식 나열:\n363000N1271000E 363000N1273000E 362000N1273000E',
  route: '경로 지점(2개 이상), 한 줄에 하나 또는 "RKTU - 363000N1271000E - RKSI"'
};
function setKind(k) {
  state.kindSel = k;
  document.querySelectorAll('#kind button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
  $('refIn').placeholder = REF_HINT[k];
  $('refMsg').textContent = k === 'point' ? '반경은 상단 NM 선택값을 씁니다.' : `상단 NM 선택값은 ${k === 'area' ? '구역' : '경로'} 둘레 여유폭(버퍼)으로 씁니다.`;
}
const refToText = r => r.pts.map(fmtLL).join('\n');
function setRef(r) {
  state.ref = r; state.mode = 'ref';
  store.set('nn_ref', r); store.set('nn_mode', 'ref');
  $('refPanel').hidden = true;
  drawMap.fitted = null; updateModeUi(); render();
}
function updateModeUi() {
  $('locBtn').classList.toggle('main', state.mode === 'gps');
  $('refBtn').classList.toggle('main', state.mode === 'ref');
}
function startPick() {
  state.picking = [];
  if (pickLayer) pickLayer.clearLayers();
  if (!state.showMap) { state.showMap = true; store.set('nn_map', true); applyMapVisibility(); render(); }
  if (map) map.closePopup();
  $('map').classList.add('picking');
  $('pickRow').hidden = false;
  $('pickUndo').hidden = $('pickDone').hidden = state.kindSel === 'point';
  $('pickBtn').classList.add('on2'); $('pickBtn').textContent = '👆 지도를 누르세요 (취소)';
  $('pickInfo').textContent = state.kindSel === 'point' ? '지도에서 한 점을 누르세요' : state.kindSel === 'area' ? '꼭짓점을 차례로 누르세요 (3개 이상)' : '경로 지점을 차례로 누르세요 (2개 이상)';
  document.querySelector('main').style.paddingBottom = '90px';
  $('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function stopPick() {
  state.picking = null; if (pickLayer) pickLayer.clearLayers();
  $('map').classList.remove('picking'); $('pickRow').hidden = true; document.querySelector('main').style.paddingBottom = '';
  $('pickBtn').classList.remove('on2'); $('pickBtn').textContent = '👆 지도에서 찍기';
}
function drawPick() {
  pickLayer.clearLayers();
  const ll = state.picking.map(p => [p.lat, p.lon]);
  if (ll.length > 1) (state.kindSel === 'area' ? L.polygon : L.polyline)(ll, { color: '#ffd600', weight: 3, dashArray: '6 4' }).addTo(pickLayer);
  ll.forEach(p => L.circleMarker(p, { radius: 5, color: '#ffd600', fillOpacity: 1 }).addTo(pickLayer));
  $('pickInfo').textContent = `${state.picking.length}점 선택됨`;
}
function finishPick() {
  const pts = state.picking || [], k = state.kindSel;
  const need = k === 'area' ? 3 : k === 'route' ? 2 : 1;
  if (pts.length < need) { $('pickInfo').textContent = `${need}점 이상 필요합니다`; return; }
  stopPick();
  setRef({ kind: k, pts, name: $('refName').value.trim() || (k === 'point' ? '지도 지점' : k === 'area' ? '지도 구역' : '지도 경로') });
}
function renderSaved() {
  $('savedList').innerHTML = state.saved.map((r, i) =>
    `<span class="chip"><button onclick="useSaved(${i})">${r.kind === 'point' ? '📌' : r.kind === 'area' ? '⬠' : '〰'} ${esc(r.name)}</button><button class="x" onclick="delSaved(${i})" aria-label="삭제">✕</button></span>`).join('');
}
function useSaved(i) { setRef(state.saved[i]); }
function delSaved(i) { if (confirm(`'${state.saved[i].name}'을(를) 지울까요?`)) { state.saved.splice(i, 1); store.set('nn_saved2', state.saved); renderSaved(); } }

// ───────── 공유 링크 ─────────
function shareUrl() {
  const r = refShape(), [from, to] = windowRange(), q = new URLSearchParams();
  if (r) { q.set('k', r.kind); q.set('p', r.pts.map(p => p.lat.toFixed(5) + ',' + p.lon.toFixed(5)).join(';')); if (r.name) q.set('n', r.name); }
  q.set('b', state.radius);
  if (state.win.h === 'c') { q.set('f', Math.round(from / 6e4)); q.set('t', Math.round(to / 6e4)); } else q.set('h', state.win.h);
  if (state.altLo !== '') q.set('lo', state.altLo);
  if (state.altHi !== '') q.set('hi', state.altHi);
  return location.origin + location.pathname + '#' + q.toString();
}
async function applyEncryptedHash() {
  const m = location.hash.match(/^#e(2?)=([\w-]+)$/); // #e2= 600,000회(새 링크), #e= 200,000회(예전 링크)
  if (!m || !window.CRYPT) return;
  // 취소·실패해도 주소창의 링크는 남겨 둠 (새로고침하면 다시 물음)
  for (let i = 0; i < 3; i++) {
    const pw = prompt(i ? '암호가 맞지 않습니다. 다시 입력하세요' : '암호가 걸린 공유 링크입니다. 링크 암호를 입력하세요');
    if (!pw) return;
    try {
      const q = await CRYPT.decryptString(m[2], pw, m[1] ? 2 : 1);
      history.replaceState(null, '', location.pathname + location.search);
      applyHash('#' + q, true); drawMap.fitted = null; syncControls(); updateModeUi(); render(); return;
    } catch (e) { /* 다시 시도 */ }
  }
  alert('링크를 열지 못했습니다. 앱을 새로고침하면 다시 입력할 수 있습니다.');
}
function applyHash(hash, asked) {
  hash = hash || location.hash;
  if (!hash || hash.length < 3 || /^#e2?=/.test(hash)) return false;
  const q = new URLSearchParams(hash.slice(1));
  if (!asked && state.mode === 'ref' && state.ref && state.ref.pts && state.ref.pts.length && q.get('p') &&
      !confirm(`공유 링크의 조회 조건(${q.get('n') || '공유된 기준'})으로 바꿀까요?\n지금 기준「${state.ref.name || ''}」과 시간·고도 조건이 바뀝니다. (★ 저장한 기준은 그대로)`)) {
    history.replaceState(null, '', location.pathname + location.search);
    return false;
  }
  const pts = (q.get('p') || '').split(';').map(s => s.split(',').map(Number)).filter(a => a.length === 2 && a.every(isFinite) && Math.abs(a[0]) <= 90 && Math.abs(a[1]) <= 180).slice(0, 200).map(([lat, lon]) => ({ lat, lon }));
  const k = ['point', 'area', 'route'].includes(q.get('k')) ? q.get('k') : 'point';
  if (pts.length) { state.ref = { kind: k, pts, name: q.get('n') || '공유된 ' + KIND_KO[k] }; state.mode = 'ref'; store.set('nn_ref', state.ref); store.set('nn_mode', 'ref'); }
  if (q.has('b') && [0, 2, 5, 10, 25, 50, 100].includes(+q.get('b'))) { state.radius = +q.get('b'); store.set('nn_radius', state.radius); }
  const f = +q.get('f') * 6e4, t = +q.get('t') * 6e4;
  if (q.has('f') && q.has('t') && isFinite(f) && isFinite(t) && t > f && t - f <= 31 * 864e5) state.win = { h: 'c', from: f, to: t };
  else if (q.has('h') && [0, 6, 24, 72].includes(+q.get('h'))) state.win = { h: +q.get('h') };
  store.set('nn_win', state.win);
  if (q.has('lo')) { state.altLo = q.get('lo'); store.set('nn_altLo', state.altLo); }
  if (q.has('hi')) { state.altHi = q.get('hi'); store.set('nn_altHi', state.altHi); }
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}

// ───────── 브리핑 인쇄 ─────────
function printBrief() {
  const [from, to] = windowRange(), r = refShape(), af = altFilter(), d = state.data;
  $('printHead').innerHTML = `<h2>NOTAM 브리핑 — ${esc(r ? (r.name || KIND_KO[r.kind]) : '')}</h2>
    기준: ${r ? KIND_KO[r.kind] + ' ' + r.pts.map(fmtLL).join(' / ') : '-'} · 여유폭/반경 ${state.radius} NM<br>
    시간: ${span(from, to)}<br>
    고도: ${af.lo === -Infinity ? 'SFC' : af.lo + ' ft'} ~ ${af.hi === Infinity ? 'UNL' : af.hi + ' ft'} AMSL (AGL은 지형 ${esc(state.terrain)} ft 가정)<br>
    데이터: ${d ? esc(d.source || '') + ' · ' + both(new Date(d.updated).getTime()) : '-'} · 출력 ${both(Date.now())}<br>
    <b>참고용 — 공식 브리핑(AIM Korea)으로 최종 확인할 것.</b>`;
  const closed = [...document.querySelectorAll('main details')].filter(x => !x.open);
  closed.forEach(x => x.open = true);
  state.printing = true; render();
  const after = () => { state.printing = false; closed.forEach(x => x.open = false); render(); window.removeEventListener('afterprint', after); };
  window.addEventListener('afterprint', after);
  setTimeout(() => { if (map) map.invalidateSize(); window.print(); }, 300);
}

// ───────── 알림(웹 푸시) ─────────
function renderPush() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!onGitHubPages()) {
    $('pushTxt').innerHTML = '<p>새 NOTAM 푸시 알림은 Cloudflare 이전 후 <b>다음 단계에서 다시 켤 예정</b>입니다. 그동안은 앱을 열어 🆕·NEW 표시로 새 NOTAM을 확인하세요.</p>';
    return;
  }
  let h = `<p>저장한 기준(★ 지점·구역·경로) 근처에 <b>새 NOTAM이 나오면</b> 아이폰 알림을 받습니다. 자동 수집 때마다(약 1시간) 비교해 보냅니다.</p>`;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) h += `<p class="warn">이 환경은 웹 푸시를 지원하지 않습니다. iOS 16.4 이상에서 <b>홈 화면에 추가한 앱</b>으로 열어야 합니다.</p>`;
  else if (!standalone && /iPhone|iPad/.test(navigator.userAgent)) h += `<p class="warn">Safari 탭에서는 알림을 켤 수 없습니다. 공유 → 홈 화면에 추가 후, 홈 화면 아이콘으로 열어 주세요.</p>`;
  h += `<div id="pushMe"></div><div class="row"><button id="pushOn" class="main grow">알림 켜기 / 등록 정보 만들기</button></div><div id="pushOut"></div>`;
  $('pushTxt').innerHTML = h;
  $('pushOn').onclick = subscribePush;
}
/** 이 기기의 구독이 수집 쪽 알림 기록에서 어떤 상태인지 (만료·미등록·마지막 발송) */
async function checkPushStatus() {
  const box = document.getElementById('pushMe');
  if (!box || !('serviceWorker' in navigator) || !('PushManager' in window) || !state.data || !state.data.push) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (!sub) { box.innerHTML = ''; return; }
    const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
    const id = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    const me = (state.data.push.targets || []).find(t => t.id === id);
    let msg;
    if (!me) msg = '<p class="warn">⚠︎ 이 기기 알림은 켜져 있지만 GitHub의 PUSH_TARGETS에 등록되지 않았습니다. 아래 등록 정보를 다시 넣어 주세요.</p>';
    else if (me.expired) msg = `<p class="bad">⚠︎ 이 기기 알림 구독이 만료되었습니다(${esc(me.lastError || '')}). "알림 켜기"를 다시 누르고 PUSH_TARGETS를 새 등록 정보로 바꿔 주세요.</p>`;
    else msg = `<p>✅ 이 기기 알림 정상 · 마지막 알림 ${me.lastSent ? kstStr(new Date(me.lastSent).getTime()) + ' KST' : '아직 없음'} · 확인 ${ago(state.data.push.checked)}</p>`;
    box.innerHTML = msg;
    state.pushExpired = !!(me && me.expired);
  } catch (e) { /* 표시만 생략 */ }
}
function b64ToU8(b) { const p = '='.repeat((4 - b.length % 4) % 4), s = atob((b + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); }
async function subscribePush() {
  const out = $('pushOut');
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { out.innerHTML = '<p class="warn">알림 권한이 거부되었습니다. 설정 › 알림에서 허용하세요.</p>'; return; }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(VAPID_PUBLIC) });
    const refs = state.saved.length ? state.saved : (refShape() ? [refShape()] : []);
    const target = { sub: sub.toJSON(), refs: refs.map(r => ({ kind: r.kind, pts: r.pts, name: r.name, buffer: r.buffer != null ? r.buffer : state.radius })) };
    const json = JSON.stringify(target);
    out.innerHTML = `<p>✅ 이 기기 알림이 켜졌습니다. 아래 등록 정보를 복사해 GitHub 저장소 <b>Settings › Secrets and variables › Actions</b>에
      <b>PUSH_TARGETS</b> 이름의 Secret으로 넣어 주세요 (기기가 여럿이면 <code>[정보1, 정보2]</code>처럼 배열로).<br>
      감시 대상: ${refs.map(r => esc(r.name)).join(', ') || '없음 — 먼저 📌 기준에서 ★ 저장'}</p>
      <textarea readonly id="pushJson">${esc(json)}</textarea>
      <div class="row"><button id="pushCopy" class="grow">📋 복사</button></div>`;
    $('pushCopy').onclick = async () => { try { await navigator.clipboard.writeText(json); $('pushCopy').textContent = '복사됨'; } catch (e) { $('pushJson').select(); } };
  } catch (e) { out.innerHTML = `<p class="warn">등록 실패: ${esc(e.message)}</p>`; }
}

// ───────── 데이터 범위 안내 ─────────
function renderInfo() {
  const locs = state.data && state.data.locations ? state.data.locations.join(' ') : '';
  $('infoTxt').innerHTML = `
    <p><b>수집 출처</b>: ${esc(state.data ? state.data.source : 'FAA NOTAM Search')} — FAA가 재배포하는 국제(ICAO) NOTAM입니다.<br>
    <b>수집 위치지시자</b>: ${esc(locs) || '-'}</p>
    <p><b>포함되지 않거나 누락될 수 있는 것</b><br>
    · 국내 전용 NOTAM, 일부 군 NOTAM(국내 배포분)<br>
    · <b>AIP 고정 공역</b> — 금지구역(P-73 등)·제한구역(R)·위험구역(D)·군작전구역(MOA)·관제권 등 상시 공역은 NOTAM이 아니어서 표시되지 않습니다. AIP ENR 5·항공지도로 따로 확인하세요.<br>
    · 드론(초경량비행장치) 비행승인·촬영허가, 지방항공청 협의 사항<br>
    · SNOWTAM·ASHTAM, 기상(METAR/TAF/SIGMET)<br>
    · 수집 지연·실패 시 최근 1시간~수 시간의 신규·취소분</p>
    <p><b>항로·고정 공역 레이어</b>: ${state.aip ? `AIM Korea eAIP ${esc(state.aip.package || '')} (ENR 3.1·3.3 항로, 5.1 P/R/D, 5.2 MOA, 5.3 CATA, 5.5 UA, 2.1 TMA) — 항로 ${state.aip.routes.length}개, 공역 ${state.aip.airspaces.length}개` : '불러오지 못함'}.
    관제권(CTR)·비행장교통구역(ATZ)·제주 Class B 등 AD 2/ENR 2.2 공역은 아직 포함되지 않습니다. "경계 근사" 표시는 해안선·분계선·호(arc)를 직선으로 근사한 것입니다.</p>
    <p>최종 확인: <a href="${AIM_URL}" target="_blank" rel="noopener" style="color:var(--acc)">AIM Korea</a></p>`;
}

// ───────── 데이터 불러오기 / 위치 ─────────
// ───────── 항로·고정 공역 (eAIP) ─────────
state.aip = store.get('nn_aip', null);
state.aipOn = store.get('nn_aipOn', { ROUTE: true, P: true, R: true, D: true, MOA: true, UA: true, CATA: false, TMA: false });
let aipGroups = null, aipShapes = {};
function aipUrl() {
  const h = location.hostname, seg = location.pathname.split('/').filter(Boolean)[0];
  if (h.endsWith('.github.io') && seg) return `https://raw.githubusercontent.com/${h.split('.')[0]}/${seg}/aip-data/aip.json`;
  return 'aip.json';
}
async function loadAip() {
  try {
    const r = await fetch(aipUrl() + '?t=' + Math.floor(Date.now() / 300e3), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    if (!Array.isArray(d.routes) || !Array.isArray(d.airspaces) || !d.routes.length || !d.airspaces.length || !isFinite(new Date(d.generated).getTime())) throw new Error('데이터 파일 오류');
    if (!state.aip || state.aip.generated !== d.generated) {
      state.aip = d; store.set('nn_aip', d);
      if (aipGroups) { buildAipLayers(); }
      renderInfo(); render();
    }
    state.aipErr = null;
  } catch (e) { state.aipErr = navigator.onLine === false ? '오프라인' : e.message; render(); }
}
const altLabel = (v, isUp) => !v ? '?' : v.unl ? 'UNL' : v.ft === 0 ? (isUp ? '0' : 'GND') : (v.ft >= 18000 && v.ft % 100 === 0 ? 'FL' + String(v.ft / 100).padStart(3, '0') : v.ft.toLocaleString() + 'ft' + (v.agl ? ' AGL' : ''));
function aipPopup(a) {
  const t = AIP_TYPES[a.type] || {};
  return `<b>${esc(a.name)}</b><br>${esc(t.ko || a.type)} · ${esc(a.vtext || '?')}` +
    (a.remarks ? `<br><span style="color:#555">${esc(a.remarks.slice(0, 160))}</span>` : '') +
    (a.approx ? '<br><i>경계 근사 — AIP 원문 확인</i>' : '') +
    `<br><span style="color:#777">eAIP ${esc(state.aip.package || '')} ${esc(a.section || '')}</span>`;
}
// ───────── 항로 구간 상세 (클릭 팝업) ─────────
const FL_KO = { Odd: '홀수 고도(Odd)', Even: '짝수 고도(Even)' };
const fmtAltTxt = t => esc(String(t || '').replace(/(\d)\s(?=\d{3}\b)/g, '$1,'));
/** 한 구간의 방향별 순항고도 계열 → "A→B: 홀수 / B→A: 사용 안 함(일방향)" */
function dirText(r, sg) {
  if (sg.flFwd === undefined && sg.flRev === undefined) return '<span class="small">정보 없음 (항로 데이터 갱신 후 표시)</span>';
  const a = r.points[sg.from].name, b = r.points[sg.to].name;
  const one = !sg.flFwd !== !sg.flRev;
  const f = (x, y, fl) => `<div>${esc(x)} → ${esc(y)}: ${fl ? `<b>${FL_KO[fl] || esc(fl)}</b>` : '<span class="warn">사용 안 함</span>'}</div>`;
  return f(a, b, sg.flFwd) + f(b, a, sg.flRev) + (one ? '<div class="small">⚠︎ 일방향 구간</div>' : '');
}
function segPopup(r, sg) {
  const a = r.points[sg.from], b = r.points[sg.to];
  const rows = [];
  const row = (k, v) => v && rows.push(`<tr><th>${k}</th><td>${v}</td></tr>`);
  row('운용 고도', `<b>${fmtAltTxt(sg.lower || '?')} ~ ${fmtAltTxt(sg.upper || '?')}</b><div class="small">하한 ~ 상한</div>`);
  row(r.kind === 'conv' ? '최저비행고도' : 'MEA', sg.mea ? `<b>${fmtAltTxt(sg.mea)}</b>${sg.moca ? ` <span class="small">(MOCA ${fmtAltTxt(sg.moca)})</span>` : ''}` : '');
  row('순항고도·방향', dirText(r, sg));
  row('방위·거리', `${esc(sg.track || '?')}${sg.trackRev ? ` <span class="small">(역 ${esc(sg.trackRev)})</span>` : ''} · ${sg.dist != null ? sg.dist + ' NM' : '?'}`);
  row('측방 한계', sg.lateral ? `±${esc(sg.lateral)} NM` : '');
  row('COP', sg.cop ? esc(sg.cop) : '');
  row('Critical DME', sg.criticalDme ? esc(sg.criticalDme) : '');
  row('DME GAP', sg.dmeGap ? esc(sg.dmeGap) : '');
  const rem = (r.remarks && sg.remark && r.remarks[sg.remark]) || [];
  // 비고 첫 줄은 "A - B" 구간 이름이므로 빼고, 관제기관·주파수·공역등급·주의사항을 보여 줌
  const remLines = rem.filter((l, i) => !(i === 0 && / - /.test(l)));
  const unit = remLines.find(l => /\b(ACC|APP|FIC|Approach|Control)\b/i.test(l));
  row('관제기관', unit ? esc(unit) : '');
  const allSegs = r.segs.map((s2, si) => {
    const p = r.points[s2.from].name, q = r.points[s2.to].name;
    const dirs = s2.flFwd === undefined && s2.flRev === undefined ? '?' : (s2.flFwd ? '↓' + s2.flFwd[0] : '') + (s2.flRev ? ' ↑' + s2.flRev[0] : '');
    const sh = t => fmtAltTxt(String(t || '').replace(/\s*ft\s*AMSL/i, ''));
    return `<tr data-seg="${si}"${s2 === sg ? ' class="cur"' : ''}><td>${esc(p)}–${esc(q)}</td><td>${sh(s2.lower || '?')}~${sh(s2.upper || '?')}</td><td>${sh(s2.mea || '')}</td><td>${dirs.trim() || '-'}</td></tr>`;
  }).join('');
  return `<div class="rp"><div class="rp-h"><b>${esc(r.id)}</b> ${esc(r.spec || '')} <span class="small">${r.kind === 'rnav' ? 'RNAV 항로' : '재래식 항로'}</span></div>
    <div class="rp-seg">${esc(a.name)} → ${esc(b.name)}</div>
    <table class="rp-t">${rows.join('')}</table>
    ${remLines.length ? `<details><summary>관제·주파수·공역등급·비고</summary><div class="rp-rem">${remLines.map(esc).join('<br>')}</div></details>` : ''}
    ${r.notes && r.notes.length ? `<details><summary>항로 이용 주의</summary><div class="rp-rem">${r.notes.map(esc).join('<br>')}</div></details>` : ''}
    <details><summary>전 구간 ${r.segs.length}개 (고도·방향)</summary><table class="rp-all"><tr><th>구간</th><th>하한~상한</th><th>MEA</th><th>방향</th></tr>${allSegs}</table>
    <div class="small">행을 누르면 그 구간으로 이동 · 고도 단위: 숫자는 ft AMSL, FL은 비행고도 · 방향: ↓ 표 순서(앞→뒤), ↑ 반대, O=홀수 E=짝수 고도</div></details>
    <div class="small" style="margin-top:4px">eAIP ${esc(state.aip.package || '')} ${r.kind === 'rnav' ? 'ENR 3.3' : 'ENR 3.1'} · 공식 AIP로 최종 확인</div></div>`;
}
// 항로 구간 상세는 지도 안 팝업 대신 화면 아래 시트로 (내용이 길어도 잘리지 않게)
let selLayer = null, sheetCtx = null;
const shAlt = t => fmtAltTxt(String(t || '?').replace(/\s*ft\s*AMSL/i, ''));
function segLabel(r, sg) {
  return `<b>${esc(r.id)}</b> ${shAlt(sg.lower)}~${shAlt(sg.upper)}${sg.mea ? ` · MEA ${shAlt(sg.mea)}` : ''}`;
}
/** 누른 곳 근처(화면 px 기준)의 항로들 — 항로마다 가장 가까운 구간 하나 */
function routesNear(latlng, px) {
  if (!state.aip || !map) return [];
  const p = map.latLngToLayerPoint(latlng), best = {};
  for (const r of state.aip.routes) for (const sg of r.segs) {
    const a = r.points[sg.from], b = r.points[sg.to];
    const d = L.LineUtil.pointToSegmentDistance(p, map.latLngToLayerPoint([a.lat, a.lon]), map.latLngToLayerPoint([b.lat, b.lon]));
    const k = r.kind + '|' + r.id;
    if (d <= px && (!best[k] || d < best[k].d)) best[k] = { r, sg, d };
  }
  return Object.values(best).sort((x, y) => x.d - y.d);
}
function pickRouteAt(latlng, r, sg) {
  const c = routesNear(latlng, 16);
  if (c.length <= 1) { showRouteSheet(r, sg); return; }
  // 여러 항로가 겹친 곳: 고르게 함
  sheetCtx = { choices: c };
  $('sheetTitle').textContent = `이 지점의 항로 ${c.length}개 — 하나를 고르세요`;
  $('sheetBody').innerHTML = '<div class="rp-pick">' + c.map((x, i) => {
    const a = x.r.points[x.sg.from], b = x.r.points[x.sg.to];
    return `<button data-pick="${i}"><span><b>${esc(x.r.id)}</b> <span class="small">${x.r.kind === 'rnav' ? 'RNAV' : '재래식'}</span></span>
      <span class="small">${esc(a.name)} → ${esc(b.name)} · ${shAlt(x.sg.lower)}~${shAlt(x.sg.upper)}${x.sg.mea ? ' · MEA ' + shAlt(x.sg.mea) : ''}</span></button>`;
  }).join('') + '</div>';
  openSheet();
  drawSel(c.map(x => x.r), null);
}
function drawSel(routes, cur) {
  if (selLayer) map.removeLayer(selLayer);
  selLayer = L.featureGroup().addTo(map);
  for (const r of routes) {
    // 항로 전체를 옅게, 지점 이름 표시
    L.polyline(r.points.map(p => [p.lat, p.lon]), { color: '#ffd600', weight: 4, opacity: .45, interactive: false }).addTo(selLayer);
    if (cur) r.points.forEach(p => L.circleMarker([p.lat, p.lon], { radius: 3.5, color: '#ffd600', weight: 1.5, fillColor: '#0f1419', fillOpacity: 1, interactive: false })
      .bindTooltip(esc(p.name), { permanent: true, direction: 'right', offset: [5, 0], className: 'wplabel' }).addTo(selLayer));
  }
  if (cur) {
    const a = cur.r.points[cur.sg.from], b = cur.r.points[cur.sg.to];
    L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { color: '#ffd600', weight: 8, opacity: .95, interactive: false }).addTo(selLayer);
    // 지도 위에 구간 요약(항로·고도·MEA)을 바로 표시
    L.marker([(a.lat + b.lat) / 2, (a.lon + b.lon) / 2], { opacity: 0, interactive: false })
      .bindTooltip(segLabel(cur.r, cur.sg), { permanent: true, direction: 'top', offset: [0, -6], className: 'seglabel' }).addTo(selLayer);
  }
}
function openSheet() { $('sheet').hidden = false; document.querySelector('main').style.paddingBottom = '60vh'; }
function showRouteSheet(r, sg, fit) {
  const i = r.segs.indexOf(sg);
  sheetCtx = { r, i };
  $('sheetTitle').textContent = `${r.id} 구간 ${i + 1}/${r.segs.length}`;
  const nav = `<div class="rp-nav"><button data-nav="-1"${i <= 0 ? ' disabled' : ''}>◀ 이전 구간</button><button data-nav="1"${i >= r.segs.length - 1 ? ' disabled' : ''}>다음 구간 ▶</button></div>`;
  $('sheetBody').innerHTML = nav + segPopup(r, sg);
  $('sheet').scrollTop = 0;
  openSheet();
  drawSel([r], { r, sg });
  if (fit) {
    // 시트에 가리지 않게 지도 위쪽에 구간을 맞춤
    const a = r.points[sg.from], b = r.points[sg.to];
    const bounds = L.latLngBounds([[a.lat, a.lon], [b.lat, b.lon]]);
    const mh = map.getSize().y, mapTop = $('map').getBoundingClientRect().top;
    const hidden = Math.max(0, Math.min(mh, mapTop + mh - (window.innerHeight - $('sheet').offsetHeight)));
    map.fitBounds(bounds, { paddingTopLeft: [40, 40], paddingBottomRight: [40, Math.min(mh - 80, hidden + 40)], maxZoom: Math.max(map.getZoom(), 8), animate: false });
  }
}
$('sheetBody').addEventListener('click', e => {
  const nv = e.target.closest('[data-nav]'), pk = e.target.closest('[data-pick]'), sgRow = e.target.closest('[data-seg]');
  if (nv && sheetCtx && sheetCtx.r) { const j = sheetCtx.i + +nv.dataset.nav; if (sheetCtx.r.segs[j]) showRouteSheet(sheetCtx.r, sheetCtx.r.segs[j], true); }
  else if (pk && sheetCtx && sheetCtx.choices) { const x = sheetCtx.choices[+pk.dataset.pick]; if (x) showRouteSheet(x.r, x.sg); }
  else if (sgRow && sheetCtx && sheetCtx.r) { const s2 = sheetCtx.r.segs[+sgRow.dataset.seg]; if (s2) showRouteSheet(sheetCtx.r, s2, true); }
});
function closeSheet() {
  $('sheet').hidden = true; sheetCtx = null;
  if (selLayer) { map.removeLayer(selLayer); selLayer = null; }
  document.querySelector('main').style.paddingBottom = '';
}
$('sheetClose').onclick = closeSheet;
function initAipLayers() {
  aipGroups = {};
  const overlays = {};
  for (const [k, t] of Object.entries(AIP_TYPES)) {
    aipGroups[k] = L.layerGroup();
    if (state.aipOn[k]) aipGroups[k].addTo(map);
    overlays[`<span class="sw" style="background:${t.col}"></span>${k === 'ROUTE' ? '항로' : k + ' ' + t.ko}`] = aipGroups[k];
  }
  L.control.layers(null, overlays, { position: 'topright', collapsed: true }).addTo(map);
  map.on('overlayadd overlayremove', e => {
    for (const [k, g] of Object.entries(aipGroups)) if (g === e.layer) state.aipOn[k] = e.type === 'overlayadd';
    store.set('nn_aipOn', state.aipOn);
  });
  buildAipLayers();
}
function buildAipLayers() {
  if (!aipGroups) return;
  Object.values(aipGroups).forEach(g => g.clearLayers());
  aipShapes = {};
  if (!state.aip) return;
  const opt = { pane: 'aip' };
  for (const a of state.aip.airspaces) {
    const t = AIP_TYPES[a.type]; if (!t) continue;
    const style = Object.assign({ color: t.col, weight: a.type === 'TMA' ? 1 : 1.8, fillOpacity: a.type === 'TMA' ? 0.02 : 0.08, dashArray: a.approx ? '6 4' : (a.type === 'TMA' ? '2 4' : null) }, opt);
    const parts = a.geoms.map(g => g.kind === 'circle' ? L.circle(g.center, Object.assign({ radius: g.radiusNm * 1852 }, style)) : L.polygon(g.pts, style));
    const fg = L.featureGroup(parts).bindPopup(aipPopup(a));
    fg.addTo(aipGroups[a.type]);
    aipShapes[a.type + '|' + a.id] = fg;
  }
  for (const r of state.aip.routes) {
    const col = r.kind === 'rnav' ? '#26c6da' : '#00838f';
    const parts = [];
    r.segs.forEach(sg => {
      const a = r.points[sg.from], b = r.points[sg.to], ll = [[a.lat, a.lon], [b.lat, b.lon]];
      parts.push(L.polyline(ll, Object.assign({ color: col, weight: 2, opacity: .85, interactive: false }, opt)));
      // 손가락으로 누르기 쉽게 투명한 굵은 선(약 24px)으로 터치 영역을 넓힘
      parts.push(L.polyline(ll, Object.assign({ color: col, weight: 24, opacity: 0 }, opt)).on('click', e => { L.DomEvent.stopPropagation(e); pickRouteAt(e.latlng, r, sg); }));
    });
    const mid = r.points[Math.floor(r.points.length / 2)];
    parts.push(L.marker([mid.lat, mid.lon], { opacity: 0, interactive: false, pane: 'aip' }).bindTooltip(esc(r.id), { permanent: true, direction: 'center', className: 'rlabel' }));
    const fg = L.featureGroup(parts);
    fg.addTo(aipGroups.ROUTE);
    aipShapes['ROUTE|' + r.id] = fg;
  }
}
function renderAip(ref, af) {
  const box = $('aipBox');
  if (!ref) { box.hidden = true; return; }
  if (!state.aip) {
    box.hidden = false; box.open = true;
    $('aipSum').innerHTML = '🛩 항로·고정 공역: <span class="warn">데이터 없음</span>';
    $('aipList').innerHTML = `<div class="warn" style="padding:6px 2px">항로·고정 공역 데이터를 불러오지 못했습니다${state.aipErr ? ` (${esc(state.aipErr)})` : ''}. 금지·제한·위험구역 등은 AIP ENR 5로 직접 확인하세요.</div>`;
    return;
  }
  const list = NEAR.aipConflicts(state.aip, { ref, altLo: af.lo, altHi: af.hi, terrainFt: +state.terrain || 0 });
  const altSet = af.lo !== -Infinity || af.hi !== Infinity;
  const inCnt = list.filter(x => x.inside && x.type !== 'TMA').length;
  const altCnt = altSet ? list.filter(x => x.altOk === true).length : null;
  box.hidden = false;
  const t = `🛩 항로·고정 공역 ±${state.radius} NM: ${list.length}개` + (inCnt ? ` · <span style="color:var(--red)">겹침 ${inCnt}</span>` : '') + (altSet ? ` · 고도 겹침 ${altCnt}` : '');
  // 데이터 기준일·갱신 시각과 오래됨 경고
  // 개정 주기(AIRAC 28일) 기준: 발효일로부터 35일이 지나면 새 개정이 나왔을 수 있음
  const genMs = new Date(state.aip.generated).getTime();
  const effMs = state.aip.effective ? Date.parse(state.aip.effective) : genMs, ageD = (Date.now() - effMs) / 864e5;
  const old = !isFinite(ageD) || ageD > 35;
  const meta = `<div class="small" style="padding:4px 2px">${old ? '<span class="warn">⚠︎ </span>' : ''}eAIP ${esc(state.aip.package || '?')}${state.aip.effective ? ` (발효 ${esc(state.aip.effective)})` : ''} · 갱신 ${isFinite(genMs) ? ago(state.aip.generated) : '?'}` +
    (old ? ' — <span class="warn">새 AIRAC 개정이 나왔을 수 있습니다. 최신 AIP 개정을 직접 확인하고 앱 파일을 갱신하세요.</span>' : '') + (state.aipErr ? ` · <span class="warn">최신본 받기 실패(${esc(state.aipErr)})</span>` : '') + '</div>';
  $('aipSum').innerHTML = t + (old ? ' <span class="warn">⚠︎</span>' : ''); $('aipTitle').innerHTML = t;
  if (!list.length) { $('aipList').innerHTML = meta + '<div class="small" style="padding:6px 2px">기준 범위 안에 항로·고정 공역이 없습니다.</div>'; return; }
  aipRowSeg = {};
  list.forEach(x => { if (x.kind === 'route') aipRowSeg[x.type + '|' + x.id] = { r: x.item, sg: x.seg }; });
  $('aipList').innerHTML = meta + list.map((x, i) => {
    const tp = AIP_TYPES[x.type] || {};
    let band, extra = '';
    if (x.kind === 'route') {
      const sg = x.seg, a = x.item.points[sg.from], b = x.item.points[sg.to];
      const dirs = !sg.flFwd !== !sg.flRev ? ' · 일방향' : '';
      band = `고도 ${esc(sg.lower || '?')} ~ ${esc(sg.upper || '?')}${sg.mea ? ' · MEA ' + esc(sg.mea) : ''}${dirs}`;
      extra = `${esc(a.name)} → ${esc(b.name)}`;
    } else {
      band = esc(x.item.vtext || '?');
      extra = esc(x.item.remarks ? x.item.remarks.slice(0, 70) : '');
    }
    const altTag = !altSet ? '' : x.altOk === true ? '<span class="tag" style="background:var(--red);color:#fff">고도 겹침</span>' : x.altOk === false ? '<span class="tag" style="background:var(--line);color:var(--dim)">고도 밖</span>' : '<span class="tag" style="background:var(--org)">고도 확인</span>';
    return `<div class="aiprow${x.inside && x.type !== 'TMA' ? ' in' : ''}" data-k="${esc(x.type + '|' + x.id)}">
      <div><span class="tag" style="background:${tp.col}">${esc(x.type === 'ROUTE' ? '항로' : x.type)}</span>${altTag}<span class="t">${esc(x.name)}</span>${x.item.approx ? ' <span class="small">(경계 근사)</span>' : ''}<br><span class="small">${band}${extra ? ' · ' + extra : ''}</span></div>
      <div class="r">${x.inside ? (x.kind === 'route' ? '통과' : '겹침') : x.distNm.toFixed(1) + ' NM'}</div></div>`;
  }).join('');
}
// 목록 클릭은 data-k 속성으로 위임 처리 (문자열을 onclick 코드에 넣지 않음)
$('aipList').addEventListener('click', e => { const row = e.target.closest('.aiprow'); if (row) focusAip(row.dataset.k); });
let aipRowSeg = {};
function focusAip(key) {
  const fg = aipShapes[key]; if (!fg || !map) return;
  if (aipRowSeg[key]) {
    // 항로: 기준에 가장 가까운 구간으로 이동하고 상세 시트를 엶
    const { r, sg } = aipRowSeg[key], a = r.points[sg.from], b = r.points[sg.to];
    if (!map.hasLayer(aipGroups.ROUTE)) { aipGroups.ROUTE.addTo(map); state.aipOn.ROUTE = true; store.set('nn_aipOn', state.aipOn); }
    $('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
    map.fitBounds(L.latLngBounds([[a.lat, a.lon], [b.lat, b.lon]]), { padding: [30, 30], maxZoom: 10, animate: false });
    showRouteSheet(r, sg, true);
    return;
  }
  const type = key.split('|')[0];
  if (!map.hasLayer(aipGroups[type])) { aipGroups[type].addTo(map); state.aipOn[type] = true; store.set('nn_aipOn', state.aipOn); }
  $('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
  map.closePopup();
  const open = () => {
    const first = fg.getLayers().find(l => l.getPopup && l.getPopup());
    if (fg.getPopup()) fg.openPopup(fg.getBounds().getCenter()); else if (first) first.openPopup();
  };
  map.once('moveend', open);
  map.fitBounds(fg.getBounds(), { paddingTopLeft: [20, 150], paddingBottomRight: [20, 20], maxZoom: 12, animate: false });
  setTimeout(() => { if (!map._popup || !map.hasLayer(map._popup)) open(); }, 300);
}

// ───────── 실시간 항공기 (ADS-B) ─────────
state.trafficOn = store.get('nn_traffic', false);
state.tAlertNm = store.get('nn_tAlertNm', 5);
state.tAlertFt = store.get('nn_tAlertFt', 10000);
state.relayUrl = store.get('nn_relayUrl', '');
const traf = { list: [], source: '', t: 0, err: null, errors: [], trails: {}, timer: null, busy: false, blocked: new Set(), alerted: new Set(), layer: null, markers: {} };
const TRAF_EVERY = 10000;
const trafficNowOk = () => { const [f, t] = windowRange(), n = Date.now(); return f <= n + 60e3 && t >= n - 60e3; };
function altTxt(a) {
  if (a.ground) return '지상';
  if (a.alt == null) return '고도 ?';
  return a.alt >= 18000 ? 'FL' + String(Math.round(a.alt / 100)).padStart(3, '0') : Math.round(a.alt).toLocaleString() + 'ft';
}
function acIcon(a, stale) {
  const col = stale ? '#9e9e9e' : a.emergency ? '#e040fb' : a.alert ? '#ff1744' : a.ground ? '#9e9e9e' : '#ffd600';
  const rot = a.track != null ? a.track : 0;
  const svg = `<svg width="26" height="26" viewBox="0 0 24 24" style="transform:rotate(${rot}deg)"><path fill="${col}" stroke="#000" stroke-width=".8" d="M12 2c.6 0 1 .5 1 1.2V9l7.5 4.3v2l-7.5-2.3v4.6l2 1.5v1.6L12 20l-3 .7v-1.6l2-1.5V13l-7.5 2.3v-2L11 9V3.2C11 2.5 11.4 2 12 2z"/></svg>`;
  return L.divIcon({ className: 'acicon', html: svg, iconSize: [26, 26], iconAnchor: [13, 13] });
}
function acPopup(a) {
  const vr = a.vr == null ? '' : a.vr > 300 ? ` ↑${Math.round(a.vr)}fpm` : a.vr < -300 ? ` ↓${Math.round(-a.vr)}fpm` : ' 수평';
  return `<b>${esc(a.flight || a.reg || a.hex)}</b> ${esc(a.type || '')}${a.reg && a.flight ? ' · ' + esc(a.reg) : ''}` +
    `<br>고도 <b>${altTxt(a)}</b>${vr}${a.gs != null ? ' · ' + Math.round(a.gs) + 'kt' : ''}${a.track != null ? ' · ' + Math.round(a.track) + '°' : ''}` +
    `<br>기준까지 ${a.inside ? '<b>기준 안</b>' : a.distNm.toFixed(1) + ' NM'}${a.squawk ? ' · SQ ' + esc(a.squawk) : ''}` +
    (a.emergency ? `<br><b style="color:#c62828">⚠︎ ${esc(a.emergency)}</b>` : '') +
    `<br><span style="color:#777">${esc(a.src || traf.source)} · ADS-B 수신분만 표시</span>`;
}
async function pollTraffic() {
  if (!state.trafficOn || traf.busy || document.hidden) return;
  const ref = refShape();
  if (!ref || !trafficNowOk()) { renderTraffic(); return; }
  traf.busy = true;
  try {
    const qc = TRAFFIC.queryCircle(ref, 5);
    const res = await TRAFFIC.fetchTraffic({ lat: qc.lat, lon: qc.lon, r: qc.r, relayUrl: state.relayUrl, blocked: traf.blocked, pref: store.get('nn_trafSrc', null) });
    if (!res.relay) store.set('nn_trafSrc', res.source);
    const af = altFilter();
    traf.list = TRAFFIC.assess(res.aircraft, ref, { alertNm: +state.tAlertNm || 5, altLo: af.lo, altHi: af.hi, alertFt: +state.tAlertFt || 10000 })
      .filter(a => a.distNm <= qc.r);
    traf.source = res.source; traf.t = Date.now(); traf.err = null; traf.errors = res.errors || [];
    const now = traf.t, fresh = [];
    for (const a of traf.list) {
      const tr = traf.trails[a.hex] || (traf.trails[a.hex] = []);
      const last = tr[tr.length - 1];
      if (!last || last[0] !== a.lat || last[1] !== a.lon) tr.push([a.lat, a.lon, now]);
      if (tr.length > 120) tr.shift();
      if ((a.alert || a.emergency) && !traf.alerted.has(a.hex)) { traf.alerted.add(a.hex); fresh.push(a); }
    }
    if (fresh.length) {
      // 새로 경보 대상이 된 항공기를 한 번에 알림 (여러 대면 합쳐서)
      toast('⚠︎ ' + fresh.slice(0, 3).map(a => `${a.emergency ? a.emergency + ' ' : '근접 '}${a.flight || a.reg || a.hex} ${a.inside ? '기준 안' : a.distNm.toFixed(1) + 'NM'} ${altTxt(a)}`).join(' / ') + (fresh.length > 3 ? ` 외 ${fresh.length - 3}` : ''));
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
    for (const h of [...traf.alerted]) if (!traf.list.some(a => a.hex === h && (a.alert || a.emergency))) traf.alerted.delete(h);
    for (const k of Object.keys(traf.trails)) { const tr = traf.trails[k]; if (now - tr[tr.length - 1][2] > 600e3) delete traf.trails[k]; }
  } catch (e) {
    traf.err = e.message; traf.errors = e.errors || [];
  } finally { traf.busy = false; }
  renderTraffic();
}
function startTraffic() {
  stopTraffic();
  if (!state.trafficOn) { renderTraffic(); return; }
  pollTraffic();
  traf.timer = setInterval(pollTraffic, TRAF_EVERY);
}
function stopTraffic() { if (traf.timer) clearInterval(traf.timer); traf.timer = null; }
function renderTraffic() {
  const box = $('trafBox');
  $('trafficBtn').classList.toggle('main', state.trafficOn);
  if (!state.trafficOn) { box.hidden = true; if (traf.layer) traf.layer.clearLayers(); return; }
  box.hidden = false;
  const now = Date.now(), age = traf.t ? Math.round((now - traf.t) / 1000) : null, stale = age == null || age > 60;
  let st;
  if (!trafficNowOk()) st = '<span class="warn">선택한 기간이 현재가 아니라 실시간 항공기는 표시하지 않습니다 (지금·6h 등에서 표시).</span>';
  else if (traf.err && stale) st = `<span class="bad">⚠︎ 항공기 정보를 받지 못했습니다 (${esc(traf.err)}).</span><br>${esc(traf.errors.slice(0, 3).join(' · '))}<br>${state.relayUrl ? '<b>중계 서버</b>도 응답하지 않았습니다. 중계 서버 주소와 Cloudflare 배포 상태를 확인하세요.' : '아이폰 Safari가 공개 서버 직접 접속을 막고 있습니다. <a href="#" id="relayGo" style="color:var(--acc)">⚙︎ 중계 서버 만들기</a>(무료, 약 5분) 후 주소를 넣으면 받을 수 있습니다.'}`;
  else if (!traf.t) st = '받는 중…';
  else st = `${stale ? '<span class="warn">⚠︎ 갱신 지연 · </span>' : ''}${esc(traf.source)} · ${kstStr(traf.t)} KST 기준(${age}초 전) · 10초마다 갱신` +
    (traf.err ? ` · <span class="warn">최근 받기 실패</span>` : '') + '<br>ADS-B를 송출하는 항공기만 보입니다 (군용기·소형기·드론 상당수 미표시). 관제 정보를 대체하지 않습니다.';
  $('trafStatus').innerHTML = st;
  const go = document.getElementById('relayGo');
  if (go) go.onclick = e => { e.preventDefault(); $('condBox').open = true; $('relayHelp').open = true; $('relayUrl').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
  const list = trafficNowOk() ? traf.list : [];
  const nAlert = list.filter(a => a.alert).length, nEm = list.filter(a => a.emergency).length;
  $('trafSum').innerHTML = `📡 주변 항공기 ${list.length}대` + (nAlert ? ` · <span style="color:var(--red)">근접 ${nAlert}</span>` : '') + (nEm ? ` · <span style="color:#e040fb">비상 ${nEm}</span>` : '');
  $('trafList').innerHTML = list.slice(0, 40).map(a => `<div class="acrow${a.alert || a.emergency ? ' alert' : ''}" data-h="${esc(a.hex)}">
      <div><span class="t">${esc(a.flight || a.reg || a.hex.toUpperCase())}</span> <span class="small">${esc(a.type || '')}${a.reg && a.flight ? ' ' + esc(a.reg) : ''}</span>${a.emergency ? ` <b style="color:#e040fb">${esc(a.emergency)}</b>` : ''}
      <br><span class="small">${altTxt(a)}${a.gs != null ? ' · ' + Math.round(a.gs) + 'kt' : ''}${a.vr != null && Math.abs(a.vr) > 300 ? (a.vr > 0 ? ' ↑' : ' ↓') : ''}${a.alert ? ' · <b style="color:var(--red)">근접</b>' : a.altIn === false && !a.ground ? ' · 고도 밖' : ''}</span></div>
      <div class="r">${a.inside ? '기준 안' : a.distNm.toFixed(1) + ' NM'}</div></div>`).join('') + (list.length > 40 ? `<div class="small">외 ${list.length - 40}대</div>` : '');
  // 지도
  if (!map || typeof L === 'undefined') return;
  if (!traf.layer) traf.layer = L.layerGroup().addTo(map);
  traf.layer.clearLayers(); traf.markers = {};
  for (const a of list) {
    const tr = traf.trails[a.hex];
    if (tr && tr.length > 1) L.polyline(tr.map(p => [p[0], p[1]]), { color: a.alert ? '#ff1744' : '#ffd600', weight: 1.5, opacity: .6, interactive: false }).addTo(traf.layer);
    const m = L.marker([a.lat, a.lon], { icon: acIcon(a, stale), zIndexOffset: a.alert ? 1000 : 500 })
      .bindPopup(acPopup(a)).bindTooltip(`${esc(a.flight || a.reg || '')} ${altTxt(a)}`, { permanent: true, direction: 'right', offset: [10, 0], className: 'aclabel' });
    m.addTo(traf.layer); traf.markers[a.hex] = m;
  }
}
$('trafList').addEventListener('click', e => {
  const row = e.target.closest('.acrow'); if (!row) return;
  const m = traf.markers[row.dataset.h]; if (!m || !map) return;
  $('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
  map.setView(m.getLatLng(), Math.max(map.getZoom(), 10), { animate: false }); m.openPopup();
});
$('trafficBtn').onclick = () => {
  state.trafficOn = !state.trafficOn; store.set('nn_traffic', state.trafficOn);
  if (state.trafficOn) toast('실시간 항공기 표시 — 10초마다 갱신'); startTraffic();
};
['tAlertNm', 'tAlertFt', 'relayUrl'].forEach(id => $(id).onchange = () => {
  state.tAlertNm = +$('tAlertNm').value || 5; state.tAlertFt = +$('tAlertFt').value || 10000;
  const u = $('relayUrl').value.trim();
  if (u && !/^https:\/\/[\w.-]+(\/[\w./-]*)?$/.test(u)) { toast('중계 서버 주소는 https://로 시작해야 합니다'); $('relayUrl').value = state.relayUrl; return; }
  state.relayUrl = u;
  store.set('nn_tAlertNm', state.tAlertNm); store.set('nn_tAlertFt', state.tAlertFt); store.set('nn_relayUrl', state.relayUrl);
  traf.blocked.clear(); if (state.trafficOn) pollTraffic();
  loadData(true);
});

async function loadData(manual) {
  const btn = $('refreshBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳'; }
  const before = state.data ? state.data.updated : null;
  try {
    const u = dataUrl();
    if (!u) throw new Error('중계 서버 주소 필요');
    const r = await fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Math.floor(Date.now() / 60000), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 503 ? '중계 서버가 아직 수집 전' : r.status === 403 ? '중계 서버가 이 앱 주소를 허용하지 않음' : r.status === 404 ? '데이터 없음' : 'HTTP ' + r.status);
    const d = await r.json();
    // 비었거나 수집 시각이 이상한 파일은 받지 않고 기존 데이터를 유지
    if (!Array.isArray(d.notams) || !d.notams.length || !isFinite(new Date(d.updated).getTime())) throw new Error('데이터 파일 오류');
    if (state.data && new Date(d.updated) < new Date(state.data.updated)) throw new Error('받은 데이터가 더 오래됨(캐시)');
    state.data = { updated: d.updated, source: d.source, locations: d.locations, notams: d.notams,
      failed: Array.isArray(d.failedLocations) ? d.failedLocations : [], reused: d.reused || 0,
      locStatus: d.locStatus || null, push: d.push || null };
    state.fetchErr = null;
    store.set('nn_data', state.data);
    if (!state.baseline) setBaseline();
  } catch (e) {
    state.fetchErr = navigator.onLine === false ? '오프라인' : /JSON|Unexpected/i.test(e.message) ? '데이터 파일 오류' : /fetch|network|load failed/i.test(e.message) ? '네트워크 오류' : e.message;
  }
  if (btn) { btn.disabled = false; btn.textContent = '🔄'; }
  renderInfo(); render(); checkPushStatus();
  if (manual && !state.fetchErr) {
    const same = before && state.data && before === state.data.updated;
    toast(same ? `이미 최신입니다 (수집 ${ago(state.data.updated)})` : `새 데이터를 받았습니다 (수집 ${ago(state.data.updated)})`);
  } else if (manual && state.fetchErr) toast('받기 실패: ' + state.fetchErr);
}
function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.textContent = msg; el.className = 'show';
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.className = ''; }, 2500);
}
function locate() {
  if (!navigator.geolocation) return;
  $('locBtn').textContent = '📍 …';
  navigator.geolocation.getCurrentPosition(p => {
    state.pos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: new Date().toISOString() };
    store.set('nn_pos', state.pos);
    $('locBtn').textContent = '📍 위치';
    if (state.mode === 'gps') drawMap.fitted = null;
    render();
  }, err => {
    $('locBtn').textContent = '📍 위치';
    if (state.mode === 'gps') {
      const msg = err.code === 1 ? '위치 권한이 거부됨: 설정 › 개인정보 보호 › 위치 서비스 › Safari 웹사이트 › "앱을 사용하는 동안"' : '위치를 가져오지 못했습니다';
      $('status').innerHTML = `<span class="warn">${msg}</span>` + (state.pos ? ' — 마지막 위치 사용' : '');
    }
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}

// ───────── 이벤트 ─────────
function syncControls() {
  $('radius').value = String(state.radius);
  document.querySelectorAll('#win button').forEach(b => b.classList.toggle('on', String(b.dataset.h) === String(state.win.h)));
  $('custWin').hidden = state.win.h !== 'c';
  if (state.win.h === 'c') {
    if (!state.win.from) { const n = Date.now(); state.win.from = Math.ceil(n / 3600e3) * 3600e3; state.win.to = state.win.from + 6 * 3600e3; store.set('nn_win', state.win); }
    if (!state.winPending) {
      $('wFrom').value = toLocalInput(state.win.from); $('wTo').value = toLocalInput(state.win.to);
      winPendingUi(false, `현재 적용: ${span(state.win.from, state.win.to)}`);
    }
  }
  $('altLo').value = state.altLo; $('altHi').value = state.altHi; $('terrain').value = state.terrain;
  $('uncheckedBtn').classList.toggle('on2', state.onlyUnchecked);
  $('tAlertNm').value = state.tAlertNm; $('tAlertFt').value = state.tAlertFt; $('relayUrl').value = state.relayUrl;
  document.body.classList.toggle('op', state.op); document.body.classList.toggle('night', state.night);
  $('opBtn').classList.toggle('main', state.op); $('nightBtn').classList.toggle('main', state.night);
  $('paste').value = state.pasted;
}
$('locBtn').onclick = () => { state.mode = 'gps'; store.set('nn_mode', 'gps'); drawMap.fitted = null; updateModeUi(); locate(); loadData(); };
$('refBtn').onclick = () => {
  const p = $('refPanel');
  p.hidden = !p.hidden;
  if (!p.hidden) {
    setKind(state.ref ? state.ref.kind : 'point');
    if (state.ref) $('refIn').value = refToText(state.ref);
    if (state.ref && state.mode !== 'ref') { state.mode = 'ref'; store.set('nn_mode', 'ref'); drawMap.fitted = null; updateModeUi(); render(); }
  } else stopPick();
  renderSaved();
};
document.querySelectorAll('#kind button').forEach(b => b.onclick = () => { setKind(b.dataset.k); if (state.picking) startPick(); });
$('refGo').onclick = () => {
  const k = state.kindSel, txt = $('refIn').value;
  let pts;
  if (k === 'point') { const p = NEAR.parsePoint(txt.trim()); pts = p ? [p] : null; }
  else pts = NEAR.parsePointList(txt);
  const need = k === 'area' ? 3 : k === 'route' ? 2 : 1;
  if (!pts || pts.length < need) { $('refMsg').innerHTML = `<span class="warn">좌표를 읽지 못했거나 점이 부족합니다 (${need}점 이상).</span>`; return; }
  const nm = $('refName').value.trim() || (k === 'point' && pts[0].name) || KIND_KO[k];
  setRef({ kind: k, pts: pts.map(p => ({ lat: p.lat, lon: p.lon })), name: nm });
};
$('pickBtn').onclick = () => state.picking ? stopPick() : startPick();
$('pickUndo').onclick = () => { if (state.picking && state.picking.length) { state.picking.pop(); drawPick(); } };
$('pickDone').onclick = finishPick;
$('pickCancel').onclick = stopPick;
$('refSave').onclick = () => {
  const r = refShape(); if (!r) return;
  const name = $('refName').value.trim() || prompt('저장할 이름', r.name || '') || '';
  if (!name) return;
  const item = { kind: r.kind, pts: r.pts, name, buffer: state.radius };
  state.saved = state.saved.filter(x => x.name !== name).concat(item);
  store.set('nn_saved2', state.saved); renderSaved();
  if (state.mode === 'ref') { state.ref = item; store.set('nn_ref', item); render(); }
  $('refMsg').textContent = `'${name}' 저장됨`; $('refName').value = '';
};
// 주변 항공기: 기준(또는 지도 중심)을 중심으로 globe.adsb.lol을 새 창으로 엶 (거르지 않은 공개 ADS-B 지도)
$('acLinkBtn').onclick = () => {
  const r = refShape();
  let lat, lon;
  if (r) { const n = r.pts.length; lat = r.pts.reduce((a, p) => a + p.lat, 0) / n; lon = r.pts.reduce((a, p) => a + p.lon, 0) / n; }
  else if (map) { const c = map.getCenter(); lat = c.lat; lon = c.lng; }
  else { lat = 36.5; lon = 127.8; }
  const zoom = state.radius >= 100 ? 7 : state.radius >= 50 ? 8 : state.radius >= 25 ? 9 : state.radius >= 10 ? 10 : 11;
  window.open(`https://globe.adsb.lol/?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&zoom=${zoom}`, '_blank', 'noopener');
};
$('mapBtn').onclick = () => { state.showMap = !state.showMap; store.set('nn_map', state.showMap); applyMapVisibility(); drawMap.fitted = null; render(); };
$('radius').onchange = e => { state.radius = +e.target.value; store.set('nn_radius', state.radius); drawMap.fitted = null; render(); };
document.querySelectorAll('#win button').forEach(b => b.onclick = () => {
  const h = b.dataset.h === 'c' ? 'c' : +b.dataset.h;
  state.win = Object.assign({}, state.win, { h });
  store.set('nn_win', state.win); syncControls(); render();
});
// 기간 지정: 입력만 바꾸면 '변경됨' 표시, '기간 적용'을 눌러야 반영
function winPendingUi(pending, msg) {
  const b = $('winApply');
  b.classList.toggle('main', pending);
  b.textContent = pending ? '기간 적용' : '✓ 적용됨';
  $('winMsg').innerHTML = msg || (pending ? '<span class="warn">변경한 기간은 아직 적용되지 않았습니다. "기간 적용"을 누르세요.</span>' : '');
}
const onWinEdit = () => {
  const f = fromLocalInput($('wFrom').value), t = fromLocalInput($('wTo').value);
  const same = f === state.win.from && t === state.win.to && state.win.h === 'c';
  state.winPending = !same;
  winPendingUi(!same);
};
['wFrom', 'wTo'].forEach(id => { $(id).oninput = onWinEdit; $(id).onchange = onWinEdit; });
$('winApply').onclick = () => {
  const f = fromLocalInput($('wFrom').value), t = fromLocalInput($('wTo').value);
  if (!f || !t) { winPendingUi(true, '<span class="warn">시작과 종료 날짜·시간을 모두 입력하세요.</span>'); return; }
  if (t <= f) { winPendingUi(true, '<span class="warn">종료가 시작보다 늦어야 합니다.</span>'); return; }
  if (t - f > 31 * 864e5) { winPendingUi(true, '<span class="warn">기간은 31일 이내로 정해 주세요.</span>'); return; }
  state.win = { h: 'c', from: f, to: t }; store.set('nn_win', state.win); state.winPending = false;
  render();
  const n = lastCounts.main, msg = `✅ 적용됨: ${span(f, t)}<br>이 기간에 해당하는 NOTAM <b>${n}건</b>을 목록과 지도에 표시합니다.` +
    (lastCounts.noWin ? ` (기간 안에 운용 시간대가 없는 ${lastCounts.noWin}건은 아래 따로 접어 둠)` : '');
  winPendingUi(false, msg);
  toast(`기간 적용 — NOTAM ${n}건`);
};
const onAlt = () => {
  const lo = $('altLo').value.trim(), hi = $('altHi').value.trim(), ter = +$('terrain').value || 0;
  if (lo === state.altLo && hi === state.altHi && ter === state.terrain) return; // 값 변화 없으면 다시 그리지 않음
  state.altLo = lo; state.altHi = hi; state.terrain = ter;
  store.set('nn_altLo', state.altLo); store.set('nn_altHi', state.altHi); store.set('nn_terrain', state.terrain); render();
};
let altTimer = null;
['altLo', 'altHi', 'terrain'].forEach(id => { $(id).onchange = onAlt; $(id).oninput = () => { clearTimeout(altTimer); altTimer = setTimeout(onAlt, 400); }; });
$('uncheckedBtn').onclick = () => { state.onlyUnchecked = !state.onlyUnchecked; store.set('nn_unchk', state.onlyUnchecked); syncControls(); render(); };
$('opBtn').onclick = () => { state.op = !state.op; store.set('nn_op', state.op); syncControls(); render(); };
$('nightBtn').onclick = () => { state.night = !state.night; store.set('nn_night', state.night); syncControls(); };
$('baseBtn').onclick = () => {
  if (!state.data) return;
  if (!confirm('지금 목록을 모두 확인한 것으로 표시할까요?\n\n이후 새로 나오거나 바뀐 NOTAM에만 NEW·변경 표시가 붙고, 그 사이 취소·만료된 것은 "사라진 NOTAM"에 모입니다.\n(최신 데이터를 받으려면 🔄 버튼)')) return;
  setBaseline(); render();
};
$('printBtn').onclick = printBrief;
$('refreshBtn').onclick = () => { loadData(true); loadAip(); };
$('lockBtn').onclick = () => { if (window.SECURE) SECURE.lock(); };
function renderLockBox() {
  if (!window.SECURE) { $('lockBox').hidden = true; return; }
  const m = SECURE.getAutoMin();
  $('lockTxt').innerHTML = `<p>저장한 기준·시험장, 위치 기록, 확인 체크, 조회 조건, 붙여넣은 원문은 앱 암호로 암호화(AES-256-GCM)되어 이 기기에만 저장됩니다. NOTAM·항로 데이터와 화면 설정은 공개 정보라 암호화하지 않습니다.</p>
    <div class="row"><label>자동 잠금</label><select id="autoLock">${[[1, '1분'], [5, '5분'], [15, '15분'], [60, '1시간'], [0, '끄기']].map(([v, t]) => `<option value="${v}"${v === m ? ' selected' : ''}>백그라운드 ${t}${v ? ' 후' : ''}</option>`).join('')}</select></div>
    <div class="row"><input type="password" id="pwOld" class="grow" placeholder="현재 암호" autocomplete="current-password"></div>
    <div class="row"><input type="password" id="pwNew" class="grow" placeholder="새 암호 (10자 이상)" autocomplete="new-password"></div>
    ${window.CRYPT ? CRYPT.meterHtml('pwMeter') : ''}
    <div class="row"><input type="password" id="pwNew2" class="grow" placeholder="새 암호 확인" autocomplete="new-password"></div>
    <div class="row"><button id="pwChange" class="grow">암호 변경</button><button id="lockNow" class="grow">🔒 지금 잠그기</button></div>
    <div class="small" id="pwMsg"></div>`;
  $('autoLock').onchange = e => SECURE.setAutoMin(+e.target.value);
  $('lockNow').onclick = () => SECURE.lock();
  if (window.CRYPT) CRYPT.bindMeter($('pwNew'), $('pwMeter'));
  $('pwChange').onclick = async () => {
    const o = $('pwOld').value, n = $('pwNew').value, n2 = $('pwNew2').value;
    const ck = CRYPT.pwCheck(n);
    if (!ck.ok) { $('pwMsg').innerHTML = `<span class="warn">${ck.msg}</span>`; return; }
    if (n !== n2) { $('pwMsg').innerHTML = '<span class="warn">새 암호가 서로 다릅니다</span>'; return; }
    $('pwChange').disabled = true; $('pwMsg').textContent = '바꾸는 중…';
    try { await SECURE.changePassword(o, n); $('pwMsg').textContent = '✅ 암호를 바꿨습니다.'; ['pwOld', 'pwNew', 'pwNew2'].forEach(id => $(id).value = ''); }
    catch (e) { $('pwMsg').innerHTML = '<span class="warn">현재 암호가 맞지 않습니다.</span>'; }
    $('pwChange').disabled = false;
  };
}
$('bellBtn').onclick = () => { const b = $('pushBox'); b.open = true; b.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
$('shareBtn').onclick = async () => {
  let url = shareUrl();
  if (window.CRYPT && confirm('공유 링크에 암호를 걸까요?\n(링크에 기준 좌표가 들어 있습니다. 암호를 걸면 받는 사람이 암호를 넣어야 열립니다)')) {
    const pw = prompt('링크 암호 (10자 이상, 영문·숫자·기호 섞기 권장. 받는 사람에게 따로 알려 주세요)');
    if (!pw) return;
    const ck = CRYPT.pwCheck(pw);
    if (!ck.ok) { alert(ck.msg); return; }
    const q = url.split('#')[1];
    url = url.split('#')[0] + '#e2=' + await CRYPT.encryptString(q, pw, 2);
  }
  try {
    if (navigator.share) await navigator.share({ title: 'NOTAM 조회 조건', url });
    else { await navigator.clipboard.writeText(url); alert('링크를 복사했습니다.'); }
  } catch (e) { if (e.name !== 'AbortError') prompt('이 링크를 복사하세요', url); }
};
$('pasteBtn').onclick = () => { state.pasted = $('paste').value; store.set('nn_paste', state.pasted); render(); };
$('pasteClr').onclick = () => { $('paste').value = state.pasted = ''; store.set('nn_paste', ''); render(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden && !(window.SECURE && SECURE.locking)) { locate(); loadData(); if (state.trafficOn) pollTraffic(); } });

// ───────── 시작 ─────────
applyHash();
syncControls(); renderLockBox(); updateModeUi(); renderSaved(); renderInfo(); renderPush(); setKind('point');
$('ver').textContent = '[앱 ' + APP_VER + ']';
applyMapVisibility();
render();
locate();
loadData();
loadAip();
applyEncryptedHash();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
setInterval(() => { if (!document.hidden) render(); }, 60000);
startTraffic();
appInitDone = true;
window.__appReady = true;
if (window.__appReadyHook) window.__appReadyHook();
if (missingEls.size) setTimeout(() => toast('화면 파일이 최신이 아닙니다 — 앱을 완전히 닫았다 다시 열어 주세요'), 500);
