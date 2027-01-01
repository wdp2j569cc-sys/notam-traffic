# 내 주변 NOTAM (iPhone)

`https://wdp2j569cc-sys.github.io/notam-traffic/` — 내 위치 또는 지정한 지점·구역·경로를 기준으로,
원하는 시간·고도 조건에 걸리는 NOTAM을 목록과 지도로 보여 줍니다. API 키·별도 서버가 필요 없습니다.

## 기능
**시험계획 수립**
- 기준: 📍 GPS 위치 / 📌 지점·구역(다각형)·경로(선) — 좌표(십진수·도분초·NOTAM식)·비행장 코드 입력, 지도에서 찍기, ★ 저장
- 시간: 지금·6h·24h·3일 또는 📅 날짜·시간 지정(KST 입력, UTC 함께 표시). 7일 이후는 "아직 미발행일 수 있음" 경고
- D항목 운용시간 해석(일일·요일·월별 날짜·날짜 걸침·EXC) → 선택 시간 안의 실제 운용 구간 표시, 운용 없는 것은 따로 분리
- 시험 고도(ft AMSL) 필터: F/G항목(SFC·ft AMSL/AGL·FL·UNL), AGL 상한은 지형고도를 더해 보수적으로 비교
- 🖨 브리핑: 조건·데이터 시각·지도·전체 원문을 인쇄/PDF로
- 🔗 공유: 기준·시간·고도 조건이 담긴 링크
- ℹ︎ 데이터에 포함되지 않는 것(국내 전용 NOTAM, AIP 고정 공역 등) 안내

**비행시험 수행**
- 🆕 기준 갱신: 기준 시점 이후 새로 나오거나 바뀐 NOTAM에 NEW/변경, 사라진(취소·대체·만료) NOTAM은 따로 표시
- 데이터 신선도 경고(90분·3시간 초과), AIM Korea 최종 확인 안내
- 모든 시각 KST와 UTC(Z) 함께 표기
- NOTAM별 ☐ 확인 체크, 미확인만 보기
- ✈︎ 수행 모드(지금 운용 중·3시간 내 시작만, 큰 글씨), 🌙 야간 모드
- 본 적 있는 지도 타일은 저장 → 통신이 끊겨도 표시 (현장 가기 전 해당 지역을 한 번 둘러보세요)
- 🔔 새 NOTAM 푸시 알림(시범, 아래 설정 필요)

**앱 잠금·암호화**
- 처음 열 때 앱 암호 설정, 이후 열 때마다 잠금 해제 (`lock.js` → 해제 후 `app.js` 로드)
- 기준·시험장, 위치 기록, 확인 체크, 조회 조건, 붙여넣은 원문은 PBKDF2-SHA256(600,000회)로 유도한 키와 AES-256-GCM 으로 암호화해 기기에만 저장
- 🔒 지금 잠그기, 백그라운드 자동 잠금(기본 5분), 암호 변경, 3회 이상 틀리면 대기 시간 증가
- 암호 기준: 10자 이상 + 강도(문자 종류·길이로 추정 45bits 이상), 입력 중 강도 표시. 예전 약한 암호는 잠금 해제 직후 변경 권유
- 🔗 공유 링크에 선택적으로 별도 암호 (좌표가 링크에 드러나지 않음, `#e2=` 600,000회 · 예전 `#e=` 링크도 열림)
- 암호를 잊으면 저장 정보는 복구 불가(초기화 후 재설정). 페이지·NOTAM·항로 데이터 자체는 공개 정보

**항로·고정 공역 (eAIP)**
- 지도 오른쪽 위 레이어 버튼: 항로(ENR 3.1·3.3), P/R/D(ENR 5.1), MOA(5.2), CATA(5.3), UA(5.5), TMA(2.1) 켜고 끄기
- 기준(지점·구역·경로) ±NM 안의 항로·공역 목록: 거리, 겹침/통과, 시험 고도와의 고도 겹침(항로는 MEA~상한)
- `.github/workflows/aip-update.yml` 이 매주 `scripts/aip-update.mjs`(1회 실행)로 AIM Korea eAIP 현행본을 받아 `aip-data` 브랜치 `aip.json` 으로 갱신. 같은 패키지·같은 내용이면 저장하지 않음(앱의 "데이터 생성" 시각은 마지막으로 내용이 바뀐 때)
- 해안선·분계선·호(arc)로 정의된 경계는 직선 근사(점선 표시). CTR·ATZ 등 AD 2 공역은 미포함

## 동작 방식
1. `.github/workflows/notam-fetch.yml` 이 1시간마다(Cloudflare Worker 예약 실행이 매시 정각 1회 실행 요청, 예비로 GitHub 자체 예약 3시간마다; 1회 1~3분) FAA NOTAM Search(키 불필요)에서
   `notam-locations.txt` 의 위치지시자(RKRR + 국내 비행장) NOTAM 원문을 받아 `notam-data` 브랜치 `notams.json` 으로 저장
2. 앱(`index.html` + `nearby-core.js` 판정 로직)이 그 파일을 받아 조건대로 거름. 마지막 데이터는 기기에 저장되어 오프라인에서도 보임

## 처음 한 번 설정
1. Settings → Actions → General → Workflow permissions: *Read and write*
2. Actions → NOTAM 자동 수집 → Run workflow (이후 자동)
3. iPhone Safari로 위 주소 → 위치 허용 → 공유 → **홈 화면에 추가**

### 푸시 알림 (선택)
1. 저장소 Settings → Secrets and variables → Actions 에 `VAPID_PRIVATE_KEY` (별도로 전달된 값) 등록
2. 홈 화면 앱에서 📌 기준을 ★ 저장 → 🔔 새 NOTAM 알림 → 알림 켜기 → 나온 등록 정보를 복사
3. 같은 곳에 `PUSH_TARGETS` 로 등록 (기기 여러 대면 `[정보1, 정보2]`)
   등록 정보에는 기준 좌표가 들어 있으므로 저장소 파일이 아닌 Secret 으로만 보관하세요.

판정·수집·알림 테스트: `node --test tests/*.test.mjs`

eAIP 해석기는 실제 AIM Korea 원문(`tests/fixtures/eaip/<패키지>/`, 표만 남겨 줄인 것)으로도 검사합니다. 새 패키지를 녹화하려면:
1. Actions → "eAIP 원문 녹화 (수동, 개발용)" 을 손으로 1회 실행 (예약 없음) → 원문이 `aip-raw` 브랜치에 올라감
2. `git fetch origin aip-raw && mkdir raw && git archive FETCH_HEAD | tar -x -C raw`
3. `node scripts/trim-aip-fixture.mjs raw <패키지>` — 줄인 결과가 원문과 똑같이 해석될 때만 저장하고, `expected.json`(개수·유형별 요약값·대표 공역/항로)도 씀
4. `expected.json` 값이 원문과 맞는지 눈으로 확인 후 커밋. 다 쓴 `aip-raw` 브랜치는 지움

화면 점검(개발용): `node scripts/dev-ui.mjs` → `http://localhost:8770/?data=dev-data/worst.json`. 화면 아래 버튼으로 데모 / 최악 / 주변 없음 / 1건 / 1,200건 / 0건 파일을 바꿔 봅니다(가짜 NOTAM, 기준 37.45N 126.45E). 버튼은 이 로컬 서버만 끼워 넣으며 배포 화면에는 없습니다.

## 실시간 항공기 (📡)
- 📡 버튼으로 켜고 끔. 기준(내 위치·지점·구역·경로) 주변 항공기를 10초마다 받아 지도(기수 방향·편명·고도, 최근 30분 항적)와 목록으로 표시. 항적은 고도별 색(낮을수록 주황, 높을수록 파랑·보라), 항공기를 누르면 그 항적만 굵게. 이름표는 줌 11 이상에서 모두, 그보다 넓게 볼 때는 근접·비상·누른 항공기만
- 근접 경보: 기준까지 수평 N NM(기본 5) 안 + 시험 고도 범위(±1,000ft, 없으면 10,000ft 이하) → 빨간 표시·알림·진동(근접만이면 30초에 한 번). 7500/7600/7700 스쿼크는 '비상'이며 목록·알림 맨 앞
- 소스: (중계 서버가 있으면 먼저) adsb.lol → airplanes.live → adsb.fi → OpenSky. 브라우저에서 막힌 소스는 건너뜀
- 받는 반경: 기준 형상 크기 + max(기준 여유폭, 근접 경보 수평, 항공기 표시 반경) + 5NM (최소 10NM, 최대 250NM). 멀리 보려면 '항공기 표시 반경'을 크게, 경보 수평은 작게
- 켜거나 반경을 바꾸면 지도를 받는 범위 전체에 한 번 맞춤. 이름표는 선택·비상·가까운 근접 항공기 최대 30개(줌 11 이상이면 화면 안 항공기)
- 갱신이 60초 넘게 끊기면 회색·근접 표시 해제, 5분이 넘으면 목록을 비움. 같은 hex 중복은 최근 위치 하나만, 위치가 튀면 항적을 새로 시작
- 📡을 켜 둔 동안에는 기준 중심 좌표와 반경이 10초마다 위 소스(또는 내 중계 서버)로 전송됨. 끄면 전송 안 함
- '지금' 계열 조회일 때만 표시(미래 기간에는 표시 안 함). ADS-B 송출기만 보이며 관제 정보를 대체하지 않음

- 아이폰 Safari는 공개 소스를 막으므로 중계 서버가 필요. 설정 없이 보려면 지도 아래 **✈︎ 주변 항공기 보기**(globe.adsb.lol을 기준 위치로 엶)

### 중계 서버(Cloudflare Worker, 무료) 만들기
1. https://dash.cloudflare.com 가입 → Workers & Pages → Create → "Hello World" Worker 만들기
2. 편집기에 `worker/traffic-worker.js` 내용을 붙여넣고 Deploy (허용 출처는 코드에 `https://wdp2j569cc-sys.github.io`로 들어 있음. 바꾸려면 Variables 에 `ALLOWED_ORIGIN`)
3. (선택) OpenSky 계정의 API client를 `OPENSKY_CLIENT_ID`·`OPENSKY_CLIENT_SECRET` Secret으로 추가
4. 앱 ⚙︎ 고도·표시 조건 → **중계 서버 주소**에 `https://<이름>.<계정>.workers.dev` 입력 — 이후 중계 서버를 먼저 사용


### 보관·예비 경로 (중계 서버에 KV `NOTAM_KV` 연결 + 예약 실행 `30 * * * *` 추가 시)
- 매시 30분에 GitHub의 `notams.json`·`aip.json`을 받아 앱과 같은 형식 검사를 통과하면 KV에 최신본과 압축 기록본을 저장 (바뀌지 않았으면 저장 안 함, GitHub Actions는 건드리지 않음). NOTAM 기록은 400일 보관
  - 무료 요금제 CPU 한도(실행당 10 ms) 안에 들도록: 갱신 시각이 그대로면 파일 앞부분만 보고 끝냄. 기록본 압축은 GitHub Actions가 데이터 브랜치에 함께 올리는 `notams.json.gz`·`aip.json.gz`를 그대로 씀(길이가 맞고 풀어 본 내용이 원본과 SHA-256으로 같을 때만, 없거나 안 맞으면 Worker가 직접 압축). `/status`의 `archive.notams.gzBy`가 `github`이면 정상. 파일 앞 4 KB에 갱신 시각·건수가 있고 `.gz`가 원본과 같으면 전체 해석 없이 받은 그대로 저장(`fast: true`). 형식 검사는 수집 단계(GitHub Actions)가 이미 함
- 중계 서버 `/traffic`: adsb.lol은 6초, 늘 403인 airplanes.live·adsb.fi는 2초까지 기다림(합계 10초, 앱이 기다리는 12초 안). OpenSky는 키가 있을 때만 시도. adsb.lol 429면 시간이 남을 때만 1.5초 뒤 한 번 더. 모두 실패하면 같은 위치의 90초 안 마지막 성공 결과를 저장본으로 줌(Cache API, 안 되면 실행 환경 메모리). 앱은 저장본을 실제 자료 시각으로 표시하고, 이미 받은 것보다 오래된 저장본은 쓰지 않음
- 앱은 GitHub에서 받지 못할 때만 중계 서버의 `/notams.json`·`/aip.json` 사본을 받음 (상태 줄에 "예비 서버(Cloudflare) 사본" 표시). 저장본보다 오래된 사본은 쓰지 않음
- 기록 조회: `/archive?kind=notams&date=2026-12-12` (그날 보관 시각 목록, 날짜는 2026년~올해만, 5,000개 넘으면 `truncated`), `/archive/notams/2026-12-12T02:05:31Z` (그 사본). 보관 상태는 `/status`의 `archive` (60초 재사용)

## 신뢰성 장치 (요약)
- **수집**: 요청 30초·회차 8분 제한, 페이지 끝까지 받았는지 확인, 위치별로 직전 대비 급감(0건·절반 미만)이면 실패로 보고 직전 수집본 유지 → 앱에 위치·마지막 정상 수집 시각 경고
- **실행 방식**: 매시 Cloudflare가 1회 실행 요청(GitHub 무료 예약은 7~15시간씩 밀림) + GitHub 예비 예약 3시간마다, 한 번에 한 번만 수집 (스스로 다음 실행을 시작하거나 몇 시간씩 반복하지 않음 — 과거 상시 반복으로 계정이 제한된 적 있음, 다시 넣지 말 것)
- **eAIP**: 발효된 패키지만(AIRAC 폴더는 다음 날부터), 75일 넘은 판 거부, 필수 장(ENR 2.1·3.1·3.3·5.1·5.2) 누락·유형별 최소 개수 미달·직전 대비 25% 초과 감소 시 게시 안 함 → 앱에 기준일·갱신 지연 경고
- **판정**: 회랑(EITHER SIDE OF LINE, 점 개수 무관)은 선 거리 − 반폭, 호(ARC)·점만 있는 형상은 Q원과 비교, 좌표 없으면 비행장 위치, '지금' 조회 시 3시간 안에 시작하는 NOTAM 별도 표시
- **알림**: 기기별 처리 기록(notified.json, 공개 브랜치라 VAPID 개인키로 유도한 키로 AES-256-GCM 암호화)으로 실패 위치·7일 뒤 시작 NOTAM은 보류 후 발송, 구독 만료는 앱에 표시
- **앱**: 빈·오래된 데이터 파일은 받지 않음, 화면 파일 불일치·본체 로드 실패 시 안내
- GitHub는 60일간 저장소 활동이 없으면 예약 실행을 끌 수 있음 — Actions 탭에서 다시 켜기


## 저장소 구성
| 경로 | 내용 |
|---|---|
| `index.html`, `app.js`, `lock.js`(잠금 화면), `secure-core.js`(금고·저장 키 선언·공유 링크), `notam.js`, `nearby-core.js`, `sections.js`, `feed.js`, `traffic-core.js`, `traffic.js`, `sw.js`, `manifest.webmanifest`, `icon*`, `vendor/leaflet` | 앱 (GitHub Pages) |
| `scripts/collect.mjs` → `collection-run.mjs` (`fetch-notams.mjs`, `notify.mjs`) | NOTAM 수집 1회·푸시 알림 (Actions) |
| `scripts/package.json`·`package-lock.json` | 알림 모듈(web-push) 버전·무결성 고정. Actions는 `npm ci --prefix scripts --ignore-scripts` |
| `scripts/aip-update.mjs` → `aip-run.mjs` (`parse-aip.mjs`, `git-store.mjs`) | eAIP 항로·공역 갱신 1회 (Actions, 매주). `fetch-aip-raw.mjs`(원문 저장)·`trim-aip-fixture.mjs`(시험용으로 줄이기)는 개발 도구 |
| `worker/traffic-worker.js` | Cloudflare Worker: 매시 NOTAM 수집 실행 요청(GH_TOKEN) + 실시간 항공기 중계 + 매시 30분 수집본 보관(KV). **자동 생성 파일** — `worker/relay.src.js`·`traffic-core.js`·`feed.js`를 고친 뒤 `node scripts/build-worker.mjs` (시험이 낡은 파일을 잡아냄) |
| `tests/` | 판정·수집·알림·항공기 시험. `tests/fixtures/eaip/` 는 실제 eAIP 원문(줄인 것) |
| 브랜치 `notam-data` / `aip-data` | 자동 수집 결과 (앱이 읽음) |

## 보안 메모
- 저장소는 GitHub Pages 무료 사용을 위해 **공개**. 코드·NOTAM·AIP는 공개 정보이고 비밀값은 저장소에 없음
- 비밀값은 GitHub Secrets에만: `VAPID_PRIVATE_KEY`, `PUSH_TARGETS`(기기 구독 정보와 기준 좌표 포함)
- Cloudflare Worker Secret `GH_TOKEN`: 이 저장소만·Actions 권한만 가진 fine-grained 토큰 (만료 시 새로 발급해 교체)
- 저장소가 공개이므로 실행 기록과 notams.json에는 알림 대상별 전송 여부·마지막 전송 시각·기준 이름을 남기지 않음 (합계·만료 여부만)
- 앱의 기준·시험장·위치는 기기 안에서만 암호화 보관. 예외: 📡 실시간 항공기를 켜면 기준 중심·반경이 항공기 소스로 전송, 알림을 켜면 등록한 기준이 PUSH_TARGETS(GitHub Secret)에 들어감
- 콘텐츠 보안 정책(CSP): `index.html`·`worker-copy.html` 머리에 있음. 이 사이트의 `.js` 파일만 실행하고 `connect-src`에 적은 서버와만 통신. 화면 글에는 onclick 속성 대신 `data-act`를 쓰고(`app.js` ACTS), 새 서버나 `workers.dev`가 아닌 중계 주소를 쓰려면 `connect-src`에 더할 것 (`tests/csp.test.mjs`가 확인)
