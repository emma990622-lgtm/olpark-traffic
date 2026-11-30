// 관객: '공연 끝나고 어느 문으로 나갈까요?' — scripts/25_exit_gate_weather.py·30_exit_after_end.py가 만든 exit_gate.json
// 주차한 곳(=들어온 문) 고르기 → 지난 공연에서 같은 곳에 주차한 관객 차가 가장 빨리 빠진 출구.
// 날씨: 공연 날 출차 시간대 예보(/api/weather, 24시간 앞까지) 또는 직접 고르기 → 지난 공연에서 비·추위 때 출차가 늦어졌는지.
(async function () {
  const $ = (id) => document.getElementById(id);
  if (!$("exitGate")) return;
  let J = null, D = null, gateTimeData = null;
  try {
    [J, D, gateTimeData] = await Promise.all([
      loadJSON("exit_gate.json"),
      loadJSON("gate_directions.json").catch(() => null),
      loadJSON("gate_after_end.json").catch(() => null),
    ]);
  } catch (_) {}
  if (!J || !J.byEntry) {
    $("parkingStatus").textContent = "출구 비교 자료 불러오기 실패";
    return;
  }
  const GATE = (g) => g + "문";
  const ZONE = {
    "북2": "KSPO DOME·올림픽수영장 옆",
    "동2": "올림픽홀·테니스장·올림픽공원역 쪽",
    "남2": "핸드볼경기장·우리금융아트홀 쪽",
  };
  let pick = null;
  let wayPick = "none";

  // 문별 주차 구역 기준점 (좌표 출처: walk_tmap.json TMAP POI, places.json, links.json 서울시 도로 노드)
  const PARK_ZONE_REFS = [
    { gate: "북2", label: "P5·KSPO DOME 옆", lat: 37.51916, lng: 127.127514 },
    { gate: "북2", label: "P4·올림픽수영장 쪽", lat: 37.520531, lng: 127.128183 },
    { gate: "북2", label: "북2문 입출구", lat: 37.523691, lng: 127.128594 },
    { gate: "동2", label: "P2·올림픽홀 옆", lat: 37.514685, lng: 127.127509 },
    { gate: "동2", label: "P그·올림픽공원역 앞", lat: 37.516201, lng: 127.130923 },
    { gate: "동2", label: "동2문 교차로 쪽", lat: 37.515852, lng: 127.13068 },
    { gate: "동2", label: "P테·테니스장 쪽", lat: 37.51748, lng: 127.128132 },
    { gate: "남2", label: "P6·핸드볼경기장 옆", lat: 37.517379, lng: 127.126315 },
    { gate: "남2", label: "P7·우리금융아트홀 옆", lat: 37.516713, lng: 127.124981 },
    { gate: "남2", label: "P1A·남2문 쪽", lat: 37.513758, lng: 127.12307 },
    { gate: "other", label: "서1문·올림픽회관 주차장", lat: 37.518439, lng: 127.116172 },
    { gate: "other", label: "서2문·올림픽파크텔 쪽", lat: 37.520017, lng: 127.114123 },
    { gate: "other", label: "남3문 주차장", lat: 37.516121, lng: 127.118498 },
    { gate: "other", label: "남4문 주차장 쪽", lat: 37.516329, lng: 127.115835 },
    { gate: "other", label: "한성백제박물관 주차장", lat: 37.515347, lng: 127.120798 },
  ];

  // 주차한 곳 버튼
  const box = $("egZone");
  $("parkingStatus").hidden = true;
  const btn = (g, label, sub) =>
    `<button type="button" data-g="${g}" aria-pressed="false"><b>${label}</b><span>${sub}</span></button>`;
  box.innerHTML =
    ["북2", "동2", "남2"].map((g) => btn(g, J.byEntry[g].zones.join("·"), `${ZONE[g]} · ${GATE(g)} 진입`)).join("") +
    btn("other", "그 밖의 주차장", "서1·서2·남3·남4문 주차장");

  // 가는 방면 빠른 버튼 (북서·북동 / 남서·남동 방위 순서로 배치, 외부 길찾기 API 호출 없음)
  const wayBox = $("egWay");
  const dirByKey = {};
  ((D && D.directions) || []).forEach((d) => { dirByKey[d.key] = d; });
  if (wayBox) {
    const order = ["nw", "ne", "sw", "se"].filter((k) => dirByKey[k]);
    if (order.length) {
      wayBox.innerHTML =
        `<button type="button" data-w="none" class="on span-all" aria-pressed="true"><b>방면 선택 안 함</b></button>` +
        order.map((k) => {
          const d = dirByKey[k];
          return `<button type="button" data-w="${d.key}" aria-pressed="false"><b>${d.label}</b><span>${d.sub}</span></button>`;
        }).join("");
      wayBox.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-w]");
        if (!b) return;
        wayPick = b.dataset.w;
        wayBox.querySelectorAll("button").forEach((x) => {
          const on = x === b;
          x.classList.toggle("on", on);
          x.setAttribute("aria-pressed", on ? "true" : "false");
        });
        renderGate();
        wayBox.dispatchEvent(new Event("park-direction-selected"));
      });
    } else {
      $("skipDirection").hidden = false;
    }
  }

  function selectZone(g, advance = true) {
    pick = g;
    box.querySelectorAll("button").forEach((x) => {
      const on = x.dataset.g === g;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", on ? "true" : "false");
    });
    renderGate();
    if (advance) $("exitGate").dispatchEvent(new Event("park-zone-selected"));
  }

  box.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-g]");
    if (!b) return;
    selectZone(b.dataset.g);
  });

  let lastGpsMatch = null;
  const savePhotoBtn = $("egSavePhotoBtn");
  if ($("egGpsBtn")) {
    $("egGpsBtn").addEventListener("click", () => requestUserGPS({ trigger: "exitGate" }));
  }
  if (savePhotoBtn) {
    savePhotoBtn.addEventListener("click", async () => {
      if (!lastGpsMatch || typeof saveParkingLocationPhoto !== "function") return;
      const gpsNote = $("egGpsNote");
      savePhotoBtn.disabled = true;
      savePhotoBtn.textContent = "사진 만드는 중…";
      try {
        const res = await saveParkingLocationPhoto(lastGpsMatch);
        if (gpsNote && res && res.ok) {
          gpsNote.textContent = "● 내 주차 위치 사진을 저장했어요 (기기 내 생성 · 서버 미전송)";
        }
      } catch (_) {
        if (gpsNote) {
          gpsNote.innerHTML = `<span class="chip warn">▲ 저장 실패</span> 잠시 후 다시 눌러 주세요.`;
        }
      } finally {
        savePhotoBtn.disabled = false;
        savePhotoBtn.textContent = "내 위치를 사진으로 저장";
      }
    });
  }
  onUserGPS((g) => {
    const gpsBtn = $("egGpsBtn"), gpsNote = $("egGpsNote");
    if (!gpsBtn || !gpsNote) return;
    gpsBtn.disabled = g.status === "loading";
    if (g.status === "loading") {
      lastGpsMatch = null;
      if (savePhotoBtn) savePhotoBtn.hidden = true;
      gpsBtn.textContent = "위치 확인 중…";
      gpsNote.textContent = "현재 위치 확인 중";
    } else if (g.status === "ok" && g.loc) {
      gpsBtn.textContent = "내 위치로 다시 찾기";
      const nearest = PARK_ZONE_REFS
        .map((r) => ({ ...r, dist: distMeters(g.loc.lat, g.loc.lng, r.lat, r.lng) }))
        .sort((a, b) => a.dist - b.dist)[0];
      if (nearest.dist <= 1200) {
        // GPS 확인 직후 자동으로 다음 단계로 넘어가지 않고 현재 화면에 머물러
        // 추천 구역(✓)과 '내 위치를 사진으로 저장' 버튼을 바로 사용할 수 있게 한다.
        if (g.source === "exitGate" || pick === null) selectZone(nearest.gate, false);
        const zoneLabel = nearest.gate === "other" ? "그 밖의 주차장" : `${GATE(nearest.gate)} 구역(${J.byEntry[nearest.gate].zones.join("·")})`;
        lastGpsMatch = {
          lat: g.loc.lat,
          lng: g.loc.lng,
          zoneLabel,
          nearestLabel: nearest.label,
        };
        if (savePhotoBtn) savePhotoBtn.hidden = false;
        gpsNote.innerHTML =
          `GPS 추천 구역 · ${zoneLabel} (사진 저장 후 아래 구역을 눌러 이동해요)`;
      } else {
        lastGpsMatch = null;
        if (savePhotoBtn) savePhotoBtn.hidden = true;
        gpsNote.innerHTML =
          "공원 밖 · 주차 구역 직접 선택";
      }
    } else if (g.status === "off") {
      lastGpsMatch = null;
      if (savePhotoBtn) savePhotoBtn.hidden = true;
      gpsBtn.textContent = "현재 위치(GPS)로 주차한 곳 찾기";
      gpsNote.textContent = "현재 위치 표시 해제";
    } else if (g.status === "denied" || g.status === "error" || g.status === "unsupported") {
      lastGpsMatch = null;
      if (savePhotoBtn) savePhotoBtn.hidden = true;
      gpsBtn.textContent = "현재 위치(GPS) 다시 확인";
      gpsNote.innerHTML = `<span class="chip warn">▲ 확인 안 됨</span> ${g.msg}`;
    }
  });

  function renderGate() {
    const out = $("egResult");
    if (!pick) return;

    if (pick === "other") {
      out.innerHTML = '<div class="eg-reco"><strong class="eg-gate">진입한 문으로 출차</strong><p>출구 통과 소요 시간 자료 없음</p></div>';
      return;
    }

    const entry = J.byEntry[pick];
    const history = gateTimeData?.byEntry?.[pick];
    const minutes = history?.minutes;
    const hasGateTimes = entry.options.every(({gate}) => Number.isFinite(minutes?.[gate]) && minutes[gate] >= 0);
    const direction = dirByKey[wayPick];
    const compareRoad = direction && entry.options.every(option => direction.byGate?.[option.gate]);
    const routes = entry.options.map(option => {
      const gate = option.gate;
      const parkDifference = gate === entry.best ? 0 : option.vs[entry.best].min;
      const road = compareRoad ? direction.byGate[gate] : null;
      const gateMinutes = hasGateTimes ? minutes[gate] : null;
      const score = gateMinutes ?? parkDifference;
      return {
        gate,
        path: road ? road.via : J.way[gate],
        gateMinutes,
        score: road ? +(score + road.roadMin).toFixed(1) : score,
      };
    }).sort((first, second) => first.score - second.score);

    // 문별 '약 N분'은 보이지 않는다(공연마다 ±10분쯤 달라 정밀하지 않음, 2026-11-29 주인 결정).
    // 순위와 '약 N분 더 소요'만 보이고, 차이가 closeMin(3분) 미만이면 '시간 차이 작음'.
    const closeMin = Number.isFinite(gateTimeData?.closeMin) ? gateTimeData.closeMin : 3;
    const gap = score => +(score - routes[0].score).toFixed(1);
    const clearBest = routes.length < 2 || gap(routes[1].score) >= closeMin;
    const cards = routes.map((route, index) => {
      const difference = gap(route.score);
      const close = difference < closeMin;
      const label = index === 0
        ? (clearBest ? "가장 빠름" : "시간 차이 작음")
        : (close ? "시간 차이 작음" : `${routes.filter(other => other.score < route.score).length + 1}순위`);   // 값이 같으면 같은 순위
      const detail = !close
        ? `<p class="exit-option-difference">가장 빠른 출구보다 약 ${Math.round(difference)}분 더 소요</p>`
        : (label === "시간 차이 작음" ? `<p class="exit-option-difference">출구 사이 차이 ${closeMin}분 미만</p>` : "");
      return `<li class="exit-option${close ? " is-recommended" : ""}">
        <div class="exit-option-header">
          <strong class="exit-option-name">${GATE(route.gate)}</strong>
          <span class="exit-option-rank">${label}</span>
        </div>
        ${detail}
        <p class="exit-option-route"><span>이동 경로</span><b>${route.path}</b></p>
      </li>`;
    });
    out.innerHTML = `<ul class="exit-options" aria-label="출구별 비교">${cards.join("")}</ul>`;   // '순위 기준' 접힌 설명은 뺌(2026-11-29 주인 결정)
  }

  // 날씨: 공연 시간대(시작 1시간 전 ~ 4시간 30분 뒤)에 비·눈 예보가 있는지만 한 줄로 알린다(/api/weather, 24시간 앞까지).
  // 예전의 '비·추위 때 출차가 몇 분 늦는지' 숫자는 뺌 — 다시 계산해 보니 지연이 아니었음(docs/weather_recheck.md, 2026-11-29 주인 결정).
  let wxAll = null, wxNow = null, wxSeq = 0;
  function show() {                                       // 고른 공연의 날짜·시작 시각
    const d = $("date") && $("date").value;
    const o = $("event") && $("event").selectedOptions[0];
    const m = o && o.textContent.match(/^(\d{1,2}:\d{2})\s+(.+?)\s+·/);
    return d && m ? { date: d, start: m[1], venue: m[2] } : null;
  }
  async function forecast(s) {
    if (!wxAll) {
      try {
        const r = await fetch("/api/weather");
        if (!r.ok) throw new Error(r.status);
        const body = await r.json();
        wxAll = body.hours || [];
        wxNow = body.now || null;                           // 지금 날씨(지난·진행 중 공연에 씀)
      } catch (_) { return null; }                        // 예보를 못 받으면 문구를 숨긴다
    }
    // 한국 시각 기준으로 시간대를 만든다. 이미 지난 시간(지금 시각이 속한 시간 포함)은 예보에 없으므로 세지 않는다.
    const base = Date.parse(s.date + "T00:00:00+09:00"), now = Date.now();
    const t0 = toMin(s.start) - 60, t1 = toMin(s.start) + 270;
    let need = 0, passed = 0;
    const hs = [];
    for (let m = t0; m <= t1; m += 60) {
      const at = base + Math.floor(m / 60) * 3600000;                 // 그 시간의 정각
      if (at <= now) { passed++; continue; }
      need++;
      const k = new Date(at + 9 * 3600000);                           // 한국 시각의 날짜·시
      const ds = `${k.getUTCFullYear()}-${String(k.getUTCMonth() + 1).padStart(2, "0")}-${String(k.getUTCDate()).padStart(2, "0")}`;
      const h = wxAll.find((x) => x.date === ds && x.hour === k.getUTCHours());
      if (h) hs.push(h);
    }
    // 지금 날씨: 공연 시간대가 다 지났거나(over) 진행 중일 때 쓴다. 종류를 모르면 null.
    const nowType = wxNow && wxNow.type ? wxNow.type : null;
    const nowKind = !nowType ? null : nowType === "없음" ? "" : /눈/.test(nowType) ? (/비/.test(nowType) ? "비나 눈이" : "눈이") : "비가";
    if (!need) return { over: true, nowKind };                         // 공연 시간대가 다 지남
    if (passed && nowKind) return { nowWet: true, nowKind };           // 공연 시간대 안이고 지금 비·눈이 옴
    const wet = hs.filter((h) => (h.type && h.type !== "없음") || (h.precip || 0) >= 0.5);
    const snow = wet.some((h) => /눈/.test(h.type || "")), rain = wet.some((h) => !/눈/.test(h.type || "") || /비/.test(h.type || ""));
    return { wet: wet.length > 0, kind: snow && rain ? "비나 눈" : snow ? "눈" : "비", complete: hs.length === need };
  }
  async function renderWx() {
    const box = $("egWeather"), mine = ++wxSeq;
    const s = show();
    const f = s ? await forecast(s) : null;
    if (mine !== wxSeq) return;
    let txt = "";
    if (f && f.over) txt = f.nowKind == null ? "" : f.nowKind ? `지금 ${f.nowKind} 오고 있어요.` : "지금은 비가 오지 않아요.";   // 지난 공연은 지금 날씨로
    else if (f && f.nowWet) txt = `지금 ${f.nowKind} 오고 있어요.`;
    else if (f && f.wet) txt = `공연 시간대에 ${f.kind} 예보가 있어요.`;
    else if (f && f.complete) txt = "공연 시간대에 비 예보가 없어요.";
    else if (f) txt = "공연 시간대 날씨 예보는 공연 하루 전부터 볼 수 있어요.";
    box.textContent = txt;
    box.hidden = !txt;
  }
  $("date").addEventListener("change", () => setTimeout(renderWx, 0));
  $("event").addEventListener("change", renderWx);


  $("egSrc").innerHTML = `출처: ${J.source}. 방법: ${J.method}. KSPO DOME 공연 ${J.shows}회, 관객 차 ${J.cars.toLocaleString()}대. ` +
    `주차한 곳은 기록에 없어 들어온 문으로 대신했어요(공식 주차 안내의 문별 주차 구역). ` +
    (D ? `가는 방면별 둘레 도로: ${D.source}(공연 ${D.shows.length}회 출차 시간대·5분 간격 ${D.snapshots}회 수집, 상용 길찾기 API 호출 없음). ` : "") +
    (J.weather.afterEnd ? `공연 종료 후 출차 시간: ${J.weather.afterEnd.source}. ` : "") +
    `날씨: ${J.weatherSource}, 공연 ${J.weather.shows}회(${J.weather.period}). 계산일 ${J.built}. ` +
    `<a href="data-guide.html">데이터 설명 보기</a>`;
  renderGate();
  let tries = 0;
  const t = setInterval(() => { if ($("event").value || ++tries > 40) { clearInterval(t); renderWx(); } }, 250);
})();
