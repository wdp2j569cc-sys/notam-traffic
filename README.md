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
- 데이터 신선도 경고(35분·90분 초과), AIM Korea 최종 확인 안내
- 모든 시각 KST와 UTC(Z) 함께 표기
- NOTAM별 ☐ 확인 체크, 미확인만 보기
- ✈︎ 수행 모드(지금 운용 중·3시간 내 시작만, 큰 글씨), 🌙 야간 모드
- 본 적 있는 지도 타일은 저장 → 통신이 끊겨도 표시 (현장 가기 전 해당 지역을 한 번 둘러보세요)
- 🔔 새 NOTAM 푸시 알림(시범, 아래 설정 필요)

**앱 잠금·암호화**
- 처음 열 때 앱 암호 설정, 이후 열 때마다 잠금 해제 (`lock.js` → 해제 후 `app.js` 로드)
- 기준·시험장, 위치 기록, 확인 체크, 조회 조건, 붙여넣은 원문은 PBKDF2-SHA256(600,000회)로 유도한 키와 AES-256-GCM 으로 암호화해 기기에만 저장
- 🔒 지금 잠그기, 백그라운드 자동 잠금(기본 5분), 암호 변경, 3회 이상 틀리면 대기 시간 증가
- 🔗 공유 링크에 선택적으로 별도 암호 (좌표가 링크에 드러나지 않음)
- 암호를 잊으면 저장 정보는 복구 불가(초기화 후 재설정). 페이지·NOTAM·항로 데이터 자체는 공개 정보

**항로·고정 공역 (eAIP)**
- 지도 오른쪽 위 레이어 버튼: 항로(ENR 3.1·3.3), P/R/D(ENR 5.1), MOA(5.2), CATA(5.3), UA(5.5), TMA(2.1) 켜고 끄기
- 기준(지점·구역·경로) ±NM 안의 항로·공역 목록: 거리, 겹침/통과, 시험 고도와의 고도 겹침(항로는 MEA~상한)
- `.github/workflows/aip-update.yml` 이 매주 AIM Korea eAIP 현행본을 받아 `aip-data` 브랜치 `aip.json` 으로 갱신
- 해안선·분계선·호(arc)로 정의된 경계는 직선 근사(점선 표시). CTR·ATZ 등 AD 2 공역은 미포함

## 동작 방식
1. `.github/workflows/notam-fetch.yml` 이 15분마다 FAA NOTAM Search(키 불필요)에서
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

기존 지도·항적 화면은 `full.html` 에 있습니다.

판정·수집·알림 테스트: `node --test tests/*.test.mjs`

## 실시간 항공기 (📡)
- 📡 버튼으로 켜고 끔. 기준(내 위치·지점·구역·경로) 주변 항공기를 10초마다 받아 지도(기수 방향·편명·고도, 최근 10분 항적)와 목록으로 표시
- 근접 경보: 기준까지 수평 N NM(기본 5) 안 + 시험 고도 범위(±1,000ft, 없으면 10,000ft 이하) → 빨간 표시·알림·진동. 7500/7600/7700 스쿼크는 '비상'
- 소스: adsb.lol → airplanes.live → adsb.fi → OpenSky → 공개 CORS 중계(allorigins). 브라우저에서 막힌 소스는 건너뜀
- '지금' 계열 조회일 때만 표시(미래 기간에는 표시 안 함). ADS-B 송출기만 보이며 관제 정보를 대체하지 않음

### 불안정할 때: 중계 서버(Cloudflare Worker, 무료)로 전환
1. https://dash.cloudflare.com 가입 → Workers & Pages → Create → "Hello World" Worker 만들기
2. 편집기에 `worker/traffic-worker.js` 내용을 붙여넣고 Deploy (허용 출처는 코드에 `https://wdp2j569cc-sys.github.io`로 들어 있음. 바꾸려면 Variables 에 `ALLOWED_ORIGIN`)
3. (선택) OpenSky 계정의 API client를 `OPENSKY_CLIENT_ID`·`OPENSKY_CLIENT_SECRET` Secret으로 추가
4. 앱 ⚙︎ 고도·표시 조건 → **중계 서버 주소**에 `https://<이름>.<계정>.workers.dev` 입력 — 이후 중계 서버를 먼저 사용

## 신뢰성 장치 (요약)
- **수집**: 요청 30초·회차 8분 제한, 페이지 끝까지 받았는지 확인, 위치별로 직전 대비 급감(0건·절반 미만)이면 실패로 보고 직전 수집본 유지 → 앱에 위치·마지막 정상 수집 시각 경고
- **연쇄 실행**: 반복 단계 345분 제한(넘으면 실패로 끝나도 다음 실행 시작), 다음 실행 시작 5회 재시도, 3시간마다 예비 실행
- **eAIP**: 발효된 패키지만(AIRAC 폴더는 다음 날부터), 75일 넘은 판 거부, 필수 장(ENR 2.1·3.1·3.3·5.1·5.2) 누락·유형별 최소 개수 미달·직전 대비 25% 초과 감소 시 게시 안 함 → 앱에 기준일·갱신 지연 경고
- **판정**: 회랑(EITHER SIDE OF LINE, 점 개수 무관)은 선 거리 − 반폭, 호(ARC)·점만 있는 형상은 Q원과 비교, 좌표 없으면 비행장 위치, '지금' 조회 시 3시간 안에 시작하는 NOTAM 별도 표시
- **알림**: 기기별 처리 기록(notified.json)으로 실패 위치·7일 뒤 시작 NOTAM은 보류 후 발송, 구독 만료는 앱에 표시
- **앱**: 빈·오래된 데이터 파일은 받지 않음, 화면 파일 불일치·본체 로드 실패 시 안내
- GitHub는 60일간 저장소 활동이 없으면 예약 실행을 끌 수 있음 — Actions 탭에서 다시 켜기

---

# NOTAM · 항적 확인 웹앱 (iPhone)

지정한 지역(공항 ICAO 코드 또는 위경도 + 반경 NM)과 시간창(KST)에 대해

- **NOTAM**: 시간창과 유효기간이 겹치고, 지역 반경 안에 걸치는 것만 추려서 목록·지도에 표시
  (E항목 좌표로 다각형·원 구역을 그리고, 기준점 포함 여부와 거리, D항목 일일 시간대 겹침까지 판정)
- **항공기**: 반경 안의 ADS-B 항공기를 실시간 표시(10초 갱신), 앱을 켜둔 동안 항적 선을 누적, 근접 경보(거리·고도)

> ⚠︎ 참고용 도구입니다. 비행 전 공식 브리핑(AIM Korea, 관할 관제기관)으로 반드시 확인하세요.
> ADS-B 미장착/미송출 항공기(군용기, 다수 소형기·무인기)는 보이지 않습니다.
> 항공기는 **현재 시각 기준**이며, 미래 시각의 항적은 원리상 알 수 없습니다.

## 구성

| 파일 | 역할 |
|---|---|
| `index.html`, `notam.js`, `sw.js`, `manifest.webmanifest`, `icon*` | GitHub Pages에 올리는 앱 |
| `worker/worker.js`, `worker/wrangler.toml` | Cloudflare Worker 중계 서버 (API 키 보관 + CORS 해결) |

중계 서버가 필요한 이유: FAA NOTAM API는 비밀키가 필요해 웹페이지에 넣을 수 없고, 대부분의 ADS-B API는 브라우저 직접 호출(CORS)을 막습니다.

## 1. 앱 배포 (GitHub Pages)

1. 새 저장소(예: `notam-traffic`)를 만들고 `worker/` 폴더를 뺀 파일을 루트에 올림
2. Settings → Pages → Branch `main` / root → Save
3. iPhone Safari에서 `https://<계정>.github.io/notam-traffic/` 열기 → 공유 → **홈 화면에 추가**

## 2. 중계 서버 배포 (Cloudflare Workers, 무료)

```bash
npm i -g wrangler
cd worker
wrangler login
wrangler deploy                      # → https://notam-relay.<계정>.workers.dev
wrangler secret put FAA_CLIENT_ID    # NOTAM 자동 조회를 쓰려면
wrangler secret put FAA_CLIENT_SECRET
# (선택) OpenSky 백업 소스용
wrangler secret put OPENSKY_CLIENT_ID
wrangler secret put OPENSKY_CLIENT_SECRET
```

`wrangler.toml`의 `ALLOWED_ORIGIN`을 본인 GitHub Pages 주소로 맞추세요.
앱의 ⚙︎ 설정에 Worker URL을 입력하면 끝.

### FAA NMS API 키 받기
FAA는 2026년 4월부터 NOTAM 배포를 NMS(NOTAM Management Service)로 전환했습니다.
`NOTAMS@faa.gov`로 NMS-API 접근을 요청하면 client ID/secret을 받습니다.
FAA가 국제 NOTAM(RKRR FIR, RK** 비행장)을 함께 배포하지만, 누락이 있을 수 있습니다.

키가 없어도: **NOTAM 붙여넣기** 버튼에 AIM Korea 등에서 복사한 원문을 붙이면
같은 필터·지도 표시가 됩니다(오프라인에서도 동작). 항적은 키 없이 동작합니다.

## 동작 확인

브라우저에서 `https://notam-relay.<계정>.workers.dev/traffic?lat=37.46&lon=126.44&r=20` 를 열어
`aircraft` 배열이 나오면 항적 중계가 정상입니다. `/notam?lat=..&lon=..&r=..&loc=RKRR,RKSI` 의
`errors`에 NMS 오류 메시지가 보이면 키/권한을 확인하세요.

## 데이터 소스 순서

- 항적: airplanes.live → adsb.fi → adsb.lol → OpenSky (앞 소스가 실패하면 다음으로)
- NOTAM: FAA NMS (지역 비행장 코드 + RKRR + 위경도·반경 질의 병합, 엣지 캐시 5분), 붙여넣은 원문
- 마지막 NOTAM 조회 결과는 기기에 저장되어, 통신이 끊기면 그 결과를 보여줍니다.

## 알려진 한계

- 내장 비행장 좌표는 근사값입니다. 시험장 정확 좌표는 '좌표' 모드로 입력하세요.
- NMS GeoJSON의 세부 필드 구조는 공개 문서가 부족해, 응답 안에서 ICAO 원문(Q)…E))을 찾아 쓰는 방식으로 구현했습니다. 키 발급 후 첫 조회에서 `errors`나 빈 결과가 나오면 응답 예시를 알려주세요. 맞춰 수정하겠습니다.
- D항목은 단순 일일 시간대(`0000-0900`, `DAILY 2300-0600`)만 자동 판정하고, 요일·날짜가 섞인 형식은 경고만 표시합니다.
