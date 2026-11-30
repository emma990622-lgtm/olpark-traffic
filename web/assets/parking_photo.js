// 내 주차 위치 PNG 카드 생성·저장 (100% 브라우저 메모리 내 처리, 서버 전송·localStorage 미사용)
// 입력 데이터: web/data/park_card_geom.json (scripts/39_build_park_card_geom.py 생성)
(function () {
  const GATES = [
    { id: "북2", name: "북2문", lat: 37.52385, lng: 127.12795 },
    { id: "동2", name: "동2문", lat: 37.51585, lng: 127.13068 },
    { id: "남2", name: "남2문", lat: 37.51405, lng: 127.12282 },
  ];

  // 기본 포커스 영역(올림픽공원 동·남·북 핵심 공연장·주차장). 서측 주차장일 때는 자동 확장
  const BASE_BOUNDS = { minLng: 127.1205, maxLng: 127.1322, minLat: 37.5126, maxLat: 37.5248 };
  const MAP_RECT = { x: 36, y: 148, w: 648, h: 494 };

  const PRIMARY_BLDS = new Set(["KSPO DOME", "핸드볼경기장", "올림픽홀", "우리금융아트홀"]);
  const LABEL_MAP = {
    "KSPO DOME": "KSPO DOME",
    "핸드볼경기장": "핸드볼경기장",
    "올림픽홀": "올림픽홀",
    "우리금융아트홀": "우리금융아트홀",
    "올림픽수영장": "수영장",
    "올림픽테니스장": "테니스장",
    "올림픽벨로드롬": "벨로드롬",
    "소마미술관": "소마미술관",
  };

  let _geomCache = null;
  let _graphCache = null;

  function calcDist(lat1, lng1, lat2, lng2) {
    if (typeof distMeters === "function") return distMeters(lat1, lng1, lat2, lng2);
    const R = 6371000;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  async function ensureGeom() {
    if (_geomCache && _graphCache) return { geom: _geomCache, graph: _graphCache };
    const geom = await loadJSON("park_card_geom.json");
    const nodes = [];
    const adj = [];
    const getOrAdd = (lng, lat) => {
      for (let i = 0; i < nodes.length; i++) {
        if (calcDist(nodes[i][1], nodes[i][0], lat, lng) < 22) return i;
      }
      const idx = nodes.length;
      nodes.push([lng, lat]);
      adj.push([]);
      return idx;
    };
    (geom.park || []).forEach((way) => {
      if (!way || way.length < 2) return;
      const pts = [way[0]];
      for (let k = 0; k < way.length - 1; k++) {
        const a = way[k], b = way[k + 1];
        const d = calcDist(a[1], a[0], b[1], b[0]);
        const steps = Math.max(1, Math.floor(d / 35));
        for (let s = 1; s <= steps; s++) {
          pts.push([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps]);
        }
      }
      for (let k = 0; k < pts.length - 1; k++) {
        const u = getOrAdd(pts[k][0], pts[k][1]);
        const v = getOrAdd(pts[k + 1][0], pts[k + 1][1]);
        if (u !== v) {
          const d = calcDist(nodes[u][1], nodes[u][0], nodes[v][1], nodes[v][0]);
          adj[u].push([v, d]);
          adj[v].push([u, d]);
        }
      }
    });
    _geomCache = geom;
    _graphCache = { nodes, adj };
    return { geom, graph: _graphCache };
  }

  function snapToParkRoad(geom, lng, lat) {
    let best = { lng, lat, dist: Infinity };
    (geom.park || []).forEach((way) => {
      for (let k = 0; k < way.length - 1; k++) {
        const [ax, ay] = way[k], [bx, by] = way[k + 1];
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? ((lng - ax) * dx + (lat - ay) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = ax + t * dx, py = ay + t * dy;
        const d = calcDist(lat, lng, py, px);
        if (d < best.dist) best = { lng: px, lat: py, dist: d };
      }
    });
    return best;
  }

  function shortestRoadPath(graph, startLng, startLat, targetLng, targetLat) {
    const { nodes, adj } = graph;
    if (!nodes.length) return null;
    const nearest = (lng, lat) => {
      let bestI = 0, bestD = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        const d = calcDist(lat, lng, nodes[i][1], nodes[i][0]);
        if (d < bestD) { bestD = d; bestI = i; }
      }
      return bestI;
    };
    const s = nearest(startLng, startLat);
    const t = nearest(targetLng, targetLat);
    const dist = new Float64Array(nodes.length).fill(Infinity);
    const prev = new Int32Array(nodes.length).fill(-1);
    const vis = new Uint8Array(nodes.length);
    dist[s] = 0;
    for (let iter = 0; iter < nodes.length; iter++) {
      let u = -1, best = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        if (!vis[i] && dist[i] < best) { best = dist[i]; u = i; }
      }
      if (u === -1 || u === t) break;
      vis[u] = 1;
      for (const [v, w] of adj[u]) {
        if (dist[u] + w < dist[v]) {
          dist[v] = dist[u] + w;
          prev[v] = u;
        }
      }
    }
    if (!isFinite(dist[t])) return null;
    const pts = [];
    for (let cur = t; cur !== -1; cur = prev[cur]) pts.push(nodes[cur]);
    pts.reverse();
    return { pts, meters: Math.round(dist[t]) };
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function renderCardCanvas(geom, graph, opts) {
    const snapped = snapToParkRoad(geom, opts.lng, opts.lat);
    const uxLng = snapped.dist <= 90 ? snapped.lng : opts.lng;
    const uxLat = snapped.dist <= 90 ? snapped.lat : opts.lat;

    // 서측 주차장 등 기본 범위 밖이면 지도가 핀을 포함하도록 여백 확장
    const bounds = {
      minLng: Math.min(BASE_BOUNDS.minLng, uxLng - 0.0018),
      maxLng: Math.max(BASE_BOUNDS.maxLng, uxLng + 0.0018),
      minLat: Math.min(BASE_BOUNDS.minLat, uxLat - 0.0015),
      maxLat: Math.max(BASE_BOUNDS.maxLat, uxLat + 0.0015),
    };
    const project = (lng, lat) => [
      MAP_RECT.x + ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * MAP_RECT.w,
      MAP_RECT.y + ((bounds.maxLat - lat) / (bounds.maxLat - bounds.minLat)) * MAP_RECT.h,
    ];

    const gateRoutes = GATES.map((g) => {
      const route = shortestRoadPath(graph, uxLng, uxLat, g.lng, g.lat);
      const meters = route ? route.meters : Math.round(calcDist(uxLat, uxLng, g.lat, g.lng));
      return { ...g, route, meters };
    });
    const chosenGate = [...gateRoutes].sort((a, b) => a.meters - b.meters)[0];

    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const timeStr = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const fileStamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 860;
    const ctx = canvas.getContext("2d");
    const fontBase = "'Spoqa Han Sans Neo','Pretendard Variable','Noto Sans KR','Malgun Gothic',sans-serif";

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, 720, 860);

    // 1. 상단 브랜드 헤더 (#292F54)
    ctx.fillStyle = "#292F54";
    ctx.fillRect(0, 0, 720, 124);

    ctx.fillStyle = "#B8BDD0";
    ctx.font = `600 17px ${fontBase}`;
    ctx.fillText("ALL PARK  ·  올림픽공원 내 주차 위치 카드", 36, 42);

    ctx.fillStyle = "#FFFFFF";
    ctx.font = `700 30px ${fontBase}`;
    const titleText = opts.nearestLabel ? `${opts.nearestLabel} 부근` : "올림픽공원 내 주차 위치";
    ctx.fillText(titleText, 36, 84);

    ctx.fillStyle = "#D4D8E8";
    ctx.font = `400 16px ${fontBase}`;
    const subText = opts.zoneLabel ? `확인 시각 ${timeStr}  ·  ${opts.zoneLabel}` : `확인 시각 ${timeStr}`;
    ctx.fillText(subText, 36, 110);

    // 2. 평면 공원 지도 (공원 내부 차도 + 실측 건물 12동, 보행로 점선·GPS 오차 원 없음)
    ctx.save();
    roundRect(ctx, MAP_RECT.x, MAP_RECT.y, MAP_RECT.w, MAP_RECT.h, 16);
    ctx.fillStyle = "#F1F5F9";
    ctx.fill();
    ctx.strokeStyle = "#CBD5E1";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.clip();

    const parkPoly = [
      [127.1162, 37.5166], [127.1228, 37.5140], [127.1280, 37.5120],
      [127.1307, 37.5158], [127.1317, 37.5174], [127.1325, 37.5218],
      [127.1286, 37.5237], [127.1230, 37.5260], [127.1176, 37.5254],
    ];
    ctx.beginPath();
    parkPoly.forEach(([lng, lat], idx) => {
      const [x, y] = project(lng, lat);
      if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = "#E4F1E5";
    ctx.fill();

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    (geom.major || []).forEach((way) => {
      ctx.beginPath();
      way.forEach(([lng, lat], idx) => {
        const [x, y] = project(lng, lat);
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#94A3B8";
      ctx.lineWidth = 10;
      ctx.stroke();
      ctx.strokeStyle = "#E2E8F0";
      ctx.lineWidth = 6;
      ctx.stroke();
    });

    (geom.park || []).forEach((way) => {
      ctx.beginPath();
      way.forEach(([lng, lat], idx) => {
        const [x, y] = project(lng, lat);
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#94A3B8";
      ctx.lineWidth = 7;
      ctx.stroke();
    });
    (geom.park || []).forEach((way) => {
      ctx.beginPath();
      way.forEach(([lng, lat], idx) => {
        const [x, y] = project(lng, lat);
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 4.5;
      ctx.stroke();
    });

    (geom.blds || []).forEach((b) => {
      if (!b.pts || b.pts.length < 3) return;
      ctx.beginPath();
      let sx = 0, sy = 0;
      b.pts.forEach(([lng, lat], idx) => {
        const [x, y] = project(lng, lat);
        sx += x; sy += y;
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
      const isPrimary = PRIMARY_BLDS.has(b.name);
      ctx.fillStyle = b.name === "KSPO DOME" ? "#D5D9EE" : (isPrimary ? "#E6E9F5" : "#CBD5E1");
      ctx.fill();
      ctx.strokeStyle = b.name === "KSPO DOME" ? "#292F54" : (isPrimary ? "#535B85" : "#64748B");
      ctx.lineWidth = isPrimary ? 2.2 : 1.4;
      ctx.stroke();

      if (LABEL_MAP[b.name]) {
        const cx = sx / b.pts.length, cy = sy / b.pts.length;
        ctx.font = b.name === "KSPO DOME" ? `700 13px ${fontBase}` : `600 11.5px ${fontBase}`;
        ctx.textAlign = "center";
        ctx.fillStyle = "#202334";
        ctx.fillText(LABEL_MAP[b.name], cx, cy + 4);
      }
    });

    const [ux, uy] = project(uxLng, uxLat);
    if (chosenGate && chosenGate.route && chosenGate.route.pts.length > 1) {
      ctx.beginPath();
      ctx.moveTo(ux, uy);
      chosenGate.route.pts.forEach(([lng, lat]) => {
        const [x, y] = project(lng, lat);
        ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.strokeStyle = "#292F54";
      ctx.lineWidth = 4.5;
      ctx.stroke();
    }

    GATES.forEach((g) => {
      const [x, y] = project(g.lng, g.lat);
      const isChosen = chosenGate && g.id === chosenGate.id;
      roundRect(ctx, x - 34, y - 14, 68, 28, 14);
      ctx.fillStyle = isChosen ? "#292F54" : "#4E5261";
      ctx.fill();
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.font = `700 14px ${fontBase}`;
      ctx.fillStyle = "#FFFFFF";
      ctx.textAlign = "center";
      ctx.fillText(g.name, x, y + 5);
    });

    // 내 주차 위치 핀
    ctx.beginPath();
    ctx.arc(ux, uy, 12, 0, Math.PI * 2);
    ctx.fillStyle = "#DC2626";
    ctx.fill();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 3.5;
    ctx.stroke();

    const tagW = 124, tagH = 30;
    const tagX = Math.max(MAP_RECT.x + 10, Math.min(MAP_RECT.x + MAP_RECT.w - tagW - 10, ux - tagW / 2));
    const tagY = uy - 48 < MAP_RECT.y + 8 ? uy + 18 : uy - 48;
    roundRect(ctx, tagX, tagY, tagW, tagH, 8);
    ctx.fillStyle = "#DC2626";
    ctx.fill();
    ctx.font = `700 14px ${fontBase}`;
    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.fillText("● 내 주차 위치", tagX + tagW / 2, tagY + 20);

    // 지도 범례
    roundRect(ctx, MAP_RECT.x + 12, MAP_RECT.y + MAP_RECT.h - 38, 224, 26, 6);
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.fill();
    ctx.textAlign = "left";
    ctx.font = `600 12px ${fontBase}`;
    ctx.fillStyle = "#334155";
    ctx.fillText("● 내 주차   ━━ 출구 도로 경로", MAP_RECT.x + 22, MAP_RECT.y + MAP_RECT.h - 20);

    ctx.restore();

    // 3. 하단 요약 박스
    ctx.textAlign = "left";
    roundRect(ctx, 36, 660, 648, 128, 12);
    ctx.fillStyle = "#F6F7F9";
    ctx.fill();
    ctx.strokeStyle = "#E2E3E9";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.font = `600 15px ${fontBase}`;
    ctx.fillStyle = "#626674";
    ctx.fillText("공원 내 확인 위치", 56, 690);
    ctx.fillText("가장 가까운 출구 (내부 도로 기준)", 378, 690);

    ctx.font = `700 22px ${fontBase}`;
    ctx.fillStyle = "#202334";
    ctx.fillText(opts.nearestLabel || opts.zoneLabel || "올림픽공원 내부", 56, 722);

    ctx.fillStyle = "#292F54";
    ctx.fillText(`${chosenGate.name} · 약 ${chosenGate.meters}m`, 378, 722);

    const distSummary = gateRoutes.map((g) => `${g.name} ${g.meters}m`).join("  ·  ");
    ctx.font = `500 14.5px ${fontBase}`;
    ctx.fillStyle = "#4E5261";
    ctx.fillText(`출구별 공원 내부 도로 거리:  ${distSummary}`, 56, 766);

    // 4. 개인정보·출처 안내
    ctx.font = `400 13px ${fontBase}`;
    ctx.fillStyle = "#626674";
    ctx.fillText("• 본 이미지는 내 기기에서만 생성되며 서버·브라우저 저장소에 위치가 저장되지 않습니다.", 36, 818);
    ctx.fillText("• 공원 도로·건물: 국토부 GIS건물통합정보 · OpenStreetMap · 서울시 도시데이터 · ALL PARK", 36, 838);

    return { canvas, filename: `allpark-parking-${fileStamp}.png` };
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("이미지 생성 실패"))), "image/png");
    });
  }

  async function saveParkingLocationPhoto(opts) {
    const { geom, graph } = await ensureGeom();
    const { canvas, filename } = renderCardCanvas(geom, graph, opts);
    const blob = await canvasToBlob(canvas);

    // 모바일(iOS·Android) 공유 시트 지원 시 앨범 저장/공유 우선 실행
    const isCoarsePointer = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (isCoarsePointer && typeof navigator !== "undefined" && navigator.share && typeof File !== "undefined") {
      try {
        const file = new File([blob], filename, { type: "image/png" });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: "ALL PARK 내 주차 위치" });
          return { ok: true, method: "share", filename };
        }
      } catch (err) {
        if (err && err.name === "AbortError") {
          return { ok: false, canceled: true, filename };
        }
        // 공유 실패 시 일반 다운로드로 자동 대체
      }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { ok: true, method: "download", filename };
  }

  window.saveParkingLocationPhoto = saveParkingLocationPhoto;
})();
