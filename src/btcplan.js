// Plan Bitcoin : DCA modulé par la jauge (Mayer Multiple = cours ÷ MM200 jours),
// renforts par paliers de baisse depuis le plus haut historique (ATH), prises de
// profit par multiples du PRU. Règles écrites à froid (spec 2026-12-09) : les seuils
// sont des constantes ici, volontairement NON modifiables depuis l'app.
// Aucune dépendance React : testable par `npm test` (node:test).
//
// Forme du plan (rangé dans la ligne BTC de savings_accounts, clé `plan`) :
// { dcaBase, reserve, market, orders: [ordre], cycle: { ath, buyDone: [dd], buyBase, sellDone: [mult], sellBase } }
// ordre = { id, date 'YYYY-MM-DD', side 'buy'|'sell', eur, btc, kind 'dca'|'renfort'|'profit'|'libre',
//           ref ('YYYY-MM' | dd | mult | null), planned?, zone?, reserveDelta }
// PRU, quantité, soldQty et mois pointés sont DÉRIVÉS du journal (derivePlan), jamais stockés.
// (Plan v1 sans `orders` : champs pru / soldQty / months stockés — migratePlan les retire.)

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

// Historique pour le graphe : [[ 'YYYY-MM-DD', clôture, jauge du jour | null ]] des
// `days` derniers jours, du plus ancien au plus récent. Jauge = clôture ÷ moyenne des
// 200 clôtures se terminant ce jour-là (null s'il en manque).
export const historyFromCandles = (candles, days) => {
  const asc = [...candles].sort((a, b) => a[0] - b[0]);
  const out = [];
  let sum = 0;
  for (let i = 0; i < asc.length; i++) {
    sum += asc[i][4];
    if (i >= 200) sum -= asc[i - 200][4];
    const ma = i >= 199 ? sum / 200 : null;
    out.push([new Date(asc[i][0] * 1000).toISOString().slice(0, 10), asc[i][4], ma ? asc[i][4] / ma : null]);
  }
  return out.slice(-Math.max(1, Math.floor(num(days)) || 365));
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
  const base = syncCycle(derivePlan(plan), market);
  const r = Math.max(0, num(reserve));
  return bare({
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
  });
};

const addOnce = (list, v) => (list || []).includes(v) ? list : [...(list || []), v];
const EPS = 1e-12;

// --- JOURNAL DES ORDRES ---

// Plan v1 (champs stockés) → journal vide. Même référence si déjà migré.
export const migratePlan = (plan) => {
  if (!plan || Array.isArray(plan.orders)) return plan;
  const { pru, soldQty, months, ...rest } = plan;
  // Copie des chiffres v1 (non affichée) : rien n'est perdu au passage au journal.
  return { ...rest, orders: [], v1: { pru: pru ?? null, soldQty: soldQty ?? null, months: months ?? null } };
};

// Retire les champs dérivés avant stockage (seulement pour un plan à journal).
export const bare = (p) => {
  if (!p || !Array.isArray(p.orders)) return p;
  const { pru: _pru, soldQty: _sq, months: _m, ...rest } = p;
  return rest;
};

const chrono = (orders) => [...(orders || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : num(a.id) - num(b.id)));

// Frais Coinbase par déduction : tout ce qui n'est pas du Bitcoin est des frais.
// Achat : € payés − BTC reçus × cours ; vente : BTC vendus × cours − € encaissés.
// `price` = cours BTC figé dans l'ordre à la saisie (null → frais inconnus).
export const orderFee = (o) => {
  const price = num(o?.price), e = num(o?.eur), b = num(o?.btc);
  if (!(price > 0) || !(b > 0)) return null;
  const fee = o.side === 'sell' ? b * price - e : e - b * price;
  return Math.max(0, Math.round(fee * 100) / 100);
};

// Quantité, PRU (coût moyen pondéré ; une vente retire btc × PRU du coût), investi,
// encaissé, plus-value réalisée, BTC vendus.
export const ordersStats = (orders) => {
  let qty = 0, cost = 0, invested = 0, proceeds = 0, realized = 0, soldQty = 0, minQty = 0, fees = 0;
  for (const o of chrono(orders)) {
    const e = num(o.eur), b = num(o.btc);
    fees += orderFee(o) || 0;
    if (o.side === 'sell') {
      const pru = qty > EPS ? cost / qty : 0;
      cost -= b * pru;
      realized += e - b * pru;
      proceeds += e;
      soldQty += b;
      qty -= b;
    } else {
      cost += e;
      invested += e;
      qty += b;
    }
    if (qty < minQty) minQty = qty;
  }
  if (Math.abs(qty) < EPS) qty = 0;
  // minQty : plus bas solde au fil des dates (< 0 = une vente précède les achats).
  return { qty, pru: qty > EPS ? cost / qty : 0, invested, proceeds, realized, soldQty, minQty, fees };
};

// Plan enrichi des champs dérivés (pru, soldQty, months) attendus par les règles.
export const derivePlan = (plan) => {
  if (!plan || !Array.isArray(plan.orders)) return plan;
  const s = ordersStats(plan.orders);
  const months = {};
  for (const o of chrono(plan.orders)) {
    if (o.kind !== 'dca' || !o.ref) continue;
    const m = months[o.ref] || { zone: o.zone ?? null, planned: num(o.planned), eur: 0, btc: 0 };
    months[o.ref] = { ...m, eur: m.eur + num(o.eur), btc: m.btc + num(o.btc) };
  }
  return { ...plan, pru: s.pru, soldQty: s.soldQty, months };
};

// Effet d'un ordre sur la réserve : dca → non-investi crédité ; renfort → débit
// plafonné à la réserve ; profit → produit crédité ; libre → rien.
const reserveDeltaFor = (reserve, dcaBase, kind, eur) => {
  if (kind === 'dca') return Math.max(0, num(dcaBase) - num(eur));
  if (kind === 'renfort') return -Math.min(Math.max(0, num(reserve)), num(eur));
  if (kind === 'profit') return num(eur);
  return 0;
};

// Ajoute un ordre. null si invalide (montants négatifs, vente au-delà de la quantité).
export const addOrder = (plan, market, { id, date, side, eur, btc, kind = 'libre', ref = null, price = null }) => {
  const e = num(eur), b = num(btc);
  if (e < 0 || b < 0 || !date) return null;
  // Achat payé sans BTC reçu, ou vente sans BTC : incohérent (gonflerait le PRU / le réalisé).
  if (side === 'sell' ? b <= 0 : (e > 0 && b <= 0)) return null;
  const p = syncCycle(derivePlan(migratePlan(plan)), market);
  const stats = ordersStats(p.orders);
  const reserve = Math.max(0, num(p.reserve));
  const delta = reserveDeltaFor(reserve, p.dcaBase, kind, e);
  const order = { id: id ?? Date.now(), date, side: side === 'sell' ? 'sell' : 'buy', eur: e, btc: b, kind, ref, reserveDelta: delta, price: num(price) > 0 ? num(price) : null };
  if (kind === 'dca') {
    const advice = monthAdvice(p, market);
    order.planned = advice.amount;
    order.zone = advice.zone?.id ?? null;
  }
  let cycle = p.cycle || {};
  if (kind === 'renfort') cycle = { ...cycle, buyBase: cycle.buyBase ?? reserve, buyDone: addOnce(cycle.buyDone, ref) };
  if (kind === 'profit') cycle = { ...cycle, sellBase: cycle.sellBase ?? pockets(stats.qty, { soldQty: stats.soldQty }).active, sellDone: addOnce(cycle.sellDone, ref) };
  const orders = [...p.orders, order];
  if (ordersStats(orders).minQty < -EPS) return null;
  return bare({ ...p, reserve: Math.max(0, reserve + delta), orders, cycle });
};

// Corrige date / € / BTC d'un ordre (type et contexte inchangés). null si invalide.
export const updateOrder = (plan, id, { date, eur, btc, price }) => {
  const p = migratePlan(plan);
  const o = p?.orders.find(x => x.id === id);
  const e = num(eur), b = num(btc);
  if (!o || e < 0 || b < 0 || !date) return null;
  if (o.side === 'sell' ? b <= 0 : (e > 0 && b <= 0)) return null;
  const reserve0 = Math.max(0, num(p.reserve) - num(o.reserveDelta));
  const delta = reserveDeltaFor(reserve0, p.dcaBase, o.kind, e);
  const orders = p.orders.map(x => (x.id === id ? { ...x, date, eur: e, btc: b, reserveDelta: delta, price: num(price) > 0 ? num(price) : (x.price ?? null) } : x));
  if (ordersStats(orders).minQty < -EPS) return null;
  return { ...p, orders, reserve: Math.max(0, reserve0 + delta) };
};

// Supprime un ordre et annule son effet sur la réserve. null si la quantité deviendrait
// négative à une date quelconque. Les paliers restent marqués (on les décoche dans les Réglages).
export const removeOrder = (plan, id) => {
  const p = migratePlan(plan);
  const o = p?.orders.find(x => x.id === id);
  if (!o) return null;
  const orders = p.orders.filter(x => x.id !== id);
  if (ordersStats(orders).minQty < -EPS) return null;
  return { ...p, orders, reserve: Math.max(0, num(p.reserve) - num(o.reserveDelta)) };
};

// « Bien acheté / bien vendu » : prix moyen payé vs moyenne des clôtures entre le 1er
// et le dernier achat ; prix moyen de vente vs moyenne entre le 1er achat et la dernière
// vente. < 0 = acheté moins cher que le marché ; > 0 = vendu plus cher.
export const verdict = (orders, history) => {
  const list = chrono(orders).filter(o => num(o.btc) > 0);
  const buys = list.filter(o => o.side !== 'sell');
  const sells = list.filter(o => o.side === 'sell');
  const avgClose = (from, to) => {
    const w = (history || []).filter(h => h[0] >= from && h[0] <= to);
    return w.length ? w.reduce((s, h) => s + num(h[1]), 0) / w.length : null;
  };
  const avgPrice = (xs) => xs.reduce((s, o) => s + num(o.eur), 0) / xs.reduce((s, o) => s + num(o.btc), 0);
  if (!buys.length) return { buyGap: null, sellGap: null };
  const ab = avgClose(buys[0].date, buys[buys.length - 1].date);
  const as = sells.length ? avgClose(buys[0].date, sells[sells.length - 1].date) : null;
  return {
    buyGap: ab ? avgPrice(buys) / ab - 1 : null,
    sellGap: sells.length && as ? avgPrice(sells) / as - 1 : null,
  };
};

export const keptStats = (plan) => {
  const months = Object.values(plan?.months || {});
  const kept = months.filter(m => (num(m.planned) === 0
    ? num(m.eur) === 0
    : Math.abs(num(m.eur) - num(m.planned)) <= KEPT_TOLERANCE * num(m.planned))).length;
  return { kept, total: months.length };
};
