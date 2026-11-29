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

  화면 표시 (2026-11-29 밤 바꿈, 주인 결정)
    문별 '약 32분' 같은 분 숫자는 화면에 보이지 않는다(공연마다 ±10분쯤 달라 정밀하지 않음).
    minutes는 순위와 '약 N분 더 소요' 계산에만 쓰고, 차이가 closeMin(3분) 미만이면 '시간 차이 작음'.
    rankCheck = 지난 공연에 맞춰 본 결과: 공연마다 '그 공연의 문별 절반 통과 시각 + ③ + 방면별 도로 시간'으로
    실제 순서를 만들고, 화면이 고른 문이 실제로 가장 빨랐는지 센다(같은 공연으로 만든 값이라 조금 후한 수치,
    공원 안 이동·도로 시간은 고정). 입력: data/processed/gate_congestion_shows.csv, web/data/gate_directions.json

  실행: python scripts\\37_gate_after_end.py
"""
import csv
import json
from pathlib import Path
from statistics import mean, median

ROOT = Path(__file__).resolve().parents[1]
GATES = ("북2", "동2", "남2")
ZONES = {"북2": ["P4", "P5"], "동2": ["P2", "P테", "P그"], "남2": ["P1A", "P6", "P7"]}  # 화면의 주차 구역(거리 자료가 있는 주차장)
SPEED_KMH = 10
CLOSE_MIN = 3   # 화면에서 이 분 미만 차이는 '시간 차이 작음'


def rank_check(by_entry):
    """지난 공연에 맞춰 보기: 화면이 고른 문이 그 공연에서 실제로 가장 빨랐는가."""
    t50 = {}
    with open(ROOT / "data" / "processed" / "gate_congestion_shows.csv", encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            if r["t50"]:
                t50.setdefault(r["date"], {})[r["gate"]] = float(r["t50"])
    shows = [v for v in t50.values() if all(g in v for g in GATES)]
    dirs = json.loads((ROOT / "web" / "data" / "gate_directions.json").read_text(encoding="utf-8"))["directions"]
    roads = [("방면 없음", {g: 0.0 for g in GATES})] + [(d["label"], {g: d["byGate"][g]["roadMin"] for g in GATES}) for d in dirs]
    cases = []
    for zone, v in by_entry.items():
        for label, road in roads:
            screen = {g: v["minutes"][g] + road[g] for g in GATES}
            order = sorted(GATES, key=lambda g: screen[g])
            gap = round(screen[order[1]] - screen[order[0]], 1)
            best = within2 = 0
            for s in shows:
                act = {g: s[g] + v["extraDriveMin"][g] + road[g] for g in GATES}
                low = min(act.values())
                best += act[order[0]] == low
                within2 += act[order[0]] - low <= 2
            cases.append({"zone": zone, "direction": label, "pick": order[0], "gapMin": gap, "clear": gap >= CLOSE_MIN,
                          "bestPct": round(best / len(shows) * 100), "within2Pct": round(within2 / len(shows) * 100)})

    def summary(rows):
        return {"cases": len(rows), "bestPct": round(mean(r["bestPct"] for r in rows)) if rows else None,
                "within2Pct": round(mean(r["within2Pct"] for r in rows)) if rows else None}

    return {"shows": len(shows), "closeMin": CLOSE_MIN,
            "clear": summary([r for r in cases if r["clear"]]), "close": summary([r for r in cases if not r["clear"]]),
            "all": summary(cases), "cases": cases,
            "note": "같은 공연으로 만든 값을 다시 맞춰 본 것이고 공원 안 이동·도로 시간은 고정이라, 실제보다 조금 후한 수치"}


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

    check = rank_check(by_entry)
    often = round(check["clear"]["bestPct"] / 10)
    data = {
        "built": c["built"],
        "method": "공연 종료 후 그 문으로 나간 차의 절반이 통과한 시각(문 단위, 들어온 문 가정 없음) + 고른 주차 구역에서 가장 가까운 문보다 먼 거리의 이동 시간(공원 안 시속 10km 가정)",
        "basis": (f"올림픽공원 차량 이용현황(2024년 3월~2025년 12월)의 KSPO DOME 공연 {all_shows}회 출차 기록으로 "
                  f"문마다 차가 빠져나가는 때를 비교하고, 고른 주차 구역에서 문까지 더 가야 하는 거리(공원 안 시속 {SPEED_KMH}km로 가정)를 더해 "
                  f"순서를 매겼어요. 차이가 {CLOSE_MIN}분 미만이면 '시간 차이 작음'으로 보여 줘요. "
                  f"지난 공연 {check['shows']}회에 맞춰 보면, '가장 빠름'으로 고른 문이 실제로 가장 빨랐던 경우는 10번 중 {often}번쯤이에요. "
                  f"공연마다 달라질 수 있어요."),
        "closeMin": CLOSE_MIN,
        "rankCheck": check,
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
    print("맞춰 보기:", {k: check[k] for k in ("shows", "clear", "close", "all")})
    print("저장:", output)


if __name__ == "__main__":
    main()
