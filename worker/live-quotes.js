// 매크로 보드 실시간 지수 중계 (Cloudflare Worker)
//
// 브라우저는 Yahoo 를 직접 부를 수 없어서(CORS 미허용) 이 Worker 가 대신 받아 넘겨준다.
// 배포: Cloudflare 대시보드 ▸ Workers & Pages ▸ Create ▸ Worker ▸ 이 파일 내용을 붙여 넣고 Deploy.
//
// 응답 예: GET /  →
//   {"quotes":{"spx":{"price":6990.1,"prev":6984.6,"date":"2026-12-15","time":"2026-12-15T21:05:00Z"}, ...}}

const SYMBOLS = { spx: "^GSPC", ndx: "^IXIC", kospi: "^KS11", kosdaq: "^KQ11" };

// 이 Worker 를 부를 수 있는 페이지. "null" 은 index.html 을 파일로 직접 열어 시험할 때.
const ALLOWED = ["https://shinkichong.github.io", "null"];

async function quote(sym) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=5m`;
  const r = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
    cf: { cacheTtl: 30, cacheEverything: true },   // 30초 안의 반복 접속은 Yahoo 를 다시 부르지 않는다
  });
  if (!r.ok) throw new Error(`${sym} HTTP ${r.status}`);
  const m = (await r.json()).chart.result[0].meta;
  const t = m.regularMarketTime;
  return {
    price: m.regularMarketPrice,
    prev: m.chartPreviousClose ?? m.previousClose ?? null,
    // 거래소 현지 날짜 — 대시보드의 일별 데이터 날짜와 같은 기준
    date: new Date((t + (m.gmtoffset || 0)) * 1000).toISOString().slice(0, 10),
    time: new Date(t * 1000).toISOString(),
  };
}

// 코스피·코스닥은 네이버 증권(지연 없음)을 먼저 쓰고, 실패하면 Yahoo(약 10~20분 지연)로 떨어진다.
const NAVER = { kospi: "KOSPI", kosdaq: "KOSDAQ" };

async function naverQuote(code) {
  const r = await fetch(`https://polling.finance.naver.com/api/realtime/domestic/index/${code}`, {
    headers: { "User-Agent": "Mozilla/5.0" },
    cf: { cacheTtl: 15, cacheEverything: true },
  });
  if (!r.ok) throw new Error(`naver ${code} HTTP ${r.status}`);
  const d = (await r.json()).datas[0];
  const price = Number(d.closePriceRaw), diff = Number(d.compareToPreviousClosePriceRaw);
  if (!Number.isFinite(price)) throw new Error(`naver ${code} 값 없음`);
  return {
    price,
    prev: Number.isFinite(diff) ? +(price - diff).toFixed(2) : null,
    date: d.localTradedAt.slice(0, 10),                 // "2026-12-15T10:07:52+09:00" → 현지 날짜
    time: new Date(d.localTradedAt).toISOString(),
    source: "naver",
  };
}

export default {
  async fetch(req) {
    const origin = req.headers.get("Origin") || "";
    const cors = ALLOWED.includes(origin) ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" } : {};
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const quotes = {};
    await Promise.all(Object.entries(SYMBOLS).map(async ([key, sym]) => {
      if (NAVER[key]) {
        try { quotes[key] = await naverQuote(NAVER[key]); return; } catch (_) { /* Yahoo 로 */ }
      }
      try { quotes[key] = { ...(await quote(sym)), source: "yahoo" }; }
      catch (e) { quotes[key] = { error: String(e.message || e) }; }
    }));
    return new Response(JSON.stringify({ quotes, fetched_at: new Date().toISOString() }), {
      headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  },
};
