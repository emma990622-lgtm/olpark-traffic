"""'날씨에 따른 출차 시간'(exit_gate.json weather.effectTour) 값이 맞는지 다시 계산한다. 분석만 — 화면 데이터는 안 바꾼다.

  입력: data/processed/exit_weather_shows.csv     (scripts/25 — 공연별 관객 차 절반·90% 출차 시각, 출차 시간대 강수·체감기온)
        data/processed/gate_congestion_shows.csv  (scripts/38 — 공연·문별 혼잡 구간: 그 문으로 나간 모든 차)
        data/raw/weather_asos_108.csv, data/raw/visitor_weather/weather_hourly_openmeteo.csv  (강수 기준·자료 바꿔 보기)
        data/raw/vhcle_use/*.csv                   (원본 — '혼잡이 끝난 뒤 나간 차' 계산에만 필요, 없으면 그 부분은 건너뜀)
  출력: data/processed/weather_recheck.json  (설명: docs/weather_recheck.md)

  하는 일
    1. 기존 값 재현: 같은 투어끼리 비교(공연명 고정효과 + 시작 시각·주말·막공·차 수) — scripts/25와 같은 식.
    2. 투어 안에서 '비' 표시를 섞는 순열 검정(5,000번), 비 온 회차를 하나씩 빼기, 같은 투어 맑은 회차와의 단순 차이.
    3. 지표 바꾸기: 관객 차(기존) 대신 '그 문으로 나간 모든 차'의 혼잡 구간(절반·90% 통과, 혼잡 끝, 차 수, 처리량).
    4. 원인 나누기: 관객 차 가운데 혼잡 구간 안에 나간 차 / 혼잡이 끝나고 15분 넘어 나간 차의 '대수'.
    5. 강수 기준(0.1·1·3mm)·시간 창(출차·도착·전체)·자료(ASOS ↔ Open-Meteo) 바꿔 보기.

  실행: python scripts\\39_weather_recheck.py     (인증키 필요 없음)
"""
import importlib
import json
import math
import sys
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parents[1]
PERMS = 5000


def fe(S, y, treat="wet", ctrl=None, rng=None, perms=PERMS):
    """투어 고정효과 회귀의 treat 계수, 95% 범위(정규 근사), 투어 안 순열 검정 양측 p."""
    T = pd.get_dummies(S.title, drop_first=True).astype(float)
    T["st"] = S.start.str[:2].astype(int).values
    T["we"] = S.we.astype(float).values
    T["last"] = S["last"].values
    other = "cold" if treat == "wet" else "wet"
    T[other] = S[other].astype(float).values
    if ctrl:
        T["ctrl"] = S[ctrl].values / 100
    T.insert(0, "c", 1.0)
    X = T.values
    M = np.eye(len(S)) - X @ np.linalg.pinv(X)
    w = S[treat].astype(float).values
    yy = M @ S[y].values
    wm = M @ w
    b = (wm @ yy) / (wm @ wm)
    e = yy - b * wm
    dof = len(S) - np.linalg.matrix_rank(X) - 1
    se = math.sqrt(e @ e / dof / (wm @ wm))
    out = {"min": round(float(b), 1), "lo": round(float(b - 1.96 * se), 1), "hi": round(float(b + 1.96 * se), 1)}
    if rng is not None:
        pos = [S.index.get_indexer(g.index.values) for _, g in S.groupby("title") if 0 < g[treat].sum() < len(g)]
        hit = 0
        for _ in range(perms):
            ww = w.copy()
            for p in pos:
                ww[p] = rng.permutation(w[p])
            m = M @ ww
            hit += abs((m @ yy) / (m @ m)) >= abs(b) - 1e-9
        out["permP"] = round(hit / perms, 3)
    return out


def main():
    rng = np.random.default_rng(20261129)
    S = pd.read_csv(ROOT / "data/processed/exit_weather_shows.csv", encoding="utf-8-sig")
    for c in ("wet", "cold", "we"):
        S[c] = S[c].astype(bool)
    S["last"] = (S.groupby("title").date.transform("max") == S.date).astype(float)

    G = pd.read_csv(ROOT / "data/processed/gate_congestion_shows.csv", encoding="utf-8-sig").dropna(subset=["t1"])
    A = G.groupby("date").apply(lambda x: pd.Series({
        "cars": x.cars.sum(), "t1": x.t1.min(), "t50": np.average(x.t50, weights=x.cars),
        "t90": np.average(x.t90, weights=x.cars), "t2": x.t2.max(), "rate": x.rate.mean()})).reset_index()
    S = S.merge(A, on="date", how="inner").reset_index(drop=True)
    out = {"built": "2026-11-29", "shows": int(len(S)), "wetShows": int(S.wet.sum()), "coldShows": int(S.cold.sum()), "perms": PERMS}

    # 1·2. 기존 지표(관객 차, 시작 후 분)
    out["audience"] = {t: {y: fe(S, y, t, "n", rng) for y in ("p50", "p90")} for t in ("wet", "cold")}
    out["audienceNoCarControl"] = {y: fe(S, y, "wet", None, rng) for y in ("p50", "p90")}
    out["audienceCars"] = fe(S, "n", "wet", None, rng)
    loo = []
    for i in S.index[S.wet]:
        r = fe(S.drop(i).reset_index(drop=True), "p90", "wet", "n")
        loo.append({"date": S.date[i], "title": S.title[i], **r})
    out["leaveOneOut"] = loo
    pairs = []
    for _, r in S[S.wet].iterrows():
        d = S[(S.title == r.title) & (~S.wet)]
        pairs.append({"date": r.date, "title": r.title, "dryShows": int(len(d)), "start": r.start, "last": bool(r["last"]),
                      "audCars": int(r.n), "audCarsDiff": round(float(r.n - d.n.mean())),
                      "p50Diff": round(float(r.p50 - d.p50.mean()), 1), "p90Diff": round(float(r.p90 - d.p90.mean()), 1),
                      "allCarsDiff": round(float(r.cars - d.cars.mean())), "allT90Diff": round(float(r.t90 - d.t90.mean()), 1),
                      "busyEndDiff": round(float(r.t2 - d.t2.mean()), 1), "rateDiff": round(float(r["rate"] - d["rate"].mean()))})
    out["pairs"] = pairs
    d90 = np.array([p["p90Diff"] for p in pairs])
    a90 = np.array([p["allT90Diff"] for p in pairs])
    out["pairSummary"] = {"p90": {"mean": round(float(d90.mean()), 1), "median": round(float(np.median(d90)), 1), "later": int((d90 > 0).sum()), "of": len(d90)},
                          "allT90": {"mean": round(float(a90.mean()), 1), "median": round(float(np.median(a90)), 1), "later": int((a90 > 0).sum()), "of": len(a90)}}

    # 3. 모든 차(문 혼잡 구간)
    out["allCars"] = {t: {y: fe(S, y, t, None, rng) for y in ("cars", "t50", "t90", "t2", "rate")} for t in ("wet", "cold")}
    out["allCarsGivenCars"] = {y: fe(S, y, "wet", "cars", rng) for y in ("t50", "t90", "t2", "rate")}

    # 4. 원인 나누기(원본 필요)
    try:
        sys.path.insert(0, str(ROOT / "scripts"))
        m = importlib.import_module("25_exit_gate_weather")
        d, _ = m.load(sorted(set(S.date)))
        Au = m.audience(d, [(r.date, r.start, r.title) for r in S.itertuples()])
        Au = Au[Au.gout.isin(m.MAIN)]
        t1, t2 = S.set_index("date").t1, S.set_index("date").t2
        Au["late"] = Au.om > Au.date.map(t2) + 15
        Au["inblk"] = (Au.om >= Au.date.map(t1) - 10) & (Au.om <= Au.date.map(t2) + 15)
        B = Au.groupby("date").agg(late=("late", "sum"), inblk=("inblk", "sum"))
        B["p90blk"] = Au[Au.inblk].groupby("date").om.quantile(.9)
        S2 = S.merge(B, left_on="date", right_index=True).reset_index(drop=True)
        out["split"] = {"inBusy": fe(S2, "inblk", "wet", None, rng), "afterBusy": fe(S2, "late", "wet", None, rng),
                        "p90InBusy": fe(S2, "p90blk", "wet", None, rng),
                        "dryMean": {"inBusy": round(float(S2[~S2.wet].inblk.mean())), "afterBusy": round(float(S2[~S2.wet].late.mean()))},
                        "wetShows": [{"date": r.date, "audCars": int(r.n), "inBusy": int(r.inblk), "afterBusy": int(r.late),
                                      "p90": round(float(r.p90), 1), "p90InBusy": round(float(r.p90blk), 1)} for r in S2[S2.wet].itertuples()]}
    except SystemExit as e:
        out["split"] = {"skipped": str(e)}

    # 5. 강수 기준·창·자료
    W = pd.read_csv(ROOT / "data/raw/weather_asos_108.csv", encoding="utf-8-sig")
    W["t"] = pd.to_datetime(W.tm)
    W = W.set_index("t")
    W["rn"] = W.rn.fillna(0)
    O = pd.read_csv(ROOT / "data/raw/visitor_weather/weather_hourly_openmeteo.csv")
    O["t"] = pd.to_datetime(O.time)
    O = O.set_index("t")

    def rain(src, col, a, b):
        vals = []
        for r in S.itertuples():
            s = pd.Timestamp(f"{r.date} {r.start}")
            w = src.loc[s + pd.Timedelta(minutes=a): s + pd.Timedelta(minutes=b)]
            vals.append(w[col].sum() if len(w) else np.nan)
        return np.array(vals)

    S["r_exit"], S["r_arr"], S["r_all"] = rain(W, "rn", 150, 270), rain(W, "rn", -180, 0), rain(W, "rn", -180, 270)
    S["o_exit"] = rain(O, "precipitation", 150, 270)
    has = S.o_exit.notna()
    out["sources"] = {"showsWithBoth": int(has.sum()), "asosWet": int((S.wet & has).sum()), "openMeteoWet": int(((S.o_exit >= 1) & has).sum()),
                      "bothWet": int(((S.o_exit >= 1) & S.wet & has).sum())}
    keep = S.wet.copy()
    alt = []
    for name, cond in (("출차 시간대 0.1mm 이상", S.r_exit >= 0.1), ("출차 시간대 1mm 이상(기존)", S.r_exit >= 1), ("출차 시간대 3mm 이상", S.r_exit >= 3),
                       ("시작 전 3시간 1mm 이상", S.r_arr >= 1), ("시작 3시간 전~출차 시간대 1mm 이상", S.r_all >= 1)):
        S["wet"] = cond.values
        alt.append({"rule": name, "shows": int(cond.sum()), "audP90": fe(S, "p90", "wet", "n", rng, 2000),
                    "allT90": fe(S, "t90", "wet", None, rng, 2000), "busyEnd": fe(S, "t2", "wet", None, rng, 2000)})
    S["wet"] = keep
    out["rules"] = alt

    p = ROOT / "data/processed/weather_recheck.json"
    p.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("기존 지표(관객 차):", out["audience"]["wet"])
    print("모든 차:", out["allCars"]["wet"])
    print("원인 나누기:", {k: v for k, v in out["split"].items() if k != "wetShows"})
    print("짝 비교:", out["pairSummary"])
    for r in alt:
        print(r["rule"], r["shows"], r["audP90"], r["allT90"])
    print("저장:", p)


if __name__ == "__main__":
    main()
