// Fonction serverless Vercel : marché BTC-EUR pour le Plan Bitcoin.
// Same-origin (/api/btc), sans clé. Réponse : { price, ma, mayer, ath, athAt } (ma = moyenne des MA_DAYS = 300 dernières clôtures).
// Bougies quotidiennes Coinbase Exchange (300 max par appel) : toute l'histoire
// BTC-EUR (depuis avril 2015) pour l'ATH, les 300 dernières pour la moyenne de la jauge. Le cours
// spot Coinbase remplace la dernière clôture s'il répond. Cache CDN 6 h.

import { marketFromCandles, historyFromCandles } from '../src/btcplan.js';

const DAY = 86400;
const WINDOW = 300 * DAY;
const START = Date.UTC(2015, 3, 1) / 1000;
const HEADERS = { Accept: 'application/json', 'User-Agent': 'nexus-budget' };

const fetchWindow = async (start, end) => {
  const url = 'https://api.exchange.coinbase.com/products/BTC-EUR/candles?granularity=86400'
    + `&start=${new Date(start * 1000).toISOString()}&end=${new Date(end * 1000).toISOString()}`;
  const r = await fetch(url, { headers: HEADERS });
  if (!r.ok) throw new Error(`candles ${r.status}`);
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error('candles: format');
  return j;
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const now = Math.floor(Date.now() / 1000);

  // Fenêtres du plus récent au plus ancien ; la plus récente est indispensable (moyenne de la jauge).
  const windows = [];
  for (let end = now; end > START; end -= WINDOW) windows.push([Math.max(START, end - WINDOW), end]);

  const candles = [];
  try {
    candles.push(...await fetchWindow(...windows[0]));
  } catch {
    return res.status(502).json({ error: 'Coinbase indisponible' });
  }
  // Le reste par lots de 4 (limite publique Coinbase). Une fenêtre manquante pourrait
  // cacher le vrai ATH (et réarmer à tort les renforts) : tout ou rien, sans cache.
  try {
    for (let i = 1; i < windows.length; i += 4) {
      const batch = await Promise.all(windows.slice(i, i + 4).map(w => fetchWindow(...w)));
      batch.forEach(b => candles.push(...b));
    }
  } catch {
    return res.status(502).json({ error: 'Historique Coinbase incomplet' });
  }

  const market = marketFromCandles(candles);
  // Historique du graphe (?days=, défaut 365) : [date, clôture, jauge du jour].
  const days = Math.min(5000, Math.max(30, Number.parseInt((req.query && req.query.days) || '365', 10) || 365));
  market.history = historyFromCandles(candles, days);
  try {
    const r = await fetch('https://api.coinbase.com/v2/prices/BTC-EUR/spot', { headers: HEADERS });
    const p = r.ok ? Number.parseFloat((await r.json())?.data?.amount) : NaN;
    if (Number.isFinite(p)) {
      market.price = p;
      market.mayer = market.ma ? p / market.ma : null;
    }
  } catch {
    /* repli sur la dernière clôture */
  }

  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=86400');
  return res.status(200).json(market);
}
