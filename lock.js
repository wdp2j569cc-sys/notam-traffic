/* lock.js — 잠금 화면(설정·해제·암호 강화 권유·자동 잠금·가림막) — 화면만
 * 암호화 금고·저장 키 선언·공유 링크는 secure-core.js. 잠금 해제 후 window.VAULT(저장소)와 window.SECURE(잠금 조작)를 두고 app.js를 불러옴
 */
function lockMain() {
  'use strict';
  const S = window.SecureCore;
  const LS = window.localStorage;
  const pub = S ? S.publicStore(LS) : null; // 잠금 해제 전에도 쓰는 평문 설정(nn_lockcfg·nn_lockfail)
  const pwCheck = S ? S.pw.rate : () => ({ ok: false, level: 0, label: '', msg: '' });
  const $ = id => document.getElementById(id);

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
  window.CRYPT = { pwCheck, meterHtml, bindMeter };

  // ───────── 금고 (암호화·저장 순서·암호 변경 롤백은 secure-core.js) ─────────
  let vault = null, warned = false;
  const opts = { onSaveError: e => {
    console.error('vault save', e);
    if (!warned) { warned = true; alert('⚠︎ 암호화 저장에 실패했습니다. 이번에 바꾼 내용이 다음 실행 때 남지 않을 수 있습니다.\n(' + e.message + ')\n붙여넣은 원문이 매우 크면 지워 주세요.'); }
  } };
  const persist = () => (vault ? vault.flush() : Promise.resolve());
  async function createVault(pw) { vault = await S.create(LS, pw, opts); }
  async function unlockVault(pw) { vault = await S.unlock(LS, pw, opts); }
  async function changePassword(o, n) { await vault.changePassword(o, n); }
  const wipe = () => S.wipe(LS);

  // ───────── 잠금 화면 ─────────
  const css = `
  #lock { position:fixed; inset:0; z-index:5000; background:#0f1419; color:#e6edf3; display:flex; align-items:center; justify-content:center;
    padding:calc(20px + env(safe-area-inset-top)) 20px calc(20px + env(safe-area-inset-bottom)); font:16px/1.5 -apple-system, system-ui, sans-serif; }
  #lock .box { width:100%; max-width:360px; }
  #lock h2 { margin:0 0 6px; font-size:22px; } #lock p { color:#8b98a5; font-size:14px; margin:6px 0 14px; }
  #lock input { width:100%; min-height:48px; border-radius:10px; border:1px solid #2a333d; background:#1a2129; color:#e6edf3; font-size:18px; padding:0 12px; margin-bottom:10px; }
  #lock button { width:100%; min-height:48px; border-radius:10px; border:0; background:#4da3ff; color:#fff; font-size:17px; font-weight:600; }
  #lock button:disabled { opacity:.5; }
  #lock button { touch-action:manipulation; -webkit-user-select:none; user-select:none; } #lock button:active:not(:disabled) { filter:brightness(1.2); }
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
  const failState = () => pub.get('nn_lockfail', { n: 0, until: 0 });
  const iosTab = () => /iP(hone|ad|od)/.test(navigator.userAgent) && !navigator.standalone && !(window.matchMedia && matchMedia('(display-mode: standalone)').matches);

  function showSetup() {
    const hadPlain = S.SENSITIVE.some(k => LS.getItem(k) != null);
    const el = screen(`<h2>🔒 앱 암호 설정</h2>
      <p>저장한 기준·시험장, 위치 기록, 확인 체크, 조회 조건을 이 암호로 암호화해 이 기기에만 보관합니다.${hadPlain ? ' 기존에 저장된 정보도 암호화로 옮깁니다.' : ''}<br><b style="color:#f5c451">암호를 잊으면 저장 정보를 복구할 수 없습니다.</b></p>
      ${iosTab() ? '<p>📱 Safari 탭으로 열었습니다. 공유 → <b style="color:#e6edf3">홈 화면에 추가</b>한 앱으로 쓰세요. 탭에서 저장한 정보는 홈 화면 앱으로 옮겨지지 않고, 7일 넘게 열지 않으면 Safari가 지울 수 있습니다. 홈 화면 앱은 통신되는 곳에서 한 번 열어 두면 오프라인에서도 열립니다.</p>' : ''}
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
        pub.remove('nn_lockfail');
        if (!pwCheck(pw).ok) showUpgrade(pw); else start();
      } catch (err) {
        if (err.code === 'CORRUPT') { $('lb').textContent = '잠금 해제'; $('lb').disabled = false; $('le').textContent = '저장된 금고가 손상되어 열 수 없습니다. 아래 초기화로 다시 시작하세요.'; return; }
        const f = failState(); f.n++;
        f.until = f.n >= 3 ? Date.now() + Math.min(300, 5 * 2 ** (f.n - 3)) * 1000 : 0; // 3회부터 5초, 10초, 20초 … 최대 5분
        pub.set('nn_lockfail', f);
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

  /** 예전 기준(6자)으로 만든 약한 암호 → 새 암호로 바꾸기. '나중에'는 LATER_MAX 번까지만 (약한 암호가 계속 남지 않게) */
  const LATER_MAX = 3;
  function showUpgrade(oldPw) {
    const later = pub.get('nn_pwlater', { n: 0 }).n || 0, canLater = later < LATER_MAX;
    const el = screen(`<h2>🔐 암호를 강하게 바꿔 주세요</h2>
      <p>지금 암호(${[...oldPw].length}자)는 기기 데이터를 빼낸 사람이 컴퓨터로 대입하면 짧은 시간에 풀릴 수 있습니다. <b style="color:#e6edf3">10자 이상, 영문·숫자·기호를 섞은 암호</b>를 권합니다.</p>
      <form id="uf"><input type="password" id="n1" autocomplete="new-password" placeholder="새 암호 (10자 이상)">
      ${meterHtml('um1')}
      <input type="password" id="n2" autocomplete="new-password" placeholder="새 암호 확인">
      <div class="err" id="ue"></div><button id="ub">새 암호로 바꾸기</button></form>
      ${canLater ? `<button class="link" id="ulater">나중에 (${LATER_MAX - later}번 더 미룰 수 있습니다)</button>` : '<p>여러 번 미루어 이번에는 바꾸어야 계속할 수 있습니다.</p>'}`);
    bindMeter($('n1'), $('um1'));
    el.querySelector('#uf').onsubmit = async e => {
      e.preventDefault();
      const a = $('n1').value, b = $('n2').value, ck = pwCheck(a);
      if (!ck.ok) { $('ue').textContent = ck.msg; return; }
      if (a !== b) { $('ue').textContent = '두 암호가 다릅니다.'; return; }
      $('ub').disabled = true; $('ub').textContent = '암호화 중…';
      try { await changePassword(oldPw, a); pub.remove('nn_pwlater'); start(); }
      catch (err) { $('ue').textContent = '변경 실패: ' + err.message; $('ub').disabled = false; $('ub').textContent = '새 암호로 바꾸기'; }
    };
    if (canLater) el.querySelector('#ulater').onclick = () => { pub.set('nn_pwlater', { n: later + 1 }); start(); };
  }

  // ───────── 잠금 해제 후 ─────────
  let hiddenAt = 0;
  function lockNow() { (vault ? vault.close() : Promise.resolve()).finally(() => location.reload()); }
  function start() {
    window.VAULT = vault;                  // app.js의 저장소 (선언된 키만, 민감 키는 암호화)
    window.SECURE = {
      lock: lockNow,
      changePassword: async (o, n) => { await changePassword(o, n); },
      getAutoMin: () => pub.get('nn_lockcfg', { autoMin: 5 }).autoMin,
      setAutoMin: m => pub.set('nn_lockcfg', { autoMin: m }),
      flush: persist
    };
    const el = $('lock'); if (el) el.remove();
    document.body.classList.remove('locked');
    // 저장 공간을 '지속'으로 요청 (Safari 탭에서 7일 넘게 안 열면 지워질 수 있는 것을 줄임. 홈 화면 앱은 원래 제외)
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* 지원 안 함 */ }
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
        <button id="lreload">다시 불러오기</button>`).dataset.fail = '1';
      $('lreload').onclick = () => location.reload();
    };
    // 실패 안내 뒤에라도 본체가 늦게 다 불러와지면 안내를 걷어냄
    window.__appReadyHook = () => { const el = $('lock'); if (el && el.dataset.fail) { el.remove(); document.body.classList.remove('locked'); } };
    s.onerror = () => fail('본체 파일(app.js)을 받지 못했습니다.');
    window.addEventListener('error', e => { if (!window.__appReady) setTimeout(() => fail('초기화 중 오류: ' + String(e.message || '').slice(0, 80).replace(/[<>&]/g, '')), 300); });
    setTimeout(() => fail('불러오기가 너무 오래 걸립니다.'), 15000);
    document.body.appendChild(s);
  }

  // ───────── 시작 ─────────
  // 오프라인 준비(서비스 워커)는 잠금 해제 전에 등록: 처음 연 뒤 암호를 넣기 전이라도 앱 파일을 저장해 두게
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  document.body.classList.add('locked');
  if (!window.crypto || !crypto.subtle) {
    screen('<h2>⚠︎ 암호화를 쓸 수 없는 환경</h2><p>HTTPS 주소(https://…github.io)로 열어 주세요.</p>');
    return;
  }
  if (S.status(LS) === 'locked') showUnlock(); else showSetup();
}
// 업데이트 직후 옛 index.html(보안 모듈 태그 없음)과 새 lock.js가 섞여 열려도 동작하게: 없으면 직접 불러온 뒤 시작
if (window.SecureCore) lockMain();
else {
  const s = document.createElement('script'); s.src = 'secure-core.js';
  s.onload = lockMain;
  s.onerror = () => { document.body.insertAdjacentHTML('beforeend', '<p style="padding:20px">⚠︎ 보안 모듈(secure-core.js)을 받지 못했습니다. 통신 상태를 확인한 뒤 다시 열어 주세요.</p>'); };
  document.head.appendChild(s);
}
