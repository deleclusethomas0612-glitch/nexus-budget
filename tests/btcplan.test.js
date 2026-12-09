import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  zoneFor, marketFromCandles, marketOrCache, syncCycle, pockets,
  monthAdvice, buyTiers, sellTiers, nextThresholds, newPlan, keptStats, updatePlan, historyFromCandles,
  migratePlan, derivePlan, ordersStats, addOrder, updateOrder, removeOrder, verdict, orderFee,
} from '../src/btcplan.js';

const market = { price: 44600, ma200: 60000, mayer: 0.743, ath: 107500, athAt: '2025-10-06' };
const mk = (over = {}) => newPlan({ pru: 48200, dcaBase: 100, reserve: 1000, buyDone: [], sellDone: [], ...over }, 0.09, market);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);

test('zoneFor : bornes des zones', () => {
  assert.equal(zoneFor(0.79).id, 'soldes');
  assert.equal(zoneFor(0.8).id, 'normal');
  assert.equal(zoneFor(1.3).id, 'cher');
  assert.equal(zoneFor(1.8).id, 'euphorie');
  assert.equal(zoneFor(null), null);
});

test('marketFromCandles : MM200, ATH et cours le plus récent, ordre quelconque', () => {
  const candles = Array.from({ length: 250 }, (_, i) => [i * 86400, i - 1, i + 1, i, i, 1]).reverse();
  const m = marketFromCandles(candles);
  assert.equal(m.price, 249);
  assert.equal(m.ma200, 149.5);
  assert.equal(m.ath, 250);
  close(m.mayer, 249 / 149.5);
  assert.equal(m.athAt, new Date(249 * 86400 * 1000).toISOString().slice(0, 10));
});

test('marketFromCandles : moins de 200 jours → pas de MM200 ni de jauge', () => {
  const candles = Array.from({ length: 150 }, (_, i) => [i * 86400, i, i + 1, i, i, 1]);
  const m = marketFromCandles(candles);
  assert.equal(m.ma200, null);
  assert.equal(m.mayer, null);
});

test('marketOrCache : repli sur le marché en cache quand le live manque', () => {
  const m = { price: 1 };
  assert.deepEqual(marketOrCache(null, { market: m }), { market: m, stale: true });
  assert.deepEqual(marketOrCache(null, {}), { market: null, stale: true });
  assert.deepEqual(marketOrCache(m, {}), { market: m, stale: false });
});

test('monthAdvice : DCA modulé selon la zone', () => {
  const plan = mk();
  assert.equal(monthAdvice(plan, market).amount, 150);
  assert.equal(monthAdvice(plan, { ...market, mayer: 1.5 }).amount, 50);
  assert.equal(monthAdvice(plan, { ...market, mayer: 2 }).amount, 0);
});

test('buyTiers : paliers atteints à −58 % et prix des seuils', () => {
  const tiers = buyTiers(mk(), market);
  assert.deepEqual(tiers.map(t => t.reached), [true, true, false]);
  assert.equal(tiers[0].price, 64500);
  assert.deepEqual(tiers.map(t => t.amount), [250, 350, 1000]);
});

test('buyTiers : montants calculés sur la réserve photographiée au 1er renfort', () => {
  const p = mk();
  const plan = { ...p, reserve: 750, cycle: { ...p.cycle, buyBase: 1000, buyDone: [0.4] } };
  const tiers = buyTiers(plan, market);
  assert.deepEqual(tiers.map(t => t.amount), [250, 350, 750]);
  assert.deepEqual(tiers.map(t => t.done), [true, false, false]);
});

test('sellTiers : rien sans PRU', () => {
  assert.deepEqual(sellTiers(mk({ pru: 0 }), 0.09, market), []);
});

test('sellTiers : ×2 atteint seulement si la jauge est ≥ 1,3', () => {
  const plan = mk({ pru: 20000 });
  const hot = sellTiers(plan, 0.09, { ...market, mayer: 1.4 });
  assert.deepEqual(hot.map(t => t.reached), [true, false, false]);
  close(hot[0].btc, 0.015);
  const cold = sellTiers(plan, 0.09, { ...market, mayer: 1.2 });
  assert.deepEqual(cold.map(t => t.reached), [false, false, false]);
});

test('nextThresholds : premier palier ni atteint ni fait', () => {
  const n = nextThresholds(mk(), 0.09, market);
  assert.equal(n.buy.dd, 0.7);
  assert.equal(n.sell.mult, 2);
});

test('pockets : coffre = 50 % de tout ce qui a été accumulé', () => {
  const p = pockets(0.09, { soldQty: 0.01 });
  close(p.vault, 0.05);
  close(p.active, 0.04);
  assert.deepEqual(pockets(0, { soldQty: 0 }), { vault: 0, active: 0 });
});

test('syncCycle : nouvel ATH → renforts remis à zéro ; sinon même référence', () => {
  const p = mk({ buyDone: [0.4] });
  assert.equal(syncCycle(p, market), p);
  const s = syncCycle(p, { ...market, ath: 110000 });
  assert.deepEqual(s.cycle.buyDone, []);
  assert.equal(s.cycle.buyBase, null);
  assert.equal(s.cycle.ath, 110000);
});

test('syncCycle : cours sous 1,5 × PRU → profits remis à zéro', () => {
  const p = mk({ pru: 20000, sellDone: [2] });
  assert.equal(syncCycle(p, market), p);
  const s = syncCycle(p, { ...market, price: 29000 });
  assert.deepEqual(s.cycle.sellDone, []);
  assert.equal(s.cycle.sellBase, null);
});

test('keptStats : tenu à ±10 % du montant conseillé', () => {
  const plan = { months: { a: { planned: 100, eur: 108 }, b: { planned: 100, eur: 120 }, c: { planned: 0, eur: 0 } } };
  assert.deepEqual(keptStats(plan), { kept: 2, total: 3 });
});

test('updatePlan : réglages après un nouvel ATH → les paliers cochés survivent à syncCycle', () => {
  const p = mk();
  const m2 = { ...market, ath: 120000, price: 70000 };
  const u = updatePlan(p, { pru: 48200, dcaBase: 100, reserve: 1000, buyDone: [0.4], sellDone: [] }, 0.09, m2);
  assert.equal(u.cycle.ath, 120000);
  assert.deepEqual(syncCycle(u, m2).cycle.buyDone, [0.4]);
  assert.equal(u.cycle.buyBase, 1000);
  assert.deepEqual(u.months, p.months);
});

test('buyTiers : réserve vide → renfort conseillé de ta poche = 1 / 2 / 3 mois de DCA', () => {
  const tiers = buyTiers(mk({ reserve: 0 }), market);
  assert.deepEqual(tiers.map(t => t.pocket), [100, 200, 300]);
  assert.deepEqual(buyTiers(mk(), market).map(t => t.pocket), [0, 0, 0]);
});

test('historyFromCandles : clôtures quotidiennes + jauge du jour sur les N derniers jours', () => {
  const candles = Array.from({ length: 250 }, (_, i) => [i * 86400, i, i + 1, i, i + 1, 1]).reverse();
  const h = historyFromCandles(candles, 10);
  assert.equal(h.length, 10);
  assert.equal(h[9][0], new Date(249 * 86400 * 1000).toISOString().slice(0, 10));
  assert.equal(h[9][1], 250);
  close(h[9][2], 250 / 150.5);
  const old = historyFromCandles(candles, 1000);
  assert.equal(old.length, 250);
  assert.equal(old[0][2], null);
});

// --- Journal des ordres (spec 2026-12-09-journal-btc) ---
const p0 = () => migratePlan(mk());
const cher = { ...market, mayer: 1.5 };

test('réserve vide : paliers atteints à 0 €, renfort saisi sans rendre la réserve négative', () => {
  const plan = migratePlan(mk({ reserve: 0 }));
  assert.deepEqual(buyTiers(plan, market).map(t => t.amount), [0, 0, 0]);
  const r = addOrder(plan, market, { id: 1, date: '2026-12-09', side: 'buy', eur: 200, btc: 0.0045, kind: 'renfort', ref: 0.4 });
  assert.equal(r.reserve, 0);
  assert.ok(r.cycle.buyDone.includes(0.4));
  assert.equal(r.cycle.buyBase, 0);
});

test('migratePlan : journal vide, champs v1 retirés, déjà migré → même référence', () => {
  const m = p0();
  assert.deepEqual(m.orders, []);
  assert.equal(m.pru, undefined);
  assert.equal(m.months, undefined);
  assert.equal(m.dcaBase, 100);
  assert.equal(m.reserve, 1000);
  assert.equal(migratePlan(m), m);
});

test("ordersStats : PRU pondéré à l'achat, inchangé à la vente, plus-value réalisée", () => {
  const s = ordersStats([
    { id: 1, date: '2026-01-01', side: 'buy', eur: 5000, btc: 0.1 },
    { id: 2, date: '2026-02-01', side: 'buy', eur: 4000, btc: 0.1 },
    { id: 3, date: '2026-03-01', side: 'sell', eur: 6000, btc: 0.1 },
  ]);
  close(s.qty, 0.1);
  close(s.pru, 45000);
  assert.equal(s.invested, 9000);
  assert.equal(s.proceeds, 6000);
  close(s.realized, 1500);
  close(s.soldQty, 0.1);
  assert.deepEqual(ordersStats([]), { qty: 0, pru: 0, invested: 0, proceeds: 0, realized: 0, soldQty: 0, minQty: 0, fees: 0 });
});

test('addOrder dca en zone Cher : non-investi en réserve, mois pointé avec sa zone', () => {
  const r = addOrder(p0(), cher, { id: 1, date: '2026-12-09', side: 'buy', eur: 50, btc: 0.001, kind: 'dca', ref: '2026-12' });
  assert.equal(r.reserve, 1050);
  assert.equal(r.orders[0].planned, 50);
  assert.equal(derivePlan(r).months['2026-12'].zone, 'cher');
  close(ordersStats(r.orders).qty, 0.001);
  assert.equal(r.pru, undefined);
});

test('addOrder pause (0 €) en Euphorie : réserve créditée du DCA, mois tenu', () => {
  const r = addOrder(p0(), { ...market, mayer: 2 }, { id: 1, date: '2026-12-09', side: 'buy', eur: 0, btc: 0, kind: 'dca', ref: '2026-12' });
  assert.equal(r.reserve, 1100);
  assert.deepEqual(keptStats(derivePlan(r)), { kept: 1, total: 1 });
});

test('addOrder renfort : réserve débitée et photographiée au 1er palier', () => {
  const r = addOrder(p0(), market, { id: 1, date: '2026-12-09', side: 'buy', eur: 250, btc: 0.0056, kind: 'renfort', ref: 0.4 });
  assert.equal(r.reserve, 750);
  assert.equal(r.cycle.buyBase, 1000);
});

test('addOrder vente : refusée au-delà de la quantité, profit crédité en réserve', () => {
  const hot = { ...market, mayer: 1.4, price: 100000 };
  const b = addOrder(p0(), hot, { id: 1, date: '2026-01-01', side: 'buy', eur: 3000, btc: 0.09, kind: 'libre' });
  assert.equal(b.reserve, 1000);
  assert.equal(addOrder(b, hot, { id: 2, date: '2026-12-09', side: 'sell', eur: 99999, btc: 0.2, kind: 'libre' }), null);
  const s = addOrder(b, hot, { id: 2, date: '2026-12-09', side: 'sell', eur: 1500, btc: 0.015, kind: 'profit', ref: 2 });
  assert.equal(s.reserve, 2500);
  assert.ok(s.cycle.sellDone.includes(2));
  close(s.cycle.sellBase, 0.045);
});

test("removeOrder : annule l'effet sur la réserve ; refuse une quantité négative", () => {
  const b = addOrder(p0(), market, { id: 1, date: '2026-01-01', side: 'buy', eur: 250, btc: 0.01, kind: 'renfort', ref: 0.4 });
  const s = addOrder(b, market, { id: 2, date: '2026-02-01', side: 'sell', eur: 400, btc: 0.01, kind: 'libre' });
  assert.equal(removeOrder(s, 1), null);
  const r = removeOrder(b, 1);
  assert.equal(r.reserve, 1000);
  assert.deepEqual(r.orders, []);
});

test('updateOrder : nouveaux montants, effet sur la réserve recalculé, type inchangé', () => {
  const a = addOrder(p0(), cher, { id: 1, date: '2026-12-09', side: 'buy', eur: 50, btc: 0.001, kind: 'dca', ref: '2026-12' });
  const u = updateOrder(a, 1, { date: '2026-12-10', eur: 100, btc: 0.002 });
  assert.equal(u.reserve, 1000);
  assert.equal(u.orders[0].kind, 'dca');
  assert.equal(u.orders[0].date, '2026-12-10');
  close(ordersStats(u.orders).qty, 0.002);
});

test("verdict : prix moyen vs moyenne des cours entre 1er et dernier achat (ventes : jusqu'à la dernière vente)", () => {
  const h = [['2026-01-01', 100, null], ['2026-01-02', 200, null], ['2026-01-03', 300, null], ['2026-01-04', 400, null]];
  const buys = [
    { id: 1, date: '2026-01-01', side: 'buy', eur: 100, btc: 1 },
    { id: 2, date: '2026-01-03', side: 'buy', eur: 100, btc: 0.5 },
  ];
  const v = verdict(buys, h);
  close(v.buyGap, (200 / 1.5) / 200 - 1);
  assert.equal(v.sellGap, null);
  const v2 = verdict([...buys, { id: 3, date: '2026-01-04', side: 'sell', eur: 400, btc: 1 }], h);
  close(v2.sellGap, 400 / 250 - 1);
  assert.deepEqual(verdict([], h), { buyGap: null, sellGap: null });
});

test("solde chronologique : refus si la quantité passe sous 0 à une date intermédiaire", () => {
  let p = addOrder(p0(), market, { id: 1, date: '2026-01-01', side: 'buy', eur: 5000, btc: 0.1, kind: 'libre' });
  p = addOrder(p, market, { id: 2, date: '2026-02-01', side: 'sell', eur: 3000, btc: 0.05, kind: 'libre' });
  p = addOrder(p, market, { id: 3, date: '2026-03-01', side: 'buy', eur: 5000, btc: 0.1, kind: 'libre' });
  assert.equal(removeOrder(p, 1), null);
  assert.equal(updateOrder(p, 1, { date: '2026-04-01', eur: 5000, btc: 0.1 }), null);
  assert.equal(addOrder(p, market, { id: 4, date: '2025-12-01', side: 'sell', eur: 100, btc: 0.01, kind: 'libre' }), null);
  assert.ok(ordersStats(p.orders).minQty >= 0);
});

test('saisies incohérentes : achat payé sans BTC ou vente sans BTC refusés ; pause et palier noté à 0 acceptés', () => {
  assert.equal(addOrder(p0(), market, { id: 1, date: '2026-01-01', side: 'buy', eur: 100, btc: 0, kind: 'libre' }), null);
  assert.equal(addOrder(p0(), market, { id: 1, date: '2026-01-01', side: 'sell', eur: 100, btc: 0, kind: 'libre' }), null);
  assert.ok(addOrder(p0(), market, { id: 1, date: '2026-01-01', side: 'buy', eur: 0, btc: 0, kind: 'renfort', ref: 0.4 }));
  assert.ok(addOrder(p0(), null, { id: 1, date: '2026-01-01', side: 'buy', eur: 100, btc: 0.002, kind: 'libre' }));
});

test('migratePlan : garde une copie des chiffres v1 (pru, soldQty, months)', () => {
  const m = migratePlan({ ...mk(), soldQty: 0.01 });
  assert.equal(m.v1.pru, 48200);
  assert.equal(m.v1.soldQty, 0.01);
});

test('frais par déduction : achat = € payés − BTC × cours ; vente = BTC × cours − € encaissés ; total dans ordersStats', () => {
  assert.equal(orderFee({ side: 'buy', eur: 101.5, btc: 0.002, price: 50000 }), 1.5);
  assert.equal(orderFee({ side: 'sell', eur: 98, btc: 0.002, price: 50000 }), 2);
  assert.equal(orderFee({ side: 'buy', eur: 99, btc: 0.002, price: 50000 }), 0);
  assert.equal(orderFee({ side: 'buy', eur: 100, btc: 0.002 }), null);
  const p = addOrder(p0(), market, { id: 1, date: '2026-01-01', side: 'buy', eur: 101.5, btc: 0.002, kind: 'libre', price: 50000 });
  assert.equal(p.orders[0].price, 50000);
  close(ordersStats(p.orders).fees, 1.5);
  const u = updateOrder(p, 1, { date: '2026-01-02', eur: 102, btc: 0.002, price: 50000 });
  close(ordersStats(u.orders).fees, 2);
});
