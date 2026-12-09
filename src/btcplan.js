// Plan Bitcoin : DCA modulé par la jauge (Mayer Multiple = cours ÷ MM200 jours),
// renforts par paliers de baisse depuis le plus haut historique (ATH), prises de
// profit par multiples du PRU. Règles écrites à froid (spec 2026-12-09) : les seuils
// sont des constantes ici, volontairement NON modifiables depuis l'app.
// Aucune dépendance React : testable par `npm test` (node:test).
//
// Forme du plan (rangé dans la ligne BTC de savings_accounts, clé `plan`) :
// { pru, dcaBase, reserve, soldQty, market, months: { 'YYYY-MM': { zone, planned, eur, btc } },
//   cycle: { ath, buyDone: [dd], buyBase, sellDone: [mult], sellBase } }

// Zones de la jauge : borne haute exclusive, multiplicateur du DCA de base.
export const ZONES = [
  { id: 'soldes', label: 'Soldes', max: 0.8, mult: 1.5 },
  { id: 'normal', label: 'Normal', max: 1.3, mult: 1 },
  { id: 'cher', label: 'Cher', max: 1.8, mult: 0.5 },
  { id: 'euphorie', label: 'Euphorie', max: Infinity, mult: 0 },
];
// Renforts : baisse depuis l'ATH du cycle → part de la réserve photographiée au 1er
// renfort (null = toute la réserve restante).
export const BUY_TIERS = [
  { dd: 0.40, share: 0.25 },
  { dd: 0.55, share: 0.35 },
  { dd: 0.70, share: null },
];
// Réserve vide : renfort conseillé « de ta poche », en mois de DCA de base par palier.
export const POCKET_MONTHS = { 0.40: 1, 0.55: 2, 0.70: 3 };
export const SELL_TIERS = [2, 3, 5];   // multiples du PRU
export const SELL_MIN_MAYER = 1.3;     // la jauge doit aussi être en zone Cher ou au-delà
export const SELL_SHARE = 1 / 3;       // part de la part active (photographiée) vendue par palier
export const SELL_RESET_MULT = 1.5;    // sous 1,5 × PRU, les paliers de profit se réarment
export const VAULT_SHARE = 0.5;        // coffre = 50 % de tout ce qui a été accumulé
export const KEPT_TOLERANCE = 0.10;    // mois « tenu » : ±10 % du montant conseillé

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const zoneFor = (mayer) => {
  if (mayer == null || !Number.isFinite(mayer)) return null;
  return ZONES.find(z => mayer < z.max);
};

// Bougies Coinbase : [time(s), low, high, open, close, volume], ordre quelconque.
export const marketFromCandles = (candles) => {
  const sorted = [...candles].sort((a, b) => b[0] - a[0]);
  const price = sorted.length ? sorted[0][4] : null;
  const ma200 = sorted.length >= 200 ? sorted.slice(0, 200).reduce((s, c) => s + c[4], 0) / 200 : null;
  let top = null;
  for (const c of sorted) if (!top || c[2] > top[2]) top = c;
  return {
    price,
    ma200,
    mayer: ma200 ? price / ma200 : null,
    ath: top ? top[2] : null,
    athAt: top ? new Date(top[0] * 1000).toISOString().slice(0, 10) : null,
  };
};

export const marketOrCache = (live, plan) => (live
  ? { market: live, stale: false }
  : { market: plan?.market ?? null, stale: true });

// Remise à zéro des cycles : nouvel ATH → renforts réarmés ; cours < 1,5 × PRU →
// profits réarmés. Même référence si rien ne change (pas d'écriture inutile).
export const syncCycle = (plan, market) => {
  if (!plan || !market) return plan;
  let cycle = plan.cycle || {};
  const ath = num(market.ath);
  if (ath > 0 && cycle.ath == null) cycle = { ...cycle, ath };
  else if (ath > num(cycle.ath)) cycle = { ...cycle, ath, buyDone: [], buyBase: null };
  const pru = num(plan.pru);
  if (pru > 0 && num(market.price) < SELL_RESET_MULT * pru && ((cycle.sellDone || []).length || cycle.sellBase != null)) {
    cycle = { ...cycle, sellDone: [], sellBase: null };
  }
  return cycle === plan.cycle ? plan : { ...plan, cycle };
};

export const pockets = (qty, plan) => {
  const q = Math.max(0, num(qty));
  const vault = (q + num(plan?.soldQty)) * VAULT_SHARE;
  return { vault, active: Math.max(0, q - vault) };
};

export const weightedPru = (qty, pru, btc, eur) => {
  const total = num(qty) + num(btc);
  if (total <= 0) return num(pru);
  // PRU inconnu (0) sur des BTC déjà détenus : on ne fabrique pas un faux PRU.
  if (num(pru) <= 0 && num(qty) > 0) return 0;
  return Math.round(((num(qty) * num(pru) + num(eur)) / total) * 100) / 100;
};

export const monthAdvice = (plan, market) => {
  const zone = zoneFor(market?.mayer);
  return { zone, amount: Math.round(num(plan?.dcaBase) * (zone ? zone.mult : 1)) };
};

export const buyTiers = (plan, market) => {
  const p = syncCycle(plan, market);
  const ath = num(p?.cycle?.ath);
  const dd = ath > 0 ? 1 - num(market?.price) / ath : 0;
  const reserve = Math.max(0, num(p?.reserve));
  const base = p?.cycle?.buyBase ?? reserve;
  const done = p?.cycle?.buyDone || [];
  return BUY_TIERS.map(t => ({
    dd: t.dd,
    price: Math.round(ath * (1 - t.dd)),
    amount: t.share == null ? reserve : Math.min(reserve, Math.round(num(base) * t.share)),
    pocket: reserve > 0 ? 0 : Math.round(num(p?.dcaBase) * (POCKET_MONTHS[t.dd] || 0)),
    pocketMonths: POCKET_MONTHS[t.dd] || 0,
    reached: ath > 0 && dd >= t.dd - 1e-12,
    done: done.includes(t.dd),
  }));
};

export const sellTiers = (plan, qty, market) => {
  const p = syncCycle(plan, market);
  const pru = num(p?.pru);
  if (!(pru > 0)) return [];
  const base = p.cycle?.sellBase ?? pockets(qty, p).active;
  const done = p.cycle?.sellDone || [];
  const hot = num(market?.mayer) >= SELL_MIN_MAYER;
  return SELL_TIERS.map(mult => ({
    mult,
    price: Math.round(mult * pru),
    btc: num(base) * SELL_SHARE,
    reached: hot && num(market?.price) >= mult * pru,
    done: done.includes(mult),
  }));
};

export const nextThresholds = (plan, qty, market) => ({
  buy: buyTiers(plan, market).find(t => !t.reached && !t.done) || null,
  sell: sellTiers(plan, qty, market).find(t => !t.reached && !t.done) || null,
});

export const newPlan = ({ pru, dcaBase, reserve, buyDone = [], sellDone = [] }, qty, market) => ({
  pru: num(pru),
  dcaBase: num(dcaBase),
  reserve: Math.max(0, num(reserve)),
  soldQty: 0,
  market: market ?? null,
  months: {},
  cycle: {
    ath: market?.ath ?? null,
    buyDone: [...buyDone],
    buyBase: buyDone.length ? Math.max(0, num(reserve)) : null,
    sellDone: [...sellDone],
    sellBase: sellDone.length ? pockets(qty, { soldQty: 0 }).active : null,
  },
});

// Réglages d'un plan existant : part du cycle synchronisé sur le marché actuel (les
// cases cochées sont calculées sur cet ATH), garde months / soldQty.
export const updatePlan = (plan, { pru, dcaBase, reserve, buyDone = [], sellDone = [] }, qty, market) => {
  const base = syncCycle(plan, market);
  const r = Math.max(0, num(reserve));
  return {
    ...base,
    pru: num(pru),
    dcaBase: num(dcaBase),
    reserve: r,
    cycle: {
      ...base.cycle,
      buyDone: [...buyDone],
      sellDone: [...sellDone],
      buyBase: buyDone.length ? (base.cycle?.buyBase ?? r) : null,
      sellBase: sellDone.length ? (base.cycle?.sellBase ?? pockets(qty, base).active) : null,
    },
  };
};

const addOnce =(list, v) => (list || []).includes(v) ? list : [...(list || []), v];

export const applyMonth = (plan, qty, market, { month, eur, btc }) => {
  if (plan?.months?.[month]) return { plan, qty };
  const p = syncCycle(plan, market);
  const advice = monthAdvice(p, market);
  const e = num(eur), b = num(btc);
  return {
    qty: num(qty) + b,
    plan: {
      ...p,
      reserve: Math.max(0, num(p.reserve)) + Math.max(0, num(p.dcaBase) - e),
      pru: b > 0 ? weightedPru(qty, p.pru, b, e) : num(p.pru),
      months: { ...(p.months || {}), [month]: { zone: advice.zone?.id ?? null, planned: advice.amount, eur: e, btc: b } },
    },
  };
};

export const applyBuyTier = (plan, qty, market, { dd, eur, btc }) => {
  const p = syncCycle(plan, market);
  const e = num(eur), b = num(btc);
  const reserve = Math.max(0, num(p.reserve));
  return {
    qty: num(qty) + b,
    plan: {
      ...p,
      reserve: Math.max(0, reserve - e),
      pru: b > 0 ? weightedPru(qty, p.pru, b, e) : num(p.pru),
      cycle: { ...p.cycle, buyBase: p.cycle?.buyBase ?? reserve, buyDone: addOnce(p.cycle?.buyDone, dd) },
    },
  };
};

export const applySell = (plan, qty, market, { mult, eur, btc }) => {
  const p = syncCycle(plan, market);
  const e = num(eur), b = num(btc);
  return {
    qty: Math.max(0, num(qty) - b),
    plan: {
      ...p,
      reserve: Math.max(0, num(p.reserve)) + e,
      soldQty: num(p.soldQty) + b,
      cycle: { ...p.cycle, sellBase: p.cycle?.sellBase ?? pockets(qty, p).active, sellDone: addOnce(p.cycle?.sellDone, mult) },
    },
  };
};

export const keptStats = (plan) => {
  const months = Object.values(plan?.months || {});
  const kept = months.filter(m => (num(m.planned) === 0
    ? num(m.eur) === 0
    : Math.abs(num(m.eur) - num(m.planned)) <= KEPT_TOLERANCE * num(m.planned))).length;
  return { kept, total: months.length };
};
