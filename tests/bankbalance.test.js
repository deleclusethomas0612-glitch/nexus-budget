import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bankBalance, monthlyEvents, isBank, chargeDay } from '../src/bankbalance.js';

const anchor = { date: '2026-12-09', amount: 1500, pending: 200 };
const fixed = [
  { name: 'Loyer', amount: 900, day: 5 },
  { name: 'Box', amount: 40, day: 15 },
  { name: 'Courses (enveloppe)', amount: 400 }, // sans jour → le 1er
];

test('isBank reconnaît le compte joint', () => {
  assert.equal(isBank({ kind: 'bank' }), true);
  assert.equal(isBank({ kind: 'crypto' }), false);
  assert.equal(isBank(null), false);
});

test('chargeDay : jour borné au mois, 1er par défaut', () => {
  assert.equal(chargeDay({ day: 31 }, 2027, 1), 28); // février 2027
  assert.equal(chargeDay({}, 2027, 0), 1);
  assert.equal(chargeDay({ day: '' }, 2027, 0), 1);
  assert.equal(chargeDay({ day: 0 }, 2027, 0), 1);
});

test('le jour même du point de départ, le solde = solde saisi', () => {
  const r = bankBalance({ anchor, today: '2026-12-09', virement: 1000, fixed, paid: [], reimb: [], pendingTotal: 200, dues: [] });
  assert.equal(r.balance, 1500);
});

test('prélèvement compté à son jour, pas avant', () => {
  const base = { anchor, virement: 1000, fixed, paid: [], reimb: [], pendingTotal: 200, dues: [] };
  assert.equal(bankBalance({ ...base, today: '2026-12-14' }).balance, 1500);
  assert.equal(bankBalance({ ...base, today: '2026-12-15' }).balance, 1460);
});

test('le 1er du mois : virements ×2 entrent, charges sans jour sortent', () => {
  const r = bankBalance({ anchor, today: '2027-01-01', virement: 1000, fixed, paid: [], reimb: [], pendingTotal: 200, dues: [] });
  // déc : −40 (box le 15) ; 1er jan : +2000 − 400
  assert.equal(r.balance, 1500 - 40 + 2000 - 400);
});

test('dépenses / recettes datées après le départ comptent, celles d’avant non', () => {
  const r = bankBalance({
    anchor, today: '2026-12-20', virement: 1000, fixed: [], pendingTotal: 200, dues: [],
    paid: [{ date: '2026-12-08', amount: 99 }, { date: '2026-12-10', amount: 30 }, { date: null, amount: 5 }],
    reimb: [{ date: '2026-12-12', amount: 50 }, { date: '2026-12-09', amount: 7 }],
  });
  assert.equal(r.balance, 1500 - 30 + 50);
});

test('avances : écart avec le total au départ (nouvelle = sortie, remboursement = entrée)', () => {
  const base = { anchor, today: '2026-12-10', virement: 1000, fixed: [], paid: [], reimb: [], dues: [] };
  assert.equal(bankBalance({ ...base, pendingTotal: 350 }).balance, 1350);
  assert.equal(bankBalance({ ...base, pendingTotal: 50 }).balance, 1650);
});

test('fin de mois prévue : charges et échéances restantes du mois, liste à venir triée', () => {
  const r = bankBalance({
    anchor, today: '2026-12-10', virement: 1000, fixed, paid: [], reimb: [], pendingTotal: 200,
    dues: [{ date: '2026-12-20', amount: 300, label: 'Taxe' }, { date: '2027-01-15', amount: 999, label: 'Plus tard' }],
  });
  assert.equal(r.balance, 1500);
  assert.equal(r.endOfMonth, 1500 - 40 - 300);
  assert.deepEqual(r.upcoming.map(u => [u.date, u.label, u.amount]), [
    ['2026-12-15', 'Box', -40],
    ['2026-12-20', 'Taxe', -300],
  ]);
});

test('monthlyEvents : bornes exclusive / inclusive', () => {
  const ev = monthlyEvents([{ name: 'A', amount: 10, day: 5 }], 100, '2026-12-05', '2027-01-05');
  assert.deepEqual(ev.map(e => [e.date, e.amount]), [['2027-01-01', 200], ['2027-01-05', -10]]);
});

test('sans point de départ : null', () => {
  assert.equal(bankBalance({ anchor: null, today: '2026-12-10', virement: 1, fixed: [], paid: [], reimb: [], pendingTotal: 0, dues: [] }), null);
});
