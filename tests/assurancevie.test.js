import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EURO_FUND, newAv, addOp, updateOp, removeOp, avStats, withAv } from '../src/assurancevie.js';

const base = () => newAv({ openedOn: '2024-03-15' });
const v = (date, amount, extra = {}) => ({ type: 'versement', date, amount, ...extra });

test('newAv : date d\'ouverture, journal vide', () => {
  assert.deepEqual(base(), { openedOn: '2024-03-15', ops: [] });
});

test('versements et rendement : total, versé net, intérêts, gain', () => {
  let av = addOp(base(), v('2024-03-15', 10000));
  av = addOp(av, v('2024-06-01', 2000));
  av = addOp(av, { type: 'interets', date: '2025-01-10', amount: 300, year: 2024, rate: 3.1 });
  const s = avStats(av, '2026-12-09');
  assert.equal(s.total, 12300);
  assert.equal(s.invested, 12000);
  assert.equal(s.interest, 300);
  assert.equal(s.gain, 300);
  assert.equal(s.bySupport[EURO_FUND], 12300);
  assert.deepEqual(s.years, [{ year: 2024, interest: 300, rate: 3.1 }]);
});

test('versement par défaut sur le fonds euros exclusif', () => {
  const av = addOp(base(), v('2024-03-15', 500));
  assert.equal(av.ops[0].support, EURO_FUND);
  assert.equal(EURO_FUND, 'Fonds euros exclusif');
});

test('arbitrage : déplace entre supports sans changer le total', () => {
  let av = addOp(base(), v('2024-03-15', 10000));
  av = addOp(av, { type: 'arbitrage', date: '2025-02-01', amount: 4000, from: EURO_FUND, to: 'ETF Monde' });
  const s = avStats(av, '2026-12-09');
  assert.equal(s.total, 10000);
  assert.equal(s.invested, 10000);
  assert.equal(s.bySupport[EURO_FUND], 6000);
  assert.equal(s.bySupport['ETF Monde'], 4000);
});

test('arbitrage invalide : même support, ou plus que le solde du support à sa date', () => {
  const av = addOp(base(), v('2024-03-15', 1000));
  assert.equal(addOp(av, { type: 'arbitrage', date: '2025-01-01', amount: 100, from: EURO_FUND, to: EURO_FUND }), null);
  assert.equal(addOp(av, { type: 'arbitrage', date: '2025-01-01', amount: 1500, from: EURO_FUND, to: 'X' }), null);
  assert.equal(addOp(av, { type: 'arbitrage', date: '2024-01-01', amount: 100, from: EURO_FUND, to: 'X' }), null); // avant le versement
});

test('rachat : réduit le total et le versé net ; jamais plus que le solde', () => {
  let av = addOp(base(), v('2024-03-15', 1000));
  assert.equal(addOp(av, { type: 'rachat', date: '2025-01-01', amount: 1200 }), null);
  av = addOp(av, { type: 'rachat', date: '2025-01-01', amount: 200 });
  const s = avStats(av, '2026-12-09');
  assert.equal(s.total, 800);
  assert.equal(s.invested, 800);
});

test('montant nul, négatif, date absente ou type inconnu → null', () => {
  assert.equal(addOp(base(), v('2024-03-15', 0)), null);
  assert.equal(addOp(base(), v('2024-03-15', -5)), null);
  assert.equal(addOp(base(), v('', 10)), null);
  assert.equal(addOp(base(), { type: 'bidon', date: '2024-03-15', amount: 10 }), null);
});

test('rendement : année par défaut = année précédant la date de saisie', () => {
  const av = addOp(addOp(base(), v('2024-03-15', 1000)), { type: 'interets', date: '2025-01-20', amount: 25 });
  assert.equal(av.ops[1].year, 2024);
});

test('updateOp garde l\'id ; removeOp refusé si un solde devient négatif', () => {
  let av = addOp(base(), v('2024-03-15', 1000));
  av = addOp(av, { type: 'rachat', date: '2025-01-01', amount: 800 });
  const id = av.ops[0].id;
  const up = updateOp(av, id, v('2024-03-15', 1500));
  assert.equal(up.ops.find(o => o.id === id).amount, 1500);
  assert.equal(updateOp(av, id, v('2024-03-15', 500)), null);
  assert.equal(removeOp(av, id), null);
  assert.equal(removeOp(av, av.ops[1].id).ops.length, 1);
});

test('antériorité fiscale : 8 ans après l\'ouverture', () => {
  const s = avStats(base(), '2026-12-09');
  assert.equal(s.eightYears, '2032-03-15');
  assert.equal(s.eightDone, false);
  assert.equal(avStats(base(), '2032-03-15').eightDone, true);
});

test('withAv : le solde de la ligne Épargne suit le journal ; journal vide → solde inchangé', () => {
  const acc = { id: 1, name: 'Assurance vie', balance: 90000 };
  assert.equal(withAv(acc, base()).balance, 90000);
  const av = addOp(base(), v('2024-03-15', 85000));
  const out = withAv(acc, av);
  assert.equal(out.balance, 85000);
  assert.equal(out.av, av);
});
