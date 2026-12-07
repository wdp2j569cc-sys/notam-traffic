#!/usr/bin/env bash
# NOTAM 수집 (LOOP_MIN=0이면 1회만 — 현재 워크플로는 1시간 예약 실행으로 1회만 씀)
# 환경변수: LOOP_MIN(반복할 총 시간, 분, 최대 340), INTERVAL_MIN(간격, 분), GH_PUSH_URL(notam-data 푸시 주소),
#           PUSH_TARGETS·VAPID_PRIVATE_KEY(선택), TEST_PUSH(true면 첫 회에 시험 알림)
set -u
LOOP_MIN=${LOOP_MIN:-340}
case "$LOOP_MIN" in ''|*[!0-9]*) LOOP_MIN=340 ;; esac
[ "$LOOP_MIN" -gt 340 ] && LOOP_MIN=340
INTERVAL=$(( ${INTERVAL_MIN:-15} * 60 ))
ITER_MAX=$(( 11 * 60 ))     # 한 회차 최대 소요(수집 8분 + 알림·저장 여유)
END=$(( $(date +%s) + LOOP_MIN * 60 ))
HAS_PUSH=0
if [ -n "${PUSH_TARGETS:-}" ] && [ -n "${VAPID_PRIVATE_KEY:-}" ]; then
  # 워크플로가 비밀값 없이 미리 설치해 둠. 없을 때만 설치(설치 스크립트 실행 금지)
  if [ -d node_modules/web-push ] || npm i --no-save --no-audit --no-fund --ignore-scripts web-push@3.6.7 >/dev/null; then HAS_PUSH=1; fi
else
  echo "알림 설정 없음 — 알림은 건너뜀"
fi
# 직전 수집본과 알림 상태(이미 알린 NOTAM 목록)를 이어받음
# 받지 못한 채 진행하면 알림 기록이 지워지고 실패 위치가 빠진 채 덮어쓰게 되므로, 브랜치가 있는데 못 받으면 중단
git ls-remote --exit-code -q origin notam-data >/dev/null 2>&1; RC=$?
if [ "$RC" = 2 ]; then
  echo "notam-data 브랜치 없음 — 처음부터 시작"
else
  OK=0
  for n in 1 2 3; do
    if [ "$RC" = 0 ] && git fetch -q --depth=1 origin notam-data; then OK=1; break; fi
    sleep $((n * 10)); git ls-remote --exit-code -q origin notam-data >/dev/null 2>&1; RC=$?
  done
  if [ "$OK" != 1 ]; then echo "::error::직전 수집본(notam-data)을 받지 못함 — 덮어쓰지 않도록 이번 실행은 중단"; exit 1; fi
  git show FETCH_HEAD:notams.json > /tmp/prev.json 2>/dev/null || rm -f /tmp/prev.json
  git show FETCH_HEAD:notified.json > /tmp/notified.json 2>/dev/null || rm -f /tmp/notified.json
fi

i=0
while :; do
  # 이번 회차가 종료 시각 안에 끝날 수 있을 때만 시작
  if [ $(( $(date +%s) + ITER_MAX )) -gt "$END" ] && [ "$i" -gt 0 ]; then echo "반복 종료 (${i}회)"; break; fi
  i=$((i + 1)); START=$(date +%s)
  echo "::group::수집 #$i $(date -u +%H:%MZ)"
  if node scripts/fetch-notams.mjs notam-locations.txt /tmp/notams.json /tmp/prev.json; then
    if [ "$HAS_PUSH" = 1 ]; then
      if [ "$i" = 1 ] && [ "${TEST_PUSH:-false}" = "true" ]; then node scripts/notify.mjs --test /tmp/prev.json /tmp/notams.json || true; fi
      # 알림 결과(발송·만료)는 notams.json의 push 항목과 /tmp/notified.json에 기록됨
      node scripts/notify.mjs /tmp/prev.json /tmp/notams.json /tmp/notified.json || echo "알림 단계 오류"
    fi
    rm -rf /tmp/data && mkdir /tmp/data && cp /tmp/notams.json /tmp/data/ && { [ -f /tmp/notified.json ] && cp /tmp/notified.json /tmp/data/ || true; } && (
      cd /tmp/data && git init -q -b notam-data && git add -A &&
      git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
        commit -q -m "NOTAM $(date -u +%Y-%m-%dT%H:%MZ)" &&
      git push -q -f "$GH_PUSH_URL" notam-data
    ) && echo "저장 완료" || echo "저장 실패 — 다음 회차에 다시 시도"
    cp /tmp/notams.json /tmp/prev.json
  else
    echo "이번 회차 수집 실패 — 기존 데이터 유지"
  fi
  echo "::endgroup::"
  NEXT=$(( START + INTERVAL ))
  if [ $(( NEXT + ITER_MAX )) -gt "$END" ]; then echo "반복 종료 (${i}회)"; break; fi
  WAIT=$(( NEXT - $(date +%s) ))
  [ "$WAIT" -gt 0 ] && sleep "$WAIT"
done
