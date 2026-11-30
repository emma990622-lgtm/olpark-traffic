// GET /api/parking
// 올림픽공원 실시간 주차 합계(한국체육산업개발 parkingorsApi.do) 중계
// (초기 환승주차 시제품용 서울시 GetParkingInfo 호출은 2026-11-30 화면 미사용 정리로 제거)
const { getJSON, send, nowKST } = require("./_util");

const KSPO = "https://www.ksponco.or.kr/online/main/parkingorsApi.do?apiKey=PARKING21803504";

module.exports = async (req, res) => {
  const out = { time: nowKST(), kspo: null, lots: [], errors: [] };

  try {
    const p = await getJSON(KSPO);
    const x = Array.isArray(p) ? p[0] : p;
    out.kspo = { parking_sum: x && x.parking_sum != null ? Number(x.parking_sum) : null };
  } catch (e) {
    out.errors.push("kspo: " + e.message);
  }

  send(res, 200, out, 120);   // 2분 동안 같은 값 공유
};
