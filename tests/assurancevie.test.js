import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EURO_FUND, newAv, addOp, updateOp, removeOp, avStats, withAv, rachatSim } from '../src/assurancevie.js';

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

// --- Simulation d'un retrait (rachat partiel) ---
const close = (a, b) => assert.ok(Math.abs(a - b) < 0.006, `${a} ≉ ${b}`);
const contract = (openedOn, versé, interets) => {
  let av = addOp(newAv({ openedOn }), v(openedOn, versé));
  if (interets) av = addOp(av, { type: 'interets', date: '2026-01-10', amount: interets, year: 2025 });
  return av;
};

test('rachat : le versé net ne baisse que de la part de capital du retrait', () => {
  let av = contract('2020-01-01', 10000, 2500); // valeur 12 500, gains 20 %
  av = addOp(av, { type: 'rachat', date: '2026-02-01', amount: 2500 });
  const s = avStats(av, '2026-12-09');
  assert.equal(s.total, 10000);
  close(s.invested, 8000); // 2 500 × 10 000 / 12 500 = 2 000 de capital
  close(s.gain, 2000);
});

test('rachatSim avant 8 ans : 12,8 % sur la part de gains, rien de plus en frais ni en PS', () => {
  const av = contract('2024-03-15', 12000, 300); // valeur 12 300
  const r = rachatSim(av, { amount: 4100, date: '2026-12-09' });
  close(r.gains, 100);
  close(r.capital, 4000);
  assert.equal(r.eight, false);
  close(r.tax, 12.8);
  close(r.withheld, 12.8);
  assert.equal(r.fees, 0);
  assert.equal(r.ps, 0);
  close(r.net, 4087.2);
});

test('rachatSim après 8 ans : abattement 4 600 € (9 200 € en couple) puis 7,5 % ; retenue 7,5 % sans abattement', () => {
  const av = contract('2016-10-01', 100000, 50000); // valeur 150 000, gains 1/3
  const seul = rachatSim(av, { amount: 30000, date: '2026-12-09' });
  close(seul.gains, 10000);
  assert.equal(seul.eight, true);
  close(seul.tax, 405);      // (10 000 − 4 600) × 7,5 %
  close(seul.withheld, 750); // 10 000 × 7,5 %, régularisé à la déclaration
  close(seul.refund, 345);
  const couple = rachatSim(av, { amount: 30000, date: '2026-12-09', couple: true });
  close(couple.tax, 60);     // (10 000 − 9 200) × 7,5 %
  const petit = rachatSim(av, { amount: 6000, date: '2026-12-09' });
  close(petit.tax, 0);       // 2 000 de gains < abattement
});

test('rachatSim après 8 ans, versements > 150 000 € : 12,8 % sur la fraction au-delà', () => {
  const av = contract('2016-10-01', 200000, 100000); // valeur 300 000
  const r = rachatSim(av, { amount: 60000, date: '2026-12-09' });
  close(r.gains, 20000);
  close(r.tax, 15400 * (0.75 * 0.075 + 0.25 * 0.128));
});

test('rachatSim : montant nul ou supérieur à la valeur → null ; contrat sans gain → 0 € d\'impôt', () => {
  const av = contract('2024-03-15', 1000, 0);
  assert.equal(rachatSim(av, { amount: 0, date: '2026-12-09' }), null);
  assert.equal(rachatSim(av, { amount: 1500, date: '2026-12-09' }), null);
  const r = rachatSim(av, { amount: 500, date: '2026-12-09' });
  assert.equal(r.gains, 0);
  assert.equal(r.tax, 0);
  assert.equal(r.net, 500);
});

test('rachatSim : versements avant le 27/09/2017 signalés (autre régime, non simulé)', () => {
  assert.equal(rachatSim(contract('2015-01-01', 1000, 100), { amount: 100, date: '2026-12-09' }).pre2017, true);
  assert.equal(rachatSim(contract('2018-01-01', 1000, 100), { amount: 100, date: '2026-12-09' }).pre2017, false);
});
