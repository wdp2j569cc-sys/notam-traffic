#!/usr/bin/env bash
# 15분마다 NOTAM 수집을 반복 (GitHub 예약 실행이 몇 시간씩 밀리는 문제 대응)
# 환경변수: LOOP_MIN(반복할 총 시간, 분), INTERVAL_MIN(간격, 분), GH_PUSH_URL(notam-data 푸시 주소),
#           PUSH_TARGETS·VAPID_PRIVATE_KEY(선택), TEST_PUSH(true면 첫 회에 시험 알림)
set -u
LOOP_MIN=${LOOP_MIN:-340}
INTERVAL=$(( ${INTERVAL_MIN:-15} * 60 ))
END=$(( $(date +%s) + LOOP_MIN * 60 ))
HAS_PUSH=0
if [ -n "${PUSH_TARGETS:-}" ] && [ -n "${VAPID_PRIVATE_KEY:-}" ]; then
  npm i --no-save --no-audit --no-fund web-push@3.6.7 >/dev/null && HAS_PUSH=1
else
  echo "알림 설정 없음 — 알림은 건너뜀"
fi
git fetch -q --depth=1 origin notam-data && git show FETCH_HEAD:notams.json > /tmp/prev.json || echo "직전 수집본 없음"

i=0
while :; do
  i=$((i + 1)); START=$(date +%s)
  echo "::group::수집 #$i $(date -u +%H:%MZ)"
  if node scripts/fetch-notams.mjs notam-locations.txt /tmp/notams.json /tmp/prev.json; then
    rm -rf /tmp/data && mkdir /tmp/data && cp /tmp/notams.json /tmp/data/ && (
      cd /tmp/data && git init -q -b notam-data && git add notams.json &&
      git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
        commit -q -m "NOTAM $(date -u +%Y-%m-%dT%H:%MZ)" &&
      git push -q -f "$GH_PUSH_URL" notam-data
    ) && echo "저장 완료" || echo "저장 실패 — 다음 회차에 다시 시도"
    if [ "$HAS_PUSH" = 1 ]; then
      if [ "$i" = 1 ] && [ "${TEST_PUSH:-false}" = "true" ]; then node scripts/notify.mjs --test /tmp/prev.json /tmp/notams.json || true; fi
      node scripts/notify.mjs /tmp/prev.json /tmp/notams.json || true
    fi
    cp /tmp/notams.json /tmp/prev.json
  else
    echo "이번 회차 수집 실패 — 기존 데이터 유지"
  fi
  echo "::endgroup::"
  NEXT=$(( START + INTERVAL ))
  if [ $(( NEXT + 120 )) -gt "$END" ]; then echo "반복 종료 (${i}회)"; break; fi
  sleep $(( NEXT - $(date +%s) > 0 ? NEXT - $(date +%s) : 0 ))
done
