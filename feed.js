/* feed.js — 자동 수집 데이터(notams.json·aip.json) 받기·검사·신선도 판정 (브라우저·Node 공용, DOM 없음)
 * FEED.refresh(kind, env) → Snapshot   받기 + 형식 검사 + 더 오래된 파일 거부 + 캐시 저장. 실패해도 저장본을 돌려줌(거부 안 함)
 * FEED.assess(kind, data, now) → 상태   신선도(순수 함수, 렌더마다)
 * FEED.check(kind, data) → {ok, problems}   형식 검사 (수집 스크립트도 저장 전에 같은 검사를 씀)
 * 오류는 코드('offline'|'network'|'timeout'|'http-404'|'http'|'bad-file'|'older'|'no-url'), 한국어 문구는 앱이 정함
 */
(function (root) {
  'use strict';
  const KINDS = {
    notams: { branch: 'notam-data', file: 'notams.json', cacheKey: 'nn_data', bustMs: 60e3 },
    aip: { branch: 'aip-data', file: 'aip.json', cacheKey: 'nn_aip', bustMs: 300e3 }
  };
  const okTime = t => t != null && isFinite(new Date(t).getTime());

  function check(kind, d) {
    const p = [];
    if (!d || typeof d !== 'object') return { ok: false, problems: ['객체 아님'] };
    if (kind === 'notams') {
      if (!Array.isArray(d.notams) || !d.notams.length) p.push('notams 비었음');
      if (!okTime(d.updated)) p.push('updated 시각 이상');
    } else if (kind === 'aip') {
      if (!Array.isArray(d.routes) || !d.routes.length) p.push('routes 비었음');
      if (!Array.isArray(d.airspaces) || !d.airspaces.length) p.push('airspaces 비었음');
      if (!okTime(d.generated)) p.push('generated 시각 이상');
    } else p.push('알 수 없는 종류: ' + kind);
    return { ok: !p.length, problems: p };
  }

  /** 앱이 쓰는 형태로 (수집본의 failedLocations → failed 등). aip는 그대로 */
  function normalize(kind, d) {
    if (kind !== 'notams') return d;
    return { updated: d.updated, source: d.source, locations: d.locations, notams: d.notams,
      failed: Array.isArray(d.failedLocations) ? d.failedLocations : Array.isArray(d.failed) ? d.failed : [], reused: d.reused || 0,
      locStatus: d.locStatus || null, push: d.push || null };
  }

  /** 데이터 주소. ?data= 는 같은 사이트 안의 상대 경로만(다른 출처의 가짜 목록으로 바꿔치기 방지, notams만) */
  function urlFor(kind, loc) {
    const k = KINDS[kind];
    if (kind === 'notams') {
      const custom = new URLSearchParams(loc.search || '').get('data');
      if (custom && /^[\w./-]+$/.test(custom) && !custom.includes('..') && !custom.startsWith('/')) return custom;
    }
    const h = loc.hostname || '', seg = String(loc.pathname || '').split('/').filter(Boolean)[0];
    if (h.endsWith('.github.io') && seg) return `https://raw.githubusercontent.com/${h.split('.')[0]}/${seg}/${k.branch}/${k.file}`;
    if (/^(localhost|127\.0\.0\.1)$/.test(h)) return k.file;
    return kind === 'aip' ? k.file : null;
  }

  const errCode = e => e.code || (e.name === 'AbortError' ? 'timeout' : e instanceof SyntaxError || /JSON|Unexpected/i.test(e.message) ? 'bad-file' : 'network');

  /**
   * env = {fetch, cache:{get(k), set(k,v)}, now:()=>ms, location:{hostname,pathname,search}, online?:()=>bool, timeoutMs?,
   *        backupUrl?: kind => url|null}   ← 예비 주소(Cloudflare 중계 서버 보관본). 기본 주소가 실패했을 때만 씀
   * → {kind, data|null, changed, error|null, url, via:'primary'|'backup'|null}
   */
  async function refresh(kind, env) {
    const k = KINDS[kind];
    const now = env.now ? env.now() : Date.now();
    let prev = null;
    try { prev = env.cache.get(k.cacheKey) || null; } catch (e) { prev = null; }
    const url = urlFor(kind, env.location || {});
    let backup = null;
    try { backup = env.backupUrl ? env.backupUrl(kind) || null : null; } catch (e) { backup = null; }
    const out = (data, changed, error, via = null, u = url) => ({ kind, data, changed, error, url: u, via });
    if (!url && !backup) return out(prev, false, 'no-url');
    const get = async u => {
      const ac = new AbortController(), t = setTimeout(() => ac.abort(), env.timeoutMs || 15000);
      try {
        const r = await env.fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Math.floor(now / k.bustMs), { cache: 'no-store', signal: ac.signal });
        if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { code: r.status === 404 ? 'http-404' : 'http' });
        const raw = await r.json();
        if (!check(kind, raw).ok) throw Object.assign(new Error('형식'), { code: 'bad-file' });
        return normalize(kind, raw);
      } finally { clearTimeout(t); }
    };
    let d = null, via = null, err = null, used = url;
    if (url) { try { d = await get(url); via = 'primary'; } catch (e) { err = e; } }
    if (!d && backup && !(env.online && env.online() === false)) {
      try { d = await get(backup); via = 'backup'; used = backup; } catch (e) { err = err || e; }
    }
    if (!d) {
      const offline = env.online && env.online() === false;
      return out(prev, false, offline ? 'offline' : url ? errCode(err) : 'no-url');
    }
    if (kind === 'notams') {
      if (prev && okTime(prev.updated) && new Date(d.updated) < new Date(prev.updated)) return out(prev, false, 'older', via, used);
      const changed = !prev || prev.updated !== d.updated;
      save(env, k.cacheKey, d);
      return out(d, changed, null, via, used);
    }
    if (prev && prev.generated === d.generated) return out(prev, false, null, via, used);
    save(env, k.cacheKey, d);
    return out(d, true, null, via, used);
  }
  function save(env, key, d) { try { env.cache.set(key, d); } catch (e) { /* 저장 공간 부족이어도 받기는 성공 */ } }

  /**
   * 신선도. notams → {level 0|1|2, ageMin, failed[], oldestLastOk|null, reused}  (실패 지점 있거나 180분 초과 2, 90분 초과 1)
   *          aip   → {ageDays, stale}  (발효일, 없으면 생성일로부터 35일 초과면 stale — AIRAC 28일 주기)
   */
  function assess(kind, d, now) {
    if (!d) return null;
    if (kind === 'aip') {
      const effMs = d.effective ? Date.parse(d.effective) : new Date(d.generated).getTime(), ageDays = (now - effMs) / 864e5;
      return { ageDays, stale: !isFinite(ageDays) || ageDays > 35 };
    }
    const ageMin = Math.max(0, (now - new Date(d.updated).getTime()) / 60000);   // 기기 시계가 늦어도 음수 안 됨
    const failed = d.failed || [], ls = d.locStatus || {};
    const oks = failed.map(l => ls[l] && ls[l].lastOk).filter(Boolean).map(t => new Date(t).getTime()).filter(isFinite);
    return { level: failed.length || !(ageMin <= 180) ? 2 : ageMin > 90 ? 1 : 0, ageMin, failed, oldestLastOk: oks.length ? Math.min(...oks) : null, reused: d.reused || 0 };
  }

  const api = { refresh, assess, check, urlFor, KINDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FEED = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
