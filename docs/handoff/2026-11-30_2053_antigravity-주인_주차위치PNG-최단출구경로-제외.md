# 주차 위치 저장 PNG 카드에서 최단 출구 경로 제거

- 날짜·시각: 2026-11-30 20:53 (KST)
- 누가: Antigravity + 주인
- 관련 Issue/PR: 없음

## 요청 해석
- `내 위치를 사진으로 저장` 버튼은 사용자가 귀가 방면을 고르기 전인 '주차 위치 선택' 단계에 있으므로, 생성되는 PNG 카드에서 '최단 출구 경로' 선과 특정 출구 추천 강조를 제거해 순수 주차 위치 확인 전용 카드로 정리하는 요청으로 해석함.

## 바꾼 것
- `web/assets/parking_photo.js`:
  - `ensureGeom()`·`shortestRoadPath()`의 내부 도로 다익스트라 경로 탐색 로직과 `_graphCache` 제거.
  - 지도 위 최단 출구 경로선(남색 실선) 제거, `북2문`·`동2문`·`남2문` 출구 배지 3곳을 동일 스타일(`#292F54`)로 통일.
  - 지도 범례를 `● 내 주차 위치` · `■ 북2·동2·남2문 출구`로 간결화.
  - 하단 요약 박스를 `공원 내 확인 위치`(`opts.nearestLabel`) + `확인된 주차 구역`(`opts.zoneLabel`) + 안내 문구(`• 공연 종료 후 차를 찾을 때 참고용입니다. 빠른 귀가 출구는 방면 선택 후 비교하세요.`)로 정리.
  - 하단 출처 문구에서 실제 PNG에 미사용인 `서울시 도시데이터` 표기 제거(`국토부 GIS건물통합정보 · OpenStreetMap · ALL PARK`).
- `web/index.html`: `assets/parking_photo.js?v=1` → `assets/parking_photo.js?v=2` 캐시 무효화.
- `docs/context.md`: 7절 결정 기록에 해당 변경 추가.
- `docs/wip/2026-11-30_2047_antigravity_주차위치PNG-최단출구경로-제외.md`: 작업 완료에 따라 삭제.

## 확인한 방법
- `node -c web/assets/parking_photo.js` 문법 점검 통과.
- `python3 scripts/check_all.py` 통과(오류 0, 경고 0).
- 로컬 서버(`http.server`) + Playwright Chromium에서 `window.saveParkingLocationPhoto` 실행(`P5 · KSPO DOME 옆` / `북2문 구역(P4·P5)`)으로 생성된 `720×860px` PNG 이미지를 직접 눈으로 확인: 최단 출구 경로선 없음, 3개 문 동일 스타일, 범례·하단 요약 문구 줄넘김·겹침 없음.
- 출품 기획서 Google Doc `[그림 5]` 중앙 카드 이미지 및 본문 설명도 동기화 완료.

## 결정과 이유
- 주차 위치 저장 단계는 방면 선택 전이므로 특정 출구 경로를 그리면 이후 방면별 출구 비교 결과와 모순될 수 있음. 카드에는 내 차 위치·주변 경기장·주차 구역 확인 정보만 담고, 출구 선택은 다음 단계(방면 선택 후 출구 비교)에서 안내하도록 역할을 분리함.

## 건드리면 안 되는 것
- `window.saveParkingLocationPhoto(opts)` 시그니처(`lat`, `lng`, `nearestLabel`, `zoneLabel` — `exit_gate.js`에서 호출).
- 100% 브라우저 메모리 내 생성·소멸 원칙(서버 전송·`localStorage` 미사용), GPS 오차 원·보행로 점선·출구 경로선 미표시 원칙.

## 다음 사람에게 넘길 일
- 없음 (배포 반영 후 https://olpark-traffic.vercel.app 에서 주차 위치 선택 → GPS 확인 → `내 위치를 사진으로 저장` 동작 최종 확인 권장).
