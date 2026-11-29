"""
공연 뒤 출구(북2·동2·남2문)별 혼잡 계산 — '들어온 문 = 주차 위치' 가정 없이, 그 문으로 나간 모든 차의 1분 단위 출차 기록만 쓴다.

  입력: data/raw/vhcle_use/*.csv            한국체육산업개발 '올림픽공원 차량 이용현황'(2024-03~2025-12, 원본은 주인 PC·작업 사본에만 있음)
        data/processed/exit_weather_shows.csv  KSPO DOME 공연 171회(날짜·시작 시각)
        data/processed/show_runtime_known.csv  실제 종료 시각이 확인된 공연(기사 등)
        data/processed/pedestrian_network.geojson    공원 안 차도(주차장→문 거리 계산용, OpenStreetMap 기반)
  출력: data/processed/gate_congestion_shows.csv  공연·문별 혼잡 구간(시작·끝·길이·빠진 차·처리량·절반·90% 통과 시각)
        data/processed/gate_congestion.json       문별 요약, 문끼리 차이, 종료 시각 기준 값, 대기 시간 범위, 주차장→문 거리
  ※ 분석용이다. web/ 아래 화면·데이터는 건드리지 않는다.

방법
  1) 혼잡 구간: 공원 3문 합계 출차가 5분 평균 분당 12대(시간당 720대) 이상인 구간 중 가장 많이 빠진 구간을 그 공연의 '공연 뒤 출차'로 본다.
     그 안에서 문별로 5분 평균 분당 4대 이상인 구간(10분 이내 끊김은 이어 붙임)을 문별 혼잡 구간으로 잡는다.
  2) 처리량: 혼잡 구간의 앞뒤 5분을 뺀 가운데 부분의 평균 출차(대/시). 공연 규모와 거의 무관하게 일정하고(상관 0.2 안팎)
     구간 길이만 차 수에 비례해 늘어나므로(상관 0.9 이상), 문과 그 앞 도로가 한 시간에 내보낼 수 있는 한계로 본다.
  3) 문끼리 비교: 같은 공연 안에서 혼잡 시작·절반 통과·90% 통과·혼잡 끝 시각의 차이 → 공연들의 중앙값(종료 시각이 필요 없음).
  4) 종료 시각 기준 값: 종료 시각이 확인된 공연에서 (시각 − 실제 공연 길이). '최소값이 아닌' 근거(기사·단일 후기·대리값)만 따로도 낸다.
  5) 줄에서 보낸 시간(범위): 차에 타는 시각이 혼잡 시작 직전부터 S분(15·25·40)에 고르게 퍼진다고 가정하고,
     누적 도착 곡선과 실제 누적 출차 곡선의 수평 거리(결정론적 대기행렬)로 계산. 가정에 따라 크게 달라지므로 범위로만 쓴다.
  6) 주차장→문 거리: 공원 안 차도(OpenStreetMap)의 최단 거리. 일방통행·행사 때 통제는 반영하지 못한 대략값.

  실행: python scripts\\38_gate_congestion.py
"""
import collections
import heapq
import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import inout_common as ic  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
PROC = ROOT / "data" / "processed"
GATES = ["북2", "동2", "남2"]
PARK_MIN, GATE_MIN, GAP = 12, 4, 10          # 분당 대수 기준, 이어 붙이는 끊김(분)
SPREADS = (15, 25, 40)                        # 차에 타는 시각이 퍼지는 폭 가정(분)
FREE = 3                                      # 막힘 없을 때 차에 탄 뒤 문까지(분) — 대기 계산에서 뺌
GATE_XY = {"북2": (127.128594, 37.523691), "동2": (127.13068, 37.515852), "남2": (127.12307, 37.513758)}
LOTS = {  # web/assets/exit_gate.js의 주차 위치 좌표
    "P5": (127.127514, 37.51916), "P4": (127.128183, 37.520531), "P2": (127.127509, 37.514685),
    "P테": (127.128132, 37.51748), "P그": (127.130923, 37.516201), "P6": (127.126315, 37.517379),
    "P7": (127.124981, 37.516713), "P1A": (127.12307, 37.513758),
}


def block(c, thr, lo=90):
    f = np.convolve(c, np.ones(5), "same") / 5
    on = np.where(f[lo:] >= thr)[0] + lo
    if len(on) == 0:
        return None
    blocks, s, p = [], on[0], on[0]
    for i in on[1:]:
        if i - p > GAP:
            blocks.append((s, p))
            s = i
        p = i
    blocks.append((s, p))
    return max(blocks, key=lambda b: c[b[0]:b[1] + 1].sum())


def load_curves(shows):
    d, months = ic.load_vhcle(set(shows.date))
    curves = {}
    for _, s in shows.iterrows():
        st = pd.Timestamp(f"{s.date} {s.start}")
        w = d[(d.out_time >= st + pd.Timedelta(minutes=60)) & (d.out_time < st + pd.Timedelta(minutes=480))]
        m = ((w.out_time - st).dt.total_seconds() // 60).astype(int)
        for g in GATES:
            curves[(s.date, g)] = np.bincount(m[w.gout == g], minlength=480)
    return curves, months


def q(x, ps=(0.25, 0.5, 0.75)):
    x = pd.Series(x).dropna()
    return [round(float(v), 1) for v in x.quantile(list(ps))] if len(x) else None


def lot_distances():
    fs = json.loads((ROOT / "data" / "processed" / "pedestrian_network.geojson").read_text(encoding="utf-8"))["features"]
    hav = lambda a, b: math.hypot((a[0] - b[0]) * 88200, (a[1] - b[1]) * 111000)
    adj, pos = collections.defaultdict(list), {}
    for f in fs:
        p = f["properties"]
        if p.get("featureRole") != "edge" or not p.get("vehicle"):
            continue
        c = f["geometry"]["coordinates"]
        L = p.get("meters") or sum(hav(c[i], c[i + 1]) for i in range(len(c) - 1))
        adj[p["u"]].append((p["v"], L)); adj[p["v"]].append((p["u"], L))
        pos[p["u"]], pos[p["v"]] = c[0], c[-1]
    comp = {}
    for n in adj:
        if n in comp:
            continue
        st = [n]; comp[n] = n
        while st:
            x = st.pop()
            for y, _ in adj[x]:
                if y not in comp:
                    comp[y] = n; st.append(y)
    big = collections.Counter(comp.values()).most_common(1)[0][0]
    nodes = [n for n in pos if comp[n] == big]
    snap = lambda xy: min((hav(pos[n], xy), n) for n in nodes)
    gs = {g: snap(xy) for g, xy in GATE_XY.items()}
    out = {}
    for name, xy in LOTS.items():
        off, n = snap(xy)
        D, h = {n: 0}, [(0, n)]
        while h:
            dd, u = heapq.heappop(h)
            if dd > D.get(u, 1e18):
                continue
            for v, l in adj[u]:
                if dd + l < D.get(v, 1e18):
                    D[v] = dd + l; heapq.heappush(h, (dd + l, v))
        out[name] = {g: int(round(D[gs[g][1]] + off + gs[g][0], -1)) for g in GATES}
    return out


def main():
    if not ic.has_vhcle():
        sys.exit("차량 이용현황 원본(data/raw/vhcle_use)이 없어요. 원본이 있는 컴퓨터에서 실행하세요.")
    shows = pd.read_csv(PROC / "exit_weather_shows.csv", encoding="utf-8-sig")
    curves, months = load_curves(shows)

    rows, waits = [], []
    for _, s in shows.iterrows():
        B = block(sum(curves[(s.date, g)] for g in GATES), PARK_MIN)
        if B is None:
            continue
        for g in GATES:
            c = curves[(s.date, g)]
            b = block(c[:B[1] + 15], GATE_MIN, lo=max(90, B[0] - 15))
            if b is None:
                continue
            seg = c[b[0]:b[1] + 1]
            n, cum = int(seg.sum()), np.cumsum(seg)
            core = c[b[0] + 5:b[1] - 4] if b[1] - b[0] >= 20 else seg
            rows.append(dict(date=s.date, start=s.start, title=s.title, gate=g, t1=int(b[0]), t2=int(b[1]), dur=int(b[1] - b[0] + 1),
                             cars=n, rate=round(float(core.mean() * 60), 1),
                             t50=int(b[0] + np.searchsorted(cum, n * 0.5)), t90=int(b[0] + np.searchsorted(cum, n * 0.9))))
            if n >= 50:
                dep = np.repeat(np.arange(b[0], b[1] + 1), seg) + 0.5
                for S in SPREADS:
                    arr = np.linspace(b[0] - FREE, b[0] - FREE + S, n)
                    w = np.maximum(dep - FREE - arr, 0)
                    waits.append(dict(date=s.date, gate=g, S=S, mean=w.mean(), p90=np.quantile(w, 0.9)))
    P = pd.DataFrame(rows)
    P.to_csv(PROC / "gate_congestion_shows.csv", index=False, encoding="utf-8-sig")
    W = pd.DataFrame(waits)

    by_gate = {}
    for g in GATES:
        x = P[P.gate == g]
        long = x[x.dur >= 30]
        by_gate[g] = {
            "shows": int(len(x)),
            "durMin": q(x.dur), "cars": q(x.cars), "ratePerHour": q(x[x.dur >= 40].rate),
            "corrRateCars": round(float(np.corrcoef(long.rate, long.cars)[0, 1]), 2),
            "corrDurCars": round(float(np.corrcoef(long.dur, long.cars)[0, 1]), 2),
            "waitBySpread": {str(S): {"mean": round(float(W[(W.gate == g) & (W.S == S)]["mean"].median()), 1),
                                      "slow10": round(float(W[(W.gate == g) & (W.S == S)]["p90"].median()), 1)} for S in SPREADS},
        }

    piv = P.pivot(index="date", columns="gate", values=["t1", "t50", "t90", "t2"]).dropna()
    pairs = {}
    for a, b in (("동2", "북2"), ("남2", "북2"), ("동2", "남2")):
        pairs[f"{a}-{b}"] = {}
        for k in ("t1", "t50", "t90", "t2"):
            dlt = piv[k][a] - piv[k][b]
            pairs[f"{a}-{b}"][k] = {"median": float(dlt.median()), "p10": float(dlt.quantile(0.1)), "p90": float(dlt.quantile(0.9)),
                                    "laterShows": int((dlt > 0).sum()), "shows": int(len(dlt))}

    K = pd.read_csv(PROC / "show_runtime_known.csv", encoding="utf-8-sig")
    K = K[K.actual_min.astype(str).str.strip().ne("") & K.actual_min.notna()].copy()
    K["am"] = K.actual_min.astype(float)
    K = K[K.date.map(K.groupby("date").size()) == 1]
    M = P.merge(K[["date", "am", "confidence"]], on="date")
    after = {}
    for label, sub in (("all", M), ("notMinimum", M[M.confidence.isin(["기사", "단일 후기", "대리값"])])):
        after[label] = {"shows": int(sub.date.nunique()), "byGate": {
            g: {k: q(sub[sub.gate == g][k] - sub[sub.gate == g].am) for k in ("t1", "t50", "t90", "t2")} for g in GATES}}

    out = {
        "built": pd.Timestamp.now(tz="Asia/Seoul").strftime("%Y-%m-%d"),
        "source": f"한국체육산업개발 '올림픽공원 차량 이용현황'(문화 빅데이터 플랫폼, {months[0]}~{months[-1]}) — KSPO DOME 공연 {P.date.nunique()}회, 문별 1분 단위 출차 대수(모든 차)",
        "method": "공연 뒤 공원 3문 합계 출차가 분당 12대 이상인 구간 안에서, 문별로 분당 4대 이상 이어진 구간을 혼잡 구간으로 봄. 들어온 문·주차 위치 가정 없음. 값은 [25%, 중앙, 75%].",
        "byGate": by_gate, "pairs": pairs, "afterEnd": after,
        "waitNote": "줄에서 보낸 시간은 '차에 타는 시각이 혼잡 시작 직전부터 S분에 고르게 퍼진다'는 가정(S=15·25·40분)에 따른 범위. 측정값 아님.",
        "lotToGateMeters": lot_distances(),
        "distanceNote": "공원 안 차도(OpenStreetMap) 최단 거리. 일방통행·행사 때 통제 미반영, 10m 단위 대략값.",
    }
    (PROC / "gate_congestion.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: out[k] for k in ("byGate", "afterEnd")}, ensure_ascii=False)[:1800])
    print("저장:", PROC / "gate_congestion_shows.csv", PROC / "gate_congestion.json")


if __name__ == "__main__":
    main()
