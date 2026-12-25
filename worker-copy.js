/* worker-copy.html 의 동작 (CSP 때문에 파일로 분리) */
'use strict';
const b = document.getElementById('copy'), m = document.getElementById('msg'), ta = document.getElementById('code');
let code = '';
fetch('worker/traffic-worker.js?t=' + Date.now(), { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
  .then(t => { code = t; ta.value = t; b.disabled = false; b.textContent = '📋 코드 전체 복사 (' + t.split('\n').length + '줄)'; })
  .catch(e => { b.textContent = '불러오기 실패'; m.className = 'bad'; m.textContent = '코드를 받지 못했습니다: ' + e.message; });
b.onclick = async () => {
  let ok = false;
  try { await navigator.clipboard.writeText(code); ok = true; }
  catch (e) { ta.closest('details').open = true; ta.focus(); ta.select(); ta.setSelectionRange(0, code.length); try { ok = document.execCommand('copy'); } catch (e2) { ok = false; } }
  if (ok) { m.innerHTML = '<span class="ok">✅ 복사했습니다. Cloudflare 편집기에 붙여넣으세요.</span>'; b.textContent = '✅ 복사됨 — 다시 복사'; }
  else m.innerHTML = '<span class="bad">자동 복사가 안 됐습니다. 아래 "코드 보기" 칸이 선택돼 있으니 길게 눌러 <b>복사</b>를 누르세요.</span>';
};
ta.onfocus = () => ta.select();
