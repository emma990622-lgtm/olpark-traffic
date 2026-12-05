"""
앞으로 있을 공연의 정보를 자동으로 점검한다 — 공식 일정과 예매처 값이 어긋나는 곳, 지난 점검 뒤 바뀐 곳을 찾아 문서로 남긴다.
화면 데이터(web/)는 읽기만 하고 바꾸지 않는다. 인증키 필요 없음. scripts/28 바로 뒤에 돌린다(update_shows.yml, 하루 두 번).

  입력: data/raw/olpark_events_live.json     올림픽공원 공식 일정(scripts/28이 받은 것)
        data/processed/show_seller.csv        예매처 페이지에서 읽은 시각·관람시간(scripts/28)
        data/processed/event_days.csv         화면이 쓰는 날짜별 회차(scripts/02) — 내 계산과 같은지 대조만
        data/processed/show_audit.json        지난 점검 결과(바뀐 것 찾기용, 없으면 처음)
  출력: docs/show_audit.md                    사람이 읽는 점검표
        data/processed/show_audit.json        이번 점검 결과
        data/processed/show_audit_log.csv     지난 점검 뒤 바뀐 것(누적)

  점검하는 것 (오늘 이후에 끝나는 공연만)
    [확인 필요]
      시작 시각 다름     같은 날짜인데 공식 일정과 예매처의 시작 시각이 다름
      회차 날짜 다름     한쪽에만 있는 공연 날짜(예매처 문구의 날짜·요일이 공식 일정 기간에 없음 포함)
      시작 시각 없음     어느 쪽에서도 시작 시각을 못 읽음
      화면 값과 다름     이 점검이 계산한 회차(예매처 우선)와 event_days.csv가 다름 → 해석 코드 점검 필요
    [참고]
      관람시간 다름 / 관람시간 없음 / 예매처 못 읽음(티켓링크 등) / 예매처 값 오래됨(이틀 넘게 다시 못 읽음)
    [바뀐 것]  새 공연, 사라진 공연(취소 가능성), 회차·관람시간·시각 문구 변경

  날짜별 회차로 푸는 방법은 scripts/02_build_events.py와 같아야 한다(그 파일의 함수들을 그대로 불러 쓰고,
  날짜를 도는 부분만 아래 expand()에 옮겨 적었다. 02를 고치면 expand()도 같이 본다 — '화면 값과 다름'이 그 어긋남을 잡는다).

  실행: python scripts/40_show_audit.py
"""
import csv
import datetime as dt
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)                                   # scripts/02가 상대 경로를 쓴다
LIVE = ROOT / "data/raw/olpark_events_live.json"
SELLER = ROOT / "data/processed/show_seller.csv"
DAYS = ROOT / "data/processed/event_days.csv"
OUT_JSON = ROOT / "data/processed/show_audit.json"
OUT_LOG = ROOT / "data/processed/show_audit_log.csv"
OUT_MD = ROOT / "docs/show_audit.md"
STALE_DAYS = 2                                   # 예매처 값을 이만큼 넘게 다시 못 읽으면 '오래됨'
LOG_COLS = ["기준일", "evtSeq", "공연장", "공연명", "무엇이", "전", "후"]

# scripts/02의 함수·상수만 불러온다(표를 만드는 뒷부분은 실행하지 않음)
_src = (ROOT / "scripts/02_build_events.py").read_text(encoding="utf-8")
_cut = _src.index("\nSELLERS = load_seller()")
B = {}
exec(compile(_src[:_cut], "02_build_events(head)", "exec"), B)
parse_times, run_minutes, venue = B["parse_times"], B["run_minutes"], B["venue"]
HOLIDAY_DATES, CANCELLED, NO_SHOW = B["HOLIDAY_DATES"], B["CANCELLED_EVT_SEQS"], B["NO_SHOW_SEQ_DATES"]
DATE_MARK, mark_to_iso, normalize = B["DATE_MARK"], B["_mark_to_iso"], B["normalize"]
seller_period = B["seller_period"]


def expand(times, e, seq, period=None):
    """{날짜|요일|HOL|*: [시각]} → {날짜: [시각]} (scripts/02의 날짜 도는 부분과 같은 규칙). period=(시작일, 끝일)이면 그 기간으로"""
    b, en = period or (dt.date.fromisoformat(e["beginDt"]), dt.date.fromisoformat(e["endDt"]))
    span = (en - b).days + 1
    long_run = span > 7
    has_wd = any(isinstance(k, int) or k in ("*", "HOL") for k in times)
    dated_only = any(isinstance(k, str) and k not in ("*", "HOL") for k in times) and not has_wd
    out, d = {}, b
    while d <= en:
        iso, wd = d.isoformat(), d.weekday()
        d += dt.timedelta(days=1)
        if (seq, iso) in NO_SHOW:
            continue
        if iso in times:
            t = times[iso]
            if not t:
                continue
        elif dated_only:
            continue
        else:
            t = times.get(wd) or (times.get("HOL") if iso in HOLIDAY_DATES else None) or times.get("*")
            if not t and long_run:
                continue
            if not t and not long_run and times and span > 3:
                continue
        out[iso] = sorted(set(t)) if t else []
    return out


def text_dates(text, e):
    """문구에 적힌 날짜들(YYYY-MM-DD)"""
    out = set()
    for m in re.finditer(DATE_MARK, normalize(text or "", True)):
        iso = mark_to_iso(m, int(e["beginDt"][:4]), int(e["beginDt"][5:7]))
        if iso:
            out.add(iso)
    return out


def short(d):
    return f"{int(d[5:7])}/{int(d[8:10])}({'월화수목금토일'[dt.date.fromisoformat(d).weekday()]})"


def one_line(s, n=90):
    s = " ".join(str(s or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


def main():
    live = json.load(open(LIVE, encoding="utf-8"))
    sellers = {int(r["evtSeq"]): r for r in csv.DictReader(open(SELLER, encoding="utf-8-sig"))} if SELLER.exists() else {}
    base_day = max((e.get("_fetched") or "") for e in live) or dt.date.today().isoformat()
    today = dt.date.fromisoformat(base_day)
    screen = {}
    for r in csv.DictReader(open(DAYS, encoding="utf-8-sig")):
        if r["날짜"] >= base_day:
            screen.setdefault((int(r["evtSeq"]), r["날짜"]), set()).update(t for t in r["시작시각들"].split(";") if t)

    events, flags = {}, []

    def flag(level, kind, e, detail):
        flags.append({"level": level, "kind": kind, "evtSeq": int(e["evtSeq"]), "venue": "·".join(venue(e["plc"])),
                      "title": e["title"].strip(), "period": f"{short(e['beginDt'])}~{short(e['endDt'])}", "detail": detail})

    for e in sorted(live, key=lambda x: (x["beginDt"], x["plc"])):
        seq = int(e["evtSeq"])
        if e["endDt"] < base_day or seq in CANCELLED:
            continue
        sel = sellers.get(seq) or {}
        ok = sel.get("ok") == "1"
        park_t = parse_times(e.get("tm") or "", e["beginDt"], True)
        sell_t = parse_times(sel["time_text"], e["beginDt"], True) if ok and sel.get("time_text") else {}
        s_b, s_en, s_moved = seller_period(sel.get("time_text"), sell_t, e["beginDt"], e["endDt"]) if sell_t else (None, None, False)
        P, S = expand(park_t, e, seq), expand(sell_t, e, seq, (s_b, s_en)) if sell_t else {}
        used = S if sell_t and any(S.values()) else P            # 화면 규칙: 예매처 시각 우선
        if sell_t and not any(S.values()):
            used = P
        fut = lambda m: {d: t for d, t in m.items() if d >= base_day}
        Pf, Sf, Uf = fut(P), fut(S), fut(used)

        # 관람시간
        park_run = run_minutes(e.get("ndTm"))
        sell_run = int(sel["run_min"]) if ok and sel.get("run_min") else None
        run, run_from = (sell_run, "예매처") if sell_run else (park_run, "공식 일정") if park_run else (None, "")

        events[str(seq)] = {"venue": "·".join(venue(e["plc"])), "title": e["title"].strip(), "begin": e["beginDt"], "end": e["endDt"],
                            "sessions": Uf, "timeFrom": "예매처" if used is S and sell_t else "공식 일정",
                            "runMin": run, "runFrom": run_from, "parkTm": one_line(e.get("tm"), 200),
                            "sellerTime": one_line(sel.get("time_text"), 200), "seller": sel.get("seller", ""),
                            "sellerOk": ok, "sellerChecked": sel.get("checked", ""), "url": sel.get("url") or e.get("evtLink") or ""}

        # 공식 일정 ↔ 예매처가 달라도 화면은 예매처를 따른다(주인 결정 2026-12-05: 예매처가 더 정확) → [참고]로 기록만
        if sell_t and any(Sf.values()):
            for d in sorted(set(Pf) & set(Sf)):
                if Pf[d] and Sf[d] and Pf[d] != Sf[d]:
                    flag("참고", "시작 시각 다름", e, f"{short(d)} 공식 일정 {', '.join(Pf[d])} ↔ 예매처 {', '.join(Sf[d])} → 예매처 값으로 반영")
            only_p = [d for d in sorted(set(Pf) - set(Sf)) if Pf[d]]
            only_s = [d for d in sorted(set(Sf) - set(Pf)) if Sf[d]]
            if only_p:
                flag("참고", "회차 날짜 다름", e, "공식 일정에만 있는 날: " + ", ".join(short(d) for d in only_p) + " → 예매처를 따라 공연 없음으로 반영")
            if only_s:
                flag("참고", "회차 날짜 다름", e, "예매처에만 있는 날: " + ", ".join(short(d) for d in only_s) + " → 예매처를 따라 공연일로 반영")
            outside = sorted(d for d in text_dates(sel["time_text"], e) if d >= base_day and not (s_b.isoformat() <= d <= s_en.isoformat()))
            if outside:  # 예매처 문구의 날짜인데도 반영하지 못한 것(공식 기간에서 14일 넘게 떨어짐 등)
                flag("확인 필요", "회차 날짜 다름", e, "예매처 문구의 날짜를 반영하지 못함: " + ", ".join(short(d) for d in outside)
                     + " (공식 일정 기간과 너무 멀어 잘못 읽은 날짜일 수 있음)")
            b, en = s_b, s_en
            dated = any(isinstance(k, str) and k not in ("*", "HOL") and v for k, v in sell_t.items())
            # 날짜별 시각이 따로 적힌 문구의 요일 표현은 '예매 마감: 월~토 17시' 같은 안내일 수 있어 보지 않는다
            if (en - b).days + 1 <= 7 and not outside and not dated:
                wds = {(b + dt.timedelta(days=i)).weekday() for i in range((en - b).days + 1)}
                unused = [k for k in sell_t if isinstance(k, int) and k not in wds and sell_t[k]]
                if unused:
                    flag("확인 필요", "회차 날짜 다름", e, "예매처 문구의 요일 회차(" + ", ".join("월화수목금토일"[k] + " " + ", ".join(sell_t[k]) for k in sorted(unused))
                         + ")가 공연 기간에 없음 → 예매처 문구에 기간이 안 적혀 날짜를 정하지 못함")
        if not any(Pf.values()) and not any(Sf.values()):
            flag("확인 필요", "시작 시각 없음", e, f"공식 일정 문구 '{one_line(e.get('tm'), 50)}'")
        # [확인 필요] 화면 값과 다름
        diff = [d for d in sorted(Uf) if Uf[d] and screen.get((seq, d)) is not None and set(Uf[d]) != screen[(seq, d)]]
        miss = [d for d in sorted(Uf) if Uf[d] and (seq, d) not in screen]
        if diff or miss:
            flag("확인 필요", "화면 값과 다름", e, "점검 계산과 event_days.csv가 다른 날: " + ", ".join(short(d) for d in (diff + miss)[:6]))

        # [참고] 관람시간·예매처 읽기
        if park_run and sell_run and park_run != sell_run:
            flag("참고", "관람시간 다름", e, f"공식 일정 {park_run}분 ↔ 예매처 {sell_run}분 (화면은 예매처 값)")
        if not run:
            flag("참고", "관람시간 없음", e, "공식 일정과 예매처 어디에도 관람시간이 없음 → 종료 시각을 잡을 수 없음")
        if sel and not ok:
            flag("참고", "예매처 못 읽음", e, f"{sel.get('seller') or '예매처'} 페이지는 읽지 않음 → 공식 일정 값만 씀")
        elif ok and sel.get("checked"):
            age = (today - dt.date.fromisoformat(sel["checked"])).days
            if age > STALE_DAYS:
                flag("참고", "예매처 값 오래됨", e, f"{sel.get('seller')} 마지막으로 읽은 날 {sel['checked']} ({age}일 전) → 그 뒤 바뀐 것은 반영 안 됨")

    # 지난 점검 뒤 바뀐 것
    prev = json.load(open(OUT_JSON, encoding="utf-8")) if OUT_JSON.exists() else None
    changes = []
    if prev:
        pe = prev.get("events", {})
        for k, v in events.items():
            o = pe.get(k)
            row = lambda what, a, b: changes.append([base_day, k, v["venue"], v["title"], what, a, b])
            if o is None:
                row("새 공연", "", f"{v['begin']}~{v['end']}")
                continue
            fs = lambda m: " / ".join(f"{short(d)} {','.join(t) or '시각 없음'}" for d, t in sorted(m.items()) if d >= base_day)
            if fs(o.get("sessions", {})) != fs(v["sessions"]):
                row("회차·시작 시각", fs(o.get("sessions", {})), fs(v["sessions"]))
            if o.get("runMin") != v["runMin"]:
                row("관람시간(분)", o.get("runMin") or "", v["runMin"] or "")
            if (o.get("begin"), o.get("end")) != (v["begin"], v["end"]):
                row("공연 기간", f"{o.get('begin')}~{o.get('end')}", f"{v['begin']}~{v['end']}")
        for k, o in pe.items():
            if k not in events and o.get("end", "") >= base_day:
                changes.append([base_day, k, o.get("venue", ""), o.get("title", ""), "일정에서 사라짐(취소·변경 가능성)", f"{o.get('begin')}~{o.get('end')}", ""])
    if changes:
        new = not OUT_LOG.exists()
        with open(OUT_LOG, "a", encoding="utf-8-sig" if new else "utf-8", newline="") as f:
            w = csv.writer(f)
            if new:
                w.writerow(LOG_COLS)
            w.writerows(changes)

    out = {"baseDay": base_day, "events": events, "flags": flags}
    OUT_JSON.write_text(json.dumps(out, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")

    # 사람이 읽는 문서
    need = [f for f in flags if f["level"] == "확인 필요"]
    info = [f for f in flags if f["level"] == "참고"]
    L = ["# 앞으로 있을 공연 정보 자동 점검", "",
         f"- 기준일: {base_day} (공식 일정을 받은 날). `scripts/40_show_audit.py`가 하루 두 번 자동으로 다시 씁니다.",
         f"- 대상: 오늘 이후에 끝나는 공연 {len(events)}건 (올림픽공원 공식 일정 ↔ 예매처 페이지)",
         f"- 결과: **확인 필요 {len(need)}건**, 참고 {len(info)}건, 이번에 바뀐 것 {len(changes)}건",
         "- 화면은 예매처 값을 따릅니다(회차 날짜·시작 시각·관람시간 모두, 2026-12-05 주인 결정). 예매처를 못 읽은 공연만 공식 일정 값을 씁니다. '확인 필요'는 예매처 값을 화면에 반영하지 못한 경우예요.", ""]

    def table(rows):
        L.extend(["| 무엇이 | 공연장 | 공연(기간) | 내용 |", "| --- | --- | --- | --- |"])
        for f in rows:
            L.append(f"| {f['kind']} | {f['venue']} | {one_line(f['title'], 38)} ({f['period']}) | {f['detail']} |")
        L.append("")

    L.append("## 확인 필요")
    L.append("")
    table(need) if need else L.extend(["없음", ""])
    L.append("## 참고")
    L.append("")
    table(info) if info else L.extend(["없음", ""])
    L.append("## 이번 점검에서 바뀐 것")
    L.append("")
    if changes:
        L.extend(["| 공연장 | 공연 | 무엇이 | 전 | 후 |", "| --- | --- | --- | --- | --- |"])
        L.extend(f"| {c[2]} | {one_line(c[3], 38)} | {c[4]} | {one_line(c[5], 70)} | {one_line(c[6], 70)} |" for c in changes)
        L.append("")
    else:
        L.extend(["없음" if prev else "처음 점검이라 비교할 지난 결과가 없음", ""])
    L.append("바뀐 것의 누적 기록: `data/processed/show_audit_log.csv`")
    L.append("")
    L.append("## 공연별 값 (화면이 쓰는 값)")
    L.append("")
    L.extend(["| 공연장 | 공연 | 앞으로의 회차 | 시각 출처 | 관람시간 | 예매처(마지막으로 읽은 날) |", "| --- | --- | --- | --- | --- | --- |"])
    for k, v in sorted(events.items(), key=lambda kv: (kv[1]["begin"], kv[1]["venue"])):
        ses = [(d, t) for d, t in sorted(v["sessions"].items()) if t]
        txt = " / ".join(f"{short(d)} {','.join(t)}" for d, t in ses[:6]) + (f" … 외 {len(ses) - 6}일" if len(ses) > 6 else "")
        run = f"{v['runMin']}분({v['runFrom']})" if v["runMin"] else "없음"
        sel = f"{v['seller']} ({v['sellerChecked'] or '못 읽음'})" if v["seller"] else "-"
        L.append(f"| {v['venue']} | {one_line(v['title'], 38)} | {txt or '시각 없음'} | {v['timeFrom']} | {run} | {sel} |")
    L.append("")
    OUT_MD.write_text("\n".join(L), encoding="utf-8")
    print(f"공연 정보 점검: 대상 {len(events)}건, 확인 필요 {len(need)}건, 참고 {len(info)}건, 바뀐 것 {len(changes)}건 → {OUT_MD.relative_to(ROOT)}")
    for f in need:
        print("  [확인 필요]", f["kind"], "|", f["venue"], "|", one_line(f["title"], 30), "|", f["detail"])


if __name__ == "__main__":
    main()
