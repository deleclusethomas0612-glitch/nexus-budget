// Assurance vie (sous-page d'Épargne) : contrat BoursoBank Vie, suivi « très simple » au
// journal. Fonctions pures, testées par `npm test` (tests/assurancevie.test.js).
//
// Rangée dans la ligne « Assurance vie » de savings_accounts, clé `av` :
// { openedOn: 'YYYY-MM-DD', ops: [op] }
// op : { id, date, type, amount, support?, from?, to?, year?, rate?, note? }
//   versement / rachat : `support` (défaut fonds euros)
//   interets : rendement net crédité (saisi en janvier), `year` = année rémunérée, `rate` % facultatif
//   arbitrage : `from` → `to`, le total ne bouge pas
// Le journal fait foi : dès qu'il contient une opération, `balance` de la ligne = total.

export const EURO_FUND = 'Fonds euros exclusif';
export const TYPES = ['versement', 'interets', 'arbitrage', 'rachat'];

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (n) => Math.round(n * 100) / 100;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const chrono = (ops) => [...(ops || [])].sort((a, b) => (a.date === b.date ? num(a.id) - num(b.id) : a.date < b.date ? -1 : 1));

export const newAv = ({ openedOn }) => ({ openedOn: isDate(openedOn) ? openedOn : null, ops: [] });

// Opération nettoyée, ou null si invalide.
const buildOp = (input, id) => {
  const amount = round2(num(input.amount));
  const { type, date } = input;
  if (!TYPES.includes(type) || !isDate(date) || !(amount > 0)) return null;
  const op = { id, date, type, amount };
  const note = String(input.note || '').trim();
  if (note) op.note = note;
  if (type === 'arbitrage') {
    const from = String(input.from || '').trim(), to = String(input.to || '').trim();
    if (!from || !to || from === to) return null;
    return { ...op, from, to };
  }
  op.support = String(input.support || '').trim() || EURO_FUND;
  if (type === 'interets') {
    const y = Math.round(num(input.year));
    op.year = y > 1900 ? y : Number(date.slice(0, 4)) - 1;
    const rate = input.rate === '' || input.rate == null ? null : num(input.rate);
    if (rate != null && Number.isFinite(rate)) op.rate = rate;
  }
  return op;
};

// Soldes par support après chaque opération ; false si l'un devient négatif.
const balances = (ops) => {
  const by = {};
  const add = (k, d) => { by[k] = round2(num(by[k]) + d); return by[k] >= -0.005; };
  for (const o of chrono(ops)) {
    const ok = o.type === 'arbitrage' ? add(o.from, -o.amount) && add(o.to, o.amount)
      : add(o.support, o.type === 'rachat' ? -o.amount : o.amount);
    if (!ok) return false;
  }
  return by;
};

const withOps = (av, ops) => (balances(ops) ? { ...av, ops } : null);

export const addOp = (av, input) => {
  const ids = (av.ops || []).map(o => num(o.id));
  let id = input.id ?? Date.now();
  if (ids.includes(id)) id = Math.max(...ids) + 1; // id unique même pour deux saisies dans la même ms
  const op = buildOp(input, id);
  return op ? withOps(av, [...(av.ops || []), op]) : null;
};

export const updateOp = (av, id, input) => {
  if (!(av.ops || []).some(o => o.id === id)) return null;
  const op = buildOp(input, id);
  return op ? withOps(av, av.ops.map(o => (o.id === id ? op : o))) : null;
};

export const removeOp = (av, id) => {
  if (!(av.ops || []).some(o => o.id === id)) return null;
  return withOps(av, av.ops.filter(o => o.id !== id));
};

const addYears = (d, n) => `${Number(d.slice(0, 4)) + n}${d.slice(4)}`;

export const avStats = (av, today) => {
  const ops = av?.ops || [];
  const by = balances(ops) || {};
  const bySupport = Object.fromEntries(Object.entries(by).filter(([, x]) => Math.abs(x) > 0.005));
  const sum = (t) => round2(ops.filter(o => o.type === t).reduce((s, o) => s + o.amount, 0));
  const total = round2(Object.values(bySupport).reduce((s, x) => s + x, 0));
  const invested = round2(sum('versement') - sum('rachat'));
  const interest = sum('interets');
  const yearMap = {};
  ops.filter(o => o.type === 'interets').forEach(o => {
    const y = yearMap[o.year] || { year: o.year, interest: 0, rate: null };
    yearMap[o.year] = { ...y, interest: round2(y.interest + o.amount), rate: o.rate ?? y.rate };
  });
  const eightYears = av?.openedOn ? addYears(av.openedOn, 8) : null;
  return {
    total, invested, interest, gain: round2(total - invested), bySupport,
    years: Object.values(yearMap).sort((a, b) => a.year - b.year),
    eightYears, eightDone: !!eightYears && today >= eightYears,
  };
};

// Ligne Épargne à jour : journal rangé dans `av`, solde = total dès la 1re opération.
export const withAv = (acc, av) => ({ ...acc, av, ...((av.ops || []).length ? { balance: avStats(av, '').total } : {}) });
