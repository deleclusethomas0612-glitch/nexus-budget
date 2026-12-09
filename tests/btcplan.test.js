import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  zoneFor, marketFromCandles, marketOrCache, syncCycle, pockets, weightedPru,
  monthAdvice, buyTiers, sellTiers, nextThresholds, newPlan,
  applyMonth, applyBuyTier, applySell, keptStats, updatePlan,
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

test('réserve vide : paliers atteints à 0 €, pointage possible, réserve jamais négative', () => {
  const plan = mk({ reserve: 0 });
  const tiers = buyTiers(plan, market);
  assert.deepEqual(tiers.map(t => t.amount), [0, 0, 0]);
  assert.equal(tiers[0].reached, true);
  const r = applyBuyTier(plan, 0.09, market, { dd: 0.4, eur: 200, btc: 0.0045 });
  assert.equal(r.plan.reserve, 0);
  close(r.qty, 0.0945);
  assert.ok(r.plan.cycle.buyDone.includes(0.4));
  assert.equal(r.plan.cycle.buyBase, 0);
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

test('weightedPru : moyenne pondérée, sans division par zéro', () => {
  assert.equal(weightedPru(0.1, 50000, 0.1, 4000), 45000);
  assert.equal(weightedPru(0, 0, 0, 0), 0);
});

test('applyMonth : zone Cher, le non-investi part en réserve', () => {
  const cher = { ...market, mayer: 1.5 };
  const r = applyMonth(mk(), 0.09, cher, { month: '2026-12', eur: 50, btc: 0.001 });
  assert.equal(r.plan.reserve, 1050);
  assert.equal(r.plan.months['2026-12'].planned, 50);
  assert.equal(r.plan.months['2026-12'].zone, 'cher');
  close(r.qty, 0.091);
});

test('applyMonth : un mois déjà pointé ne se rejoue pas', () => {
  const r = applyMonth(mk(), 0.09, market, { month: '2026-12', eur: 150, btc: 0.003 });
  const again = applyMonth(r.plan, r.qty, market, { month: '2026-12', eur: 150, btc: 0.003 });
  assert.equal(again.plan, r.plan);
  assert.equal(again.qty, r.qty);
});

test('applySell : vente sur la part active, PRU inchangé, produit en réserve', () => {
  const hot = { ...market, mayer: 1.4 };
  const r = applySell(mk({ pru: 20000 }), 0.09, hot, { mult: 2, eur: 3000, btc: 0.015 });
  close(r.qty, 0.075);
  close(r.plan.soldQty, 0.015);
  assert.equal(r.plan.reserve, 4000);
  assert.equal(r.plan.pru, 20000);
  close(r.plan.cycle.sellBase, 0.045);
  assert.ok(r.plan.cycle.sellDone.includes(2));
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

test('weightedPru : PRU inconnu (0) avec BTC déjà détenus → reste inconnu', () => {
  assert.equal(weightedPru(0.09, 0, 0.003, 150), 0);
  assert.equal(weightedPru(0, 0, 0.003, 150), 50000);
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
