// Plan Bitcoin : DCA modulé par la jauge (cours ÷ moyenne des MA_DAYS dernières clôtures),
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

// Fenêtre de la moyenne de la jauge (backtest déc. 2026 : 300 j > 200 j sur 5 et 7 ans).
export const MA_DAYS = 300;
// Zones de la jauge : borne haute exclusive, multiplicateur du DCA de base (le surplus
// vient du budget), part de la réserve engagée (resPct : chaque mois au DCA ; 1 = toute
// la réserve, dès que la zone est atteinte).
export const ZONES = [
  { id: 'fond', label: 'Fond', max: 0.6, mult: 2, resPct: 1 },
  { id: 'profondes', label: 'Soldes profondes', max: 0.7, mult: 2, resPct: 0.15 },
  { id: 'soldes', label: 'Soldes', max: 0.8, mult: 1.5, resPct: 0.05 },
  { id: 'normal', label: 'Normal', max: 1.3, mult: 1, resPct: 0 },
  { id: 'cher', label: 'Cher', max: 1.8, mult: 0.5, resPct: 0 },
  { id: 'euphorie', label: 'Euphorie', max: Infinity, mult: 0, resPct: 0 },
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
export const SELL_TIERS = [3, 5, 10];  // multiples du PRU (ventes converties en EURC → réserve)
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
  const ma = sorted.length >= MA_DAYS ? sorted.slice(0, MA_DAYS).reduce((s, c) => s + c[4], 0) / MA_DAYS : null;
  let top = null;
  for (const c of sorted) if (!top || c[2] > top[2]) top = c;
  return {
    price,
    ma,
    mayer: ma ? price / ma : null,
    ath: top ? top[2] : null,
    athAt: top ? new Date(top[0] * 1000).toISOString().slice(0, 10) : null,
  };
};

// Historique pour le graphe : [[ 'YYYY-MM-DD', clôture, jauge du jour | null ]] des
// `days` derniers jours, du plus ancien au plus récent. Jauge = clôture ÷ moyenne des
// MA_DAYS clôtures se terminant ce jour-là (null s'il en manque).
export const historyFromCandles = (candles, days) => {
  const asc = [...candles].sort((a, b) => a[0] - b[0]);
  const out = [];
  let sum = 0;
  for (let i = 0; i < asc.length; i++) {
    sum += asc[i][4];
    if (i >= MA_DAYS) sum -= asc[i - MA_DAYS][4];
    const ma = i >= MA_DAYS - 1 ? sum / MA_DAYS : null;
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

// Renforts faits dans ce cycle = ceux que porte un achat saisi depuis le plus haut
// (`market.athAt`). Plus de case à cocher (déc. 2026) : un renfort est proposé tant
// qu'aucun ordre ne le porte, et s'affiche comme fait dès qu'un ordre le porte.
// Sans date du plus haut (ancien cache) ou sans journal : marquage stocké du cycle.
const buyDoneOf = (p, market) => {
  if (!Array.isArray(p?.orders) || !market?.athAt) return p?.cycle?.buyDone || [];
  const out = [];
  p.orders.forEach(o => {
    if (o.side !== 'sell' && o.date >= market.athAt) (o.tiers || []).forEach(dd => { if (!out.includes(dd)) out.push(dd); });
  });
  return out.sort((a, b) => a - b);
};

export const buyTiers = (plan, market) => {
  const p = syncCycle(plan, market);
  const ath = num(p?.cycle?.ath);
  const dd = ath > 0 ? 1 - num(market?.price) / ath : 0;
  const reserve = Math.max(0, num(p?.reserve));
  const done = buyDoneOf(p, market);
  const base = done.length ? (p?.cycle?.buyBase ?? reserve) : reserve;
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

const addOnce = (list, v) => (list || []).includes(v) ? list : [...(list || []), v];
const EPS = 1e-12;
const round2 = (n) => Math.round(n * 100) / 100;

// --- JOURNAL DES ORDRES (v3 : un ordre ventilé en parts, réserve dérivée) ---
// ordre = { id, date, side 'buy'|'sell', eur, btc, price,
//           parts: { dca, renfort, profit, libre } (€, somme = eur),
//           month ('YYYY-MM' si l'ordre valide le DCA du mois, sinon null),
//           planned, zone, dcaBase (photo du DCA du mois), tiers: [dd], mults: [mult] }
// ctx = { market, history: [[date, close, mayer]], today: 'YYYY-MM-DD' }

const emptyParts = () => ({ dca: 0, renfort: 0, profit: 0, libre: 0 });

// DCA de base en vigueur un mois donné : dernier palier `dcaSteps` commencé (le DCA
// augmente avec les revenus), sinon le 1er palier (mois antérieurs), sinon dcaBase.
export const dcaAt = (plan, month) => {
  const steps = [...(plan?.dcaSteps || [])].filter(x => x?.from).sort((a, b) => (a.from < b.from ? -1 : 1));
  if (!steps.length) return num(plan?.dcaBase);
  const cur = steps.filter(x => x.from <= month).pop() || steps[0];
  return num(cur.amount);
};
const monthOf = (o) => o.att || o.month || o.date.slice(0, 7);

// Ordre v2 (kind / ref / reserveDelta) → v3.
const normOrder = (o) => {
  if (o.parts) return o;
  const e = num(o.eur), kind = o.kind || 'libre';
  const parts = { ...emptyParts(), [kind in emptyParts() ? kind : 'libre']: e };
  const pause = kind === 'dca' && e === 0 && num(o.btc) === 0;
  return {
    id: o.id, date: o.date, side: o.side, eur: e, btc: num(o.btc), price: o.price ?? null, fee: feeOf(o.fee), parts,
    month: kind === 'dca' && (e > 0 || pause) ? (o.ref || o.date.slice(0, 7)) : null,
    att: (kind === 'dca' && o.ref) || o.date.slice(0, 7),
    planned: o.planned ?? null, zone: o.zone ?? null, dcaBase: null,
    tiers: kind === 'renfort' && o.ref != null ? [o.ref] : [],
    mults: kind === 'profit' && o.ref != null ? [o.ref] : [],
  };
};

// v1 (pas de journal) → journal vide ; v2 (réserve stockée) → v3 (réserve de départ
// + ordres ventilés). Même référence si déjà en v3.
export const migratePlan = (plan) => {
  if (!plan) return plan;
  if (Array.isArray(plan.orders) && plan.reserveInit !== undefined) return plan;
  if (!Array.isArray(plan.orders)) {
    const { pru, soldQty, months, reserve, ...rest } = plan;
    return { ...rest, orders: [], reserveInit: Math.max(0, num(reserve)), v1: { pru: pru ?? null, soldQty: soldQty ?? null, months: months ?? null } };
  }
  const { reserve, ...rest } = plan;
  const deltas = plan.orders.reduce((s, o) => s + num(o.reserveDelta), 0);
  return { ...rest, orders: plan.orders.map(normOrder), reserveInit: num(reserve) - deltas };
};

// Retire les champs dérivés avant stockage.
export const bare = (p) => {
  if (!p || !Array.isArray(p.orders)) return p;
  const { pru: _pru, soldQty: _sq, months: _m, reserve: _r, reserveEur: _re, reserveEurc: _rc, ...rest } = p;
  return rest;
};

const chrono = (orders) => [...(orders || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : num(a.id) - num(b.id)));

// Frais Coinbase saisis par Thomas (détail de l'ordre sur Coinbase Advanced), en €.
// Jamais déduits du cours : la clôture du jour n'est pas le prix d'exécution (un achat
// dans un creux de la journée donnait des frais négatifs, ramenés à 0). null = non renseignés.
const feeOf = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : round2(Number(v)));
export const orderFee = (o) => feeOf(o?.fee);

// Quantité, PRU (coût moyen pondéré ; une vente retire btc × PRU du coût), investi,
// encaissé, plus-value réalisée, BTC vendus, plus bas solde (minQty), frais.
export const ordersStats = (orders) => {
  let qty = 0, cost = 0, invested = 0, proceeds = 0, realized = 0, soldQty = 0, minQty = 0, fees = 0, feesKnown = 0;
  for (const o of chrono(orders)) {
    const e = num(o.eur), b = num(o.btc);
    const f = orderFee(o);
    if (f != null) { fees += f; feesKnown += 1; }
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
  return { qty, pru: qty > EPS ? cost / qty : 0, invested, proceeds, realized, soldQty, minQty, fees: round2(fees), feesKnown };
};

// Réserve dérivée, en deux parts : € (DCA non investis, restés sur Coinbase) et EURC
// (profits des ventes). Renfort : EURC d'abord, puis €, plafonné au disponible.
// `reserveSets` = réserve calée à la main (réglages) à une date : elle fait foi à ce
// moment-là, les ordres postérieurs s'appliquent ensuite.
const reserveOf = (plan) => {
  let eur = Math.max(0, num(plan.reserveInit)), eurc = Math.max(0, num(plan.eurcInit));
  const orders = chrono(plan.orders);
  const dcaByMonth = {};
  orders.forEach(o => { if (o.month) dcaByMonth[o.month] = (dcaByMonth[o.month] || 0) + num(o.parts?.dca); });
  const events = chrono([...orders, ...(plan.reserveSets || []).map(x => ({ ...x, isSet: true }))]);
  const credited = new Set();
  for (const o of events) {
    if (o.isSet) { eur = Math.max(0, num(o.eur)); eurc = Math.max(0, num(o.eurc)); continue; }
    if (o.month && !credited.has(o.month)) {
      credited.add(o.month);
      eur += Math.max(0, num(o.dcaBase ?? dcaAt(plan, o.month)) - dcaByMonth[o.month]);
    }
    let need = num(o.parts?.renfort);
    const fromEurc = Math.min(eurc, need); eurc -= fromEurc; need -= fromEurc;
    eur -= Math.min(eur, need);
    eurc += num(o.parts?.profit);
  }
  return { eur: Math.max(0, eur), eurc: Math.max(0, eurc), total: Math.max(0, eur) + Math.max(0, eurc) };
};

// Plan enrichi des champs dérivés (pru, soldQty, months, reserve) attendus par les règles.
export const derivePlan = (plan) => {
  if (!plan || !Array.isArray(plan.orders)) return plan;
  const p = migratePlan(plan);
  const s = ordersStats(p.orders);
  const months = {};
  for (const o of chrono(p.orders)) {
    if (!o.month) continue;
    const m = months[o.month] || { zone: o.zone ?? null, planned: num(o.planned), eur: 0, btc: 0 };
    const share = num(o.eur) > 0 ? num(o.parts?.dca) / num(o.eur) : 0;
    months[o.month] = { ...m, eur: m.eur + num(o.parts?.dca), btc: m.btc + num(o.btc) * share };
  }
  const r = reserveOf(p);
  return { ...p, pru: s.pru, soldQty: s.soldQty, months, reserve: r.total, reserveEur: r.eur, reserveEurc: r.eurc };
};

const isCurrentMonth = (ctx, date) => !!ctx?.today && date?.slice(0, 7) === ctx.today.slice(0, 7);

// Renfort conseillé (un seul chiffre) : avec réserve, la somme des paliers en attente
// (tranches prévues de la réserve) ; réserve vide, le renfort « de ta poche » du palier
// le plus profond atteint (pas de cumul).
const renfortAdvice = (p, market) => {
  const pending = buyTiers(p, market).filter(t => t.reached && !t.done);
  if (!pending.length) return { amount: 0, fromReserve: num(p.reserve) > 0, tiers: [], pocketMonths: 0 };
  if (num(p.reserve) > 0) {
    return { amount: Math.min(num(p.reserve), pending.reduce((s, t) => s + t.amount, 0)), fromReserve: true, tiers: pending.map(t => t.dd), pocketMonths: 0 };
  }
  const deepest = pending[pending.length - 1];
  return { amount: deepest.pocket, fromReserve: false, tiers: pending.map(t => t.dd), pocketMonths: deepest.pocketMonths };
};

// Jauge d'une date : marché actuel pour le mois en cours, sinon jauge du jour dans
// l'historique ; inconnue → null (zone Normale par défaut, jamais celle d'aujourd'hui).
const mayerOn = (ctx, date) => {
  if (isCurrentMonth(ctx, date)) return ctx?.market?.mayer ?? null;
  const h = (ctx?.history || []).find(x => x[0] === date);
  return h && h[2] != null ? h[2] : null;
};

// DCA prévu pour le mois d'une date (zone du jour) et déjà validé ce mois-là.
const dcaFor = (p, ctx, date, excludeId, att) => {
  const zone = zoneFor(mayerOn(ctx, date));
  const month = att || date.slice(0, 7);
  const planned = Math.round(dcaAt(p, month) * (zone ? zone.mult : 1));
  const done = (p.orders || []).filter(o => o.month === month && o.id !== excludeId);
  const already = done.reduce((s, o) => s + num(o.parts?.dca), 0);
  return { zone, planned, month, already, validated: done.length > 0 };
};

// Part de la réserve engagée selon la zone : resPct de ce qui reste après les paliers,
// une fois par mois (au DCA) ; zone Fond (resPct 1) : toute la réserve, à tout moment.
const zoneReserve = (p, zone, validated, tiersFromReserve) => {
  const pct = num(zone?.resPct);
  const avail = Math.max(0, num(p.reserve) - tiersFromReserve);
  if (!(pct > 0) || !(avail > 0)) return { amount: 0, pct };
  if (pct >= 1) return { amount: round2(avail), pct };
  return { amount: validated ? 0 : Math.round(avail * pct), pct };
};

// LE conseil du moment : un seul chiffre d'achat (DCA restant du mois + renfort) et/ou
// de vente (paliers de profit en attente).
export const currentAdvice = (plan, ctx) => {
  const p = syncCycle(derivePlan(migratePlan(plan)), ctx.market);
  const d = dcaFor(p, ctx, ctx.today);
  const dca = d.validated ? Math.max(0, d.planned - d.already) : d.planned;
  const renfort = renfortAdvice(p, ctx.market);
  const zoneRes = zoneReserve(p, d.zone, d.validated, renfort.fromReserve ? renfort.amount : 0);
  const qty = ordersStats(p.orders).qty;
  const sells = sellTiers(p, qty, ctx.market).filter(t => t.reached && !t.done);
  const sellBtc = sells.reduce((s, t) => s + t.btc, 0);
  return {
    zone: d.zone, planned: d.planned, dca, dcaValidated: d.validated,
    toReserve: Math.max(0, dcaAt(p, ctx.today.slice(0, 7)) - d.planned),
    renfort, zoneRes, buyTotal: dca + renfort.amount + zoneRes.amount,
    sell: { btc: Math.min(sellBtc, qty), eur: Math.round(Math.min(sellBtc, qty) * num(ctx.market?.price)), mults: sells.map(t => t.mult) },
  };
};

// Ventilation automatique d'un montant : DCA du mois d'abord, puis renfort (mois en
// cours seulement), le reste en libre. Vente : profit (paliers en attente) puis libre.
export const categorize = (plan, ctx, { date, side, eur, excludeId = null, month = null }) => {
  const p = syncCycle(derivePlan(migratePlan(plan)), ctx.market);
  const e = Math.max(0, num(eur));
  const parts = emptyParts();
  let tiers = [], mults = [];
  if (side === 'sell') {
    if (isCurrentMonth(ctx, date)) {
      const adv = currentAdvice(p, ctx);
      if (adv.sell.mults.length) { parts.profit = e; mults = adv.sell.mults; }
    }
    if (!parts.profit) parts.libre = e;
    return { parts, tiers, mults, month: null, planned: null, zone: null };
  }
  const d = dcaFor(p, ctx, date, excludeId, month);
  parts.dca = Math.min(e, Math.max(0, d.planned - d.already));
  let rest = round2(e - parts.dca);
  if (rest > 0 && isCurrentMonth(ctx, date)) {
    const r = renfortAdvice(p, ctx.market);
    const zr = zoneReserve(p, zoneFor(ctx.market?.mayer), d.validated, r.fromReserve ? r.amount : 0);
    const want = r.amount + zr.amount;
    if (want > 0) { parts.renfort = Math.min(rest, want); tiers = r.amount > 0 ? r.tiers : []; rest = round2(rest - parts.renfort); }
  }
  parts.libre = rest;
  const validates = parts.dca > 0 || (e === 0);
  return { parts, tiers, mults, month: validates ? d.month : null, planned: d.planned, zone: d.zone?.id ?? null };
};

const checkParts = (side, e, parts) => {
  const ps = { ...emptyParts(), ...(parts || {}) };
  if (Object.values(ps).some(v => !(num(v) >= 0))) return null;
  if (side === 'sell' ? (ps.dca || ps.renfort) : ps.profit) return null;
  const sum = ps.dca + ps.renfort + ps.profit + ps.libre;
  if (Math.abs(sum - e) > 0.01) return null;
  return ps;
};

const buildOrder = (p, ctx, { id, date, side, eur, btc, price, fee, parts, month: attIn }) => {
  const e = num(eur), b = num(btc);
  if (e < 0 || b < 0 || !date) return null;
  if (side === 'sell' ? b <= 0 : ((e > 0) !== (b > 0))) return null;
  const att = /^\d{4}-\d{2}$/.test(attIn || '') ? attIn : date.slice(0, 7);
  const auto = categorize(p, ctx, { date, side, eur: e, excludeId: id, month: att });
  const ps = parts ? checkParts(side, e, parts) : auto.parts;
  if (!ps) return null;
  const month = side === 'sell' ? null : (ps.dca > 0 || e === 0 ? att : null);
  return {
    id: id ?? Date.now(), date, side: side === 'sell' ? 'sell' : 'buy', eur: e, btc: b,
    price: num(price) > 0 ? num(price) : null, fee: feeOf(fee), parts: ps, month, att,
    planned: auto.planned, zone: auto.zone, dcaBase: month ? dcaAt(p, att) : null,
    tiers: ps.renfort > 0 ? auto.tiers : [], mults: ps.profit > 0 ? auto.mults : [],
  };
};

// Ajoute un ordre (ventilé automatiquement si `parts` absent). null si invalide.
export const addOrder = (plan, ctx, input) => {
  const p = syncCycle(derivePlan(migratePlan(plan)), ctx.market);
  const order = buildOrder(p, ctx, input);
  if (!order) return null;
  const orders = [...p.orders, order];
  if (ordersStats(orders).minQty < -EPS) return null;
  return bare({ ...p, orders, cycle: markOrder(p.cycle, order, num(p.reserve), ordersStats(p.orders)) });
};

// Paliers de renfort / de profit portés par un ordre → faits dans le cycle (photo de la
// base au 1er palier). Appelé à l'ajout ET à la correction d'un ordre.
const markOrder = (c, order, reserve, stats) => {
  let cycle = c || {};
  if (order.tiers.length) {
    cycle = { ...cycle, buyBase: cycle.buyBase ?? reserve };
    order.tiers.forEach(dd => { cycle = { ...cycle, buyDone: addOnce(cycle.buyDone, dd) }; });
  }
  if (order.mults.length) {
    cycle = { ...cycle, sellBase: cycle.sellBase ?? pockets(stats.qty, { soldQty: stats.soldQty }).active };
    order.mults.forEach(m => { cycle = { ...cycle, sellDone: addOnce(cycle.sellDone, m) }; });
  }
  return cycle;
};

// Corrige un ordre (date, montants, ventilation). Sans `parts`, la ventilation d'origine
// est gardée si le total ne change pas, sinon recalculée. null si invalide.
export const updateOrder = (plan, ctx, id, { date, eur, btc, price, fee, parts, month }) => {
  const p = derivePlan(migratePlan(plan));
  const o = p?.orders.find(x => x.id === id);
  if (!o) return null;
  const keep = !parts && Math.abs(num(eur) - num(o.eur)) < 0.005 ? o.parts : parts;
  const next = buildOrder({ ...p, orders: p.orders.filter(x => x.id !== id) }, ctx, { id, date, side: o.side, eur, btc, price: num(price) > 0 ? price : o.price, fee: fee === undefined ? o.fee : fee, parts: keep, month: month ?? o.att });
  if (!next) return null;
  const merged = { ...next, tiers: next.parts.renfort > 0 ? (next.tiers.length ? next.tiers : o.tiers) : [], mults: next.parts.profit > 0 ? (next.mults.length ? next.mults : o.mults) : [] };
  const orders = p.orders.map(x => (x.id === id ? merged : x));
  if (ordersStats(orders).minQty < -EPS) return null;
  // Un DCA corrigé en DCA + renfort marque ses paliers, comme à l'ajout (sinon l'alerte
  // de renfort restait affichée après coup, bug du 9/12/2026).
  const others = p.orders.filter(x => x.id !== id);
  return bare({ ...p, orders, cycle: markOrder(p.cycle, merged, num(derivePlan({ ...p, orders: others }).reserve), ordersStats(others)) });
};

// Supprime un ordre. null si la quantité deviendrait négative à une date quelconque.
// Les paliers que portait cet ordre (et aucun autre) sont réarmés : supprimer l'ordre du
// renfort, c'est que le renfort n'a pas eu lieu (bug du 9/12/2026). Un palier coché dans
// les Réglages sans ordre reste marqué.
export const removeOrder = (plan, id) => {
  const p = migratePlan(plan);
  const o = p?.orders.find(x => x.id === id);
  if (!o) return null;
  const orders = p.orders.filter(x => x.id !== id);
  if (ordersStats(orders).minQty < -EPS) return null;
  const carried = (key, v) => orders.some(x => (x[key] || []).includes(v));
  let cycle = p.cycle || {};
  const dropTiers = (o.tiers || []).filter(dd => !carried('tiers', dd));
  if (dropTiers.length) {
    const buyDone = (cycle.buyDone || []).filter(dd => !dropTiers.includes(dd));
    cycle = { ...cycle, buyDone, buyBase: buyDone.length ? cycle.buyBase : null };
  }
  const dropMults = (o.mults || []).filter(m => !carried('mults', m));
  if (dropMults.length) {
    const sellDone = (cycle.sellDone || []).filter(m => !dropMults.includes(m));
    cycle = { ...cycle, sellDone, sellBase: sellDone.length ? cycle.sellBase : null };
  }
  return bare({ ...p, orders, cycle });
};

// Réglages : DCA de base, réserve actuelle voulue (→ réserve de départ recalculée),
// paliers cochés. Part du cycle synchronisé sur le marché actuel.
export const updatePlan = (plan, { dcaBase, reserve, reserveEur, reserveEurc, buyDone = [], sellDone = [], startMonth, dcaSteps, today }, qty, market) => {
  const base = syncCycle(derivePlan(migratePlan(plan)), market);
  // Réserve voulue : deux parts saisies, ou un total (la part EURC actuelle est gardée).
  const tEurc = reserveEurc !== undefined ? Math.max(0, num(reserveEurc)) : Math.min(num(base.reserveEurc), Math.max(0, num(reserve)));
  const tEur = reserveEur !== undefined ? Math.max(0, num(reserveEur)) : Math.max(0, num(reserve)) - tEurc;
  const target = tEur + tEurc;
  const steps = dcaSteps
    ? dcaSteps.filter(x => /^\d{4}-\d{2}$/.test(x?.from || '') && num(x.amount) > 0).map(x => ({ from: x.from, amount: num(x.amount) })).sort((a, b) => (a.from < b.from ? -1 : 1))
    : (base.dcaSteps || []);
  const dca = steps.length ? steps[steps.length - 1].amount : num(dcaBase);
  const start = startMonth === undefined ? (base.startMonth ?? null) : (/^\d{4}-\d{2}$/.test(startMonth || '') ? startMonth : null);
  const cur = reserveOf({ ...base, dcaBase: dca, dcaSteps: steps });
  const changed = Math.abs(cur.eur - tEur) > 0.005 || Math.abs(cur.eurc - tEurc) > 0.005;
  const date = today || new Date().toISOString().slice(0, 10);
  const reserveSets = changed
    ? [...(base.reserveSets || []), { id: Date.now(), date, eur: round2(tEur), eurc: round2(tEurc) }]
    : (base.reserveSets || []);
  const next = { ...base, dcaBase: dca, dcaSteps: steps, startMonth: start, reserveSets };
  return bare({
    ...next,
    cycle: {
      ...base.cycle,
      buyDone: [...buyDone],
      sellDone: [...sellDone],
      buyBase: buyDone.length ? (base.cycle?.buyBase ?? target) : null,
      sellBase: sellDone.length ? (base.cycle?.sellBase ?? pockets(qty, base).active) : null,
    },
  });
};

// Mois du DCA, du plus récent au plus ancien, depuis `startMonth` (sinon le 1er ordre).
// status : 'tenu' (DCA ≥ 90 % du prévu), 'partiel', 'pause' (validé sans achat),
// 'manque' (rien de saisi), 'en cours' (mois actuel pas encore validé).
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; };
export const monthHistory = (plan, ctx) => {
  const p = derivePlan(migratePlan(plan));
  const now = ctx.today.slice(0, 7);
  const firsts = (p.orders || []).map(monthOf).sort();
  let start = p.startMonth || firsts[0] || now;
  if (firsts[0] && firsts[0] < start) start = firsts[0];
  const out = [];
  for (let m = now; m >= start && out.length < 600; m = prevMonth(m)) {
    const orders = (p.orders || []).filter(o => monthOf(o) === m).sort((a, b) => (a.date < b.date ? -1 : 1));
    const parts = emptyParts();
    orders.forEach(o => Object.keys(parts).forEach(k => { parts[k] += num(o.parts?.[k]); }));
    const buy = orders.filter(o => o.side !== 'sell').reduce((t, o) => t + num(o.eur), 0);
    const sell = orders.filter(o => o.side === 'sell').reduce((t, o) => t + num(o.eur), 0);
    const val = orders.filter(o => o.month === m);
    const base = dcaAt(p, m);
    const planned = val.length && val[0].planned != null ? num(val[0].planned) : base;
    const zone = val.find(o => o.zone)?.zone ?? null;
    const status = !val.length ? (m === now ? 'en cours' : 'manque')
      : parts.dca === 0 && buy === 0 ? 'pause'
      : parts.dca >= planned * (1 - KEPT_TOLERANCE) ? 'tenu' : 'partiel';
    out.push({ month: m, base, planned, zone, parts, buy, sell, orders, status });
  }
  return out;
};

// Nombre de mois validés d'affilée, jusqu'au mois actuel (ou au précédent s'il reste à faire).
export const dcaStreak = (plan, ctx) => {
  const p = derivePlan(migratePlan(plan));
  const ok = new Set((p.orders || []).map(o => o.month).filter(Boolean));
  let m = ctx.today.slice(0, 7);
  if (!ok.has(m)) m = prevMonth(m);
  let n = 0;
  while (ok.has(m) && n < 600) { n++; m = prevMonth(m); }
  return n;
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

// --- Invitation « si tu peux » quand une forte baisse dure (déc. 2026) ---
// Hors règles figées : n'entre pas dans `currentAdvice` (le chiffre du plan ne bouge pas).
// Jauge en zone Soldes ou plus bas depuis au moins DIP_MIN_DAYS jours → proposer, une
// fois par mois, d'acheter en plus de sa poche : 1 DCA de base en Soldes, 2 en Soldes
// profondes / Fond. Fait dès que les achats « libres » du mois atteignent le montant.
export const DIP_BONUS = { soldes: 1, profondes: 2, fond: 2 };
export const DIP_MIN_DAYS = 30;
const SOLDES_MAX = ZONES.find(z => z.id === 'soldes').max;

export const dipBonus = (plan, ctx) => {
  const zone = zoneFor(ctx?.market?.mayer);
  const mult = DIP_BONUS[zone?.id];
  const today = ctx?.today;
  const hist = ctx?.history || [];
  if (!mult || !today || !hist.length) return null;
  let since = null;
  for (let i = hist.length - 1; i >= 0; i--) {
    const g = hist[i][2];
    if (g == null || !(g < SOLDES_MAX)) break;
    since = hist[i][0];
  }
  if (!since) return null;
  const days = Math.round((Date.parse(today) - Date.parse(since)) / 86400000);
  if (days < DIP_MIN_DAYS) return null;
  const month = today.slice(0, 7);
  const p = migratePlan(plan);
  const amount = Math.round(dcaAt(p, month) * mult);
  if (!(amount > 0)) return null;
  const libre = round2((p.orders || []).filter(o => o.side !== 'sell' && (o.att || o.date?.slice(0, 7)) === month)
    .reduce((s, o) => s + num(o.parts?.libre), 0));
  return { amount, zone: zone.id, since, days, libre, done: libre >= amount - 0.005 };
};
