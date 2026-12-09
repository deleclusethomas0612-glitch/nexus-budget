import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  zoneFor, marketFromCandles, marketOrCache, syncCycle, pockets,
  monthAdvice, buyTiers, sellTiers, nextThresholds, newPlan, keptStats, updatePlan, historyFromCandles,
  migratePlan, derivePlan, ordersStats, addOrder, updateOrder, removeOrder, verdict, orderFee,
  currentAdvice, dcaAt, monthHistory, dcaStreak, MA_DAYS, dipBonus,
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

test('marketFromCandles : moyenne 300 j, ATH et cours le plus récent, ordre quelconque', () => {
  const candles = Array.from({ length: 350 }, (_, i) => [i * 86400, i - 1, i + 1, i, i, 1]).reverse();
  const m = marketFromCandles(candles);
  assert.equal(MA_DAYS, 300);
  assert.equal(m.price, 349);
  assert.equal(m.ma, 199.5);
  assert.equal(m.ath, 350);
  close(m.mayer, 349 / 199.5);
  assert.equal(m.athAt, new Date(349 * 86400 * 1000).toISOString().slice(0, 10));
});

test('marketFromCandles : moins de 300 jours → pas de moyenne ni de jauge', () => {
  const candles = Array.from({ length: 250 }, (_, i) => [i * 86400, i, i + 1, i, i, 1]);
  const m = marketFromCandles(candles);
  assert.equal(m.ma, null);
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

test('sellTiers : ×3 / ×5 / ×10, ×3 atteint seulement si la jauge est ≥ 1,3', () => {
  const plan = mk({ pru: 20000 });
  const hot = sellTiers(plan, 0.09, { ...market, price: 70000, mayer: 1.4 });
  assert.deepEqual(hot.map(t => t.mult), [3, 5, 10]);
  assert.deepEqual(hot.map(t => t.reached), [true, false, false]);
  close(hot[0].btc, 0.015);
  const cold = sellTiers(plan, 0.09, { ...market, price: 70000, mayer: 1.2 });
  assert.deepEqual(cold.map(t => t.reached), [false, false, false]);
});

test('nextThresholds : premier palier ni atteint ni fait', () => {
  const n = nextThresholds(mk(), 0.09, market);
  assert.equal(n.buy.dd, 0.7);
  assert.equal(n.sell.mult, 3);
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

test('buyTiers : réserve vide → renfort conseillé de ta poche = 1 / 2 / 3 mois de DCA', () => {
  const tiers = buyTiers(mk({ reserve: 0 }), market);
  assert.deepEqual(tiers.map(t => t.pocket), [100, 200, 300]);
  assert.deepEqual(buyTiers(mk(), market).map(t => t.pocket), [0, 0, 0]);
});

test('historyFromCandles : clôtures quotidiennes + jauge du jour sur les N derniers jours', () => {
  const candles = Array.from({ length: 350 }, (_, i) => [i * 86400, i, i + 1, i, i + 1, 1]).reverse();
  const h = historyFromCandles(candles, 10);
  assert.equal(h.length, 10);
  assert.equal(h[9][0], new Date(349 * 86400 * 1000).toISOString().slice(0, 10));
  assert.equal(h[9][1], 350);
  close(h[9][2], 350 / 200.5);
  const old = historyFromCandles(candles, 1000);
  assert.equal(old.length, 350);
  assert.equal(old[0][2], null);
});

// --- Journal des ordres v3 (ordres ventilés, réserve dérivée, conseil unique) ---
const ctx = (over = {}) => ({ market, history: [], today: '2026-12-09', ...over });
const p0 = () => migratePlan(mk());
const res = (p) => derivePlan(p).reserve;

test('migratePlan v1 : journal vide, réserve de départ, copie v1 ; idempotent', () => {
  const m = migratePlan({ ...mk(), soldQty: 0.01 });
  assert.deepEqual(m.orders, []);
  assert.equal(m.reserveInit, 1000);
  assert.equal(m.reserve, undefined);
  assert.equal(m.v1.pru, 48200);
  assert.equal(m.v1.soldQty, 0.01);
  assert.equal(res(m), 1000);
  assert.equal(migratePlan(m), m);
});

test('migratePlan v2 : ordres kind/ref convertis en parts, réserve conservée', () => {
  const v2 = { dcaBase: 100, reserve: 1050, cycle: { ath: 107500, buyDone: [], sellDone: [] }, orders: [
    { id: 1, date: '2026-12-09', side: 'buy', eur: 50, btc: 0.001, kind: 'dca', ref: '2026-12', planned: 50, zone: 'cher', reserveDelta: 50 },
  ] };
  const m = migratePlan(v2);
  assert.equal(m.reserveInit, 1000);
  assert.equal(m.orders[0].parts.dca, 50);
  assert.equal(m.orders[0].month, '2026-12');
  assert.equal(res(m), 1050);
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
  close(s.realized, 1500);
  assert.deepEqual(ordersStats([]), { qty: 0, pru: 0, invested: 0, proceeds: 0, realized: 0, soldQty: 0, minQty: 0, fees: 0, feesKnown: 0 });
});

test('currentAdvice : un seul conseil = DCA soldes + renforts cumulés + 5 % du reste de la réserve', () => {
  const a = currentAdvice(p0(), ctx());
  assert.equal(a.dca, 150);
  assert.equal(a.renfort.amount, 600);
  assert.equal(a.renfort.fromReserve, true);
  assert.deepEqual(a.renfort.tiers, [0.4, 0.55]);
  assert.deepEqual(a.zoneRes, { amount: 20, pct: 0.05 });
  assert.equal(a.buyTotal, 770);
});

test('currentAdvice : réserve vide → renfort de poche du palier le plus profond, sans cumul', () => {
  const a = currentAdvice(migratePlan(mk({ reserve: 0 })), ctx());
  assert.equal(a.renfort.amount, 200);
  assert.equal(a.renfort.fromReserve, false);
  assert.equal(a.renfort.pocketMonths, 2);
  assert.equal(a.buyTotal, 350);
});

test('addOrder : un achat ventilé automatiquement (DCA + renfort), paliers marqués, réserve débitée', () => {
  const p = addOrder(p0(), ctx(), { id: 1, date: '2026-12-09', side: 'buy', eur: 750, btc: 0.0168 });
  assert.deepEqual(p.orders[0].parts, { dca: 150, renfort: 600, profit: 0, libre: 0 });
  assert.equal(p.orders[0].month, '2026-12');
  assert.equal(res(p), 400);
  assert.deepEqual(p.cycle.buyDone, [0.4, 0.55]);
  assert.equal(p.cycle.buyBase, 1000);
  const a = currentAdvice(p, ctx());
  assert.equal(a.dca, 0);
  assert.equal(a.renfort.amount, 0);
  assert.equal(p.reserve, undefined);
});

test('addOrder : au-delà du conseil, le surplus part en libre', () => {
  const p = addOrder(migratePlan(mk({ reserve: 0 })), ctx(), { id: 1, date: '2026-12-09', side: 'buy', eur: 500, btc: 0.011 });
  assert.deepEqual(p.orders[0].parts, { dca: 150, renfort: 200, profit: 0, libre: 150 });
});

test('addOrder pause (0 €) en Euphorie : mois validé, DCA crédité en réserve', () => {
  const p = addOrder(p0(), ctx({ market: { ...market, mayer: 2 } }), { id: 1, date: '2026-12-09', side: 'buy', eur: 0, btc: 0 });
  assert.equal(p.orders[0].month, '2026-12');
  assert.equal(res(p), 1100);
  assert.deepEqual(keptStats(derivePlan(p)), { kept: 1, total: 1 });
});

test('saisie antérieure : zone du jour tirée de l\'historique, DCA du mois puis libre, pas de renfort', () => {
  const c = ctx({ history: [['2026-06-15', 30000, 1.5]] });
  const p = addOrder(p0(), c, { id: 1, date: '2026-06-15', side: 'buy', eur: 80, btc: 0.0026 });
  assert.deepEqual(p.orders[0].parts, { dca: 50, renfort: 0, profit: 0, libre: 30 });
  assert.equal(p.orders[0].zone, 'cher');
  assert.equal(res(p), 1050);
});

test('deux ordres le même mois : le DCA se complète, la réserve n\'est pas créditée deux fois', () => {
  const c = ctx({ market: { ...market, mayer: 1, price: 100000 } });
  let p = addOrder(p0(), c, { id: 1, date: '2026-12-02', side: 'buy', eur: 60, btc: 0.0013 });
  p = addOrder(p, c, { id: 2, date: '2026-12-09', side: 'buy', eur: 60, btc: 0.0013 });
  assert.deepEqual(p.orders[1].parts, { dca: 40, renfort: 0, profit: 0, libre: 20 });
  assert.equal(res(p), 1000);
});

test('vente : paliers de profit en attente → part profit créditée en réserve ; refus au-delà de la quantité', () => {
  const hot = ctx({ market: { ...market, mayer: 1.4, price: 100000 } });
  const b = addOrder(p0(), hot, { id: 1, date: '2026-01-01', side: 'buy', eur: 1800, btc: 0.09 });
  assert.equal(addOrder(b, hot, { id: 2, date: '2026-12-09', side: 'sell', eur: 99999, btc: 0.2 }), null);
  const s = addOrder(b, hot, { id: 2, date: '2026-12-09', side: 'sell', eur: 1500, btc: 0.015 });
  assert.equal(s.orders[1].parts.profit, 1500);
  assert.equal(res(s), 2500);
  assert.ok(s.cycle.sellDone.includes(3));
  assert.equal(derivePlan(s).reserveEurc, 1500);
  assert.equal(derivePlan(s).reserveEur, 1000);
  close(s.cycle.sellBase, 0.045);
});

test('updateOrder : ventilation modifiable, réserve recalculée ; ventilation incohérente refusée', () => {
  const p = addOrder(p0(), ctx(), { id: 1, date: '2026-12-09', side: 'buy', eur: 750, btc: 0.0168 });
  const u = updateOrder(p, ctx(), 1, { date: '2026-12-09', eur: 750, btc: 0.0168, parts: { dca: 150, renfort: 300, libre: 300 } });
  assert.equal(res(u), 700);
  assert.equal(updateOrder(p, ctx(), 1, { date: '2026-12-09', eur: 750, btc: 0.0168, parts: { dca: 150, renfort: 300, libre: 999 } }), null);
  const same = updateOrder(p, ctx(), 1, { date: '2026-12-10', eur: 750, btc: 0.0168 });
  assert.deepEqual(same.orders[0].parts, p.orders[0].parts);
});

test('removeOrder : réserve recalculée ; refus si le solde passe sous 0 à une date', () => {
  let p = addOrder(p0(), ctx(), { id: 1, date: '2026-12-09', side: 'buy', eur: 750, btc: 0.0168 });
  assert.equal(res(removeOrder(p, 1)), 1000);
  p = addOrder(p0(), ctx(), { id: 1, date: '2026-01-01', side: 'buy', eur: 5000, btc: 0.1 });
  p = addOrder(p, ctx(), { id: 2, date: '2026-02-01', side: 'sell', eur: 3000, btc: 0.05 });
  p = addOrder(p, ctx(), { id: 3, date: '2026-03-01', side: 'buy', eur: 5000, btc: 0.1 });
  assert.equal(removeOrder(p, 1), null);
  assert.equal(updateOrder(p, ctx(), 1, { date: '2026-04-01', eur: 5000, btc: 0.1 }), null);
  assert.equal(addOrder(p, ctx(), { id: 4, date: '2025-12-01', side: 'sell', eur: 100, btc: 0.01 }), null);
});

test('saisies incohérentes refusées : achat payé sans BTC, vente sans BTC', () => {
  assert.equal(addOrder(p0(), ctx(), { id: 1, date: '2026-01-01', side: 'buy', eur: 100, btc: 0 }), null);
  assert.equal(addOrder(p0(), ctx(), { id: 1, date: '2026-01-01', side: 'sell', eur: 100, btc: 0 }), null);
  assert.ok(addOrder(p0(), ctx({ market: null }), { id: 1, date: '2026-01-01', side: 'buy', eur: 100, btc: 0.002 }));
});

test('updatePlan : la réserve saisie devient la réserve actuelle ; un renfort ne se coche plus à la main', () => {
  const p = addOrder(p0(), ctx(), { id: 1, date: '2026-12-09', side: 'buy', eur: 750, btc: 0.0168 });
  const u = updatePlan(p, { dcaBase: 100, reserve: 500, buyDone: [0.4], sellDone: [] }, 0.0168, market);
  assert.equal(res(u), 500);
  const u2 = updatePlan(p0(), { dcaBase: 100, reserve: 1000, buyDone: [0.4], sellDone: [] }, 0, market);
  assert.deepEqual(buyTiers(derivePlan(u2), market).map(t => t.done), [false, false, false]);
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

test('frais saisis depuis Coinbase : jamais déduits du cours, null si non renseignés', () => {
  // Le cours de clôture n'est pas le prix d'exécution : aucune déduction, même avec un cours.
  assert.equal(orderFee({ side: 'buy', eur: 101.5, btc: 0.002, price: 50000 }), null);
  assert.equal(orderFee({ side: 'buy', eur: 100, btc: 0.002, fee: 1.49 }), 1.49);
  assert.equal(orderFee({ side: 'sell', eur: 98, btc: 0.002, fee: 0 }), 0);
  assert.equal(orderFee({ side: 'buy', eur: 100, btc: 0.002, fee: -3 }), null);
  const p = addOrder(p0(), ctx(), { id: 1, date: '2026-01-01', side: 'buy', eur: 101.5, btc: 0.002, price: 50000, fee: 1.2 });
  assert.equal(p.orders[0].fee, 1.2);
  const s1 = ordersStats(p.orders);
  close(s1.fees, 1.2);
  assert.equal(s1.feesKnown, 1);
  // Corriger sans repréciser les frais les garde ; les vider (null) les efface.
  const u = updateOrder(p, ctx(), 1, { date: '2026-01-02', eur: 102, btc: 0.002 });
  assert.equal(u.orders[0].fee, 1.2);
  const v = updateOrder(u, ctx(), 1, { date: '2026-01-02', eur: 102, btc: 0.002, fee: null });
  assert.equal(v.orders[0].fee, null);
  const s2 = ordersStats(v.orders);
  assert.equal(s2.fees, 0);
  assert.equal(s2.feesKnown, 0);
});

// --- Historique du DCA : début, paliers de DCA, rattachement au mois, mois par mois ---
test('dcaAt : DCA en vigueur un mois donné (paliers), repli sur dcaBase', () => {
  const p = { dcaBase: 300, dcaSteps: [{ from: '2018-01', amount: 100 }, { from: '2022-06', amount: 200 }, { from: '2026-01', amount: 300 }] };
  assert.equal(dcaAt(p, '2017-12'), 100);
  assert.equal(dcaAt(p, '2018-01'), 100);
  assert.equal(dcaAt(p, '2022-05'), 100);
  assert.equal(dcaAt(p, '2022-06'), 200);
  assert.equal(dcaAt(p, '2026-12'), 300);
  assert.equal(dcaAt({ dcaBase: 80 }, '2020-01'), 80);
});

test('saisie historique : le DCA prévu et la réserve suivent le DCA de l\'époque', () => {
  const plan = updatePlan(migratePlan(mk()), { dcaBase: 200, reserve: 0, dcaSteps: [{ from: '2019-01', amount: 50 }, { from: '2025-01', amount: 200 }], startMonth: '2019-01', today: '2019-01-01' }, 0, market);
  assert.equal(plan.startMonth, '2019-01');
  assert.equal(plan.dcaBase, 200);
  const c = { market, history: [['2020-03-10', 5000, 1.5]], today: '2026-12-09' };
  const p = addOrder(plan, c, { id: 1, date: '2020-03-10', side: 'buy', eur: 25, btc: 0.005 });
  assert.equal(p.orders[0].planned, 25);
  assert.deepEqual(p.orders[0].parts, { dca: 25, renfort: 0, profit: 0, libre: 0 });
  assert.equal(derivePlan(p).reserve, 25);
});

test('rattachement : un ordre peut compter pour un autre mois (DCA de novembre payé le 2 décembre)', () => {
  const c = { market: { ...market, mayer: 1 }, history: [], today: '2026-12-09' };
  const p = addOrder(migratePlan(mk()), c, { id: 1, date: '2026-12-02', month: '2026-11', side: 'buy', eur: 100, btc: 0.002 });
  assert.equal(p.orders[0].month, '2026-11');
  assert.equal(p.orders[0].att, '2026-11');
  const a = currentAdvice(p, c);
  assert.equal(a.dcaValidated, false);
  assert.equal(a.dca, 100);
  const l = addOrder(p, c, { id: 2, date: '2026-12-03', month: '2026-10', side: 'buy', eur: 0, btc: 0, parts: { dca: 0, renfort: 0, profit: 0, libre: 0 } });
  assert.equal(l.orders[1].att, '2026-10');
});

test('monthHistory : du début du DCA à aujourd\'hui, statut et montants par catégorie', () => {
  const c = { market: { ...market, mayer: 1, price: 100000 }, history: [], today: '2026-12-09' };
  let p = updatePlan(migratePlan(mk()), { dcaBase: 100, reserve: 1000, startMonth: '2026-08' }, 0, c.market);
  p = addOrder(p, c, { id: 1, date: '2026-08-05', side: 'buy', eur: 100, btc: 0.002 });
  p = addOrder(p, c, { id: 2, date: '2026-09-05', side: 'buy', eur: 40, btc: 0.001 });
  p = addOrder(p, c, { id: 3, date: '2026-12-05', side: 'buy', eur: 150, btc: 0.003 });
  const h = monthHistory(p, c);
  assert.deepEqual(h.map(m => m.month), ['2026-12', '2026-11', '2026-10', '2026-09', '2026-08']);
  assert.deepEqual(h.map(m => m.status), ['tenu', 'manque', 'manque', 'partiel', 'tenu']);
  assert.deepEqual(h[0].parts, { dca: 100, renfort: 0, profit: 0, libre: 50 });
  assert.equal(h[0].buy, 150);
  assert.equal(h[0].orders.length, 1);
  assert.equal(h[1].base, 100);
});

test('monthHistory : mois en cours non validé = « en cours » ; sans début, part du 1er ordre', () => {
  const c = { market: { ...market, mayer: 1 }, history: [], today: '2026-12-09' };
  const p = addOrder(migratePlan(mk()), c, { id: 1, date: '2026-11-05', side: 'buy', eur: 0, btc: 0 });
  const h = monthHistory(p, c);
  assert.deepEqual(h.map(m => [m.month, m.status]), [['2026-12', 'en cours'], ['2026-11', 'pause']]);
});

test('dcaStreak : mois validés d\'affilée jusqu\'à ce mois (ou le précédent si pas encore fait)', () => {
  const c = { market: { ...market, mayer: 1 }, history: [], today: '2026-12-09' };
  let p = migratePlan(mk());
  for (const [i, d] of ['2026-08-05', '2026-10-05', '2026-11-05'].entries()) p = addOrder(p, c, { id: i + 1, date: d, side: 'buy', eur: 100, btc: 0.002 });
  assert.equal(dcaStreak(p, c), 2);
  p = addOrder(p, c, { id: 9, date: '2026-12-05', side: 'buy', eur: 100, btc: 0.002 });
  assert.equal(dcaStreak(p, c), 3);
});

// --- Plan v4 (déc. 2026) : zones profondes, réserve engagée en %, réserve € / EURC ---
test('zoneFor : Fond < 0,6 (×2, toute la réserve), Soldes profondes < 0,7 (×2, 15 %), Soldes < 0,8 (×1,5, 5 %)', () => {
  assert.deepEqual([0.59, 0.6, 0.69, 0.7, 0.79].map(m => zoneFor(m).id), ['fond', 'profondes', 'profondes', 'soldes', 'soldes']);
  assert.deepEqual(['fond', 'profondes', 'soldes'].map(id => { const z = zoneFor({ fond: 0.5, profondes: 0.65, soldes: 0.75 }[id]); return [z.mult, z.resPct]; }), [[2, 1], [2, 0.15], [1.5, 0.05]]);
});

test('soldes profondes : 15 % de la réserve une fois par mois, au DCA', () => {
  const c = { market: { ...market, price: 100000, mayer: 0.65 }, history: [], today: '2026-12-09' };
  const a = currentAdvice(p0(), c);
  assert.equal(a.dca, 200);
  assert.deepEqual(a.zoneRes, { amount: 150, pct: 0.15 });
  const p = addOrder(p0(), c, { id: 1, date: '2026-12-09', side: 'buy', eur: 350, btc: 0.0035 });
  assert.deepEqual(p.orders[0].parts, { dca: 200, renfort: 150, profit: 0, libre: 0 });
  assert.equal(res(p), 850);
  assert.equal(currentAdvice(p, c).zoneRes.amount, 0);
});

test('fond : toute la réserve conseillée, même après le DCA du mois', () => {
  const c = { market: { ...market, price: 100000, mayer: 0.55 }, history: [], today: '2026-12-09' };
  const p = addOrder(p0(), c, { id: 1, date: '2026-12-02', side: 'buy', eur: 200, btc: 0.002 });
  const a = currentAdvice(p, c);
  assert.equal(a.dca, 0);
  assert.deepEqual(a.zoneRes, { amount: 1000, pct: 1 });
  const q = addOrder(p, c, { id: 2, date: '2026-12-09', side: 'buy', eur: 1000, btc: 0.01 });
  assert.deepEqual(q.orders[1].parts, { dca: 0, renfort: 1000, profit: 0, libre: 0 });
  assert.equal(res(q), 0);
});

test('réserve € / EURC : DCA non investi en €, profits en EURC, renfort puise l\'EURC d\'abord', () => {
  const hot = { market: { ...market, mayer: 1.4, price: 100000 }, history: [], today: '2026-12-09' };
  let p = addOrder(p0(), hot, { id: 1, date: '2026-01-01', side: 'buy', eur: 1800, btc: 0.09 });
  p = addOrder(p, hot, { id: 2, date: '2026-12-09', side: 'sell', eur: 1500, btc: 0.015 });
  p = addOrder(p, hot, { id: 3, date: '2026-12-09', side: 'buy', eur: 2000, btc: 0.02, parts: { dca: 0, renfort: 2000, profit: 0, libre: 0 } });
  const d = derivePlan(p);
  assert.deepEqual([d.reserveEurc, d.reserveEur, d.reserve], [0, 500, 500]);
});

test('updatePlan : réserve calée à la main (€ et EURC) à une date, les ordres suivants s\'appliquent ensuite', () => {
  const c = { market: { ...market, price: 100000, mayer: 1.4 }, history: [], today: '2026-12-09' };
  const u = updatePlan(p0(), { dcaBase: 100, reserveEur: 300, reserveEurc: 700, today: '2026-12-01' }, 0, market);
  assert.equal(u.reserveSets.length, 1);
  const d = derivePlan(u);
  assert.deepEqual([d.reserveEur, d.reserveEurc], [300, 700]);
  const p = addOrder(u, c, { id: 1, date: '2026-12-05', side: 'buy', eur: 100, btc: 0.001, parts: { dca: 50, renfort: 50, profit: 0, libre: 0 } });
  const e = derivePlan(p);
  assert.deepEqual([e.reserveEur, e.reserveEurc], [350, 650]);
  const same = updatePlan(p, { dcaBase: 100, reserveEur: 350, reserveEurc: 650, today: '2026-12-09' }, 0, market);
  assert.equal(same.reserveSets.length, 1);
});

test('updateOrder : un DCA corrigé en DCA + renfort marque les paliers atteints (bug du 9/12/2026)', () => {
  // Réserve vide, cours à −56 % de l'ATH : paliers −40 / −55 atteints, renfort « de ta poche ».
  const c = { today: '2026-12-09', market: { price: 46530, mayer: 0.75, ath: 107497, athAt: '2025-10-06' } };
  let p = migratePlan(newPlan({ pru: 0, dcaBase: 30, reserve: 0 }, 0, c.market));
  p = addOrder(p, c, { date: '2026-12-07', side: 'buy', eur: 45, btc: 0.001 });
  assert.deepEqual(p.cycle.buyDone, []);
  assert.equal(currentAdvice(p, c).renfort.amount, 60);
  const id = p.orders[0].id;
  p = updateOrder(p, c, id, { date: '2026-12-07', eur: 100, btc: 0.0023, parts: { dca: 45, renfort: 55, libre: 0 } });
  assert.deepEqual(p.orders[0].tiers, [0.4, 0.55]);
  assert.deepEqual([...p.cycle.buyDone].sort(), [0.4, 0.55]);
  assert.equal(currentAdvice(p, c).renfort.amount, 0);
});

test("un ordre renfort dont le cycle stocké n'est pas marqué (ancien bug) compte quand même comme fait", () => {
  const c = { today: '2026-12-09', market: { price: 46530, mayer: 0.75, ath: 107497, athAt: '2025-10-06' } };
  let p = migratePlan(newPlan({ pru: 0, dcaBase: 30, reserve: 0 }, 0, c.market));
  p = addOrder(p, c, { date: '2026-12-07', side: 'buy', eur: 100, btc: 0.0023, parts: { dca: 45, renfort: 55, libre: 0 } });
  const broken = { ...p, cycle: { ...p.cycle, buyDone: [] } }; // état laissé par l'ancien bug
  assert.equal(currentAdvice(broken, c).renfort.amount, 0);
  assert.deepEqual(buyTiers(derivePlan(broken), c.market).map(t => t.done), [true, true, false]);
});

test('removeOrder : supprimer l\'ordre qui portait un renfort réarme ses paliers (bug du 9/12/2026)', () => {
  const c = { today: '2026-12-09', market: { price: 46530, mayer: 0.75, ath: 107497, athAt: '2025-10-06' } };
  let p = migratePlan(newPlan({ pru: 0, dcaBase: 30, reserve: 0 }, 0, c.market));
  p = addOrder(p, c, { date: '2026-12-07', side: 'buy', eur: 100, btc: 0.0023, parts: { dca: 45, renfort: 55, libre: 0 } });
  assert.deepEqual([...p.cycle.buyDone].sort(), [0.4, 0.55]);
  const after = removeOrder(p, p.orders[0].id);
  assert.deepEqual(after.cycle.buyDone, []);
  assert.equal(after.cycle.buyBase, null);
  assert.equal(currentAdvice(after, c).renfort.amount, 60);
});

test('buyTiers : un renfort est fait seulement si un achat saisi depuis le plus haut le porte (déc. 2026)', () => {
  const c = { today: '2026-12-09', market: { price: 46530, mayer: 0.75, ath: 107497, athAt: '2025-10-06' } };
  // Ancien état : paliers cochés à la main sans aucun ordre → plus pris en compte.
  let p = migratePlan(newPlan({ pru: 0, dcaBase: 30, reserve: 0, buyDone: [0.4, 0.55] }, 0, c.market));
  p = addOrder(p, c, { date: '2026-12-01', side: 'buy', eur: 45, btc: 0.001 });
  assert.deepEqual(buyTiers(derivePlan(p), c.market).map(t => t.done), [false, false, false]);
  assert.equal(currentAdvice(p, c).renfort.amount, 60);
  // Un ordre du mois en cours qui porte le renfort → affiché comme fait.
  p = addOrder(p, c, { date: '2026-12-09', side: 'buy', eur: 60, btc: 0.0013, parts: { dca: 0, renfort: 60, libre: 0 } });
  assert.deepEqual(buyTiers(derivePlan(p), c.market).map(t => t.done), [true, true, false]);
  assert.equal(currentAdvice(p, c).renfort.amount, 0);
});

test("buyTiers : un renfort d'un cycle précédent (avant le plus haut) ne compte pas", () => {
  const m = { price: 46530, mayer: 0.75, ath: 107497, athAt: '2025-10-06' };
  const p = { ...migratePlan(newPlan({ pru: 0, dcaBase: 30, reserve: 0 }, 0, m)), orders: [
    { id: 1, date: '2022-11-20', side: 'buy', eur: 60, btc: 0.004, parts: { dca: 0, renfort: 60, profit: 0, libre: 0 }, tiers: [0.4, 0.55, 0.7] },
  ] };
  assert.deepEqual(buyTiers(derivePlan(p), m).map(t => t.done), [false, false, false]);
});

// --- Invitation « si tu peux » quand une forte baisse dure (déc. 2026) ---
const dipCtx = (mayer, daysIn, over = {}) => {
  const history = [];
  for (let i = 120; i >= 0; i--) {
    const d = new Date(Date.UTC(2026, 11, 9) - i * 86400000).toISOString().slice(0, 10);
    history.push([d, 50000, i <= daysIn ? mayer : 0.95]);
  }
  return { today: '2026-12-09', market: { price: 46530, mayer, ath: 107497, athAt: '2025-10-06' }, history, ...over };
};
const dipPlan = () => migratePlan(newPlan({ pru: 0, dcaBase: 30, reserve: 0 }, 0, null));

test('dipBonus : Soldes depuis plus de 30 jours → +1 DCA de base ; Soldes profondes / Fond → +2', () => {
  const b = dipBonus(dipPlan(), dipCtx(0.75, 45));
  assert.equal(b.amount, 30);
  assert.equal(b.zone, 'soldes');
  assert.equal(b.days, 45);
  assert.equal(b.done, false);
  assert.equal(dipBonus(dipPlan(), dipCtx(0.65, 45)).amount, 60);
  assert.equal(dipBonus(dipPlan(), dipCtx(0.5, 45)).amount, 60);
});

test('dipBonus : rien hors Soldes, ni si la baisse dure depuis moins de 30 jours, ni sans historique', () => {
  assert.equal(dipBonus(dipPlan(), dipCtx(0.9, 60)), null);
  assert.equal(dipBonus(dipPlan(), dipCtx(0.75, 20)), null);
  assert.equal(dipBonus(dipPlan(), dipCtx(0.75, 45, { history: [] })), null);
});

test('dipBonus : fait dès que les achats « en plus » du mois atteignent le montant', () => {
  const c = dipCtx(0.75, 45);
  let p = addOrder(dipPlan(), c, { date: '2026-12-05', side: 'buy', eur: 45, btc: 0.001 });
  assert.equal(dipBonus(p, c).done, false);
  p = addOrder(p, c, { date: '2026-12-08', side: 'buy', eur: 30, btc: 0.0006, parts: { dca: 0, renfort: 0, libre: 30 } });
  const b = dipBonus(p, c);
  assert.equal(b.done, true);
  assert.equal(b.libre, 30);
});
