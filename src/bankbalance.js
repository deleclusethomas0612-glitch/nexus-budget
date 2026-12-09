// Solde en direct du compte joint (fonctions pures, testées par tests/bankbalance.test.js).
//
// Point de départ = solde lu sur la banque à une date (`anchor: { date, amount, pending }`,
// `pending` = total des avances ce jour-là). Ensuite, chaque mouvement daté APRÈS ce jour
// et jusqu'à aujourd'hui (inclus) s'applique :
//  - les virements de chacun (« Virement / P ») à leur jour réglable (`transfers: [{ id, name, day }]`,
//    défaut : deux virements le 1er) ; un virement validé en avance (`received['id:YYYY-MM'] = date`)
//    compte à sa date de réception, et pas une seconde fois à sa date prévue ;
//  - chaque charge fixe à son jour de prélèvement (`day`, sans jour = le 1er) ;
//  - les dépenses (−) et recettes (+) à leur date (les échéances deviennent des dépenses au jour J) ;
//  - les avances : écart entre le total actuel et celui du départ (nouvelle / ajout = sortie,
//    remboursement = entrée ; une absorption est neutre : avance −X, dépense +X).
// Dates au format 'YYYY-MM-DD' (comparaison lexicale). Le jour même du point de départ, un flux
// compte s'il a été saisi APRÈS le recalage (`at` du flux > `anchor.at`, horodatages en ms) : le
// solde lu sur la banque ne le contient pas encore. Ancien point de départ sans `at` : rien ce jour-là
// (sauf un virement « Reçu », toujours validé après le recalage).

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

const ym = (y, m) => `${y}-${pad(m + 1)}`;
const parseYm = (s) => [Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1];
const nextYm = (y, m) => (m === 11 ? [y + 1, 0] : [y, m + 1]);
const DEFAULT_TRANSFERS = [{ id: 'v1', name: '1', day: 1 }, { id: 'v2', name: '2', day: 1 }];
const transferList = (transfers) => (transfers?.length ? transfers : DEFAULT_TRANSFERS);

// Date d'un virement validé : 'YYYY-MM-DD' (ancien format) ou { date, at }.
export const receivedDate = (v) => (typeof v === 'string' ? v : v?.date) || null;

// Flux du jour du point de départ : compté seulement s'il a été saisi après le recalage.
const afterAnchor = (date, at, from, anchorAt) => date > from
  || (date === from && Number.isFinite(anchorAt) && Number.isFinite(at) && at > anchorAt);

// Virements datés dans ]from, to] (+ montant). Les mois validés en avance sont parcourus aussi.
export const transferEvents = (transfers, received = {}, amount, from, to, anchorAt) => {
  const out = [];
  if (!(amount > 0)) return out;
  transferList(transfers).forEach(t => {
    let last = to.slice(0, 7);
    Object.keys(received).forEach(k => {
      const [id, month] = k.split(':');
      if (id === String(t.id) && month > last) last = month;
    });
    let [y, m] = parseYm(from);
    while (ym(y, m) <= last) {
      const key = `${t.id}:${ym(y, m)}`;
      const rec = received[key];
      const date = receivedDate(rec) || iso(y, m, chargeDay(t, y, m));
      // Validé « Reçu » le jour même du recalage : compté s'il est postérieur au recalage. `anchorAt`
      // absent = pas de « même jour » (fenêtre « à venir », qui part d'aujourd'hui exclu).
      const sameDay = rec && date === from && anchorAt !== undefined && (!Number.isFinite(rec.at) || rec.at > anchorAt);
      if ((date > from || sameDay) && date <= to) out.push({ date, amount, label: `Virement ${t.name}` });
      [y, m] = nextYm(y, m);
    }
  });
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
};

// Prochain virement d'une personne encore attendu (ni passé, ni validé) : { key, month, date }.
export const nextTransfer = (t, received = {}, today) => {
  let [y, m] = parseYm(today);
  for (let i = 0; i < 36; i++) {
    const key = `${t.id}:${ym(y, m)}`;
    const date = iso(y, m, chargeDay(t, y, m));
    if (!received[key] && date > today) return { key, month: ym(y, m), date };
    [y, m] = nextYm(y, m);
  }
  return null;
};

const sumIn = (list, from, to, anchorAt) => list.reduce(
  (s, x) => (x.date && afterAnchor(x.date, Number(x.at), from, anchorAt) && x.date <= to ? s + (Number(x.amount) || 0) : s), 0);

export const bankBalance = ({ anchor, today, virement, fixed, paid, reimb, pendingTotal, dues, transfers, received = {} }) => {
  if (!anchor?.date) return null;
  const from = anchor.date;
  const anchorAt = Number(anchor.at);
  // Ancien point de départ sans horodatage : un « Reçu » du jour lui est forcément postérieur.
  const recurring = [...monthlyEvents(fixed, 0, from, today), ...transferEvents(transfers, received, virement, from, today, Number.isFinite(anchorAt) ? anchorAt : 0)]
    .reduce((s, e) => s + e.amount, 0);
  const balance = (Number(anchor.amount) || 0) + recurring
    - sumIn(paid, from, today, anchorAt) + sumIn(reimb, from, today, anchorAt)
    - ((Number(pendingTotal) || 0) - (Number(anchor.pending) || 0));

  // Reste du mois en cours : charges fixes + échéances armées encore à venir.
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)) - 1;
  const monthEnd = iso(y, m, lastDay(y, m));
  const upcoming = [
    ...monthlyEvents(fixed, 0, today, monthEnd),
    ...transferEvents(transfers, received, virement, today, monthEnd),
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
