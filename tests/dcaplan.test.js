import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FUND_ID, EXEC_DAY, CRASH_TIERS, newDcaPlan, dcaAt, execOn, autoOrders, dcaStats, syncCycle, pendingTier,
  addDcaOrder, updateDcaOrder, removeDcaOrder, unskipMonth, skipTier, dcaMonths, dcaStreak, withHolding, projectDca, cagr, dipBonus,
} from '../src/dcaplan.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
// VL Bourso Monde réelles (Yahoo) : le 11/10/2026 est un dimanche, le 11/11 est férié.
const fund = [
  ['2026-09-10', 118.74], ['2026-09-11', 119.83], ['2026-10-09', 124.1], ['2026-10-12', 125.09],
  ['2026-11-10', 121.68], ['2026-11-12', 124.33], ['2026-12-07', 120.77],
];
const plan0 = () => newDcaPlan({ startMonth: '2026-09', amount: 50 });
const idx = (drawdown, ath = 700) => ({ price: ath * (1 - drawdown), ath, athAt: '2026-10-12', drawdown });

test('règles figées : exécution le 11, paliers −10 / −20 / −30 % = 1 / 2 / 3 mois', () => {
  assert.equal(FUND_ID, '0P0001US9F');
  assert.equal(EXEC_DAY, 11);
  assert.deepEqual(CRASH_TIERS.map(t => [t.dd, t.months]), [[0.1, 1], [0.2, 2], [0.3, 3]]);
});

test('dcaAt : montant en vigueur selon les paliers de DCA', () => {
  const p = { ...plan0(), dcaSteps: [{ from: '2026-09', amount: 50 }, { from: '2027-03', amount: 80 }] };
  assert.equal(dcaAt(p, '2026-12'), 50);
  assert.equal(dcaAt(p, '2027-03'), 80);
  assert.equal(dcaAt(p, '2026-08'), 0);
});

test('execOn : VL du 11, sinon la suivante publiée ; null si aucune', () => {
  assert.deepEqual(execOn('2026-09', fund), ['2026-09-11', 119.83]);
  assert.deepEqual(execOn('2026-10', fund), ['2026-10-12', 125.09]);
  assert.deepEqual(execOn('2026-11', fund), ['2026-11-12', 124.33]);
  assert.equal(execOn('2026-12', fund), null);
});

test('autoOrders : un ordre DCA par mois écoulé, au prix réel, sans doublon', () => {
  const add = autoOrders(plan0(), fund, '2026-12-09');
  assert.deepEqual(add.map(o => [o.date, o.month, o.eur, o.price]), [
    ['2026-09-11', '2026-09', 50, 119.83], ['2026-10-12', '2026-10', 50, 125.09], ['2026-11-12', '2026-11', 50, 124.33],
  ]);
  assert.ok(add.every(o => o.auto && o.parts.dca === 50 && o.fee === null));
  close(add[0].shares, 0.4173);
  assert.equal(new Set(add.map(o => o.id)).size, 3);
  const p = { ...plan0(), orders: add };
  assert.deepEqual(autoOrders(p, fund, '2026-12-09'), []);
  // Avant le 11, ou VL pas encore publiée : rien.
  assert.deepEqual(autoOrders(plan0(), fund, '2026-09-10'), []);
  assert.deepEqual(autoOrders(p, fund, '2026-12-11'), []);
});

test('ordre corrigé : perd « auto », n\'est jamais recréé ; ordre supprimé : mois sauté', () => {
  const p = { ...plan0(), orders: autoOrders(plan0(), fund, '2026-12-09') };
  const id = p.orders[0].id;
  const u = updateDcaOrder(p, id, { date: '2026-09-11', eur: 50, shares: 0.4171, fee: 0 });
  const o = u.orders.find(x => x.id === id);
  assert.equal(o.auto, undefined);
  assert.equal(o.shares, 0.4171);
  assert.equal(o.parts.dca, 50);
  assert.deepEqual(autoOrders(u, fund, '2026-12-09'), []);
  const r = removeDcaOrder(u, p.orders[1].id);
  assert.deepEqual(r.skipped, ['2026-10']);
  assert.deepEqual(autoOrders(r, fund, '2026-12-09'), []);
  const back = unskipMonth(r, '2026-10');
  assert.deepEqual(autoOrders(back, fund, '2026-12-09').map(x => x.month), ['2026-10']);
});

test('dcaStats : parts, investi, prix moyen, frais saisis', () => {
  const s = dcaStats([
    { date: '2026-09-11', eur: 50, shares: 0.4, parts: { dca: 50 }, fee: null },
    { date: '2026-10-12', eur: 100, shares: 0.8, parts: { libre: 100 }, fee: 0.5 },
  ]);
  close(s.shares, 1.2);
  assert.equal(s.invested, 150);
  close(s.pru, 125);
  assert.equal(s.fees, 0.5);
  assert.equal(s.feesKnown, 1);
  assert.deepEqual(dcaStats([]), { shares: 0, invested: 0, pru: 0, fees: 0, feesKnown: 0 });
});

test('krach : le palier le plus profond seul, en mois de DCA de poche', () => {
  let p = syncCycle(plan0(), idx(0.24));
  const t = pendingTier(p, idx(0.24), '2026-12');
  assert.equal(t.tier.dd, 0.2);
  assert.equal(t.amount, 100);
  assert.equal(pendingTier(p, idx(0.05), '2026-12'), null);
  // Renfort saisi : paliers atteints marqués faits, la remontée ne repropose rien.
  p = addDcaOrder(p, { date: '2026-12-09', eur: 100, shares: 0.8 }, { index: idx(0.24), today: '2026-12-09' });
  assert.equal(p.orders[0].parts.renfort, 100);
  assert.deepEqual(p.cycle.done, [0.1, 0.2]);
  assert.equal(pendingTier(p, idx(0.15), '2026-12'), null);
  assert.equal(pendingTier(p, idx(0.31), '2026-12').tier.dd, 0.3);
  // Nouveau plus haut : paliers réarmés.
  const q = syncCycle(p, idx(0.12, 800));
  assert.deepEqual(q.cycle, { ath: 800, done: [] });
  assert.equal(pendingTier(q, idx(0.12, 800), '2026-12').tier.dd, 0.1);
});

test('skipTier : passer un palier sans renforcer', () => {
  const p = skipTier(syncCycle(plan0(), idx(0.22)), idx(0.22));
  assert.deepEqual(p.cycle.done, [0.1, 0.2]);
});

test('addDcaOrder : libre hors krach, refus des montants invalides, répartition imposée', () => {
  const ctx = { index: idx(0.03), today: '2026-12-09' };
  const p = addDcaOrder(plan0(), { date: '2026-12-02', eur: 30, shares: 0.25 }, ctx);
  assert.deepEqual(p.orders[0].parts, { dca: 0, renfort: 0, libre: 30 });
  assert.equal(p.orders[0].month, '2026-12');
  assert.equal(addDcaOrder(plan0(), { date: '2026-12-02', eur: 30, shares: 0 }, ctx), null);
  assert.equal(addDcaOrder(plan0(), { date: '2026-12-02', eur: 30, shares: 0.2, parts: { dca: 20, renfort: 0, libre: 5 } }, ctx), null);
  const d = addDcaOrder(plan0(), { date: '2026-12-02', eur: 50, shares: 0.4, parts: { dca: 50, renfort: 0, libre: 0 }, month: '2026-11' }, ctx);
  assert.equal(d.orders[0].month, '2026-11');
  assert.deepEqual(autoOrders(d, fund, '2026-12-09').map(o => o.month), ['2026-09', '2026-10']);
});

test('dcaMonths et série : tenu / sauté / à venir', () => {
  let p = { ...plan0(), orders: autoOrders(plan0(), fund, '2026-12-09') };
  p = removeDcaOrder(p, p.orders.find(o => o.month === '2026-10').id);
  const ms = dcaMonths(p, '2026-12-09');
  assert.deepEqual(ms.map(m => [m.month, m.status]), [
    ['2026-12', 'à venir'], ['2026-11', 'tenu'], ['2026-10', 'sauté'], ['2026-09', 'tenu'],
  ]);
  assert.equal(ms[1].dca, 50);
  assert.equal(dcaStreak(ms), 1);
  assert.equal(dcaStreak(dcaMonths({ ...plan0(), orders: autoOrders(plan0(), fund, '2026-12-09') }, '2026-12-09')), 3);
});

test('withHolding : la ligne Bourso Monde du PEA suit le journal, le reste intact', () => {
  const p = { ...plan0(), orders: autoOrders(plan0(), fund, '2026-12-09') };
  const acc = { id: 1, name: 'PEA', isPortfolio: true, cash: 12, holdings: [{ fundId: '1rTGPEA', shares: 3, lastVL: 6 }, { fundId: FUND_ID, shares: 9, lastVL: 120, vlAt: 5 }] };
  const a = withHolding(acc, p);
  assert.equal(a.cash, 12);
  assert.deepEqual(a.holdings[0], acc.holdings[0]);
  close(a.holdings[1].shares, dcaStats(p.orders).shares);
  assert.equal(a.holdings[1].lastVL, 120);
  assert.equal(a.dcaPlan, p);
  // Compte simple : son solde devient les liquidités, la ligne est créée.
  const b = withHolding({ id: 2, name: 'PEA', balance: 40 }, p);
  assert.equal(b.isPortfolio, true);
  assert.equal(b.cash, 40);
  assert.equal(b.holdings.length, 1);
  assert.equal(b.balance, undefined);
});

test('projectDca : versements en fin de mois, intérêts composés mensuels, une ligne par année', () => {
  // Taux nul : la valeur = ce qui est déjà là + les versements.
  const flat = projectDca({ value: 150, invested: 150, monthly: 50, rate: 0, years: 2 });
  assert.equal(flat.length, 2);
  assert.deepEqual([flat[1].year, flat[1].invested, flat[1].value, flat[1].gains], [2, 1350, 1350, 0]);
  // 12 %/an sur un capital seul.
  close(projectDca({ value: 1000, invested: 1000, monthly: 0, rate: 0.12, years: 1 })[0].value, 1120, 1e-6);
  // Annuité : 1 %/mois, 100 €/mois pendant 12 mois.
  const r = projectDca({ value: 0, invested: 0, monthly: 100, rate: 1.01 ** 12 - 1, years: 1 })[0];
  close(r.value, 100 * (1.01 ** 12 - 1) / 0.01, 1e-6);
  close(r.gains, r.value - 1200, 1e-9);
  assert.equal(r.yearPaid, 1200);
  // Augmentation annuelle du versement et inflation.
  const up = projectDca({ value: 0, invested: 0, monthly: 100, rate: 0, years: 2, stepUp: 0.1, inflation: 0.02 });
  assert.equal(up[1].invested, 1200 + 1320);
  close(up[1].real, 2520 / 1.02 ** 2, 1e-9);
  assert.equal(up[1].monthly, 110);
});

test('cagr : rendement annuel moyen entre deux dates', () => {
  close(cagr([['2010-01-01', 100], ['2020-01-01', 200]]), 2 ** (1 / 10) - 1, 1e-3);
  assert.equal(cagr([]), null);
});

// --- Invitation « si tu peux » quand un vrai krach dure (déc. 2026) ---
const idxHist = (dd, daysIn) => {
  const h = [];
  for (let i = 120; i >= 0; i--) {
    const d = new Date(Date.UTC(2026, 11, 9) - i * 86400000).toISOString().slice(0, 10);
    h.push([d, 500, i <= daysIn ? dd : 0.05]);
  }
  return h;
};
const dipPlan = () => newDcaPlan({ startMonth: '2026-09', amount: 50 });
const krach = (dd, daysIn) => ({ price: 500, ath: 700, drawdown: dd, history: idxHist(dd, daysIn) });

test('dipBonus DCA Bourse : −30 % ou plus depuis plus de 30 jours → +2 mois de DCA', () => {
  const b = dipBonus(dipPlan(), krach(0.33, 40), '2026-12-09');
  assert.equal(b.amount, 100);
  assert.equal(b.days, 40);
  assert.equal(b.done, false);
});

test('dipBonus DCA Bourse : rien sous −30 % (renforts ponctuels seulement), ni si le krach dure moins de 30 jours', () => {
  assert.equal(dipBonus(dipPlan(), krach(0.12, 90), '2026-12-09'), null);
  assert.equal(dipBonus(dipPlan(), krach(0.25, 90), '2026-12-09'), null);
  assert.equal(dipBonus(dipPlan(), krach(0.33, 20), '2026-12-09'), null);
  assert.equal(dipBonus(dipPlan(), { ...krach(0.33, 40), history: [] }, '2026-12-09'), null);
});

test('dipBonus DCA Bourse : fait dès que les achats libres du mois atteignent le montant', () => {
  const p = { ...dipPlan(), orders: [{ id: 1, date: '2026-12-05', eur: 100, shares: 0.8, price: 125, fee: null, parts: { dca: 0, renfort: 0, libre: 100 }, month: '2026-12' }] };
  assert.equal(dipBonus(p, krach(0.33, 40), '2026-12-09').done, true);
});
