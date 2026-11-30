// 관객·운영자 화면이 함께 쓰는 함수들
const CONFIG = {
  // 공연일 자동 수집 결과가 쌓이는 공개 저장소 (GitHub Actions)
  collectorRepo: "emma990622-lgtm/olpark-collector",
  dataDir: "data/",
};

async function loadJSON(name) {
  const r = await fetch(CONFIG.dataDir + name);
  if (!r.ok) throw new Error(name + " 불러오기 실패");
  return r.json();
}

// 장소 + TMAP 실제 도보 경로값(있으면 직선 추정값 대신 사용)
async function loadPlaces() {
  const p = await loadJSON("places.json");
  p.venues = { "KSPO DOME": { name: "KSPO DOME", lat: p.dome.lat, lng: p.dome.lng, items: null } };
  try {
    const w = await loadJSON("walk_tmap.json");
    if (w.venues) Object.entries(w.venues).forEach(([n, v]) => { p.venues[n] = { name: n, lat: v.lat, lng: v.lng, items: v.items }; });
    else p.venues["KSPO DOME"].items = w.items;            // 예전 형식(KSPO DOME만)
    applyWalk(p, p.venues["KSPO DOME"].items);
    p.walkSource = `TMAP 보행자 경로(${w.measured} 계산)`;
  } catch (_) {
    p.walkSource = "직선거리 × 1.3, 분당 75m 추정";
  }
  return p;
}

function applyWalk(p, items) {
  if (!items) return;
  [...p.lots, ...p.stations].forEach((x) => {
    const m = items[x.name];
    if (m) { x.walkMin = m.minutes; x.walkM = m.meters; x.walkSrc = "TMAP 보행자 경로"; }
  });
}

// 고른 공연장 기준으로 장소 정보를 다시 만든다 (공연장 위치 + 주차장·역에서 걷는 시간)
// 측정값이 없는 공연장은 직선거리 × 1.3, 분당 75m로 추정. 위치조차 모르면 KSPO DOME 기준.
function placesFor(p, venueName) {
  const v = p.venues[venueName] || (venueName === "뮤즈라이브" ? p.venues["올림픽홀"] : null);
  const base = p.venues["KSPO DOME"];
  const q = JSON.parse(JSON.stringify({ lots: p.lots, stations: p.stations }));
  const out = { ...p, ...q, venueName, venueKnown: !!v };
  const tgt = v || base;
  out.dome = { name: v ? venueName : "KSPO DOME", lat: tgt.lat, lng: tgt.lng };
  if (tgt.items) {
    applyWalk(out, tgt.items);
    out.walkSource = p.walkSource;
  } else if (v) {
    [...out.lots, ...out.stations].forEach((x) => {
      if (!x.lat) return;
      const k = Math.cos(x.lat * Math.PI / 180);
      const m = Math.hypot((x.lng - tgt.lng) * 111320 * k, (x.lat - tgt.lat) * 110540) * 1.3;
      x.walkM = Math.round(m); x.walkMin = Math.max(1, Math.round(m / 75)); x.walkSrc = "추정";
    });
    out.walkSource = `${venueName}까지는 직선거리 × 1.3, 분당 75m 추정 (TMAP 계산 전)`;
  }
  return out;
}

// ---------- 시간 ----------
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const toHHMM = (min) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
};
const durText = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return (h ? h + "시간 " : "") + (m ? m + "분" : (h ? "" : "0분"));
};
const won = (n) => n == null ? "-" : n.toLocaleString("ko-KR") + "원";
const DOW = ["일", "월", "화", "수", "목", "금", "토"];

// 공연 길이는 공연마다 다르다. 기본값 150분, 화면에서 바꿀 수 있다.
const DEFAULT_SHOW_MIN = 150;

// ---------- 지하철 시간 ----------
// 운행: 정거장당 2분 가정 + 중간역 정차 30초씩. (역간 표준 운행시간을 받던 /api/subway는 2026-11-29 정리 때 지움 — SUBWAY.official은 늘 null)
// 개찰·대기 5분, 환승 5분은 가정값.
const SUBWAY = { perStopMin: 2, dwellMin: 0.5, waitMin: 5, transferMin: 5, official: null };

// 한 호선에서 역 순서대로 탄 운행시간(분). 표의 HM은 '앞 행 역에서 이 역까지' 시간이므로,
// 이웃한 두 역 중 표에서 뒤에 나오는 역의 HM이 그 구간 시간이다.
function segmentMinutes(line, stations) {
  const rows = SUBWAY.official && SUBWAY.official[line];
  if (!rows) return null;
  let sum = 0;
  for (let k = 0; k + 1 < stations.length; k++) {
    const a = rows.find((r) => r.name === stations[k]), b = rows.find((r) => r.name === stations[k + 1]);
    if (!a || !b) return null;
    sum += (b.i > a.i ? b : a).min;
  }
  return sum + Math.max(0, stations.length - 2) * SUBWAY.dwellMin;
}

function subwayNote() {
  return SUBWAY.official
    ? "지하철 운행시간은 서울교통공사 역간 표준 운행시간(정차 30초씩 포함)이고, 개찰·대기 5분·환승 5분은 가정값이에요"
    : "지하철 운행은 정거장당 2분, 개찰·대기 5분, 환승 5분으로 가정한 값이에요";
}

// 환승주차 총 이동시간: 주차장→역 도보 + 대기 + 운행 + 환승 + 내린 역→공연장 도보
function transferTotal(lot, station) {
  if (lot.toStationMin == null || !station || lot.stops == null) return null;
  let ride = null;
  if (SUBWAY.official && lot.segments && lot.segments.length) {
    const parts = lot.segments.map((sg) => segmentMinutes(sg.line, sg.stations));
    if (parts.every((x) => x != null)) ride = parts.reduce((a, b) => a + b, 0);
  }
  const official = ride != null;
  if (!official) ride = lot.stops * SUBWAY.perStopMin;
  const parts = {
    walk1: lot.toStationMin, wait: SUBWAY.waitMin, ride: Math.round(ride),
    transfer: (lot.transfers || 0) * SUBWAY.transferMin, walk2: station.walkMin,
  };
  return { total: Object.values(parts).reduce((a, b) => a + b, 0), official, ...parts };
}

// ---------- 공연 끝나고 나올 때 (사람이 한꺼번에 몰리는 경우) ----------
// 근거: 서울시 역별 일별 승하차(CardSubwayStatsNew, 2026-03~11)에서 KSPO DOME 공연일 31일의 승차 인원을
// 같은 요일 종류(금요일/주말)의 공연 없는 날(±6주) 중앙값과 비교한 '늘어난 승차 인원'.
//   1만 5천 석 공연 1회 → 올림픽공원역에서 약 8,400명 더 탐(보통 4,000~10,300명). 9호선 71%, 5호선 29%.
//   몽촌토성역·한성백제역은 거의 늘지 않음.
// 나머지(개찰구 처리량, 열차 간격·여유 정원, 사람 많을 때 걷는 속도)는 가정값이고, 공연일 실측으로 고친다.
const CROWD = {
  riders: { med: 8400, high: 10300, seats: 15000 },          // KSPO DOME 1회 기준, 좌석 수에 비례
  share: { olympic5: { "5": 0.29, "9": 0.71 }, mongchon: { "8": 0.005 }, hanseong: { "9": 0.005 } },
  dirShare: 0.8,          // 그 호선 승객 중 내가 탈 방향 비율(가정)
  spreadMin: 20,          // 관객이 역에 도착하는 시간 폭(가정)
  gatePerMin: 250,        // 역 개찰구·계단 처리량, 명/분(가정)
  linePerMin: { "5": 150, "8": 125, "9": 200, "2": 250 },   // 열차가 실어 나르는 양, 명/분(가정)
  headway: { "5": 10, "8": 8, "9": 6, "2": 6 },             // 밤 시간 열차 간격, 분(가정)
  walkFactor: 1.3,        // 인파가 몰리는 역으로 걸을 때 평소보다 30% 느리게(그 밖의 역은 10%, 가정)
  lotExit: 3,             // 역 공영주차장 정산·출차(한산)
  source: "서울시 역별 일별 승하차 인원(2026년 3~11월, KSPO DOME 공연일 31일)",
};

// 나올 때: (인파 속) 공연장에서 역까지 도보 + 개찰·승강장 대기 + 운행 + 환승 + 역→주차장 도보 + 출차
function transferOut(lot, station, ev, level = "med") {
  if (lot.toStationMin == null || !station || !lot.segments || !lot.segments.length) return null;
  const go = transferTotal(lot, station);
  if (!go) return null;
  const line = lot.segments.at(-1).line;                       // 공연장 쪽에서 타는 호선
  const scale = (ev.seats || CROWD.riders.seats) / CROWD.riders.seats;
  const R = CROWD.riders[level] * scale;                       // 공원 근처 역으로 몰리는 사람
  const sh = CROWD.share[lot.station] || {};
  const T = CROWD.spreadMin;
  const atStation = R * Object.values(sh).reduce((a, b) => a + b, 0);
  const onLine = R * (sh[line] || 0) * CROWD.dirShare;
  const q = (lam, mu) => Math.max(0, lam - mu) * (T / 2) / mu;   // 가운데쯤 도착한 사람이 줄 서는 분
  const gateWait = q(atStation / T, CROWD.gatePerMin);
  const lineWait = q(Math.min(onLine / T, CROWD.gatePerMin), CROWD.linePerMin[line] || 150);
  const parts = {
    walk2: Math.round(station.walkMin * (atStation > 1000 ? CROWD.walkFactor : 1.1)),   // 인파가 가는 역이면 더 느리게
    crowd: Math.round(gateWait + lineWait),
    wait: Math.round((CROWD.headway[line] || 8) / 2),
    ride: go.ride, transfer: go.transfer, walk1: go.walk1, lotExit: CROWD.lotExit,
  };
  return { total: Object.values(parts).reduce((a, b) => a + b, 0), riders: Math.round(atStation), ...parts };
}

// ---------- 공원 주차 합계 보정 ----------
// 한국체육산업개발 실시간 주차현황(parking_sum)은 출차 기록이 없는 장기 주차까지 세어 실제보다 많게 나온다
// (공공데이터포털 설명: 장기 주차는 종료일이 표기되지 않아 실제 주차대수가 정확하지 않을 수 있음).
// 차량 이용현황(문화 빅데이터 플랫폼, 2025-10~12월 82일)으로 새벽 4시 30분에 동2·남2·북2문 구역에 실제로 서 있던 차를 세면
// 중앙값 225대(134~267대, 그중 24시간 넘게 머문 차 약 100대). 같은 때 실시간 값은 1,000~1,130대.
// → 새벽 값에서 225대를 뺀 만큼(약 800~900대)을 '출차 기록이 안 닫혀 실제로는 없는 차'로 보고 실시간 값에서 뺀다.
//   (2026-11-21까지는 2024년 7월 입출차 기록으로 본 60대를 썼음)
//   새벽 값이 매일 쌓이면(수집기 data/parking_night.csv) 가장 최근 값을 쓴다.
const PARK_NIGHT_DEFAULT = { date: "2026-11-18", time: "00:33", sum: 1085 };
const PARK_NIGHT_TRUE = 225;
let _parkNight = null;
async function loadParkNight() {
  if (_parkNight) return _parkNight;
  try {
    const t = await fetch(`https://raw.githubusercontent.com/${CONFIG.collectorRepo}/main/data/parking_night.csv`).then((r) => { if (!r.ok) throw 0; return r.text(); });
    const rows = parseCSV(t).filter((r) => +r.parking_sum > 0);
    const last = rows.at(-1);
    _parkNight = last ? { date: last.date, time: last.time, sum: +last.parking_sum } : PARK_NIGHT_DEFAULT;
  } catch (_) { _parkNight = PARK_NIGHT_DEFAULT; }
  return _parkNight;
}
// 실시간 값 → 실제에 가까운 대수
function parkActual(sum, night = _parkNight || PARK_NIGHT_DEFAULT) {
  const ghost = Math.max(0, night.sum - PARK_NIGHT_TRUE);
  return { est: Math.max(0, Math.round(sum - ghost)), ghost, night };
}

// ---------- 요금 ----------
function parkingFee(lot, minutes) {
  if (!lot.won || !lot.per) return null;
  let fee = Math.ceil(minutes / lot.per) * lot.won;
  if (lot.dayMax) fee = Math.min(fee, lot.dayMax);
  return fee;
}

// 운영시간 "05:00~01:00" → 이 시각(분, 0~1440+)에 열려 있나
function openAt(hours, minOfDay) {
  if (!hours || hours === "24시간") return true;
  const [a, b] = hours.split("~").map(toMin);
  const end = b <= a ? b + 1440 : b;
  const t = minOfDay < a ? minOfDay + 1440 : minOfDay;
  return t >= a && t <= end;
}

// ---------- 공연 규모 → 대응 수준 ----------
function levelOf(totalSeats) {
  if (totalSeats >= 10000) return { key: "focus", label: "집중", cls: "bad", sym: "■" };
  if (totalSeats >= 3000) return { key: "caution", label: "주의", cls: "warn", sym: "▲" };
  return { key: "normal", label: "평소", cls: "good", sym: "●" };
}

// 호선 문자열("5·9호선", "8호선" 등) → 노선 색 배지 HTML
function lineBadgesHTML(lineStr) {
  if (!lineStr) return "";
  const nums = String(lineStr).match(/\d+/g);
  if (!nums || !nums.length) return `<span class="line-badge">${lineStr}</span>`;
  return nums.map((n) => `<span class="line-badge l${n}">${n}호선</span>`).join(" ");
}

// ---------- KSPO DOME 출차 최대 참고값 ----------
// 공연 시작부터 15분 출차가 가장 많았던 때까지 걸린 분, 그때 대수.
// kspo_waves.json(2024년 7월 + 2025년, scripts/16)이 있으면 그것을, 없으면 exits_2024_07.json(2024년 7월만)을 쓴다.
function kspoReference(exits, waves) {
  if (waves && waves.summary && waves.summary.n) {
    const s = waves.summary;
    return { n: s.n, lagMed: s.lagMed, lagMin: s.lagLo, lagMax: s.lagHi, peakMin: s.peakLo, peakMax: s.peakHi,
             label: waves.label || `${s.n}회`, rangeNote: s.rangeNote || "" };
  }
  const w = Object.values((exits && exits.kspoWaves) || {});
  if (!w.length) return { n: 0, lagMed: 0, lagMin: 0, lagMax: 0, peakMin: 0, peakMax: 0, label: "기록 없음", rangeNote: "" };
  const lags = w.map((x) => x.lagMin).sort((a, b) => a - b);
  const peaks = w.map((x) => x.peak15).sort((a, b) => a - b);
  const med = (a) => a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  return { n: w.length, lagMed: med(lags), lagMin: lags[0], lagMax: lags.at(-1),
           peakMin: peaks[0], peakMax: peaks.at(-1), label: `2024년 7월 ${w.length}회`, rangeNote: "공연별 최소~최대" };
}

// ---------- 최근 수집값 (GitHub 공개 저장소에서 읽기) ----------
// 공연일에만 수집하므로, 수집이 없는 날에는 가장 최근 수집 폴더의 마지막 값을 보여 준다.
async function loadLatestCollection() {
  const api = `https://api.github.com/repos/${CONFIG.collectorRepo}/contents/data`;
  const raw = `https://raw.githubusercontent.com/${CONFIG.collectorRepo}/main/data/`;
  const list = await fetch(api).then((r) => { if (!r.ok) throw new Error("GitHub " + r.status); return r.json(); });
  const folders = list.filter((x) => x.type === "dir").map((x) => x.name).sort();
  if (!folders.length) return null;
  const folder = folders.at(-1);
  const get = (f) => fetch(raw + folder + "/" + f).then((r) => (r.ok ? r.text() : ""));
  const [roadsTxt, sumTxt, lotsTxt] = await Promise.all([get("roads.csv"), get("summary.csv"), get("parking_lots.csv")]);
  const rows = (t) => t.replace(/^﻿/, "").trim().split("\n").map((l) => l.split(","));
  // 도로: 마지막 수집시각의 행만
  const roads = {};
  let roadTime = null;
  if (roadsTxt) {
    const r = rows(roadsTxt).slice(1);
    roadTime = r.at(-1)[0];
    r.filter((x) => x[0] === roadTime).forEach((x) => { roads[x[2]] = { spd: +x[7], idx: x[8] }; });
  }
  let summary = null;
  if (sumTxt) {
    const r = rows(sumTxt); const h = r[0]; const last = r.at(-1);
    summary = Object.fromEntries(h.map((k, i) => [k, last[i]]));
  }
  const lots = {};
  if (lotsTxt) {
    const r = rows(lotsTxt).slice(1);
    const t = r.at(-1)[0];
    r.filter((x) => x[0] === t).forEach((x) => { lots[x[2]] = { cap: +x[6], now: +x[7], time: x[8] }; });
  }
  return { folder, roadTime, roads, summary, lots };
}


// ---------- 실시간 (중계 서버 /api) → 안 되면 GitHub 저장값 ----------
// Vercel에 올리면 /api/parking, /api/roads 가 서울시·한국체육산업개발 API를 실시간으로 중계한다.
// 내 PC(run_web.bat)에서는 /api 가 없으므로 GitHub에 저장된 최근 수집값을 쓴다.
async function loadLive() {
  try {
    const [p, r] = await Promise.all([
      fetch("/api/parking").then((x) => { if (!x.ok) throw new Error("parking " + x.status); return x.json(); }),
      fetch("/api/roads").then((x) => { if (!x.ok) throw new Error("roads " + x.status); return x.json(); }),
    ]);
    const roads = {};
    (r.links || []).forEach((l) => { roads[l.id] = { spd: l.spd, idx: l.idx }; });
    const lots = {};
    (p.lots || []).forEach((l) => { lots[l.name] = { cap: l.cap, now: l.now, time: l.updated || p.time }; });
    return {
      source: "live", folder: "실시간",
      roadTime: r.roadTime || r.time, roads, links: r.links || [],
      summary: { "주차합계_parking_sum": p.kspo ? p.kspo.parking_sum : "-", "수집시각": p.time },
      lots, subway: r.subway || [], weather: r.weather || null,
    };
  } catch (e) {
    const g = await loadLatestCollection();
    if (g) g.source = "saved";
    return g;
  }
}

function liveNote(live) {
  if (!live) return "수집값이 없어요.";
  return live.source === "live"
    ? `실시간: 도로 ${live.roadTime} 기준, 주차 ${live.summary["수집시각"].slice(11, 16)} 기준 (2~3분마다 갱신)`
    : `저장된 최근 수집값: ${live.roadTime} (${live.folder}). 인터넷에 올린 버전에서는 실시간으로 바뀌어요.`;
}

// ---------- 공연일 자동 수집 결과 (GitHub 공개 저장소) ----------
let _folderCache = null;
async function listCollectedFolders() {
  if (_folderCache) return _folderCache;
  const api = `https://api.github.com/repos/${CONFIG.collectorRepo}/contents/data`;
  const list = await fetch(api).then((r) => { if (!r.ok) throw new Error("GitHub " + r.status); return r.json(); });
  _folderCache = list.filter((x) => x.type === "dir").map((x) => x.name).sort();
  return _folderCache;
}

function parseCSV(t) {
  const rows = t.replace(/^\uFEFF/, "").trim().split("\n").map((l) => l.replace(/\r$/, "").split(","));
  const h = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

// 한 수집 폴더의 summary.csv + roads.csv
async function loadCollectedFolder(folder) {
  const raw = `https://raw.githubusercontent.com/${CONFIG.collectorRepo}/main/data/${folder}/`;
  const [s, r] = await Promise.all(["summary.csv", "roads.csv"].map((f) => fetch(raw + f).then((x) => (x.ok ? x.text() : ""))));
  return { folder, summary: s ? parseCSV(s) : [], roads: r ? parseCSV(r) : [] };
}

// ---------- 평면 지도 (SVG — GPS 주차 위치 카드와 동일한 공원 내부 도로·실측 건물 스타일) ----------
const IDX_COLOR = { "원활": "var(--good)", "서행": "var(--warn)", "정체": "var(--bad)" };
const FLAT_PARK_POLY = [
  [127.1162, 37.5166], [127.1228, 37.5140], [127.1280, 37.5120],
  [127.1307, 37.5158], [127.1317, 37.5174], [127.1325, 37.5218],
  [127.1286, 37.5237], [127.1230, 37.5260], [127.1176, 37.5254],
];
const FLAT_GATES = [
  { id: "북2", name: "북2문", lat: 37.52385, lng: 127.12795 },
  { id: "동2", name: "동2문", lat: 37.51585, lng: 127.13068 },
  { id: "남2", name: "남2문", lat: 37.51405, lng: 127.12282 },
];
const FLAT_PRIMARY_BLDS = new Set(["KSPO DOME", "핸드볼경기장", "올림픽홀", "우리금융아트홀"]);
const FLAT_BLD_LABELS = {
  "KSPO DOME": "KSPO DOME",
  "핸드볼경기장": "핸드볼경기장",
  "올림픽홀": "올림픽홀",
  "우리금융아트홀": "우리금융아트홀",
  "올림픽수영장": "수영장",
  "올림픽테니스장": "테니스장",
  "올림픽벨로드롬": "벨로드롬",
  "소마미술관": "소마미술관",
};
let _flatGeom = null;
let _flatShapes = null;
let _flatLoading = null;
const _flatPendingSvgs = new Set();

function _ensureFlatAssets(svg) {
  if (_flatGeom !== null && _flatShapes !== null) return { geom: _flatGeom, shapes: _flatShapes };
  if (svg) _flatPendingSvgs.add(svg);
  if (!_flatLoading && typeof loadJSON === "function") {
    _flatLoading = Promise.all([
      loadJSON("park_card_geom.json").catch(() => null),
      loadJSON("link_shapes.geojson").catch(() => null),
    ]).then(([g, sh]) => {
      _flatGeom = g || false;
      const map = {};
      if (sh && sh.features) {
        sh.features.forEach((f) => {
          if (f.properties && f.properties.id && f.geometry && f.geometry.coordinates) {
            map[String(f.properties.id)] = f.geometry.coordinates;
          }
        });
      }
      _flatShapes = map;
      _flatPendingSvgs.forEach((el) => {
        if (el && el._mapArgs) drawRoadMap(el, ...el._mapArgs);
      });
      _flatPendingSvgs.clear();
    });
  }
  return { geom: _flatGeom || null, shapes: _flatShapes || {} };
}

function _snapFlatRoad(geom, lng, lat) {
  if (!geom || !geom.park) return { lng, lat, dist: Infinity };
  let best = { lng, lat, dist: Infinity };
  geom.park.forEach((way) => {
    for (let k = 0; k < way.length - 1; k++) {
      const [ax, ay] = way[k], [bx, by] = way[k + 1];
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? ((lng - ax) * dx + (lat - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = ax + t * dx, py = ay + t * dy;
      const d = distMeters(lat, lng, py, px);
      if (d < best.dist) best = { lng: px, lat: py, dist: d };
    }
  });
  return best;
}

// 진행 방향 기준 우측 차로로 살짝 띄워 양방향 도로 색이 서로 가리지 않게 함
function _offsetScreenPts(pts, offsetPx) {
  if (!offsetPx || pts.length < 2) return pts;
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (!len) return p;
    return [p[0] - (dy / len) * offsetPx, p[1] + (dx / len) * offsetPx];
  });
}

const FLAT_MIN_SCALE = 0.6;
const FLAT_MAX_SCALE = 3.8;
const IDX_SYM = { "원활": "●", "서행": "▲", "정체": "■" };

function _clampFlatState(svg) {
  const st = svg._flatState;
  const meta = svg._flatMeta;
  if (!st || !meta) return;
  st.scale = Math.max(FLAT_MIN_SCALE, Math.min(FLAT_MAX_SCALE, st.scale));
  const maxTx = meta.W * 0.85 * st.scale + meta.W * 0.25;
  const maxTy = meta.H * 0.85 * st.scale + meta.H * 0.25;
  st.tx = Math.max(-maxTx, Math.min(maxTx, st.tx));
  st.ty = Math.max(-maxTy, Math.min(maxTy, st.ty));
}

function _applyFlatTransform(svg) {
  const st = svg._flatState;
  const meta = svg._flatMeta;
  const vp = svg.querySelector(".flat-viewport");
  if (!st || !meta || !vp) return;
  _clampFlatState(svg);
  const { cx, cy } = meta;
  vp.setAttribute(
    "transform",
    `translate(${(cx + st.tx).toFixed(2)},${(cy + st.ty).toFixed(2)}) rotate(${st.angle.toFixed(2)}) scale(${st.scale.toFixed(4)}) translate(${(-cx).toFixed(2)},${(-cy).toFixed(2)})`
  );
  // 회전·확대해도 건물명·출구 캡슐·지하철역·내 위치 배지가 항상 똑바로 읽히도록 역회전 및 크기 보정
  const inv = st.scale > 1 ? 1 / Math.pow(st.scale, 0.62) : 1;
  const negA = (-st.angle).toFixed(2);
  const invStr = inv.toFixed(3);
  svg.querySelectorAll(".flat-upright").forEach((g) => {
    const ax = g.dataset.ax, ay = g.dataset.ay;
    g.setAttribute("transform", `translate(${ax},${ay}) rotate(${negA}) scale(${invStr}) translate(${-Number(ax)},${-Number(ay)})`);
  });

  // 우측 상단 컨트롤(나침반 각도·확대/축소 한계) 동기화
  const ui = svg._flatUI;
  if (ui) {
    if (ui.compass) ui.compass.style.transform = `rotate(${st.angle.toFixed(1)}deg)`;
    if (ui.inBtn) ui.inBtn.disabled = st.scale >= FLAT_MAX_SCALE - 0.01;
    if (ui.outBtn) ui.outBtn.disabled = st.scale <= FLAT_MIN_SCALE + 0.01;
  }
}

function _flatZoomRotateAt(svg, nextScale, nextAngle, pivotX, pivotY) {
  const st = svg._flatState;
  const meta = svg._flatMeta;
  if (!st || !meta) return;
  const s0 = st.scale;
  const s1 = Math.max(FLAT_MIN_SCALE, Math.min(FLAT_MAX_SCALE, nextScale));
  const r = s1 / s0;
  const da = ((nextAngle - st.angle) * Math.PI) / 180;
  const cos = Math.cos(da), sin = Math.sin(da);
  const fx = pivotX != null ? pivotX : meta.cx;
  const fy = pivotY != null ? pivotY : meta.cy;
  const vx = fx - (meta.cx + st.tx);
  const vy = fy - (meta.cy + st.ty);
  const vx1 = r * (vx * cos - vy * sin);
  const vy1 = r * (vx * sin + vy * cos);
  st.scale = s1;
  st.angle = nextAngle;
  st.tx = fx - meta.cx - vx1;
  st.ty = fy - meta.cy - vy1;
  _applyFlatTransform(svg);
}

function _flatReset(svg) {
  if (!svg._flatState) return;
  svg._flatState.tx = 0;
  svg._flatState.ty = 0;
  svg._flatState.scale = 1;
  svg._flatState.angle = 0;
  if (svg._flatUI && svg._flatUI.tip) svg._flatUI.tip.hidden = true;
  _applyFlatTransform(svg);
}

function _setupFlatControls(svg) {
  if (svg._flatBound) return;
  svg._flatBound = true;
  svg._flatState = { tx: 0, ty: 0, scale: 1, angle: 0 };
  svg.setAttribute("tabindex", "0");
  svg.setAttribute("role", "application");
  svg.setAttribute("aria-label", "올림픽공원 평면 지도 (드래그 이동, +/- 확대·축소, R 회전, 0 초기화)");

  const wrap = svg.parentElement;
  if (wrap) {
    let ctrl = wrap.querySelector(".flat-ctrl-group");
    if (!ctrl) {
      ctrl = document.createElement("div");
      ctrl.className = "flat-ctrl-group";
      ctrl.setAttribute("role", "group");
      ctrl.setAttribute("aria-label", "평면 지도 조작");
      ctrl.innerHTML =
        `<button type="button" data-flat-act="in" title="확대" aria-label="확대">` +
          `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true"><path fill="#333" d="M14.5 8.5c-.75 0-1.5.75-1.5 1.5v3h-3c-.75 0-1.5.75-1.5 1.5S9.25 16 10 16h3v3c0 .75.75 1.5 1.5 1.5S16 19.75 16 19v-3h3c.75 0 1.5-.75 1.5-1.5S19.75 13 19 13h-3v-3c0-.75-.75-1.5-1.5-1.5z"/></svg>` +
        `</button>` +
        `<button type="button" data-flat-act="out" title="축소" aria-label="축소">` +
          `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true"><path fill="#333" d="M10 13c-.75 0-1.5.75-1.5 1.5S9.25 16 10 16h9c.75 0 1.5-.75 1.5-1.5S19.75 13 19 13h-9z"/></svg>` +
        `</button>` +
        `<button type="button" data-flat-act="reset" title="방향 초기화 (끌어서 회전)" aria-label="방향 및 화면 초기화">` +
          `<svg class="flat-compass" viewBox="0 0 29 29" width="29" height="29" aria-hidden="true"><path fill="#333" d="M10.5 14l4-8 4 8h-8z"/><path fill="#ccc" d="M10.5 16l4 8 4-8h-8z"/></svg>` +
        `</button>`;
      wrap.appendChild(ctrl);
    }
    let tip = wrap.querySelector(".flat-tip");
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "flat-tip";
      tip.setAttribute("role", "status");
      tip.hidden = true;
      wrap.appendChild(tip);
    }
    const ui = {
      ctrl,
      inBtn: ctrl.querySelector('[data-flat-act="in"]'),
      outBtn: ctrl.querySelector('[data-flat-act="out"]'),
      resetBtn: ctrl.querySelector('[data-flat-act="reset"]'),
      compass: ctrl.querySelector(".flat-compass"),
      tip,
    };
    svg._flatUI = ui;

    ui.inBtn.addEventListener("click", () => _flatZoomRotateAt(svg, svg._flatState.scale * 1.32, svg._flatState.angle));
    ui.outBtn.addEventListener("click", () => _flatZoomRotateAt(svg, svg._flatState.scale / 1.32, svg._flatState.angle));

    // 나침반 버튼: 짧게 누르면 정북·기본 화면 초기화, 누른 채 좌우로 끌면 3D 지도처럼 회전
    let compDrag = null;
    ui.resetBtn.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      compDrag = { id: e.pointerId, startX: e.clientX, lastX: e.clientX, moved: false };
      try { ui.resetBtn.setPointerCapture(e.pointerId); } catch (_) {}
    });
    ui.resetBtn.addEventListener("pointermove", (e) => {
      if (!compDrag || e.pointerId !== compDrag.id) return;
      const dx = e.clientX - compDrag.lastX;
      compDrag.lastX = e.clientX;
      if (!compDrag.moved && Math.abs(e.clientX - compDrag.startX) > 4) compDrag.moved = true;
      if (compDrag.moved) _flatZoomRotateAt(svg, svg._flatState.scale, svg._flatState.angle + dx * 0.7);
    });
    const endComp = (e) => {
      if (!compDrag || e.pointerId !== compDrag.id) return;
      const wasMoved = compDrag.moved;
      compDrag = null;
      try { if (ui.resetBtn.hasPointerCapture && ui.resetBtn.hasPointerCapture(e.pointerId)) ui.resetBtn.releasePointerCapture(e.pointerId); } catch (_) {}
      if (wasMoved) ui.resetBtn._skipClick = true;
    };
    ui.resetBtn.addEventListener("pointerup", endComp);
    ui.resetBtn.addEventListener("pointercancel", endComp);
    ui.resetBtn.addEventListener("click", () => {
      if (ui.resetBtn._skipClick) { ui.resetBtn._skipClick = false; return; }
      _flatReset(svg);
    });
  }

  const clientToSvg = (clientX, clientY) => {
    const rect = svg.getBoundingClientRect();
    const meta = svg._flatMeta || { W: 760, H: 649 };
    if (!rect.width || !rect.height) return [meta.W / 2, meta.H / 2];
    return [((clientX - rect.left) / rect.width) * meta.W, ((clientY - rect.top) / rect.height) * meta.H];
  };

  // 포인터(마우스 드래그·우클릭 회전·모바일 한 손가락 이동·두 손가락 핀치 확대 및 동시 회전)
  const ptrs = new Map();
  let mode = null;
  let lastSingle = null;
  let downPos = null;
  let dragged = false;
  let pinchPrev = null;
  let lastTap = { t: 0, x: 0, y: 0 };

  const getPinchInfo = () => {
    const arr = Array.from(ptrs.values());
    const a = arr[0], b = arr[1];
    return {
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      dist: Math.max(10, Math.hypot(b.x - a.x, b.y - a.y)),
      ang: Math.atan2(b.y - a.y, b.x - a.x),
    };
  };

  svg.addEventListener("contextmenu", (e) => e.preventDefault());

  svg.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 2) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { svg.setPointerCapture(e.pointerId); } catch (_) {}
    if (ptrs.size === 1) {
      mode = (e.button === 2 || e.shiftKey) ? "rotate" : "pan";
      lastSingle = { x: e.clientX, y: e.clientY };
      downPos = { x: e.clientX, y: e.clientY };
      dragged = false;
      pinchPrev = null;
    } else if (ptrs.size === 2) {
      mode = "pinch";
      dragged = true;
      pinchPrev = getPinchInfo();
      svg.classList.add("is-dragging");
    }
  });

  svg.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const rect = svg.getBoundingClientRect();
    const meta = svg._flatMeta;
    if (!rect.width || !meta) return;
    const scaleX = meta.W / rect.width;
    const scaleY = meta.H / rect.height;

    if (ptrs.size === 2 && mode === "pinch" && pinchPrev) {
      const cur = getPinchInfo();
      svg._flatState.tx += (cur.mx - pinchPrev.mx) * scaleX;
      svg._flatState.ty += (cur.my - pinchPrev.my) * scaleY;
      let dAng = ((cur.ang - pinchPrev.ang) * 180) / Math.PI;
      if (dAng > 180) dAng -= 360;
      if (dAng < -180) dAng += 360;
      const [px, py] = clientToSvg(cur.mx, cur.my);
      _flatZoomRotateAt(svg, svg._flatState.scale * (cur.dist / pinchPrev.dist), svg._flatState.angle + dAng, px, py);
      pinchPrev = cur;
      return;
    }

    if (ptrs.size === 1 && lastSingle) {
      const dx = e.clientX - lastSingle.x;
      const dy = e.clientY - lastSingle.y;
      lastSingle = { x: e.clientX, y: e.clientY };
      if (!dragged && downPos && Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) {
        dragged = true;
        svg.classList.add("is-dragging");
      }
      if (!dragged) return;
      if (mode === "rotate") {
        _flatZoomRotateAt(svg, svg._flatState.scale, svg._flatState.angle + dx * 0.45);
      } else {
        svg._flatState.tx += dx * scaleX;
        svg._flatState.ty += dy * scaleY;
        _applyFlatTransform(svg);
      }
    }
  });

  const endPointer = (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    try { if (svg.hasPointerCapture && svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId); } catch (_) {}
    if (ptrs.size === 1) {
      const rem = Array.from(ptrs.values())[0];
      mode = "pan";
      lastSingle = { x: rem.x, y: rem.y };
      pinchPrev = null;
      dragged = true;
      return;
    }
    svg.classList.remove("is-dragging");
    const wasTap = !dragged && e.type === "pointerup" && (e.pointerType !== "mouse" || e.button === 0);
    mode = null;
    lastSingle = null;
    pinchPrev = null;

    if (wasTap) {
      const now = Date.now();
      if (now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 26) {
        lastTap = { t: 0, x: 0, y: 0 };
        if (svg._flatState.scale >= 3.0) {
          _flatReset(svg);
        } else {
          const [px, py] = clientToSvg(e.clientX, e.clientY);
          _flatZoomRotateAt(svg, svg._flatState.scale * 1.5, svg._flatState.angle, px, py);
        }
        return;
      }
      lastTap = { t: now, x: e.clientX, y: e.clientY };
      const tip = svg._flatUI && svg._flatUI.tip;
      if (tip) {
        const hit = e.target && e.target.closest ? e.target.closest("[data-road-tip]") : null;
        if (hit) {
          tip.textContent = hit.getAttribute("data-road-tip");
          tip.hidden = false;
        } else {
          tip.hidden = true;
        }
      }
    }
  };
  svg.addEventListener("pointerup", endPointer);
  svg.addEventListener("pointercancel", endPointer);

  // 마우스 휠 확대·축소 (포인터 위치 기준)
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const [px, py] = clientToSvg(e.clientX, e.clientY);
    _flatZoomRotateAt(svg, svg._flatState.scale * factor, svg._flatState.angle, px, py);
  }, { passive: false });

  // 키보드 조작(접근성): 방향키 이동, +/- 확대·축소, r 회전, 0 초기화
  svg.addEventListener("keydown", (e) => {
    const step = 48;
    if (e.key === "+" || e.key === "=") {
      e.preventDefault(); _flatZoomRotateAt(svg, svg._flatState.scale * 1.25, svg._flatState.angle);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault(); _flatZoomRotateAt(svg, svg._flatState.scale / 1.25, svg._flatState.angle);
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault(); _flatZoomRotateAt(svg, svg._flatState.scale, Math.round(svg._flatState.angle / 90) * 90 + 90);
    } else if (e.key === "0") {
      e.preventDefault(); _flatReset(svg);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault(); svg._flatState.tx += step; _applyFlatTransform(svg);
    } else if (e.key === "ArrowRight") {
      e.preventDefault(); svg._flatState.tx -= step; _applyFlatTransform(svg);
    } else if (e.key === "ArrowUp") {
      e.preventDefault(); svg._flatState.ty += step; _applyFlatTransform(svg);
    } else if (e.key === "ArrowDown") {
      e.preventDefault(); svg._flatState.ty -= step; _applyFlatTransform(svg);
    }
  });
}

function drawRoadMap(svg, links, places, roads) {
  svg._mapArgs = [links, places, roads];
  _setupFlatControls(svg);
  const { geom, shapes } = _ensureFlatAssets(svg);

  // GPS 주차 위치 카드와 동일한 올림픽공원 핵심 확대 영역 (실측 비율 유지 + 동서 균형 확보)
  let minX = 127.1156, maxX = 127.1342, minY = 37.5124, maxY = 37.5250;
  const me = USER_GPS.loc;
  const meNearPark = me && distMeters(me.lat, me.lng, 37.51916, 127.127514) <= 1800;
  if (meNearPark) {
    minX = Math.min(minX, me.lng - 0.0018);
    maxX = Math.max(maxX, me.lng + 0.0018);
    minY = Math.min(minY, me.lat - 0.0015);
    maxY = Math.max(maxY, me.lat + 0.0015);
  }
  const k = Math.cos(((minY + maxY) / 2) * Math.PI / 180);
  const W = 760, H = Math.round((W * (maxY - minY)) / ((maxX - minX) * k));
  svg._flatMeta = { W, H, cx: W / 2, cy: H / 2 };
  const X = (lng) => ((lng - minX) / (maxX - minX)) * W;
  const Y = (lat) => H - ((lat - minY) / (maxY - minY)) * H;
  const ptsStr = (arr) => arr.map(([lng, lat]) => `${X(lng).toFixed(1)},${Y(lat).toFixed(1)}`).join(" ");
  const screenStr = (arr) => arr.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const ns = "http://www.w3.org/2000/svg";
  const add = (parent, tag, attrs, text) => {
    const e = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([a, v]) => e.setAttribute(a, v));
    if (text != null) e.textContent = text;
    parent.appendChild(e);
    return e;
  };
  svg.innerHTML = "";

  // 화면 폭에 맞춰 글씨·배지 크기를 보정하고, 접힌 평면 지도를 펼칠 때 실제 폭으로 다시 그린다.
  const shownW = svg.getBoundingClientRect().width || 340;
  const S = Math.max(1, Math.min(1.5, W / Math.max(300, shownW)));
  svg._drawnW = Math.round(shownW);
  if (!svg._mapRO && typeof ResizeObserver !== "undefined") {
    svg._mapRO = new ResizeObserver(() => {
      const w = Math.round(svg.getBoundingClientRect().width);
      if (w && Math.abs(w - svg._drawnW) > 8 && svg._mapArgs) drawRoadMap(svg, ...svg._mapArgs);
    });
    svg._mapRO.observe(svg);
  }

  // 고정 배경(축소·회전·이동 시에도 바탕이 끊기지 않음) + 변환 뷰포트 그룹
  add(svg, "rect", { x: 0, y: 0, width: W, height: H, fill: "#F1F5F9" });
  const vp = add(svg, "g", { class: "flat-viewport" });
  const el = (tag, attrs, text) => add(vp, tag, attrs, text);
  const uprightAt = (ax, ay) => add(vp, "g", { class: "flat-upright", "data-ax": ax.toFixed(1), "data-ay": ay.toFixed(1) });

  // 1) 올림픽공원 녹지 영역
  el("polygon", { points: ptsStr(FLAT_PARK_POLY), fill: "#E4F1E5" });

  // 2) 둘레 간선도로 + 공원 내부 차도 (park_card_geom.json)
  if (geom) {
    (geom.major || []).forEach((way) => {
      const p = ptsStr(way);
      el("polyline", { points: p, fill: "none", stroke: "#94A3B8", "stroke-width": 10, "stroke-linecap": "round", "stroke-linejoin": "round" });
      el("polyline", { points: p, fill: "none", stroke: "#E2E8F0", "stroke-width": 6, "stroke-linecap": "round", "stroke-linejoin": "round" });
    });
    (geom.park || []).forEach((way) => {
      el("polyline", { points: ptsStr(way), fill: "none", stroke: "#94A3B8", "stroke-width": 7, "stroke-linecap": "round", "stroke-linejoin": "round" });
    });
    (geom.park || []).forEach((way) => {
      el("polyline", { points: ptsStr(way), fill: "none", stroke: "#FFFFFF", "stroke-width": 4.5, "stroke-linecap": "round", "stroke-linejoin": "round" });
    });
  }

  // 3) 서울시 실시간 58구간 도로 소통 색상 오버레이 (실제 굴곡 shape 우선 + 진행 방향 우측 차로 오프셋 + 탭 안내)
  (links || []).forEach((l) => {
    const r = roads && roads[l.id];
    const coords = (shapes && shapes[String(l.id)]) || [l.a, l.b];
    const rawPts = coords.map(([lng, lat]) => [X(lng), Y(lat)]);
    const isInterior = l.road && l.road.includes("사이길");
    const shifted = _offsetScreenPts(rawPts, isInterior ? 1.5 : 2.5);
    const pts = screenStr(shifted);
    const sym = r ? (IDX_SYM[r.idx] || "—") : "—";
    const tipText = `${l.road} ${l.from}→${l.to}` + (r ? ` · ${sym} ${r.spd}km/h ${r.idx}` : " · — 수집값 없음");
    el("polyline", {
      points: pts,
      fill: "none",
      stroke: r ? (IDX_COLOR[r.idx] || "var(--none)") : "var(--none)",
      "stroke-width": r ? 4.6 : 2.8,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      opacity: r ? 0.9 : 0.42,
      "pointer-events": "none",
    });
    const hit = el("polyline", {
      points: pts,
      fill: "none",
      stroke: "transparent",
      "stroke-width": 14,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "data-road-tip": tipText,
      class: "flat-road-hit",
    });
    const t = document.createElementNS(ns, "title");
    t.textContent = tipText;
    hit.appendChild(t);
  });

  // 4) 국토부 실측 올림픽공원 주요 12동 건축물 도형 + 정방향 이름표
  const selectedVenue = places && places.dome ? (places.dome.name === "뮤즈라이브" ? "올림픽홀" : places.dome.name) : "KSPO DOME";
  if (geom && geom.blds) {
    geom.blds.forEach((b) => {
      if (!b.pts || b.pts.length < 3) return;
      const isSelected = b.name === selectedVenue;
      const isPrimary = FLAT_PRIMARY_BLDS.has(b.name);
      el("polygon", {
        points: ptsStr(b.pts),
        fill: isSelected ? "#D5D9EE" : (isPrimary ? "#E6E9F5" : "#CBD5E1"),
        stroke: isSelected ? "#292F54" : (isPrimary ? "#535B85" : "#64748B"),
        "stroke-width": isSelected ? 2.6 : (isPrimary ? 1.8 : 1.3),
        "stroke-linejoin": "round",
      });
      const lbl = FLAT_BLD_LABELS[b.name];
      if (lbl) {
        let sx = 0, sy = 0;
        b.pts.forEach(([lng, lat]) => { sx += X(lng); sy += Y(lat); });
        const cx = sx / b.pts.length, cy = sy / b.pts.length;
        const fs = isSelected ? 12.6 * S : 10.4 * S;
        const dy = b.name === "올림픽벨로드롬" ? -10 * S : (b.name === "우리금융아트홀" ? 11 * S : 0);
        const g = uprightAt(cx, cy + dy);
        add(g, "text", {
          x: cx.toFixed(1), y: (cy + dy + fs * 0.35).toFixed(1),
          "text-anchor": "middle", "font-size": fs.toFixed(1),
          "font-weight": isSelected ? 800 : 700,
          fill: isSelected ? "#292F54" : "#202334",
          stroke: "rgba(255,255,255,0.9)", "stroke-width": (3 * S).toFixed(1), "paint-order": "stroke",
        }, lbl);
      }
    });
  } else if (places && places.dome) {
    el("circle", { cx: X(places.dome.lng), cy: Y(places.dome.lat), r: 8, fill: "#292F54", stroke: "#fff", "stroke-width": 2 });
  }

  // 5) 지하철역 (축소·이동 시 몽촌토성역까지 보이도록 전체 역 렌더, 동2문 캡슐과 겹침 방지)
  ((places && places.stations) || []).forEach((s) => {
    const cx = X(s.lng), cy = Y(s.lat);
    const g = uprightAt(cx, cy);
    add(g, "circle", { cx: cx.toFixed(1), cy: cy.toFixed(1), r: (5.2 * S).toFixed(1), fill: "#7b4fd6", stroke: "#FFFFFF", "stroke-width": (2 * S).toFixed(1) });
    const fs = 11 * S;
    const estW = s.name.length * fs * 0.92;
    const rightSpace = W - cx - 10 * S;
    const nearDong2 = s.name.includes("올림픽공원");
    let tx, ty, anchor;
    if (nearDong2) {
      if (rightSpace >= estW) {
        anchor = "start"; tx = cx + 8 * S; ty = cy - 4 * S;
      } else {
        anchor = "end"; tx = cx - 8 * S; ty = cy - 6 * S;
      }
    } else {
      anchor = rightSpace < estW && cx > 0 ? "end" : "start";
      tx = anchor === "end" ? cx - 8 * S : cx + 8 * S;
      ty = cy + fs * 0.35;
    }
    add(g, "text", {
      x: tx.toFixed(1), y: ty.toFixed(1),
      "text-anchor": anchor, "font-size": fs.toFixed(1), "font-weight": 700,
      fill: "#5B21B6", stroke: "#FFFFFF", "stroke-width": (3.2 * S).toFixed(1), "paint-order": "stroke",
    }, s.name);
  });

  // 6) 3개 출구 캡슐 배지 (북2문 · 동2문 · 남2문)
  FLAT_GATES.forEach((gInfo) => {
    const cx = X(gInfo.lng), cy = Y(gInfo.lat);
    const pw = 60 * S, ph = 24 * S;
    const g = uprightAt(cx, cy);
    add(g, "rect", {
      x: (cx - pw / 2).toFixed(1), y: (cy - ph / 2).toFixed(1),
      width: pw.toFixed(1), height: ph.toFixed(1), rx: (ph / 2).toFixed(1),
      fill: "#292F54", stroke: "#FFFFFF", "stroke-width": (2.2 * S).toFixed(1),
    });
    add(g, "text", {
      x: cx.toFixed(1), y: (cy + 4.3 * S).toFixed(1),
      "text-anchor": "middle", "font-size": (12 * S).toFixed(1), "font-weight": 700,
      fill: "#FFFFFF",
    }, gInfo.name);
  });

  // 7) 이용자 GPS 위치 핀 (공원 내부 도로 위 보정, 오차 원 없음)
  if (meNearPark) {
    const sn = _snapFlatRoad(geom, me.lng, me.lat);
    const uxLng = sn.dist <= 90 ? sn.lng : me.lng;
    const uxLat = sn.dist <= 90 ? sn.lat : me.lat;
    const ux = X(uxLng), uy = Y(uxLat);
    const g = uprightAt(ux, uy);
    add(g, "circle", { cx: ux.toFixed(1), cy: uy.toFixed(1), r: (9 * S).toFixed(1), fill: "#DC2626", stroke: "#FFFFFF", "stroke-width": (2.8 * S).toFixed(1) });
    const tagW = 88 * S, tagH = 25 * S;
    const tagX = Math.max(10, Math.min(W - tagW - 10, ux - tagW / 2));
    const tagY = uy - tagH - 13 * S < 8 ? uy + 13 * S : uy - tagH - 13 * S;
    add(g, "rect", { x: tagX.toFixed(1), y: tagY.toFixed(1), width: tagW.toFixed(1), height: tagH.toFixed(1), rx: (7 * S).toFixed(1), fill: "#DC2626" });
    add(g, "text", {
      x: (tagX + tagW / 2).toFixed(1), y: (tagY + tagH * 0.68).toFixed(1),
      "text-anchor": "middle", "font-size": (12 * S).toFixed(1), "font-weight": 700,
      fill: "#FFFFFF",
    }, "● 내 위치");
  }

  _applyFlatTransform(svg);
}

function legendHTML() {
  return `<div class="legend">
    <span><i style="background:var(--good)"></i>● 원활</span>
    <span><i style="background:var(--warn)"></i>▲ 서행</span>
    <span><i style="background:var(--bad)"></i>■ 정체</span>
    <span><i style="background:var(--none)"></i>— 수집값 없음</span>
    <span><i style="background:#292F54;height:8px;border-radius:4px"></i>북2·동2·남2문 출구</span>
    <span><i style="background:#7b4fd6;width:9px;height:9px;border-radius:50%"></i>지하철역</span>
    <span><i style="background:#DC2626;width:9px;height:9px;border-radius:50%"></i>내 위치</span></div>`;
}

function groupByDate(events) {
  const m = new Map();
  events.forEach((e) => { if (!m.has(e.date)) m.set(e.date, []); m.get(e.date).push(e); });
  return m;
}

// ---------- 이용자 허가 기반 현재 위치(GPS, 브라우저 안에서만 계산·서버 전송 없음) ----------
function distMeters(lat1, lng1, lat2, lng2) {
  const k = Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.hypot((lng1 - lng2) * 111320 * k, (lat1 - lat2) * 110540);
}

const USER_GPS = { loc: null, status: "idle", msg: "", source: null };
const _gpsListeners = [];

function onUserGPS(fn) {
  _gpsListeners.push(fn);
  if (USER_GPS.status !== "idle") fn(USER_GPS);
}

function _emitGPS() {
  if (typeof document !== "undefined") {
    document.querySelectorAll("[data-gps-off]").forEach((b) => { b.hidden = !USER_GPS.loc; });
  }
  _gpsListeners.forEach((fn) => { try { fn(USER_GPS); } catch (_) {} });
}

function requestUserGPS(opts = {}) {
  const { silent = false, trigger = "button" } = opts;
  if (!navigator.geolocation) {
    if (!silent) {
      USER_GPS.status = "unsupported";
      USER_GPS.msg = "이 브라우저에서는 현재 위치(GPS) 기능을 지원하지 않아요.";
      USER_GPS.source = trigger;
      _emitGPS();
    }
    return;
  }
  if (!silent) {
    USER_GPS.status = "loading";
    USER_GPS.msg = "";
    USER_GPS.source = trigger;
    _emitGPS();
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      USER_GPS.loc = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        acc: Math.round(pos.coords.accuracy || 0),
        time: new Date(),
      };
      USER_GPS.status = "ok";
      USER_GPS.msg = "";
      USER_GPS.source = trigger;
      _emitGPS();
    },
    (err) => {
      if (silent) return;
      USER_GPS.status = err && err.code === 1 ? "denied" : "error";
      USER_GPS.msg = err && err.code === 1
        ? "위치 권한이 허용되지 않았어요. 브라우저 주소창에서 위치 권한을 허용하거나 직접 골라 주세요."
        : "현재 위치를 확인하지 못했어요(신호 약함·시간 초과). 잠시 뒤 다시 누르거나 직접 골라 주세요.";
      USER_GPS.source = trigger;
      _emitGPS();
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: silent ? 30000 : 0 }
  );
}

function clearUserGPS() {
  USER_GPS.loc = null;
  USER_GPS.status = "off";
  USER_GPS.msg = "";
  USER_GPS.source = "off";
  _emitGPS();
}

// 이미 이용자가 이 사이트에 위치 권한을 허용(granted)해 둔 경우에만 조용히 현재 위치를 읽는다.
// 아직 묻지 않은 상태(prompt)에서는 버튼을 눌렀을 때만 브라우저 권한 창을 띄운다.
if (typeof navigator !== "undefined" && navigator.permissions && navigator.permissions.query) {
  navigator.permissions.query({ name: "geolocation" }).then((p) => {
    if (p.state === "granted") requestUserGPS({ silent: true, trigger: "auto" });
    p.onchange = () => {
      if (p.state === "granted" && !USER_GPS.loc && USER_GPS.status !== "off") {
        requestUserGPS({ silent: true, trigger: "auto" });
      } else if (p.state === "denied") {
        USER_GPS.loc = null;
        USER_GPS.status = "denied";
        USER_GPS.msg = "위치 권한이 꺼져 있어요. 직접 골라 이용하실 수 있어요.";
        _emitGPS();
      }
    };
  }).catch(() => {});
}

if (typeof document !== "undefined") {
  document.addEventListener("click", (e) => {
    if (e.target && e.target.closest("[data-gps-off]")) clearUserGPS();
  });
}
