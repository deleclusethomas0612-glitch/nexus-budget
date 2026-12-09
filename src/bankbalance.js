// Solde en direct du compte joint (fonctions pures, testées par tests/bankbalance.test.js).
//
// Point de départ = solde lu sur la banque à une date (`anchor: { date, amount, pending }`,
// `pending` = total des avances ce jour-là). Ensuite, chaque mouvement daté APRÈS ce jour
// et jusqu'à aujourd'hui (inclus) s'applique :
//  - le 1er de chaque mois : les deux virements (2 × « Virement / P ») ;
//  - chaque charge fixe à son jour de prélèvement (`day`, sans jour = le 1er) ;
//  - les dépenses (−) et recettes (+) à leur date (les échéances deviennent des dépenses au jour J) ;
//  - les avances : écart entre le total actuel et celui du départ (nouvelle / ajout = sortie,
//    remboursement = entrée ; une absorption est neutre : avance −X, dépense +X).
// Dates au format 'YYYY-MM-DD' (comparaison lexicale).

export const isBank = (a) => a?.kind === 'bank';

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const lastDay = (y, m) => new Date(y, m + 1, 0).getDate();

// Jour de prélèvement d'une charge pour un mois donné (borné à la fin du mois, 1er par défaut).
export const chargeDay = (c, y, m) => {
  const d = Math.floor(Number(c?.day));
  if (!Number.isFinite(d) || d < 1) return 1;
  return Math.min(d, lastDay(y, m));
};

// Mouvements mensuels récurrents datés dans ]from, to] : virements (+) et charges fixes (−).
export const monthlyEvents = (fixed, virement, from, to) => {
  const out = [];
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)) - 1;
  const endY = Number(to.slice(0, 4)), endM = Number(to.slice(5, 7)) - 1;
  while (y < endY || (y === endY && m <= endM)) {
    const push = (date, amount, label) => { if (date > from && date <= to) out.push({ date, amount, label }); };
    if (virement > 0) push(iso(y, m, 1), 2 * virement, 'Virements (×2)');
    fixed.forEach(c => {
      const a = Number(c.amount) || 0;
      if (a) push(iso(y, m, chargeDay(c, y, m)), -a, c.name || c.label || 'Charge');
    });
    m += 1;
    if (m > 11) { m = 0; y += 1; }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
};

const sumIn = (list, from, to) => list.reduce(
  (s, x) => (x.date && x.date > from && x.date <= to ? s + (Number(x.amount) || 0) : s), 0);

export const bankBalance = ({ anchor, today, virement, fixed, paid, reimb, pendingTotal, dues }) => {
  if (!anchor?.date) return null;
  const from = anchor.date;
  const recurring = monthlyEvents(fixed, virement, from, today)
    .reduce((s, e) => s + e.amount, 0);
  const balance = (Number(anchor.amount) || 0) + recurring
    - sumIn(paid, from, today) + sumIn(reimb, from, today)
    - ((Number(pendingTotal) || 0) - (Number(anchor.pending) || 0));

  // Reste du mois en cours : charges fixes + échéances armées encore à venir.
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)) - 1;
  const monthEnd = iso(y, m, lastDay(y, m));
  const upcoming = [
    ...monthlyEvents(fixed, 0, today, monthEnd),
    ...dues.filter(d => d.date > today && d.date <= monthEnd)
      .map(d => ({ date: d.date, amount: -(Number(d.amount) || 0), label: d.label })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const round = (v) => Math.round(v * 100) / 100;
  return {
    balance: round(balance),
    endOfMonth: round(balance + upcoming.reduce((s, e) => s + e.amount, 0)),
    upcoming,
  };
};
