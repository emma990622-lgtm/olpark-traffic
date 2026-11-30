"""
내 주차 위치 PNG 카드용 경량 공원 내부 도로·건축물 평면 데이터 생성.
외부 API 키 없이 저장소 안의 가공 데이터만으로 재실행 가능하다.

입력:
  - data/processed/osm_park_paths_raw.json (OpenStreetMap 둘레 간선·공원 내부 차도)
  - web/data/links.json (서울시 실시간 도시데이터 — 양재대로·강동대로 사이길 내부 연결도로)
  - web/data/buildings_3d.geojson (국토교통부 GIS건물통합정보 올림픽공원 주요 12동 실측 도형)

출력:
  - web/data/park_card_geom.json
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BOUNDS = (127.1195, 37.5122, 127.1322, 37.5248)  # minLng, minLat, maxLng, maxLat

TARGET_BUILDINGS = {
    "KSPO DOME",
    "핸드볼경기장",
    "올림픽홀",
    "우리금융아트홀",
    "올림픽수영장",
    "올림픽테니스장",
    "올림픽벨로드롬",
    "소마미술관",
    "국민체력센터Ⅰ",
    "국민체력센터 II",
    "편익시설C",
    "편익시설A-3",
}


def in_box(coord):
    return (
        BOUNDS[0] - 0.002 <= coord[0] <= BOUNDS[2] + 0.002
        and BOUNDS[1] - 0.002 <= coord[1] <= BOUNDS[3] + 0.002
    )


def main():
    osm = json.loads((ROOT / "data" / "processed" / "osm_park_paths_raw.json").read_text(encoding="utf-8"))
    major_roads, park_roads = [], []
    for item in osm:
        cls = item.get("props", {}).get("class")
        coords = item.get("coords", [])
        if len(coords) < 2 or not any(in_box(c) for c in coords):
            continue
        pts = [[round(c[0], 5), round(c[1], 5)] for c in coords]
        if cls in ("primary", "secondary", "tertiary"):
            major_roads.append(pts)
        elif cls in ("minor", "service"):
            park_roads.append(pts)

    links = json.loads((ROOT / "web" / "data" / "links.json").read_text(encoding="utf-8"))
    for lnk in links:
        if "사이길" in lnk.get("road", ""):
            a, b = lnk["a"], lnk["b"]
            park_roads.append([[round(a[0], 5), round(a[1], 5)], [round(b[0], 5), round(b[1], 5)]])

    bdata = json.loads((ROOT / "web" / "data" / "buildings_3d.geojson").read_text(encoding="utf-8"))
    blds = []
    for feat in bdata.get("features", []):
        name = (feat.get("properties") or {}).get("name") or ""
        if name not in TARGET_BUILDINGS:
            continue
        geom = feat.get("geometry") or {}
        if geom.get("type") == "Polygon":
            ring = geom["coordinates"][0]
        elif geom.get("type") == "MultiPolygon":
            ring = geom["coordinates"][0][0]
        else:
            continue
        step = max(1, len(ring) // 36)
        pts = [[round(c[0], 5), round(c[1], 5)] for c in ring[::step]]
        blds.append({"name": name, "pts": pts})

    out = {
        "source": "국토교통부 GIS건물통합정보(AL_D010) · OpenStreetMap 공원 내부 차도 · 서울시 실시간 도시데이터(OA-21285)",
        "major": major_roads,
        "park": park_roads,
        "blds": blds,
    }
    dest = ROOT / "web" / "data" / "park_card_geom.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"저장 완료: {dest.name} (간선 {len(major_roads)}, 내부차도 {len(park_roads)}, 건물 {len(blds)}, {dest.stat().st_size}B)")


if __name__ == "__main__":
    main()
