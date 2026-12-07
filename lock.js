/* lock.js — 앱 잠금 + 기기 저장 데이터 암호화
 * - 민감 항목(기준·시험장, 위치, 체크, 조건, 붙여넣은 원문)은 암호에서 유도한 키로 AES-256-GCM 암호화해 보관
 * - 키 유도: PBKDF2-SHA256 600,000회, 16바이트 솔트. 키는 메모리에만 있고 저장하지 않음
 * - 잠금 해제 후 app.js를 불러옴. window.SECURE 로 동기식 get/set 제공(저장은 비동기 암호화)
 */
(function () {
  'use strict';
  const VAULT = 'nn_vault';
  const SETTINGS = 'nn_lockcfg';          // {autoMin} — 민감하지 않은 설정
  const FAIL = 'nn_lockfail';              // {n, until} — 연속 실패 지연
  const ITER = 600000;
  const SENSITIVE = ['nn_pos', 'nn_mode', 'nn_ref', 'nn_saved2', 'nn_saved', 'nn_point', 'nn_checks', 'nn_paste',
    'nn_altLo', 'nn_altHi', 'nn_terrain', 'nn_win', 'nn_radius', 'nn_unchk'];
  const enc = new TextEncoder(), dec = new TextDecoder();
  // 큰 데이터도 되게 나눠서 변환 (한 번에 펼치면 Safari에서 인자 개수 한도(약 65,536)를 넘어 저장이 멈춤)
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const $ = id => document.getElementById(id);

  // ───────── 암호화 기본 기능 (공유 링크에서도 사용) ─────────
  async function deriveKey(pw, salt, iter) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function sealWithKey(key, text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function openWithKey(key, box) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
    return dec.decode(pt);
  }
  /**
   * 암호 강도: 길이·문자 종류로 추정한 세기(bits). 10자 이상 + 45bits 이상이어야 사용 가능.
   * 같은 글자 반복·연속 숫자/자판 배열·흔한 단어는 크게 깎음
   */
  const WEAK = /^(.)\1+$|0123|1234|2345|3456|4567|5678|6789|7890|9876|8765|7654|6543|5432|4321|qwer|wert|asdf|zxcv|pass|word|admin|love|abcd|1q2w|q1w2|notam/i;
  function pwCheck(pw) {
    pw = String(pw || '');
    const L = [...pw].length;
    let pool = 0;
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/\d/.test(pw)) pool += 10;
    if (/[^a-zA-Z0-9\uac00-\ud7a3]/.test(pw)) pool += 33;
    if (/[\uac00-\ud7a3]/.test(pw)) pool += 2350;
    let bits = L * Math.log2(Math.max(pool, 1));
    if (WEAK.test(pw)) bits *= 0.5;
    if (new Set(pw).size <= L / 3) bits *= 0.6; // 같은 글자가 많음
    const label = bits < 45 ? '약함' : bits < 60 ? '보통' : bits < 80 ? '강함' : '매우 강함';
    const ok = L >= 10 && bits >= 45;
    const msg = L < 10 ? `10자 이상으로 정해 주세요 (지금 ${L}자)` : bits < 45 ? '너무 단순합니다. 영문 대·소문자, 숫자, 기호를 섞어 주세요' : '';
    return { ok, bits: Math.round(bits), label, msg, level: bits < 45 ? 0 : bits < 60 ? 1 : bits < 80 ? 2 : 3 };
  }
  /** 입력칸 아래 강도 표시 */
  function meterHtml(id) { return `<div id="${id}" class="pwm"><i></i><span></span></div>`; }
  function bindMeter(input, meter) {
    const upd = () => {
      const r = pwCheck(input.value), m = meter;
      m.querySelector('i').style.width = input.value ? (25 + r.level * 25) + '%' : '0';
      m.querySelector('i').style.background = ['#ff6b6b', '#f5c451', '#5fd38d', '#2ecc71'][r.level];
      m.querySelector('span').textContent = input.value ? `강도: ${r.label}${r.msg ? ' — ' + r.msg : ''}` : '10자 이상, 영문·숫자·기호를 섞으면 강해집니다';
    };
    input.addEventListener('input', upd); upd();
  }

  /** 암호로 문자열 암호화 → URL에 넣기 좋은 base64url 한 줄 (솔트16|IV12|암호문) — 공유 링크용. v2: 600,000회 (v1 링크는 200,000회) */
  const LINK_ITER = { 1: 200000, 2: 600000 };
  async function encryptString(text, pw, ver = 2) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(pw, salt, LINK_ITER[ver]);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text)));
    const all = new Uint8Array(28 + ct.length); all.set(salt); all.set(iv, 16); all.set(ct, 28);
    return b64(all).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function decryptString(s, pw, ver = 2) {
    const all = unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    const key = await deriveKey(pw, all.slice(0, 16), LINK_ITER[ver] || LINK_ITER[2]);
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(16, 28) }, key, all.slice(28)));
  }
  window.CRYPT = { encryptString, decryptString, pwCheck, meterHtml, bindMeter };

  // ───────── 금고 ─────────
  const readJSON = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  // cur = {key, salt}: 키와 솔트는 항상 한 쌍으로 바꿈 (암호 변경 중 저장돼도 어긋나지 않게)
  let cur = null, data = {}, saveTimer = null, dirty = false, chain = Promise.resolve(), warned = false, saveErr = null;

  /** 저장은 하나씩 순서대로 (늦게 끝난 옛 저장이 새 저장을 덮지 않게) */
  function persist() {
    clearTimeout(saveTimer); saveTimer = null;
    chain = chain.then(async () => {
      if (!cur || !dirty) return;
      dirty = false; saveErr = null;
      try {
        const { key, salt } = cur;
        const box = await sealWithKey(key, JSON.stringify(data));
        localStorage.setItem(VAULT, JSON.stringify({ v: 1, iter: ITER, salt: b64(salt), iv: box.iv, ct: box.ct }));
      } catch (e) {
        dirty = true; saveErr = e;
        console.error('vault save', e);
        if (!warned) { warned = true; alert('⚠︎ 암호화 저장에 실패했습니다. 이번에 바꾼 내용이 다음 실행 때 남지 않을 수 있습니다.\n(' + e.message + ')\n붙여넣은 원문이 매우 크면 지워 주세요.'); }
      }
    });
    return chain;
  }
  function schedule() { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(persist, 100); }

  /** 평문으로 남아 있던 민감 항목을 금고로 옮기고 평문 삭제 */
  function migratePlain() {
    let moved = 0;
    for (const k of SENSITIVE) {
      const v = localStorage.getItem(k);
      if (v == null) continue;
      if (!(k in data)) { try { data[k] = JSON.parse(v); } catch (e) { data[k] = v; } }
      localStorage.removeItem(k); moved++;
    }
    return moved;
  }

  async function createVault(pw) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    cur = { key: await deriveKey(pw, salt, ITER), salt };
    data = {};
    migratePlain();
    dirty = true; await persist();
  }
  async function unlockVault(pw) {
    const v = readJSON(VAULT, null);
    const salt = unb64(v.salt);
    const k = await deriveKey(pw, salt, v.iter || ITER);
    const txt = await openWithKey(k, v);   // 암호가 틀리면 여기서 예외
    data = JSON.parse(txt);
    cur = { key: k, salt };
    // 예전 반복 횟수로 만든 금고면 현재 값으로 다시 암호화
    if ((v.iter || ITER) !== ITER) { cur = { key: await deriveKey(pw, salt, ITER), salt }; dirty = true; }
    if (migratePlain()) dirty = true;
    if (dirty) await persist();
  }
  async function changePassword(oldPw, newPw) {
    const v = readJSON(VAULT, null);
    const k = await deriveKey(oldPw, unb64(v.salt), v.iter || ITER);
    await openWithKey(k, v); // 현재 암호 확인
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(newPw, salt, ITER);
    await chain;                 // 진행 중 저장이 끝난 뒤
    const prev = cur;
    cur = { key, salt };         // 키·솔트를 한 번에 교체
    dirty = true; await persist();
    if (saveErr) { cur = prev; dirty = true; throw new Error('새 암호로 저장하지 못해 기존 암호를 유지합니다 (' + saveErr.message + ')'); }
  }
  function wipe() {
    localStorage.removeItem(VAULT); localStorage.removeItem(FAIL);
    SENSITIVE.forEach(k => localStorage.removeItem(k));
  }

  // ───────── 잠금 화면 ─────────
  const css = `
  #lock { position:fixed; inset:0; z-index:5000; background:#0f1419; color:#e6edf3; display:flex; align-items:center; justify-content:center;
    padding:calc(20px + env(safe-area-inset-top)) 20px 20px; font:16px/1.5 -apple-system, system-ui, sans-serif; }
  #lock .box { width:100%; max-width:360px; }
  #lock h2 { margin:0 0 6px; font-size:22px; } #lock p { color:#8b98a5; font-size:14px; margin:6px 0 14px; }
  #lock input { width:100%; min-height:48px; border-radius:10px; border:1px solid #2a333d; background:#1a2129; color:#e6edf3; font-size:18px; padding:0 12px; margin-bottom:10px; }
  #lock button { width:100%; min-height:48px; border-radius:10px; border:0; background:#4da3ff; color:#fff; font-size:17px; font-weight:600; }
  #lock button:disabled { opacity:.5; }
  #lock .link { background:none; color:#8b98a5; font-weight:400; font-size:14px; margin-top:18px; min-height:36px; }
  #lock .err { color:#ff6b6b; min-height:22px; font-size:14px; }
  .pwm { margin:-4px 0 10px; } .pwm i { display:block; height:5px; border-radius:3px; width:0; transition:width .2s; }
  .pwm span { display:block; font-size:12.5px; color:#8b98a5; margin-top:3px; }
  body.locked > header, body.locked > main, body.locked > #pickRow { display:none !important; }
  body.veiled > header, body.veiled > main, body.veiled > #pickRow, body.veiled > #sheet { visibility:hidden !important; }`;
  function screen(html) {
    let el = $('lock');
    if (!el) {
      const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
      el = document.createElement('div'); el.id = 'lock'; document.body.appendChild(el);
    }
    el.innerHTML = `<div class="box">${html}</div>`;
    document.body.classList.add('locked');
    const first = el.querySelector('input'); if (first) setTimeout(() => first.focus(), 50);
    return el;
  }
  const failState = () => readJSON(FAIL, { n: 0, until: 0 });

  function showSetup() {
    const hadPlain = SENSITIVE.some(k => localStorage.getItem(k) != null);
    const el = screen(`<h2>🔒 앱 암호 설정</h2>
      <p>저장한 기준·시험장, 위치 기록, 확인 체크, 조회 조건을 이 암호로 암호화해 이 기기에만 보관합니다.${hadPlain ? ' 기존에 저장된 정보도 암호화로 옮깁니다.' : ''}<br><b style="color:#f5c451">암호를 잊으면 저장 정보를 복구할 수 없습니다.</b></p>
      <form id="lf"><input type="password" id="p1" autocomplete="new-password" placeholder="새 암호 (10자 이상)">
      ${meterHtml('pm1')}
      <input type="password" id="p2" autocomplete="new-password" placeholder="암호 확인">
      <div class="err" id="le"></div><button id="lb">설정하고 시작</button></form>`);
    bindMeter($('p1'), $('pm1'));
    el.querySelector('#lf').onsubmit = async e => {
      e.preventDefault();
      const a = $('p1').value, b = $('p2').value;
      const ck = pwCheck(a);
      if (!ck.ok) { $('le').textContent = ck.msg; return; }
      if (a !== b) { $('le').textContent = '두 암호가 다릅니다.'; return; }
      $('lb').disabled = true; $('lb').textContent = '암호화 중…';
      try { await createVault(a); start(); } catch (err) { $('le').textContent = '설정 실패: ' + err.message; $('lb').disabled = false; $('lb').textContent = '설정하고 시작'; }
    };
  }
  function showUnlock(msg) {
    const el = screen(`<h2>🔒 내 주변 NOTAM</h2><p>앱 암호를 입력하세요.</p>
      <form id="lf"><input type="password" id="p1" autocomplete="current-password" placeholder="암호">
      <div class="err" id="le">${msg || ''}</div><button id="lb">잠금 해제</button></form>
      <button class="link" id="lr">암호를 잊었어요 (저장 정보 초기화)</button>`);
    const tick = () => {
      const f = failState(), left = Math.ceil((f.until - Date.now()) / 1000);
      if (left > 0) { $('lb').disabled = true; $('le').textContent = `${f.n}회 틀림 · ${left}초 후 다시 시도`; setTimeout(tick, 1000); }
      else if ($('lb').textContent !== '확인 중…') { $('lb').disabled = false; }
    };
    tick();
    el.querySelector('#lf').onsubmit = async e => {
      e.preventDefault();
      if (failState().until > Date.now()) return;
      $('lb').disabled = true; $('lb').textContent = '확인 중…'; $('le').textContent = '';
      try {
        const pw = $('p1').value;
        await unlockVault(pw);
        localStorage.removeItem(FAIL);
        if (!pwCheck(pw).ok) showUpgrade(pw); else start();
      } catch (err) {
        const f = failState(); f.n++;
        f.until = f.n >= 3 ? Date.now() + Math.min(300, 5 * 2 ** (f.n - 3)) * 1000 : 0; // 3회부터 5초, 10초, 20초 … 최대 5분
        localStorage.setItem(FAIL, JSON.stringify(f));
        $('lb').textContent = '잠금 해제'; $('p1').value = '';
        $('le').textContent = '암호가 맞지 않습니다.'; tick();
      }
    };
    el.querySelector('#lr').onclick = () => {
      if (!confirm('저장한 기준·시험장, 확인 체크, 조회 조건이 모두 지워집니다. 계속할까요?')) return;
      if (!confirm('정말 초기화할까요? 되돌릴 수 없습니다.')) return;
      wipe(); showSetup();
    };
  }

  /** 예전 기준(6자)으로 만든 약한 암호 → 새 암호로 바꾸기 권유 (나중에 가능) */
  function showUpgrade(oldPw) {
    const el = screen(`<h2>🔐 암호를 강하게 바꿔 주세요</h2>
      <p>지금 암호(${[...oldPw].length}자)는 기기 데이터를 빼낸 사람이 컴퓨터로 대입하면 짧은 시간에 풀릴 수 있습니다. <b style="color:#e6edf3">10자 이상, 영문·숫자·기호를 섞은 암호</b>를 권합니다.</p>
      <form id="uf"><input type="password" id="n1" autocomplete="new-password" placeholder="새 암호 (10자 이상)">
      ${meterHtml('um1')}
      <input type="password" id="n2" autocomplete="new-password" placeholder="새 암호 확인">
      <div class="err" id="ue"></div><button id="ub">새 암호로 바꾸기</button></form>
      <button class="link" id="ulater">나중에 (다음에 열 때 다시 묻습니다)</button>`);
    bindMeter($('n1'), $('um1'));
    el.querySelector('#uf').onsubmit = async e => {
      e.preventDefault();
      const a = $('n1').value, b = $('n2').value, ck = pwCheck(a);
      if (!ck.ok) { $('ue').textContent = ck.msg; return; }
      if (a !== b) { $('ue').textContent = '두 암호가 다릅니다.'; return; }
      $('ub').disabled = true; $('ub').textContent = '암호화 중…';
      try { await changePassword(oldPw, a); start(); }
      catch (err) { $('ue').textContent = '변경 실패: ' + err.message; $('ub').disabled = false; $('ub').textContent = '새 암호로 바꾸기'; }
    };
    el.querySelector('#ulater').onclick = () => start();
  }

  // ───────── 잠금 해제 후 ─────────
  let hiddenAt = 0;
  function lockNow() { persist().finally(() => location.reload()); }
  function start() {
    window.SECURE = {
      keys: SENSITIVE.slice(),
      has: k => SENSITIVE.includes(k),
      get: (k, d) => (k in data ? data[k] : d),
      set: (k, v) => { data[k] = v; schedule(); },
      lock: lockNow,
      changePassword: async (o, n) => { await changePassword(o, n); },
      getAutoMin: () => readJSON(SETTINGS, { autoMin: 5 }).autoMin,
      setAutoMin: m => localStorage.setItem(SETTINGS, JSON.stringify({ autoMin: m })),
      flush: persist
    };
    const el = $('lock'); if (el) el.remove();
    document.body.classList.remove('locked');
    document.addEventListener('visibilitychange', () => {
      const m = window.SECURE.getAutoMin();
      if (document.hidden) {
        hiddenAt = Date.now(); persist();
        if (m > 0) document.body.classList.add('veiled'); // 앱 전환 화면 미리보기에 내용이 보이지 않게
      } else {
        if (hiddenAt && m > 0 && Date.now() - hiddenAt > m * 60000) { window.SECURE.locking = true; lockNow(); return; }
        document.body.classList.remove('veiled');
      }
    });
    window.addEventListener('pagehide', () => { persist(); });
    const s = document.createElement('script'); s.src = 'app.js';
    // 본체를 못 불러오거나 초기화 중 오류로 멈추면 빈 화면 대신 안내
    const fail = why => {
      if (window.__appReady || $('lock')) return;
      screen(`<h2>⚠︎ 앱을 불러오지 못했습니다</h2><p>${why}<br>통신 상태를 확인한 뒤 다시 열어 주세요. 저장한 정보는 그대로 있습니다.</p>
        <button onclick="location.reload()">다시 불러오기</button>`).dataset.fail = '1';
    };
    // 실패 안내 뒤에라도 본체가 늦게 다 불러와지면 안내를 걷어냄
    window.__appReadyHook = () => { const el = $('lock'); if (el && el.dataset.fail) { el.remove(); document.body.classList.remove('locked'); } };
    s.onerror = () => fail('본체 파일(app.js)을 받지 못했습니다.');
    window.addEventListener('error', e => { if (!window.__appReady) setTimeout(() => fail('초기화 중 오류: ' + String(e.message || '').slice(0, 80).replace(/[<>&]/g, '')), 300); });
    setTimeout(() => fail('불러오기가 너무 오래 걸립니다.'), 15000);
    document.body.appendChild(s);
  }

  // ───────── 시작 ─────────
  document.body.classList.add('locked');
  if (!window.crypto || !crypto.subtle) {
    screen('<h2>⚠︎ 암호화를 쓸 수 없는 환경</h2><p>HTTPS 주소(https://…github.io)로 열어 주세요.</p>');
    return;
  }
  if (readJSON(VAULT, null)) showUnlock(); else showSetup();
})();
