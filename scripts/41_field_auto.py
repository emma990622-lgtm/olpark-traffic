"""
공연이 끝난 뒤 현장 비교 문서를 자동으로 만든다 — 손으로 날짜를 지정하지 않는다. 화면(web/)은 읽기만 한다. 인증키 필요 없음.
.github/workflows/field_check.yml이 하루 두 번(한국 03:47, 09:47) 돌린다.

  하는 일
    1. 수집기(olpark-collector)에 5분 간격 수집 폴더(data/<날짜>_*/summary.csv)가 있는 날 가운데
       KSPO DOME 공연일이고 수집 구간이 끝난 날을 찾는다(최근 14일, 2026-12-05 뒤 공연만 — 11월 문서는 건드리지 않음).
    2. 그날 문서가 없거나, 문서를 만든 뒤 수집 값이 더 늘었으면 scripts/20_field_check.py를 돌린다.
    3. 문서에 공연명과 '자동 점검 메모'(예정 종료, 주차 대수가 줄기 시작한 때, 가장 빨리 빠진 한 시간)를 덧붙인다.
    4. 지금까지의 모든 공연일을 한 표로 모은 docs/field/README.md를 다시 쓴다.

  공연 시작 시각·관람시간은 수집기의 data/show_plan.json(수집을 계획할 때 기록) → 없으면 data/processed/event_days.csv에서 찾는다.

  '주차 대수가 줄기 시작한 때' 규칙: 공연 시작 60분 뒤부터, 5분 사이 20대 넘게 줄고 그다음 5분에도 20대 넘게 준 첫 구간.

  실행: python scripts/41_field_auto.py --collector ../olpark-collector          (자동으로 대상 찾기)
        python scripts/41_field_auto.py --collector ../olpark-collector --day 2026-12-05   (그날만 다시)
        python scripts/41_field_auto.py --collector ../olpark-collector --table-only       (누적 표만 다시)
"""
import argparse
import csv
import importlib
import json
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIELD = ROOT / "docs" / "field"
PROC = ROOT / "data" / "processed"
KST = timezone(timedelta(hours=9))
VENUE = "KSPO DOME"
LOOKBACK_DAYS = 14
AUTO_FROM = "2026-12-05"      # 이날부터의 공연만 자동으로 만든다. 그 전(11월) 문서는 손으로 쓴 것이라 건드리지 않는다(누적 표에서 읽기만).
MEMO_HEAD = "## 자동 점검 메모"

sys.path.insert(0, str(ROOT / "scripts"))
FC = importlib.import_module("20_field_check")


def hm(minutes_from_midnight):
    m = int(round(minutes_from_midnight))
    tag = "다음 날 " if m >= 1440 else ""
    m %= 1440
    return f"{tag}{m // 60:02d}:{m % 60:02d}"


def show_info(day, collector):
    """그날 KSPO DOME 공연: 시작 시각들·관람시간·공연명. 수집 계획 기록이 먼저, 없으면 날짜별 공연표."""
    plan = Path(collector, "data", "show_plan.json")
    if plan.exists():
        p = json.loads(plan.read_text(encoding="utf-8")).get(day)
        if p and p.get("starts"):
            return {"starts": p["starts"], "runMin": p.get("runMin"), "runFrom": {"seller": "예매처", "park": "공식 일정"}.get(p.get("runFrom"), p.get("runFrom") or ""),
                    "title": p.get("title", ""), "src": "수집 계획 기록", "windowEnd": p.get("windowEnd")}
    rows = [r for r in csv.DictReader(open(PROC / "event_days.csv", encoding="utf-8-sig")) if r["날짜"] == day and r["공연장"] == VENUE and r["시작시각들"]]
    if not rows:
        return None
    starts = sorted({t for r in rows for t in r["시작시각들"].split(";") if t})
    run = max([float(r["관람시간분"]) for r in rows if r["관람시간분"]] or [0])
    src = next((r["관람시간출처"] for r in rows if r["관람시간분"]), "")
    return {"starts": starts, "runMin": int(run) or None, "runFrom": {"seller": "예매처", "park": "공식 일정"}.get(src, src),
            "title": " / ".join(sorted({r["공연명"] for r in rows})), "src": "날짜별 공연표", "windowEnd": None}


def other_shows(day):
    rows = [r for r in csv.DictReader(open(PROC / "event_days.csv", encoding="utf-8-sig")) if r["날짜"] == day and r["공연장"] != VENUE and r["시작시각들"]]
    return [f"{r['공연장']} {r['시작시각들'].replace(';', '·')} {r['공연명'][:20]}" for r in rows]


def collected_days(collector):
    days = {}
    for f in Path(collector, "data").glob("20??-??-??_*/summary.csv"):
        days.setdefault(f.parent.name[:10], []).append(f)
    return days


def decline_start(pts, start_min):
    """주차 대수가 줄기 시작한 때: 시작 60분 뒤부터, 5분쯤 사이 20대 넘게 줄고 다음에도 20대 넘게 준 첫 구간"""
    p = [x for x in pts if x["m"] >= 60]
    for a, b, c in zip(p, p[1:], p[2:]):
        if b["m"] - a["m"] <= 10 and c["m"] - b["m"] <= 10 and a["v"] - b["v"] > 20 and b["v"] - c["v"] > 20:
            return {"m": a["m"], "from": a["t"], "to": b["t"], "v0": round(a["v"]), "v1": round(b["v"])}
    return None


def fastest_hour(pts):
    """가장 빨리 빠진 60분: (시작 시각, 줄어든 대수)"""
    best = None
    for i, a in enumerate(pts):
        if a["m"] < 60:
            continue
        b = next((x for x in pts[i + 1:] if 55 <= x["m"] - a["m"] <= 65), None)
        if b and (best is None or a["v"] - b["v"] > best[2]):
            best = (a["t"], b["t"], a["v"] - b["v"], round(a["v"]), round(b["v"]))
    return best


def memo_for(day, info, collector):
    start = info["starts"][0]
    start_dt = datetime.strptime(f"{day} {start}", "%Y-%m-%d %H:%M")
    s0 = start_dt.hour * 60 + start_dt.minute
    pts, ghost = FC.load_points(collector, day, start_dt)
    out = {"runMin": info["runMin"], "runFrom": info["runFrom"], "starts": info["starts"]}
    L = [MEMO_HEAD, "", f"`scripts/41_field_auto.py`가 붙인 메모예요(공연 정보 출처: {info['src']})."]
    if info["runMin"]:
        end = s0 + info["runMin"]
        out["plannedEnd"] = hm(end)
        L.append(f"- 예정 종료: {hm(end)} (시작 {start} + 관람시간 {info['runMin']}분, {info['runFrom'] or '출처 없음'} 기준)")
    else:
        L.append("- 예정 종료: 관람시간 정보가 없어 잡지 못했어요.")
    d = decline_start(pts, s0)
    if d:
        out["decline"] = {"from": d["from"], "to": d["to"], "v0": d["v0"], "v1": d["v1"], "startMin": round(d["m"])}
        gap = f", 예정 종료와 {round(d['m'] - info['runMin']):+d}분" if info["runMin"] else ""
        if info["runMin"]:
            out["decline"]["vsPlannedEnd"] = round(d["m"] - info["runMin"])
        L.append(f"- 주차 대수가 줄기 시작한 때: {d['from']}~{d['to']} ({d['v0']:,} → {d['v1']:,}대, 시작 +{round(d['m'])}분{gap})")
    else:
        L.append("- 주차 대수가 줄기 시작한 때: 규칙(5분 사이 20대 넘게 두 번 연속 감소)에 맞는 구간을 못 찾았어요.")
    f = fastest_hour(pts)
    if f:
        out["fastestHour"] = {"from": f[0], "to": f[1], "cars": round(f[2])}
        L.append(f"- 가장 빨리 빠진 한 시간: {f[0]} → {f[1]}, {f[3]:,} → {f[4]:,}대({round(f[2]):,}대)")
    if len(info["starts"]) > 1:
        L.append(f"- 이날 회차가 {len(info['starts'])}번({', '.join(info['starts'])})이라, 비교는 첫 회차 시작 기준이에요.")
    others = other_shows(day)
    if others:
        out["others"] = others
        L.append("- 같은 날 다른 공연장: " + " / ".join(others) + " (이 차들이 주차 대수에 섞여 있어요)")
    return out, "\n".join(L) + "\n"


def make_day(day, info, collector):
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / "20_field_check.py"), day, "--collector", str(collector), "--start", info["starts"][0]],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(f"  {day}: 만들지 못함 — {(r.stderr or r.stdout).strip().splitlines()[-1] if (r.stderr or r.stdout).strip() else '이유 모름'}")
        return False
    md = FIELD / f"{day}.md"
    s = md.read_text(encoding="utf-8")
    first, rest = s.split("\n", 1)
    if info["title"] and info["title"] not in first:
        first = f"{first} {info['title']}"
    memo, text = memo_for(day, info, collector)
    md.write_text(first + "\n" + rest.rstrip("\n") + "\n\n" + text, encoding="utf-8")
    jf = PROC / f"field_check_{day}.json"
    j = json.loads(jf.read_text(encoding="utf-8"))
    j["title"] = j.get("title") or info["title"]
    j["auto"] = memo
    jf.write_text(json.dumps(j, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"  {day}: 문서 만듦 ({j['points']}개 값, {j['from']}~{j['to']})")
    return True


def write_table(collector):
    """모든 공연일을 한 표로 (docs/field/README.md)"""
    rows = []
    for jf in sorted(PROC.glob("field_check_20??-??-??.json")):
        j = json.loads(jf.read_text(encoding="utf-8"))
        day = j["date"]
        auto = j.get("auto")
        if not auto:                                   # 손으로 만든 옛 문서(11월): 같은 규칙으로 메모 값만 계산(문서는 그대로 둠)
            info = show_info(day, collector)
            if info:
                info["starts"] = [j["start"]] + [t for t in info["starts"] if t != j["start"]]
                try:
                    auto, _ = memo_for(day, info, collector)
                except Exception:
                    auto = {}
                if not j.get("title"):
                    j["title"] = info["title"]
        rows.append((j, auto or {}))
    wd = lambda d: "월화수목금토일"[datetime.strptime(d, "%Y-%m-%d").weekday()]
    sgn = lambda v: "—" if v is None else f"{v:+d}분"
    s0 = lambda j: int(j["start"][:2]) * 60 + int(j["start"][3:5])
    L = ["# 공연일 현장 비교 — 누적 표", "",
         "`scripts/41_field_auto.py`가 공연이 끝난 다음 날 새벽에 자동으로 다시 씁니다. 날짜별 문서(`YYYY-MM-DD.md`)의 숫자를 모은 표예요.", "",
         "- 근사 실제는 공원 주차장 전체 대수(5분 간격 실시간 합계 − 그날 보정값)로 본 값이에요. 관객 차만 센 값이 아니라 참고용이에요.",
         "- 차이는 '근사 실제 − 예상'(+는 예상보다 늦음).",
         "- 줄기 시작한 때: 공연 시작 60분 뒤부터, 5분 사이 20대 넘게 두 번 연속 준 첫 구간(자동 규칙). 11월 문서 본문의 값은 눈으로 고른 것이라 조금 다를 수 있어요.", "",
         "| 공연일 | 공연 | 예정 종료 (관람시간) | 주차 대수가 줄기 시작 (예정 종료와 차이) | 출차 시작 감지 | 출차 절반: 감지 뒤 예상 → 근사 실제 | 출차 90%: 감지 뒤 예상 → 근사 실제 | 가장 빨리 빠진 한 시간 | 수집 |",
         "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for j, a in rows:
        ex = j.get("exit") or {}
        found = ex.get("state") == "found"
        end = f"{a['plannedEnd']} ({a['runMin']}분, {a.get('runFrom') or '?'})" if a.get("plannedEnd") else "관람시간 없음"
        d = a.get("decline")
        dec = f"{d['from']}~{d['to']} ({sgn(d.get('vsPlannedEnd'))})" if d else "못 찾음"
        det = f"{ex['detTime']} (시작 +{ex['detMin']}분)" if found else "감지 안 됨"
        pair = lambda k: (f"{hm(s0(j) + ex[k]['predLive'])} → {hm(s0(j) + ex[k]['obs'])} ({sgn(ex[k].get('diffLive'))})"
                          if found and ex.get(k) and ex[k].get("obs") is not None and ex[k].get("predLive") is not None else "—")
        fh = a.get("fastestHour")
        fast = f"{fh['cars']:,}대 ({fh['from']}~{fh['to']})" if fh else "—"
        gaps = j.get("gapsOver10min", 0)
        L.append(f"| [{day_link(j['date'])}]({j['date']}.md) {wd(j['date'])} {j['start']} | {(j.get('title') or '')[:24]} | {end} | {dec} | {det} | {pair('half')} | {pair('most')} | {fast} | "
                 f"{j['from']}~{j['to']}, {j['points']}개 값" + (f", 빈칸 {gaps}곳" if gaps else "") + " |")
    L.append("")
    n_end = [a["decline"]["vsPlannedEnd"] for _, a in rows if a.get("decline") and a["decline"].get("vsPlannedEnd") is not None]
    if n_end:
        within = sum(1 for v in n_end if abs(v) <= 10)
        L.append(f"- 예정 종료(시작 + 관람시간)에서 10분 안쪽에 주차 대수가 줄기 시작한 공연일: {within}/{len(n_end)}일 (차이 {min(n_end):+d}~{max(n_end):+d}분)")
    dl = [j["exit"]["half"]["diffLive"] for j, _ in rows if (j.get("exit") or {}).get("state") == "found" and j["exit"].get("half", {}).get("diffLive") is not None]
    if dl:
        L.append(f"- 출차 절반: 감지 뒤 예상과 근사 실제의 차이 {min(dl):+d}~{max(dl):+d}분 ({len(dl)}일)")
    L.append("")
    (FIELD / "README.md").write_text("\n".join(L), encoding="utf-8")
    print(f"누적 표: {len(rows)}일 → docs/field/README.md")


def day_link(d):
    return f"{int(d[5:7])}/{int(d[8:10])}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--collector", default=str(ROOT.parent / "olpark-collector"))
    ap.add_argument("--day", default="", help="이 날만 다시 만들기")
    ap.add_argument("--table-only", action="store_true")
    a = ap.parse_args()
    now = datetime.now(KST)
    if not a.table_only:
        days = collected_days(a.collector)
        targets = [a.day] if a.day else sorted(d for d in days if d >= max(AUTO_FROM, (now - timedelta(days=LOOKBACK_DAYS)).strftime("%Y-%m-%d")))
        print(f"수집 폴더가 있는 최근 날짜: {', '.join(targets) or '없음'}")
        for day in targets:
            info = show_info(day, a.collector)
            if not info:
                print(f"  {day}: KSPO DOME 공연일이 아님(비교용 수집 등) → 건너뜀")
                continue
            # 수집 구간이 끝났는지: 계획 기록의 끝 시각, 없으면 첫 회차 시작 + 340분
            end = (datetime.strptime(info["windowEnd"], "%Y-%m-%d %H:%M") if info["windowEnd"]
                   else datetime.strptime(f"{day} {info['starts'][-1]}", "%Y-%m-%d %H:%M") + timedelta(minutes=340)).replace(tzinfo=KST)
            if not a.day and now < end + timedelta(minutes=20):
                print(f"  {day}: 아직 수집 중(끝 {end:%m-%d %H:%M}) → 다음에")
                continue
            jf = PROC / f"field_check_{day}.json"
            if not a.day and jf.exists() and (FIELD / f"{day}.md").exists():
                start_dt = datetime.strptime(f"{day} {info['starts'][0]}", "%Y-%m-%d %H:%M")
                n = len(FC.load_points(a.collector, day, start_dt)[0])
                if n <= json.loads(jf.read_text(encoding="utf-8")).get("points", 0):
                    continue                          # 이미 만들었고 값이 더 늘지 않음
            make_day(day, info, a.collector)
    write_table(a.collector)


if __name__ == "__main__":
    main()
