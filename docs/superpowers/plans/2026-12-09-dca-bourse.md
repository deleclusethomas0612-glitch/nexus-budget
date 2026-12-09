# Mon DCA Bourse : plan d'implémentation

> Exécution : inline (superpowers:executing-plans), demandée par Thomas (« une fois fini pousse tout »).

**Goal :** onglet « Bourse » (après Crypto, aussi ouvert depuis la ligne PEA d'Épargne) qui suit le DCA automatique Bourso Monde, les krachs du MSCI World et les renforts de poche.

**Architecture :** logique pure dans `src/dcaplan.js` (testée), données de marché par `api/stock.js` (Yahoo, cache 6 h), état dans la ligne PEA de `savings_accounts` (`dcaPlan`), UI dans `src/App.jsx`.

**Spec :** `docs/superpowers/specs/2026-12-09-dca-bourse-design.md` — avec un écart décidé par Thomas le 9/12 : **onglet dédié** `bourse` après `crypto` (au lieu d'une sous-vue d'Épargne), ouvert aussi au toucher de la ligne PEA. Paliers validés : −10 / −20 / −30 % → 1 / 2 / 3 mois de DCA.

## Global Constraints

- Aucune colonne Supabase ; plan dans la ligne PEA (`dcaPlan`). Rien n'écrit avant `loadedFor === session.user.id`.
- `npm test`, `npm run lint` (zéro), `npm run build` avant chaque commit ; commits en français + `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Ne pas toucher `src/btcplan.js`.
- Couleur de l'onglet : **lime** (`#a3e635`, clair `#6f9a2e`), variante `.neon-pulse-lime`, teintes lime ajoutées au bloc MODE CLAIR de `index.css`.

## Review Focus

1. Ordre auto en double (rechargement, deux onglets, VL publiée en retard) → jamais deux ordres DCA pour un même mois.
2. Ordre auto supprimé puis rechargement → ne revient pas (mois dans `skipped`) ; annulation de la suppression → mois retiré de `skipped`.
3. Tiroir portefeuille PEA enregistré avec plan actif → `dcaPlan` et la ligne Bourso Monde conservés.
4. Mois d'exécution tombant un week-end / férié → VL suivante ; VL pas encore publiée → rien créé.
5. Remontée après renfort au palier profond → palier moins profond pas reproposé ; nouveau plus haut → paliers réarmés.

---

### Task 1 : `api/stock.js`

- Yahoo chart `0P0001US9F.F` (fonds) et `CW8.PA` (indice), `period1` = `days` jours (défaut 400, max 7000), `interval=1d`, User-Agent navigateur. Réponse `{ fund: { price, at, history: [[date, vl]] }, index: { price, ath, athAt, drawdown, history: [[date, close, drawdown]] } }` ; ATH et baisse calculés sur tout l'historique CW8 depuis 2009 (toujours demandé en entier, `history` tronquée à `days`). 502 si l'un des deux échoue. Cache `s-maxage=21600`.
- Vérification : appel local du handler, puis en production après push.

### Task 2 : `src/dcaplan.js` + `tests/dcaplan.test.js` (TDD)

Exports : `FUND_ID`, `EXEC_DAY = 11`, `CRASH_TIERS = [{ dd: .1, months: 1, label: 'Correction' }, { dd: .2, months: 2, label: 'Krach' }, { dd: .3, months: 3, label: 'Krach majeur' }]`, `newDcaPlan`, `dcaAt`, `execOn(month, fundHistory)`, `autoOrders(plan, fundHistory, today)`, `dcaStats(orders)`, `syncCycle(plan, index)`, `pendingTier(plan, index, month)`, `addDcaOrder`, `updateDcaOrder`, `removeDcaOrder`, `unskipMonth`, `dcaMonths(plan, today)`, `dcaStreak`, `withHolding(account, plan)`.

Tests : prix au 11 / VL suivante ; rien sans VL ; pas de doublon ni de mois sauté ; correction retire `auto` ; suppression → `skipped` ; prix moyen, frais saisis ; palier le plus profond seul, marque les moins profonds, réarmement au nouveau plus haut ; mois tenu / sauté / à venir ; holding synchronisée sans toucher les autres lignes.

### Task 3 : onglet Bourse dans `App.jsx`

TABS, chargement `/api/stock`, effet des ordres auto, page (bilan, ce mois-ci, marché + graphe de baisse, achats sur la VL, historique, journal par mois), tiroirs `dca_plan` / `dca_order`, ligne PEA d'Épargne → `goTab('bourse')`, tiroir portefeuille protégé, teintes lime. Mise à jour de CLAUDE.md. Push et vérification du déploiement et de `/api/stock` en production.
