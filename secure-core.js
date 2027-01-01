/* secure-core.js — 기기 저장소·암호화 금고·공유 링크·푸시 식별 (브라우저·Node 공용, DOM 없음)
 * - 저장 키는 KEYS 한 곳에만 선언. 선언 안 된 키는 UNKNOWN_KEY 오류 (오타로 평문 키가 조용히 생기지 않게)
 * - 민감 키(sensitive)는 암호에서 유도한 키로 AES-256-GCM 암호화해 nn_vault 하나에 보관, 나머지는 평문 JSON
 * - 키 유도: PBKDF2-SHA256 600,000회, 16바이트 솔트. 키는 메모리에만
 * - 금고 형식 {v:1, iter, salt, iv, ct}은 이전 버전과 같음(호환)
 */
(function (root) {
  'use strict';
  const ITER = 600000;
  const VAULT = 'nn_vault';
  /** 저장 키 선언 — sensitive: 금고(암호화), 아니면 평문. legacy: 예전 버전 키(읽어서 옮기기만) */
  const KEYS = {
    // 민감: 위치·기준·시험장·확인 체크·조회 조건·붙여넣은 원문
    nn_pos: { sensitive: true }, nn_mode: { sensitive: true }, nn_ref: { sensitive: true }, nn_saved2: { sensitive: true },
    nn_saved: { sensitive: true, legacy: true }, nn_point: { sensitive: true, legacy: true },
    nn_checks: { sensitive: true }, nn_paste: { sensitive: true }, nn_altLo: { sensitive: true }, nn_altHi: { sensitive: true },
    nn_terrain: { sensitive: true }, nn_win: { sensitive: true }, nn_radius: { sensitive: true }, nn_unchk: { sensitive: true },
    // 평문: 공개 데이터·화면 설정
    nn_data: { sensitive: false }, nn_aip: { sensitive: false }, nn_aipOn: { sensitive: false }, nn_base: { sensitive: false },
    nn_map: { sensitive: false }, nn_night: { sensitive: false }, nn_op: { sensitive: false }, nn_relayUrl: { sensitive: false },
    nn_traffic: { sensitive: false }, nn_tAlertNm: { sensitive: false }, nn_tShowNm: { sensitive: false }, nn_tAlertFt: { sensitive: false }, nn_trafSrc: { sensitive: false },
    // 잠금 자체
    nn_vault: { sensitive: false, internal: true }, nn_lockcfg: { sensitive: false }, nn_lockfail: { sensitive: false }, nn_pwlater: { sensitive: false }
  };
  for (const [k, v] of Object.entries(KEYS)) if (typeof v.sensitive !== 'boolean') throw new Error('KEYS.' + k + ': sensitive 미지정');
  const SENSITIVE = Object.keys(KEYS).filter(k => KEYS[k].sensitive);
  const fail = (code, msg) => Object.assign(new Error(msg || code), { code });
  const known = k => { if (!KEYS[k] || KEYS[k].internal) throw fail('UNKNOWN_KEY', '선언되지 않은 저장 키: ' + k); return KEYS[k]; };

  const enc = new TextEncoder(), dec = new TextDecoder();
  // 큰 데이터도 되게 나눠서 변환 (한 번에 펼치면 Safari에서 인자 개수 한도(약 65,536)를 넘어 저장이 멈춤)
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const C = o => (o && o.crypto) || root.crypto;

  async function deriveKey(cr, pw, salt, iter) {
    const base = await cr.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']);
    return cr.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  // ───────── 암호 강도 ─────────
  const WEAK = /^(.)\1+$|0123|1234|2345|3456|4567|5678|6789|7890|9876|8765|7654|6543|5432|4321|qwer|wert|asdf|zxcv|pass|word|admin|love|abcd|1q2w|q1w2|notam/i;
  /** 길이·문자 종류로 추정한 세기(bits). 10자 이상 + 45bits 이상이어야 사용 가능. 반복·연속·흔한 단어는 깎음 */
  function rate(pw) {
    pw = String(pw || '');
    const L = [...pw].length;
    let pool = 0;
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/\d/.test(pw)) pool += 10;
    if (/[^a-zA-Z0-9가-힣]/.test(pw)) pool += 33;
    if (/[가-힣]/.test(pw)) pool += 2350;
    let bits = L * Math.log2(Math.max(pool, 1));
    if (WEAK.test(pw)) bits *= 0.5;
    if (new Set(pw).size <= L / 3) bits *= 0.6;
    const label = bits < 45 ? '약함' : bits < 60 ? '보통' : bits < 80 ? '강함' : '매우 강함';
    const ok = L >= 10 && bits >= 45;
    const msg = L < 10 ? `10자 이상으로 정해 주세요 (지금 ${L}자)` : bits < 45 ? '너무 단순합니다. 영문 대·소문자, 숫자, 기호를 섞어 주세요' : '';
    return { ok, bits: Math.round(bits), label, msg, level: bits < 45 ? 0 : bits < 60 ? 1 : bits < 80 ? 2 : 3 };
  }

  // ───────── 저장소 ─────────
  const readJSON = (st, k, d) => { try { const v = st.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const status = st => (st.getItem(VAULT) != null ? 'locked' : 'none');
  /** 잠금 해제 전에도 쓰는 평문 키(nn_lockcfg·nn_lockfail 등). 민감 키는 거부 */
  function publicStore(st) {
    const chk = k => { if (known(k).sensitive) throw fail('LOCKED', '잠금 해제 전에는 읽을 수 없는 키: ' + k); };
    return {
      get: (k, d) => { chk(k); return readJSON(st, k, d); },
      set: (k, v) => { chk(k); st.setItem(k, JSON.stringify(v)); },
      remove: k => { chk(k); st.removeItem(k); }
    };
  }
  /** 암호를 잊었을 때: 금고와 민감 키 평문 잔재 삭제 */
  function wipe(st) { st.removeItem(VAULT); st.removeItem('nn_lockfail'); st.removeItem('nn_pwlater'); SENSITIVE.forEach(k => st.removeItem(k)); }

  function iterOf(o) {
    const it = (o && o.iterations) || ITER;
    if (it < ITER && !(o && o.test)) throw fail('WEAK_KDF', '반복 횟수를 낮출 수 없음');
    return it;
  }

  /** 금고 객체 (create·unlock 공용) */
  function makeVault(st, cr, cur, data, o) {
    let dirty = false, timer = null, chain = Promise.resolve(), lastError = null, closed = false;
    const debounce = (o && o.debounceMs) != null ? o.debounceMs : 100;
    function persist() {
      clearTimeout(timer); timer = null;
      chain = chain.then(async () => {
        if (!cur || !dirty) return;
        dirty = false; lastError = null;
        try {
          const { key, salt, iter } = cur;
          const iv = cr.getRandomValues(new Uint8Array(12));
          const ct = new Uint8Array(await cr.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data))));
          st.setItem(VAULT, JSON.stringify({ v: 1, iter, salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
        } catch (e) {
          dirty = true; lastError = e;
          if (o && o.onSaveError) o.onSaveError(e);
        }
      });
      return chain;
    }
    const schedule = () => { dirty = true; clearTimeout(timer); timer = setTimeout(persist, debounce); };
    const v = {
      sensitive: k => known(k).sensitive,
      get(k, d) {
        if (!known(k).sensitive) return readJSON(st, k, d);
        if (closed) throw fail('LOCKED');
        return k in data ? data[k] : d;
      },
      /** 평문 키 저장이 실패하면(저장 공간 부족) false */
      set(k, val) {
        if (!known(k).sensitive) { try { st.setItem(k, JSON.stringify(val)); return true; } catch (e) { return false; } }
        if (closed) throw fail('LOCKED');
        data[k] = val; schedule(); return true;
      },
      flush: persist,
      lastError: () => lastError,
      /** 현재 암호 확인 → 새 솔트·키로 다시 암호화. 저장 실패 시 기존 암호 유지(롤백) */
      async changePassword(oldPw, newPw) {
        const box = readJSON(st, VAULT, null);
        const k = await deriveKey(cr, oldPw, unb64(box.salt), box.iter || ITER);
        try { await cr.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, k, unb64(box.ct)); }
        catch (e) { throw fail('WRONG_PASSWORD', '현재 암호가 맞지 않습니다'); }
        const salt = cr.getRandomValues(new Uint8Array(16)), iter = iterOf(o);
        const key = await deriveKey(cr, newPw, salt, iter);
        await chain;                       // 진행 중 저장이 끝난 뒤
        const prev = cur;
        cur = { key, salt, iter };         // 키·솔트를 한 번에 교체
        dirty = true; await persist();
        if (lastError) { cur = prev; dirty = true; throw fail('SAVE_FAILED', '새 암호로 저장하지 못해 기존 암호를 유지합니다 (' + lastError.message + ')'); }
      },
      /** 저장을 마친 뒤 키·데이터를 메모리에서 지움 */
      async close() { await persist(); cur = null; data = {}; closed = true; }
    };
    v._persistNow = () => { dirty = true; return persist(); };
    return v;
  }

  /** 평문으로 남아 있던 민감 항목을 금고로 옮기고 평문 삭제 → 옮긴 키 목록 */
  function migratePlain(st, data) {
    const moved = [];
    for (const k of SENSITIVE) {
      const raw = st.getItem(k);
      if (raw == null) continue;
      if (!(k in data)) { try { data[k] = JSON.parse(raw); } catch (e) { data[k] = raw; } }
      st.removeItem(k); moved.push(k);
    }
    return moved;
  }

  /** 새 금고 (약한 암호는 거부) */
  async function create(st, pw, o) {
    if (!rate(pw).ok) throw fail('WEAK_PASSWORD', rate(pw).msg);
    const cr = C(o), salt = cr.getRandomValues(new Uint8Array(16)), iter = iterOf(o);
    const data = {};
    const vault = makeVault(st, cr, { key: await deriveKey(cr, pw, salt, iter), salt, iter }, data, o);
    vault.migrated = migratePlain(st, data);
    await vault._persistNow();
    if (vault.lastError()) throw vault.lastError();
    return vault;
  }
  /** 금고 열기. 틀린 암호 WRONG_PASSWORD, 깨진 금고 CORRUPT. 예전 반복 횟수면 다시 암호화(upgraded) */
  async function unlock(st, pw, o) {
    const cr = C(o);
    let box;
    try { box = JSON.parse(st.getItem(VAULT)); if (!box || !box.salt || !box.iv || !box.ct) throw 0; } catch (e) { throw fail('CORRUPT', '금고 형식 오류'); }
    const salt = unb64(box.salt), iter0 = box.iter || ITER;
    const k = await deriveKey(cr, pw, salt, iter0);
    let txt;
    try { txt = dec.decode(await cr.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, k, unb64(box.ct))); }
    catch (e) { throw fail('WRONG_PASSWORD', '암호가 맞지 않습니다'); }
    let data;
    try { data = JSON.parse(txt); } catch (e) { throw fail('CORRUPT', '금고 내용 오류'); }
    const iter = iterOf(o);
    const upgraded = iter0 !== iter;
    const cur = upgraded ? { key: await deriveKey(cr, pw, salt, iter), salt, iter } : { key: k, salt, iter };
    const vault = makeVault(st, cr, cur, data, o);
    vault.upgraded = upgraded;
    vault.migrated = migratePlain(st, data);
    if (upgraded || vault.migrated.length) await vault._persistNow();
    return vault;
  }

  // ───────── 공유 링크: #e2=(600,000회) / 예전 #e=(200,000회), base64url(솔트16|IV12|암호문) ─────────
  const LINK_ITER = { 1: 200000, 2: 600000 };
  const link = {
    /** 주소의 # 부분이 암호화 링크인지 → {ver, token} | null */
    detect(hash) { const m = String(hash || '').match(/^#e(2?)=([\w-]+)$/); return m ? { ver: m[1] ? 2 : 1, token: m[2] } : null; },
    async encode(text, pw, o) {
      const cr = C(o), salt = cr.getRandomValues(new Uint8Array(16)), iv = cr.getRandomValues(new Uint8Array(12));
      const key = await deriveKey(cr, pw, salt, LINK_ITER[2]);
      const ct = new Uint8Array(await cr.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text)));
      const all = new Uint8Array(28 + ct.length); all.set(salt); all.set(iv, 16); all.set(ct, 28);
      return '#e2=' + b64(all).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    /** 링크(#e2=… 또는 #e=…) 풀기 → 원문. 링크가 아니면 null, 암호가 틀리면 WRONG_PASSWORD */
    async decode(hash, pw, o) {
      const d = link.detect(hash); if (!d) return null;
      const cr = C(o), s = d.token;
      const all = unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
      const key = await deriveKey(cr, pw, all.slice(0, 16), LINK_ITER[d.ver]);
      try { return dec.decode(await cr.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(16, 28) }, key, all.slice(28))); }
      catch (e) { throw fail('WRONG_PASSWORD', '암호가 맞지 않습니다'); }
    }
  };

  // ───────── 푸시 식별 (수집 스크립트 notify.mjs와 같은 값) ─────────
  const push = {
    VAPID_PUBLIC: 'BAD9VkAR9bCqI_1ssG26vBTq5G4qvh5gfQvUN70rpbKELZG3bid5gG3CsBB01m0A-EpKFjr7HxEpdfzb57w-xno',
    /** 구독 주소의 SHA-256 앞 16자리(hex) */
    async targetId(endpoint, o) {
      const h = new Uint8Array(await C(o).subtle.digest('SHA-256', enc.encode(String(endpoint || ''))));
      return [...h].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    }
  };

  const api = { KEYS, SENSITIVE, ITER, status, publicStore, wipe, create, unlock, link, pw: { rate }, push };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SecureCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
