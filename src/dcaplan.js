// DCA Bourse de Thomas (onglet Bourse) : versement programmé Boursorama sur le fonds
// Bourso Monde, exécuté le 11 de chaque mois à la VL du jour. Règles figées ici, comme
// pour le Bitcoin : on achète tous les mois, on renforce de sa poche en krach, on ne vend
// jamais. Paliers validés par Thomas le 9/12/2026 après backtest sur le MSCI World en
// euros depuis 2009. Fonctions pures, testées par `npm test` (tests/dcaplan.test.js).
//
// Plan (rangé dans la ligne PEA de savings_accounts, clé `dcaPlan`) :
// { fundId, startMonth, dcaSteps: [{ from, amount }], orders, skipped: ['YYYY-MM'],
//   cycle: { ath, done: [dd] }, market? }
// Ordre : { id, date, eur, shares, price, fee, parts: { dca, renfort, libre }, month, auto? }

export const FUND_ID = '0P0001US9F';
export const EXEC_DAY = 11;
export const CRASH_TIERS = [
  { dd: 0.1, months: 1, label: 'Correction' },
  { dd: 0.2, months: 2, label: 'Krach' },
  { dd: 0.3, months: 3, label: 'Krach majeur' },
];

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const isMonth = (m) => /^\d{4}-\d{2}$/.test(m || '');
const nextMonth = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};
const feeOf = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : round2(Number(v)));
const emptyParts = () => ({ dca: 0, renfort: 0, libre: 0 });

export const newDcaPlan = ({ startMonth, amount }) => ({
  fundId: FUND_ID, startMonth, dcaSteps: [{ from: startMonth, amount: num(amount) }],
  orders: [], skipped: [], cycle: { ath: null, done: [] },
});

// Montant du DCA en vigueur un mois donné (dernier palier dont `from` ≤ mois).
export const dcaAt = (plan, month) => {
  let a = 0;
  [...(plan?.dcaSteps || [])].sort((x, y) => (x.from < y.from ? -1 : 1)).forEach(s => { if (s.from <= month) a = num(s.amount); });
  return a;
};

// Exécution du DCA d'un mois : première VL publiée à partir du 11. [date, vl] ou null.
export const execOn = (month, fundHistory) => {
  const from = `${month}-${String(EXEC_DAY).padStart(2, '0')}`;
  return (fundHistory || []).find(h => h[0] >= from && num(h[1]) > 0) || null;
};

const months = (start, end) => {
  const out = [];
  if (!isMonth(start) || !isMonth(end)) return out;
  for (let m = start; m <= end; m = nextMonth(m)) out.push(m);
  return out;
};

const hasDca = (plan, month) => (plan.orders || []).some(o => o.month === month && num(o.parts?.dca) > 0);

// Ordres DCA automatiques à ajouter : un par mois écoulé (aujourd'hui ≥ le 11, VL publiée),
// sauf mois déjà validé ou supprimé à la main (`skipped`). Rejouable sans doublon.
export const autoOrders = (plan, fundHistory, today) => {
  const out = [];
  for (const m of months(plan?.startMonth, (today || '').slice(0, 7))) {
    if (today < `${m}-${String(EXEC_DAY).padStart(2, '0')}`) continue;
    if (hasDca(plan, m) || (plan.skipped || []).includes(m)) continue;
    const e = execOn(m, fundHistory);
    const eur = dcaAt(plan, m);
    if (!e || e[0] > today || !(eur > 0)) continue;
    out.push({
      id: Date.parse(`${e[0]}T04:34:00Z`), date: e[0], eur, shares: round4(eur / e[1]), price: e[1], fee: null,
      parts: { dca: eur, renfort: 0, libre: 0 }, month: m, auto: true,
    });
  }
  return out;
};

export const dcaStats = (orders) => {
  let shares = 0, invested = 0, fees = 0, feesKnown = 0;
  (orders || []).forEach(o => {
    shares += num(o.shares);
    invested += num(o.eur);
    const f = feeOf(o.fee);
    if (f != null) { fees += f; feesKnown += 1; }
  });
  return { shares: round4(shares) === 0 ? 0 : shares, invested: round2(invested), pru: shares > 0 ? invested / shares : 0, fees: round2(fees), feesKnown };
};

// Nouveau plus haut de l'indice → nouveau cycle, paliers réarmés.
export const syncCycle = (plan, index) => {
  const ath = num(index?.ath);
  if (!(ath > 0)) return plan;
  const c = plan.cycle || {};
  if (c.ath == null || ath > num(c.ath) + 1e-9) return { ...plan, cycle: { ath, done: [] } };
  return plan;
};

// Palier de krach à conseiller : le plus profond atteint et pas encore fait dans ce cycle.
export const pendingTier = (plan, index, month) => {
  const dd = num(index?.drawdown);
  const done = plan.cycle?.done || [];
  const reached = CRASH_TIERS.filter(t => dd >= t.dd && !done.includes(t.dd));
  if (!reached.length) return null;
  const tier = reached[reached.length - 1];
  return { tier, dd, amount: tier.months * dcaAt(plan, month) };
};

// Marque faits tous les paliers atteints par la baisse du moment (le renfort au palier
// profond vaut pour les paliers moins profonds).
const markReached = (plan, index) => {
  const dd = num(index?.drawdown);
  const done = [...new Set([...(plan.cycle?.done || []), ...CRASH_TIERS.filter(t => dd >= t.dd).map(t => t.dd)])].sort((a, b) => a - b);
  return { ...plan, cycle: { ...(plan.cycle || {}), done } };
};

export const skipTier = (plan, index) => markReached(syncCycle(plan, index), index);

const checkParts = (eur, parts) => {
  const p = { ...emptyParts(), ...Object.fromEntries(Object.entries(parts || {}).map(([k, v]) => [k, num(v)])) };
  if (Object.values(p).some(v => v < 0)) return null;
  if (Math.abs(p.dca + p.renfort + p.libre - eur) > 0.005) return null;
  return { dca: p.dca, renfort: p.renfort, libre: p.libre };
};

const buildOrder = ({ id, date, eur, shares, price, fee, parts, month }, fallbackParts) => {
  const e = num(eur), s = num(shares);
  if (!date || !(e > 0) || !(s > 0)) return null;
  const ps = parts ? checkParts(e, parts) : fallbackParts(e);
  if (!ps) return null;
  return {
    id: id ?? Date.now(), date, eur: round2(e), shares: s, price: num(price) > 0 ? num(price) : round4(e / s),
    fee: feeOf(fee), parts: ps, month: isMonth(month) ? month : date.slice(0, 7),
  };
};

// Ordre manuel. Sans répartition : renfort si un palier de krach est en attente, sinon libre.
export const addDcaOrder = (plan, input, { index, today } = {}) => {
  let p = syncCycle(plan, index);
  const pend = pendingTier(p, index, (today || input.date || '').slice(0, 7));
  const order = buildOrder(input, (e) => (pend ? { dca: 0, renfort: e, libre: 0 } : { dca: 0, renfort: 0, libre: e }));
  if (!order) return null;
  p = { ...p, orders: [...(p.orders || []), order] };
  if (order.parts.renfort > 0 && pend) p = markReached(p, index);
  return p;
};

// Correction (montants réels du relevé). L'ordre perd « auto » : il ne sera plus recréé.
export const updateDcaOrder = (plan, id, input) => {
  const o = (plan.orders || []).find(x => x.id === id);
  if (!o) return null;
  const keys = Object.keys(o.parts || {}).filter(k => num(o.parts[k]) > 0);
  const next = buildOrder(
    { id, date: input.date ?? o.date, eur: input.eur ?? o.eur, shares: input.shares ?? o.shares, price: input.price, fee: input.fee === undefined ? o.fee : input.fee, parts: input.parts, month: input.month ?? o.month },
    (e) => (Math.abs(e - num(o.eur)) < 0.005 ? o.parts : keys.length === 1 ? { ...emptyParts(), [keys[0]]: e } : null),
  );
  if (!next) return null;
  return { ...plan, orders: plan.orders.map(x => (x.id === id ? next : x)) };
};

// Suppression. Un ordre qui portait le DCA d'un mois rend ce mois « sauté » (pas recréé).
export const removeDcaOrder = (plan, id) => {
  const o = (plan.orders || []).find(x => x.id === id);
  if (!o) return null;
  const skipped = num(o.parts?.dca) > 0 && o.month ? [...new Set([...(plan.skipped || []), o.month])].sort() : (plan.skipped || []);
  return { ...plan, orders: plan.orders.filter(x => x.id !== id), skipped };
};

export const unskipMonth = (plan, month) => ({ ...plan, skipped: (plan.skipped || []).filter(m => m !== month) });

// Mois du début du DCA à aujourd'hui, du plus récent au plus ancien.
// Statut : tenu (DCA validé) · sauté (supprimé) · à venir (mois en cours avant le 11) ·
// en attente (date passée, VL pas encore publiée ou ordre à saisir).
export const dcaMonths = (plan, today) => months(plan?.startMonth, (today || '').slice(0, 7)).map(m => {
  const os = (plan.orders || []).filter(o => o.month === m).sort((a, b) => (a.date < b.date ? 1 : -1));
  const sum = (k) => round2(os.reduce((t, o) => t + num(o.parts?.[k]), 0));
  const dca = sum('dca');
  const status = dca > 0 ? 'tenu'
    : (plan.skipped || []).includes(m) ? 'sauté'
      : today < `${m}-${String(EXEC_DAY).padStart(2, '0')}` ? 'à venir' : 'en attente';
  return { month: m, status, dca, renfort: sum('renfort'), libre: sum('libre'), eur: round2(os.reduce((t, o) => t + num(o.eur), 0)), base: dcaAt(plan, m), orders: os };
}).reverse();

// Mois tenus d'affilée, du plus récent (un mois en cours pas encore exécuté ne casse pas la série).
export const dcaStreak = (ms) => {
  let n = 0;
  for (const [i, m] of (ms || []).entries()) {
    if (m.status === 'tenu') n++;
    else if (i === 0 && (m.status === 'à venir' || m.status === 'en attente')) continue;
    else break;
  }
  return n;
};

// Ligne PEA mise à jour : la ligne Bourso Monde prend les parts du journal, le reste intact.
export const withHolding = (acc, plan) => {
  const shares = Math.round(dcaStats(plan.orders).shares * 1e6) / 1e6;
  const holdings = [...(acc.isPortfolio ? acc.holdings || [] : [])];
  const i = holdings.findIndex(h => h.fundId === plan.fundId);
  if (i >= 0) holdings[i] = { ...holdings[i], shares };
  else holdings.push({ fundId: plan.fundId, shares, lastVL: null, vlAt: null });
  const { balance, ...rest } = acc;
  return { ...rest, isPortfolio: true, cash: acc.isPortfolio ? num(acc.cash) : num(acc.cash ?? balance), holdings, dcaPlan: plan };
};

// --- Simulateur de projection (onglet Bourse) ---
// Part de la situation actuelle (`value` = valeur du jour, `invested` = versé à ce jour),
// verse `monthly` en fin de chaque mois, capitalise au taux annuel `rate` (composé
// mensuellement), augmente le versement de `stepUp` chaque année et ramène la valeur en
// euros d'aujourd'hui avec `inflation`. Une ligne par année écoulée.
export const projectDca = ({ value = 0, invested = 0, monthly = 0, rate = 0, years = 0, stepUp = 0, inflation = 0 }) => {
  const rm = (1 + num(rate)) ** (1 / 12) - 1;
  let v = num(value), paid = num(invested), m = num(monthly);
  const rows = [];
  for (let y = 1; y <= Math.max(0, Math.floor(num(years))); y++) {
    const start = v;
    for (let k = 0; k < 12; k++) v = v * (1 + rm) + m;
    paid += 12 * m;
    rows.push({
      year: y, monthly: m, yearPaid: 12 * m, invested: round2(paid), value: v, gains: v - paid,
      yearGain: v - start - 12 * m, real: v / (1 + num(inflation)) ** y,
    });
    m = round2(m * (1 + num(stepUp)));
  }
  return rows;
};

// Rendement annuel moyen d'une série [[date, cours]] (du premier au dernier point).
export const cagr = (history) => {
  if (!history || history.length < 2) return null;
  const [d0, p0] = history[0], [d1, p1] = history[history.length - 1];
  const yrs = (Date.parse(d1) - Date.parse(d0)) / (365.25 * 86400000);
  if (!(p0 > 0) || !(yrs > 0)) return null;
  return (p1 / p0) ** (1 / yrs) - 1;
};

// --- Invitation « si tu peux » quand un vrai krach dure (déc. 2026) ---
// Hors règles figées (les paliers −10 / −20 / −30 % restent des renforts ponctuels).
// Seulement sur un krach majeur (seuil choisi par Thomas le 9/12/2026) : indice à −30 % ou
// plus de son plus haut depuis au moins DIP_MIN_DAYS jours → proposer, une fois par mois,
// 2 mois de DCA en plus. Fait dès que les achats libres du mois atteignent le montant.
// À −10 / −20 % : renforts ponctuels seulement, pas d'invitation mensuelle.
export const DIP_TIERS = [{ dd: 0.3, months: 2 }];
export const DIP_MIN_DAYS = 30;

export const dipBonus = (plan, index, today) => {
  const dd = num(index?.drawdown);
  const tier = DIP_TIERS.find(t => dd >= t.dd);
  const hist = index?.history || [];
  if (!tier || !today || !hist.length) return null;
  const floor = DIP_TIERS[DIP_TIERS.length - 1].dd;
  let since = null;
  for (let i = hist.length - 1; i >= 0; i--) {
    if (!(num(hist[i][2]) >= floor)) break;
    since = hist[i][0];
  }
  if (!since) return null;
  const days = Math.round((Date.parse(today) - Date.parse(since)) / 86400000);
  if (days < DIP_MIN_DAYS) return null;
  const month = today.slice(0, 7);
  const amount = round2(tier.months * dcaAt(plan, month));
  if (!(amount > 0)) return null;
  const libre = round2((plan?.orders || []).filter(o => (o.date || '').slice(0, 7) === month).reduce((s, o) => s + num(o.parts?.libre), 0));
  return { amount, months: tier.months, dd, since, days, libre, done: libre >= amount - 0.005 };
};
