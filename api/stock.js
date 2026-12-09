// Fonction serverless Vercel : marché du DCA Bourse (onglet Bourse).
// Same-origin (/api/stock?days=…), sans clé. Source : API chart de Yahoo Finance.
//  - fonds Bourso Monde (Yahoo 0P0001US9F.F) : VL quotidiennes, pour prixer les ordres ;
//  - indice MSCI World via l'ETF Amundi CW8 (CW8.PA, EUR, depuis 2009) : plus haut
//    historique et baisse depuis ce plus haut, pour les paliers de krach.
// Réponse : { fund: { price, at, history: [[date, vl]] },
//             index: { price, ath, athAt, drawdown, history: [[date, close, drawdown]] } }.
// Cache CDN 6 h.

const FUND = '0P0001US9F.F';
const INDEX = 'CW8.PA';
const START = 1230768000; // 01/01/2009

const series = async (symbol, from) => {
  const now = Math.floor(Date.now() / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?period1=${from}&period2=${now + 86400}&interval=1d`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'application/json' } });
  if (!r.ok) throw new Error(`${symbol} ${r.status}`);
  const res = (await r.json())?.chart?.result?.[0];
  const ts = res?.timestamp || [];
  const closes = res?.indicators?.quote?.[0]?.close || [];
  const out = [];
  ts.forEach((t, i) => {
    const c = closes[i];
    if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) return;
    // Date de cotation à Paris (les horodatages Yahoo sont à l'ouverture, heure locale du marché).
    const d = new Date((t + 7200) * 1000).toISOString().slice(0, 10);
    if (out.length && out[out.length - 1][0] === d) out[out.length - 1] = [d, c];
    else out.push([d, c]);
  });
  if (!out.length) throw new Error(`${symbol} vide`);
  return out;
};

const r4 = (n) => Math.round(n * 10000) / 10000;

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const days = Math.min(7000, Math.max(30, Number.parseInt(req.query?.days, 10) || 400));
  const cut = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  try {
    const [fund, index] = await Promise.all([series(FUND, START), series(INDEX, START)]);
    let ath = 0, athAt = null;
    const idx = index.map(([d, c]) => {
      if (c > ath) { ath = c; athAt = d; }
      return [d, r4(c), r4(1 - c / ath)];
    });
    const lastF = fund[fund.length - 1], lastI = idx[idx.length - 1];
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=86400');
    return res.status(200).json({
      fund: { price: r4(lastF[1]), at: lastF[0], history: fund.filter(h => h[0] >= cut).map(([d, v]) => [d, r4(v)]) },
      index: { price: lastI[1], ath: r4(ath), athAt, drawdown: lastI[2], history: idx.filter(h => h[0] >= cut) },
    });
  } catch (e) {
    return res.status(502).json({ error: String(e?.message || e) });
  }
}
