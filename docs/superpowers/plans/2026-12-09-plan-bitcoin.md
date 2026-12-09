# Plan Bitcoin — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** carte « Plan Bitcoin » sur la page Crypto, qui dit quoi faire ce mois-ci (DCA modulé, renforts, prises de profit) d'après des règles figées, et pointe ce qui a été fait.

**Architecture :** la logique est dans des fonctions pures `src/btcplan.js` (sans React, testées avec `node --test`). Une fonction serverless `api/btc.js` calcule le marché (cours, MM200, Mayer, ATH) depuis les bougies Coinbase. `src/App.jsx` affiche la carte et deux tiroirs (`btc_plan` pour configurer et régler, `btc_done` pour pointer « Fait »). L'état est rangé dans `plan` de la ligne BTC de `savingsAccounts`.

**Tech Stack :** React 19, Vite 7, Tailwind v4, fonctions Vercel Node, `node:test` (intégré, aucune dépendance).

**Spec :** `docs/superpowers/specs/2026-12-09-plan-bitcoin-design.md`

## Global Constraints

- Aucune nouvelle colonne Supabase : tout va dans `savingsAccounts` → item `{ kind:'crypto', sym:'BTC', …, plan }`.
- Seuils = constantes de `src/btcplan.js`, **jamais éditables dans l'UI**.
- Zones (Mayer) : `< 0,8` Soldes ×1,5 · `0,8–1,3` Normal ×1 · `1,3–1,8` Cher ×0,5 · `≥ 1,8` Euphorie ×0.
- Renforts (baisse depuis l'ATH du cycle) : 40 % → 25 % de `buyBase` · 55 % → 35 % de `buyBase` · 70 % → toute la réserve restante. Montant toujours plafonné à la réserve courante (≥ 0).
- Profits : ×2, ×3, ×5 le PRU **et** Mayer ≥ 1,3 → vendre 1/3 de `sellBase` (part active photographiée au 1er profit du cycle).
- Coffre = `0,5 × (qty + soldQty)` ; active = `max(0, qty − coffre)`.
- Réserve au pointage mensuel : `+= max(0, dcaBase − eur)`. Mois tenu : `|eur − planned| ≤ 10 % × planned` (si `planned = 0` : `eur = 0`).
- PRU : moyenne pondérée à chaque achat, inchangé à la vente.
- Cycle : nouvel ATH → `buyDone = []`, `buyBase = null`. Cours < 1,5 × PRU → `sellDone = []`, `sellBase = null`.
- Montants saisis via `toNum` (déjà dans App.jsx), jamais `parseFloat` direct.
- Le plan n'entre dans aucun autre calcul (Cash Dispo, virement, Épargne, Immobilier).
- UI en français, conventions de CLAUDE.md : `rounded-chip/tile/card`, `.ib` + `aria-label`, libellés ≥ 11 px, thème orange, mode clair OK, pas de 2e néon tournant.
- `npm run build` et `npm run lint` passent (ESLint à zéro) avant chaque commit. Commits en français avec la ligne `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. **Push sur `main` seulement après validation de Thomas** (tâche 6).

## Review Focus

1. **`/api/btc` indisponible ou lent** → la carte s'affiche avec `plan.market` (dernier marché en cache) et la mention de sa date ; jamais d'écran blanc. *(test : `marketOrCache` dans la tâche 1)*
2. **Mois déjà pointé** → second pointage refusé (le bouton affiche « Fait ✓ ») ; la réserve n'est jamais créditée deux fois. *(test tâche 1 : `applyMonth` sur un mois existant renvoie l'entrée inchangée)*
3. **PRU vide ou 0** → aucun palier de profit calculé ni affiché (sinon ×2 de 0 = tout déclenché). *(test tâche 1)*
4. **Pas de ligne BTC / qty 0** → carte en état vide « Ajoute d'abord ta ligne Bitcoin » ; division par zéro impossible dans `weightedPru` et `pockets`. *(tests tâche 1)*
5. **Réserve à 0 avec palier de renfort atteint** → palier affiché « Palier atteint — réserve vide », montant 0, pointable avec montant libre ; réserve jamais négative. *(test tâche 1)*

---

### Task 1 : logique pure `src/btcplan.js`

**Files :**
- Create : `src/btcplan.js`
- Create : `tests/btcplan.test.js`
- Modify : `package.json` (script `"test": "node --test tests/"`)

**Interfaces — Produces** (toutes exportées) :
- Constantes : `ZONES` (`[{ id:'soldes'|'normal'|'cher'|'euphorie', label, max, mult }]`), `BUY_TIERS` (`[{ dd:0.40, share:0.25 }, { dd:0.55, share:0.35 }, { dd:0.70, share:null }]`, `null` = toute la réserve), `SELL_TIERS = [2, 3, 5]`, `SELL_MIN_MAYER = 1.3`, `SELL_SHARE = 1/3`, `SELL_RESET_MULT = 1.5`, `VAULT_SHARE = 0.5`, `KEPT_TOLERANCE = 0.10`.
- `zoneFor(mayer: number|null) → zone|null`
- `marketFromCandles(candles: [time, low, high, open, close, vol][]) → { price, ma200, mayer, ath, athAt }`. Les bougies sont dans n'importe quel ordre. `price` = clôture la plus récente, `ma200` = moyenne des 200 clôtures les plus récentes (`null` s'il y en a moins), `ath` = plus haut `high`, `athAt` = ISO `YYYY-MM-DD` de cette bougie.
- `marketOrCache(live: market|null, plan) → { market, stale: boolean }`
- `syncCycle(plan, market) → plan` : renvoie **la même référence** si rien ne change.
- `pockets(qty, plan) → { vault, active }`
- `weightedPru(qty, pru, btc, eur) → number` (si `qty + btc ≤ 0` → `pru`)
- `monthAdvice(plan, market) → { zone, amount }` (`amount = round(dcaBase × mult)`)
- `buyTiers(plan, market) → [{ dd, price, amount, reached, done }]` (`price = ath × (1 − dd)` ; `amount` = 0 si la réserve est vide)
- `sellTiers(plan, qty, market) → [{ mult, price, btc, reached, done }]` (`[]` si `!(pru > 0)`)
- `nextThresholds(plan, qty, market) → { buy: tier|null, sell: tier|null }` (premier palier ni atteint ni fait)
- `newPlan({ pru, dcaBase, reserve, buyDone, sellDone }, qty, market) → plan` ; `cycle.ath = market.ath` ; `buyBase = buyDone.length ? reserve : null` ; `sellBase = sellDone.length ? pockets(qty, …).active : null` ; `soldQty: 0`, `months: {}`.
- `applyMonth(plan, qty, market, { month, eur, btc }) → { plan, qty }`
- `applyBuyTier(plan, qty, market, { dd, eur, btc }) → { plan, qty }`
- `applySell(plan, qty, market, { mult, eur, btc }) → { plan, qty }`
- `keptStats(plan) → { kept, total }`

Chaque `apply*` commence par `syncCycle`, ne mute rien et renvoie de nouveaux objets.

- [ ] **Step 1 : écrire les tests qui échouent** dans `tests/btcplan.test.js` (`import { test } from 'node:test'; import assert from 'node:assert/strict'`). Fixture : `market = { price: 44600, ma200: 60000, mayer: 0.743, ath: 107500, athAt: '2025-10-06' }`, `plan = newPlan({ pru: 48200, dcaBase: 100, reserve: 1000, buyDone: [], sellDone: [] }, 0.09, market)`.
  - `zoneFor` : `0.79→'soldes'`, `0.8→'normal'`, `1.3→'cher'`, `1.8→'euphorie'`, `null→null`.
  - `marketFromCandles` : 250 bougies synthétiques (close = index, high = index + 1, ordre décroissant) → `ma200 === 149.5`, `ath === 250`, `price === 249` ; 150 bougies → `ma200 === null`, `mayer === null`.
  - `marketOrCache(null, { market: m })` → `{ market: m, stale: true }` ; `marketOrCache(null, {})` → `{ market: null, stale: true }`.
  - `monthAdvice(plan, market).amount === 150` (Soldes) ; avec `mayer: 1.5` → `50` ; avec `mayer: 2` → `0`.
  - `buyTiers(plan, market)` : `reached` = `[true, true, false]`, tier 0 `price === 64500`. Sur un plan venant d'un 1er renfort (`buyBase = 1000`), `amount` = `250`, `350`, puis la réserve restante.
  - Réserve 0 : tiers atteints avec `amount === 0` ; `applyBuyTier(..., { dd: 0.4, eur: 200, btc: 0.0045 })` → `plan.reserve === 0`, `qty` augmente, `0.4` dans `buyDone`.
  - `sellTiers` : `pru = 0` → `[]` ; `pru = 20000`, `price = 44600`, `mayer = 1.4` → ×2 atteint, ×3 non ; `mayer = 1.2` → aucun atteint.
  - `pockets(0.09, { soldQty: 0.01 })` → `vault === 0.05`, `active === 0.04` ; `pockets(0, …)` sans NaN.
  - `weightedPru(0.1, 50000, 0.1, 4000) === 27000` ; `weightedPru(0, 0, 0, 0) === 0`.
  - `applyMonth` en Cher (`planned 50`, `eur 50`) → `reserve === 1050` ; même mois rejoué → `plan` et `qty` inchangés (`===`).
  - `applySell({ mult: 2, eur: 3000, btc: 0.015 })` → `qty` −0,015, `soldQty` +0,015, `reserve` +3000, `pru` inchangé, `sellBase` posé.
  - `syncCycle` : `market.ath > cycle.ath` → `buyDone` vidé et `cycle.ath` mis à jour ; marché inchangé → même référence.
  - `keptStats` : mois `{ planned: 100, eur: 108 }` tenu, `{ planned: 100, eur: 120 }` non tenu, `{ planned: 0, eur: 0 }` tenu.
- [ ] **Step 2 :** `npm test` → FAIL (module introuvable).
- [ ] **Step 3 :** implémenter `src/btcplan.js` (en-tête de commentaire dans le style de `src/realestate.js`, constantes en haut).
- [ ] **Step 4 :** `npm test` → tous PASS ; `npm run lint` → 0 erreur (si ESLint bute sur `tests/`, ajouter `languageOptions.globals: globals.node` pour `tests/**` dans `eslint.config.js`).
- [ ] **Step 5 :** commit `feat(crypto): logique pure du plan Bitcoin (btcplan.js) + tests`.

### Task 2 : fonction serveur `api/btc.js`

**Files :** Create `api/btc.js`.

**Interfaces :** consomme `marketFromCandles` (import `../src/btcplan.js`). Produit `GET /api/btc` → `200 { price, ma200, mayer, ath, athAt }` ou `502 { error }`.

- [ ] **Step 1 :** implémenter sur le patron de `api/crypto.js`. Source : `https://api.exchange.coinbase.com/products/BTC-EUR/candles?granularity=86400&start=…&end=…` (300 bougies max par appel, testé sans clé). Fenêtres de 300 jours du `2015-04-01` à aujourd'hui, par lots de 4 requêtes en parallèle (limite publique de Coinbase), en-tête `User-Agent: nexus-budget`. Une fenêtre qui échoue est ignorée, mais si la fenêtre la plus récente échoue → 502. Le prix live remplace `price` via `https://api.coinbase.com/v2/prices/BTC-EUR/spot` s'il répond, et `mayer` est recalculé avec. `Cache-Control: s-maxage=21600, stale-while-revalidate=86400`.
- [ ] **Step 2 : vérifier** avec un script dans le dossier scratchpad qui importe le handler, lui passe `req = { query: {} }` et un `res` factice (`status().json()`, `setHeader`), puis affiche le JSON. Attendu : `ath` ≈ 107 500, `athAt` en octobre 2025, `ma200` non nul, `mayer` ≈ `price / ma200`.
- [ ] **Step 3 :** commit `feat(api): /api/btc — cours, MM200, Mayer et ATH BTC-EUR`.

### Task 3 : carte « Plan Bitcoin » (lecture seule)

**Files :** Modify `src/App.jsx` (zone crypto ~l. 923-1012 pour l'état et les fetch ; page Crypto ~l. 1706-1725 pour la carte, insérée entre les boutons Ajouter/MAJ et la liste).

**Interfaces :** consomme toutes les fonctions de la tâche 1 sauf `apply*`/`newPlan`. Produit : state `btcMarket` (market|null), `fetchBtcMarket()`, `btcAsset` (= `cryptoAssets.find(a => a.sym === 'BTC')`), et la valeur dérivée `btcView` (`useMemo` : `{ market, stale, plan: syncCycle(...), zone, advice, pockets, buy, sell, next, kept }` ou `null`).

- [ ] **Step 1 :** `fetchBtcMarket` appelle `/api/btc` au chargement (même garde que l'effet `fetchCryptoPrices`) et dans le bouton « MAJ cours ». En cas de succès, si `btcAsset.plan` existe, écrire `plan.market` (même principe que `lastPrice`).
- [ ] **Step 2 :** la carte (bordure et texte orange, `rounded-card`) contient, dans l'ordre :
  - pastille de zone (couleurs : Soldes = cyan, Normal = émeraude, Cher = ambre, Euphorie = rouge) et jauge à 2 décimales ;
  - « Ce mois-ci → achète X € » (ou « Pause — X € en réserve ») et bouton « Fait » (désactivé ici, branché en tâche 5 ; « Fait ✓ » si le mois est pointé) ;
  - PRU, cours, multiple (cours ÷ PRU) ;
  - Coffre 🔒 et Active en BTC ;
  - Réserve ;
  - alertes pour chaque palier `reached && !done` (renfort : montant ou « réserve vide » ; profit : BTC à vendre et ≈ €) ;
  - prochains seuils (`next`) avec prix et écart en % ;
  - « Plan tenu : k / n mois » ;
  - si `stale`, « Données du JJ/MM » en gris.
- [ ] **Step 3 : états vides.** Pas de ligne BTC → texte « Ajoute d'abord ta ligne Bitcoin (bouton Ajouter). » BTC sans `plan` → bouton « Configurer mon plan Bitcoin » (ouvre `btc_plan`, branché en tâche 4). Marché et cache absents → « Marché indisponible — réessaie avec MAJ cours ».
- [ ] **Step 4 : vérifier.** `npm run build && npm run lint` passent. Vérification visuelle en tâche 6 (`/api` n'existe que sur Vercel ; en local, simuler `btcMarket` temporairement, sans le committer).
- [ ] **Step 5 :** commit `feat(crypto): carte Plan Bitcoin (lecture)`.

### Task 4 : tiroir « Configurer / Réglages du plan » (`btc_plan`)

**Files :** Modify `src/App.jsx` (`MODAL_TITLES`, `MODAL_CTA`, `handleForm`, rendu du tiroir près du bloc `add_crypto`).

**Interfaces :** consomme `newPlan`, `buyTiers`, `sellTiers`. Produit `openBtcPlan()` et `handleBtcPlanSave()`.

- [ ] **Step 1 :** `MODAL_TITLES.btc_plan = 'Plan Bitcoin'` ; `MODAL_CTA.btc_plan = ['Enregistrer le plan', 'bg-orange-500']`. Ajouter `btc_plan` à la liste des types qui masquent le champ montant générique (condition ~l. 2456). Dans `handleForm` : `if (modal.type === 'btc_plan') { handleBtcPlanSave(); return; }`.
- [ ] **Step 2 :** le formulaire (`form`) contient PRU (€/BTC), DCA de base (€/mois) et Réserve (€). Il affiche ensuite la liste « Paliers déjà franchis » : les renforts `reached` et les profits `reached` calculés sur le marché actuel, chacun avec une case « fait / sauté ». Sans plan, ils sont décochés. Avec un plan existant, ils reprennent `cycle.buyDone`/`sellDone`. Phrase d'aide : « Les seuils sont fixés à l'avance et ne se modifient pas ici. »
- [ ] **Step 3 :** `handleBtcPlanSave`. Création : `newPlan(...)`. Réglages : mettre à jour `pru`, `dcaBase`, `reserve`, `cycle.buyDone`, `cycle.sellDone`, en conservant `months`, `soldQty` et `buyBase`/`sellBase` (ces deux derniers repassent à `null` si la liste correspondante devient vide). Écrire en place sur la ligne BTC (`id` et position conservés), puis `setModal({ open: false, … })`.
- [ ] **Step 4 :** un engrenage `Settings` (`.ib`, `aria-label="Réglages du plan"`) en haut à droite de la carte ouvre `openBtcPlan()`. Le bouton « Configurer » de la tâche 3 aussi.
- [ ] **Step 5 :** `npm run build && npm run lint` passent ; commit `feat(crypto): configuration et réglages du plan Bitcoin`.

### Task 5 : tiroir « Fait » (`btc_done`)

**Files :** Modify `src/App.jsx`.

**Interfaces :** consomme `applyMonth`, `applyBuyTier`, `applySell`, `monthAdvice`. Produit `openBtcDone(kind: 'month'|'buy'|'sell', tier?)` et `handleBtcDoneSave()`.

- [ ] **Step 1 :** `MODAL_TITLES.btc_done = 'Fait'` ; `MODAL_CTA.btc_done = ['Enregistrer', 'bg-orange-500']` ; ajouter `btc_done` dans `handleForm` et dans la condition qui masque le champ montant.
- [ ] **Step 2 :** le formulaire contient « € investis / encaissés » et « BTC obtenus / vendus ».
  - Pré-remplissage : mois → `advice.amount` et `amount / price` ; renfort → `tier.amount` ; profit → `tier.btc` et `tier.btc × price`.
  - Afficher le résumé de l'effet avant validation : nouveau PRU et nouvelle réserve.
  - Pour un mois en Euphorie (montant 0), libellé « Confirmer la pause ».
- [ ] **Step 3 :** `handleBtcDoneSave`. Appeler l'`apply*` correspondant avec `month = 'YYYY-MM'` (date locale), puis écrire `{ ...btcAsset, qty, plan }` en place et fermer le tiroir.
- [ ] **Step 4 :** brancher le bouton « Fait » du mois et ceux des alertes de palier de la tâche 3.
- [ ] **Step 5 :** `npm run build && npm run lint` passent ; commit `feat(crypto): pointage « Fait » du plan Bitcoin`.

### Task 6 : documentation, vérification, livraison

**Files :** Modify `CLAUDE.md` (nouvelle sous-section « Plan Bitcoin » sous « Crypto », plus `api/btc.js` et `npm test` dans les commandes).

- [ ] **Step 1 :** CLAUDE.md : règles (les constantes renvoient à `src/btcplan.js`), forme de `plan`, tiroirs `btc_plan`/`btc_done`, seuils non éditables dans l'UI.
- [ ] **Step 2 :** `npm test && npm run build && npm run lint` → tout passe.
- [ ] **Step 3 :** commit `docs: section Plan Bitcoin dans CLAUDE.md`.
- [ ] **Step 4 :** présenter le résultat à Thomas. **Après sa validation**, `git push` sur `main` (déploiement Vercel), puis vérifier sur le site déployé : `/api/btc` répond, la carte s'affiche, la configuration avec paliers −40 % / −55 % à cocher fonctionne.
