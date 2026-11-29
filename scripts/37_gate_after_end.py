"""출구별 '공연 종료 후 출구 통과' 시간표(web/data/gate_after_end.json)를 만든다. 인증키·원본 필요 없음.

  입력: data/processed/gate_congestion.json  (scripts/38_gate_congestion.py — 문별 1분 출차 기록으로 계산한 문 단위 혼잡)
  출력: web/data/gate_after_end.json          (web/assets/exit_gate.js가 읽음: byEntry[주차 구역].minutes[문])

  방법 (2026-11-29 바꿈)
    예전: '들어온 문 = 주차 위치'로 보고, 들어온 문별로 나눈 관객 차의 출구 통과 중앙값.
          → 현장과 안 맞음(어느 문으로 들어오든 공연장 가까운 주차장부터 참). 쓰지 않는다.
    지금: 분 = ① + ② + ③
      ① 공연 종료 후 그 문으로 나간 차의 절반이 통과한 시각 — 종료 시각이 '최소값이 아닌' 근거로 확인된 공연의 문별 중앙값 세 개의 가운데 값
      ② 문 사이 차이 — 같은 공연 안에서 절반 통과 시각을 뺀 값의 중앙(북2문 기준, 종료 시각이 필요 없어 공연 수가 많음)
      ③ 고른 주차 구역에서 그 문이 '가장 가까운 문'보다 먼 거리 ÷ 공원 안 속도 가정
         (구역 안 주차장들의 차도 최단 거리 평균. 속도는 측정 자료가 없어 국토교통부 고시 「단지내도로 교통안전시설의
          설치·관리기준」의 주차장 제한속도 10km/h를 빌린 가정)
    줄에서 기다린 시간을 직접 잰 값이 아니다(줄에 선 시각 기록이 없음). docs/gate_congestion.md 참고.

  실행: python scripts\\37_gate_after_end.py
"""
import json
from pathlib import Path
from statistics import mean, median

ROOT = Path(__file__).resolve().parents[1]
GATES = ("북2", "동2", "남2")
ZONES = {"북2": ["P4", "P5"], "동2": ["P2", "P테", "P그"], "남2": ["P1A", "P6", "P7"]}  # 화면의 주차 구역(거리 자료가 있는 주차장)
SPEED_KMH = 10


def main():
    c = json.loads((ROOT / "data" / "processed" / "gate_congestion.json").read_text(encoding="utf-8"))
    known = c["afterEnd"]["notMinimum"]
    base = median(known["byGate"][g]["t50"][1] for g in GATES)                      # ①
    diff = {"북2": 0.0, "동2": c["pairs"]["동2-북2"]["t50"]["median"], "남2": c["pairs"]["남2-북2"]["t50"]["median"]}  # ②
    pair_shows = c["pairs"]["동2-북2"]["t50"]["shows"]
    all_shows = max(v["shows"] for v in c["byGate"].values())

    by_entry = {}
    for zone, lots in ZONES.items():
        meters = {g: mean(c["lotToGateMeters"][lot][g] for lot in lots) for g in GATES}
        near = min(meters.values())
        extra = {g: (meters[g] - near) / 1000 / SPEED_KMH * 60 for g in GATES}       # ③
        by_entry[zone] = {
            "shows": known["shows"],
            "minutes": {g: round(base + diff[g] + extra[g]) for g in GATES},
            "meters": {g: int(round(meters[g], -1)) for g in GATES},
            "extraDriveMin": {g: round(extra[g], 1) for g in GATES},
        }

    data = {
        "built": c["built"],
        "method": "공연 종료 후 그 문으로 나간 차의 절반이 통과한 시각(문 단위, 들어온 문 가정 없음) + 고른 주차 구역에서 가장 가까운 문보다 먼 거리의 이동 시간(공원 안 시속 10km 가정)",
        "basis": (f"올림픽공원 차량 이용현황(2024년 3월~2025년 12월)의 KSPO DOME 공연 {all_shows}회 출차 기록 기준. "
                  f"공연이 끝난 뒤 그 문으로 나간 차의 절반이 빠져나간 시각(종료 시각이 확인된 공연 {known['shows']}회 약 {round(base)}분, "
                  f"문 사이 차이는 {pair_shows}회 비교)에, 고른 주차 구역에서 가장 가까운 문보다 더 가야 하는 거리의 이동 시간"
                  f"(공원 안 시속 {SPEED_KMH}km로 가정)을 더한 값. 줄에서 기다린 시간을 직접 잰 값은 아님."),
        "source": c["source"],
        "gateHalfAfterEnd": {"base": base, "diffFromNorth2": diff, "endKnownShows": known["shows"], "pairShows": pair_shows},
        "gate": {g: {"ratePerHour": c["byGate"][g]["ratePerHour"][1], "busyMin": c["byGate"][g]["durMin"][1]} for g in GATES},
        "speedKmh": SPEED_KMH,
        "byEntry": by_entry,
    }
    output = ROOT / "web" / "data" / "gate_after_end.json"
    output.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for z, v in by_entry.items():
        print(z, v)
    print("저장:", output)


if __name__ == "__main__":
    main()
