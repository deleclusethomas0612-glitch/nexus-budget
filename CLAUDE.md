# CLAUDE.md — nexus-budget

Guide de contexte pour Claude. À lire au début de chaque session sur ce projet.

## Vue d'ensemble

App **perso** de suivi de budget pour un **couple (2 personnes)**. Usage privé, pas destinée à être vendue ou distribuée. UI en français, mobile-first (téléphone). Design sombre « néon », navigation par onglets avec swipe horizontal.

7 onglets dans la barre : `dashboard` (Cash Dispo + flux d'avances), `expenses` (Charges communes), `personal` (Mes Charges perso — **pointage seul, hors calculs**), `savings` (Épargne, dont PEA valorisé en direct), `crypto` (Portefeuille crypto valorisé via Coinbase), `bourse` (DCA Bourse sur le PEA), `realestate` (Immobilier : actif net = valeur du bien − capital restant dû). Le **Journal des flux** (`history`) n'est plus dans la barre (déc. 2026) : page `JOURNAL_PAGE` ouverte depuis le tiroir « Mon profil », bouton retour vers l'onglet d'origine (`journalFrom`), pas de swipe depuis elle.

## Stack

- **React 19** + **Vite 7**, un seul gros composant : [`src/App.jsx`](src/App.jsx) (~2500 lignes). Seule exception : [`src/realestate.js`](src/realestate.js), fonctions pures (sans React) du tableau d'amortissement, vérifiables par script node.
- **Tailwind v4** (classes utilitaires inline), **framer-motion** (drag & reorder), **recharts** (graphe projection), **lucide-react** (icônes).
- **Supabase** : auth (email/mot de passe) + stockage. Client dans [`src/supabase.js`](src/supabase.js).
- **Fonction serverless Vercel** : [`api/vl.js`](api/vl.js).
- Déployé sur **Vercel** (auto-deploy au push sur `main`).

## Architecture des données

Une seule table Supabase `nexus_data`, une ligne par utilisateur (`user_id`). Chaque **state React = une colonne JSON**. Il n'y a pas d'accès migration/DDL depuis ici → **ne pas ajouter de colonne** ; ranger toute nouvelle donnée dans les tableaux/JSON existants (ex. champs imbriqués dans un item).

| State / colonne | Forme des items |
|---|---|
| `fixedExpenses` / `fixed_expenses` | `{ id, name, amount, day? }` (charges communes mensuelles ; `day` = jour de prélèvement, solde du compte joint) |
| `annualExpenses` / `annual_expenses` | `{ id, name, amount, startDate\|null, dueSchedule: [{ id, date, amount }], noProvision? }` (provisions annuelles ; `dueSchedule` = échéances armées et `noProvision:true` = **dépense programmée** du dashboard, cf. ci-dessous. Ancien format scalaire `dueDate`/`dueAmount` encore relu par `dueList`) |
| `pending` / `pending` | `{ id, label, amount }` (avances en cours, onglet dashboard) |
| `reimbursements` / `reimbursements` | `{ id, label, amount, paidOn }` (recettes ; `paidOn` = jour ISO, cf. datation des flux) |
| `exceptionalPaid` / `exceptional_paid` | `{ id, label, amount, paidOn }` (dépenses exceptionnelles ; `paidOn` = jour ISO, cf. datation des flux) |
| `history` / `history` | `{ id, label, amount, type: 'payment'\|'reimb'\|…, date, isArchived? }` |
| `savingsAccounts` / `savings_accounts` | compte simple `{ id, name, balance }`, portefeuille `{ id, name, isPortfolio:true, holdings:[{ fundId, shares, lastVL, vlAt }], cash }`, **crypto** `{ id, kind:'crypto', sym, qty, lastPrice, priceAt }` (page Crypto), **ou bien immobilier** `{ id, kind:'realestate', name, value, apport, releaseFees, loan:{ principal, rate, payment, insurance, deferred, months, firstDue, iraFreeAfter } }` (page Immobilier, un seul). Crypto et immobilier sont **exclus** de la page/total Épargne et du sélecteur *Compte Cible* via `isMoneyAccount` ; `reorderSavings` réinjecte le bien immobilier après un réordonnancement |
| `savingsPending` / `savings_pending` | `{ id, label, amount, targetAccountId }` (avances sur épargne ; `targetAccountId` ne peut viser qu'un compte « argent » — le sélecteur *Compte Cible* filtre via `isMoneyAccount`) |
| `personalExpenses` / `personal_expenses` | `{ id, label, amount, isPaid, comment }` (pointage mensuel ; **n'entre dans aucun calcul**) |

Les `id` sont des `Date.now()`.

### Sauvegarde

- **Auto-save anti-rebond 800 ms** ([`useEffect`](src/App.jsx) → `saveData`) : toute modif de state déclenche un `upsert` de **toutes** les colonnes, 800 ms après la dernière modif (regroupe les frappes clavier).
- En cas d'échec → `saveError` affiche une **bannière rouge** avec « Réessayer ». Ne pas réintroduire d'écritures par-colonne (`saveToCloud` a été supprimé au profit d'un chemin unique). Succès → pastille « ✓ Enregistré » 1,5 s.
- **Aucune sauvegarde avant un chargement réussi** (protection contre l'écrasement des données) : `fetchData` pose `loadedFor` / `loadedRef` seulement après un `select` réussi ; l'auto-save et le balayage des échéances sont gardés par `loadedFor === session.user.id`. Chargement en erreur → écran « Impossible de charger tes données » (Réessayer / Se déconnecter), jamais d'écriture. `fetchingRef` évite deux chargements simultanés ; `onAuthStateChange` ne recharge **que si l'utilisateur change** (un `TOKEN_REFRESHED` ne doit pas recharger par-dessus une saisie).
- `dirtyRef` + `visibilitychange` : une modification en attente est envoyée dès que l'app passe en arrière-plan ; la déconnexion (tiroir « Mon profil », avec confirmation) envoie d'abord ce qui reste et s'arrête si l'envoi échoue.
- **Suppressions annulables** : toute suppression (et l'absorption d'une avance) passe par `commitWithUndo(label, { cléDeState: nouveauTableau })` → bandeau « Annuler » 5 s. `restoreList` remet chaque élément à sa place d'origine (par `id`), donc les totaux reviennent à l'identique. Nouvelle suppression = passer par `commitWithUndo`, pas de `window.confirm`.
- Montants saisis : toujours `toNum(v)` (accepte virgule, espaces, €), jamais `parseFloat` direct.

## Logique métier (⚠️ le cœur, à manipuler avec soin)

Tout est dans le `useMemo` `totals` de [`src/App.jsx`](src/App.jsx).

- **Provision mensuelle** = `round(totalAnnual / 12)`. **Toujours pleine**, quelle que soit la date de démarrage d'une provision. Alimente le « Total Mensuel » et le virement.
- **Charges communes** = tout ce que le foyer paie **à deux** (on y met ce qu'on veut). Aucune exception ni catégorie spéciale : c'est juste partagé par 2.
- **Charges perso** = **pointage uniquement**. `personalExpenses` sert à cocher « payé ce mois-ci » et à suivre (Km, virement wifi…). N'entre dans **aucun** calcul (ni `realCash`, ni virement, ni projection, ni épargne). Seul `personalTotal` est affiché, sur son onglet.
- **Virement / P** = `ceil((totalFixed + provision) / 2)` = la **part d'une personne** des charges communes (couple → `/2`). Aucune catégorie spéciale : tout ce qui est dans les charges communes est partagé par 2. (L'ancien terme `− creche` a été retiré.)
- **Cumul des provisions = CONTINU, sans reset au 1er janvier.** Ancre = **janvier 2026** en « mois absolus » (`année*12 + mois`, `ANCHOR = 2026*12`).
  - Sans date : `max(0, moisCible − ANCHOR)`.
  - Avec date : `max(0, moisCible − moisDémarrage + 1)` (**mois de démarrage inclus**).
  - Au passage d'année le solde **continue** (ne repart pas à zéro). Les régularisations annuelles (paiement d'une charge annuelle, petits écarts) se font **manuellement via Dépenses / Recettes**.
- **`realCash`** (Cash Dispo) = `round(accProvision(maintenant) + totalReimbursed − totalPaid − totalPending)`. `startCash = 0`.
- **Projection** = 12 barres Jan→Déc, avec **bascule année en cours / année suivante** (puces émeraude au-dessus du graphe, state `projYear` non persisté). `buildProjection(year)` dans `totals` → `totals.projections[year]`. Aucune estimation automatique des charges annuelles de l'année suivante : seules les échéances armées saisies la creusent (choix utilisateur, sept. 2026).
- **Total épargne** = Σ valeur des comptes. **Portefeuille** = `round(Σ(parts × VL) + cash)`, arrondi à l'euro (pas de centimes ; les parts sont fractionnées).

### Solde en direct du compte joint (déc. 2026)

- Carte héro du dashboard : **solde du compte joint au jour près** (en grand), avec Cash Dispo, Avances et « Fin du mois » (prélèvements restants, liste dépliable). Sans point de départ : Cash Dispo comme avant + bouton « Suivre le solde du compte joint ».
- Logique pure dans [`src/bankbalance.js`](src/bankbalance.js) (tests `tests/bankbalance.test.js`). Point de départ = solde lu sur la banque **aujourd'hui** (tiroir `bank`, montant négatif permis), stocké dans `savings_accounts` comme compte `{ id, kind:'bank', name, anchor: { date, amount, pending } }` — **exclu** de l'Épargne (`isMoneyAccount`, `savingsDisplay`, réinjecté par `reorderSavings`). Puis, pour chaque jour après le départ et jusqu'à aujourd'hui inclus :
  - **+ `virement` par personne** à son jour : `transfers: [{ id, name, day }]` réglés dans le tiroir `bank` (défaut : deux virements le 1er, ids `v1`/`v2`). Le jour venu il s'ajoute seul ; arrivé plus tôt → bouton **« Reçu »** de la section « Vos virements » de la page Charges communes (sous le total, pas sur le dashboard : trop chargé) (`received['id:YYYY-MM'] = date`, compté ce jour-là et plus à sa date prévue ; « Annuler » tant que la date prévue n'est pas passée). `nextTransfer` = prochain virement attendu de chacun ;
  - **− chaque charge fixe** à son jour `day` (champ facultatif « Jour de prélèvement » du formulaire Mensuel, borné à la fin du mois) ; **sans jour = le 1er** (enveloppes manuelles) ;
  - **− dépenses / + recettes** datées (`flowOn`), donc les échéances au jour J ;
  - **avances** : `−(total actuel − anchor.pending)` (nouvelle / ajout = sortie, remboursement = entrée, absorption neutre). Les avances sur épargne ne touchent pas ce compte.
- **Jour du recalage** : `anchor.at` (ms) horodate le recalage ; un flux daté de ce jour compte seulement s'il a été saisi après (`at` = `id` de la dépense / recette, `received[...] = { date, at }`). Sans ça, un « Reçu » validé le jour d'un recalage retirait le virement prévu sans l'ajouter au solde (bug du 9/12/2026, test de régression). Ancien format `received` = chaîne de date, relu par `receivedDate`.
- Montants actuels des charges appliqués aux mois passés ; un écart se corrige par une recette / dépense de régularisation (choix de Thomas) ou « Repartir du solde de la banque ». Cash Dispo, virement et graphe **inchangés**.

### Échéances datées sur les provisions annuelles

Une provision annuelle peut porter une ou **plusieurs échéances armées** (paiement en plusieurs fois : impôts en 4 fois, etc.), stockées dans `dueSchedule: [{ id, date, amount }]` — chaque ligne a **sa date et son montant**, qui peuvent varier d'une échéance à l'autre et différer du prévisionnel `amount`. Saisie via l'icône `CalendarClock` de la bulle → modal `due_date` : liste de lignes date + montant, bouton **« Ajouter une échéance »**, croix pour retirer une ligne, total + écart vs prévisionnel affichés. Brouillon dans le state `dueDraft` (comme `portfolioDraft`), enregistré par `handleDueSave` (lignes incomplètes ignorées, tri chronologique automatique).

- **`dueList(e)`** (portée module) normalise les échéances en liste et assure la **rétrocompatibilité** : les provisions armées avant le multi-échéances portent encore `dueDate`/`dueAmount` scalaires, relus comme une liste à une ligne. Toujours passer par `dueList` / `dueTotal`, jamais lire `dueDate` directement.
- **Au jour J** : un `useEffect` (même garde `loading || !session` que l'auto-save) balaie les échéances de chaque provision ; celles dont la date est atteinte créent une **dépense** dans `exceptionalPaid` + une ligne `payment` dans `history` (datée du prélèvement, libellé numéroté `(n/total)` s'il y en a plusieurs), puis sont **retirées de `dueSchedule`** — les échéances suivantes restent armées. La provision reste en place et continue de cumuler ; elle se réarme manuellement l'année suivante. Le retrait rend l'opération **non rejouable** (pas de double débit).
- **Avant le jour J** : les échéances ne touchent **ni `realCash` ni le virement** — l'argent n'est pas encore sorti. Elles n'apparaissent que sur le **graphe de projection** (cf. section suivante), en rouge sur leur mois.
- Le tiroir de saisie est limité en hauteur (`maxHeight: calc(100dvh − clavier − 1.5rem)`) et défile : sans ça, une liste de 4 échéances déborde l'écran mobile et le bouton Enregistrer devient inaccessible.

### Dépenses programmées (dashboard)

Une facture connue d'avance mais **hors prévisionnel** (régularisation, avis ponctuel…) se saisit depuis le dashboard : quick action **Dépenses** → bouton « Prélèvement à venir ? », qui déplie la **même liste d'échéances** que les provisions (`dueDraft`, une ou plusieurs dates). Sans échéance saisie → dépense immédiate, comme avant.

- Rangées dans `annualExpenses` avec **`noProvision: true`** : elles réutilisent toute la mécanique des échéances (jour J, graphe) mais sont **exclues de `totalAnnual`, de la provision mensuelle, du virement et de `accProvisionAt`** (filtre `provisions` dans `totals`). Aucune colonne ajoutée.
- Affichées sur le **dashboard** en section « Prélèvements à venir » (rose), éditables / supprimables ; `provisionItems` les tient **hors** de la liste Provisions Annuelles de l'onglet Charges communes (le `Reorder.Group` y réinjecte les `noProvision` à la fin pour ne pas les perdre).

### Avances : nouvelle ou cumul

Les deux modals d'avance (`pending` sur le dashboard, `savings_advance` sur l'épargne) s'ouvrent sur une rangée de puces : **`+ Nouvelle`** (sélection par défaut = comportement historique) puis une puce par avance déjà ouverte, avec son montant. Sélectionner une avance existante bascule le modal en **cumul** : le montant saisi s'**ajoute** à `amount` au lieu de créer une ligne.

- État porté par `form.targetPending` (id de l'avance ciblée, `''` = nouvelle). Il n'est jamais persisté : les `setForm` remplacent l'objet entier, et les deux boutons d'ouverture réinitialisent le formulaire pour ne pas garder une cible collée.
- En mode cumul, le champ **Libellé** est masqué (il vient de l'avance) et, côté épargne, le sélecteur **Compte Cible** aussi — le compte est déjà porté par `targetAccountId`, et c'est lui qui est re-débité du montant ajouté. Un bandeau ambre affiche `ancien → nouveau` en direct pendant la frappe.
- Création **et** cumul écrivent une ligne dans `history` avec le type **`advance`** (libellés `Avance:` / `Ajout avance:`, préfixe ` Épargne` côté épargne). Le Journal rend ce type en **ambre** avec l'icône `Coins` et un signe **négatif** (une avance sort du cash). Ce type n'est adossé à aucun tableau de flux : supprimer la ligne du Journal retire l'écriture sans toucher à l'avance elle-même (elle peut déjà avoir été remboursée en partie).

### Datation des flux et graphe de projection

Chaque flux porte son jour réel, ce qui le place sur le **bon mois** du graphe — y compris quand il est saisi après coup.

- **`paidOn`** (`YYYY-MM-DD`) est écrit à la création de chaque dépense / recette. Pour une échéance posée au jour J, `paidOn` = **le jour du prélèvement**, pas le jour de la saisie : une échéance datée du passé creuse bien son mois d'origine.
- **`flowOn(x)`** (portée module) rend la date d'un flux : `paidOn` s'il existe, sinon repli sur `x.id` (un `Date.now()` de création) — ce qui **date correctement tout l'historique antérieur**. Sans repli exploitable → `null` : le flux est appliqué sur les 12 mois, comme avant la datation.
- **Projection** : pour chaque mois, `solde` = provisions cumulées + recettes du mois et des précédentes − dépenses des mois précédents − avances, moins ce que le mois consomme. La barre est **empilée** : vert = solde restant, **rouge (`gDue`, `stackId="p"`) = ce que le mois consomme** (dépenses réelles + échéances encore armées). Un flux (ou une échéance armée) antérieur à l'année affichée est acquis dès janvier ; un flux postérieur est hors graphe. Tooltip dédié : `ProjectionTooltip` (portée module).
- **`realCash` est inchangé** (il somme tout, sans regarder les dates) et **coïncide désormais avec la barre du mois courant**, aux échéances non encore échues près.

### PEA / valorisation live (VL)

- **Seuls le PEA et un compte-titres peuvent détenir des parts** (`canHoldTitles` : `isPortfolio` déjà actif ou nom contenant « pea »/« titre », insensible à la casse). Les autres comptes épargne sont **monétaires** (argent qui dort, saisi ~1×/an) : leur crayon ouvre un modal **Renommer** (`rename_savings`, change uniquement l'intitulé), jamais le portefeuille. L'assurance-vie a sa propre sous-page (cf. « Assurance vie » ci-dessous).
- Supports détenables, table `BOURSO_FUNDS` (portée module) :
  - Bourso Monde — code Boursorama `0P0001US9F`, ISIN `FR001400RWK6` (fonds).
  - Bourso US — code `0P0001US9I`, ISIN `FR001400RWL4` (fonds).
  - Amundi PEA Global ACWI — code `1rTGPEA`, ISIN `FR0014017NX3`, ticker `GPEA` (**tracker/ETF** coté Euronext Paris ; champ `ticker` → badge « ETF · GPEA » dans le modal).
  - (6 autres fonds Bourso existent : Europe, France, Luxe, Santé, Tech, Climat — table extensible.)
- Les fonds Bourso sont à **VL quotidienne** (pas d'intraday) ; l'ETF a un **cours coté** (dernier cours de la séance).
- [`api/vl.js`](api/vl.js) : récupère la valeur sur la page Boursorama côté serveur (same-origin `/api/vl?symbol=…`, **pas de CORS**, pas de clé). Deux chemins selon le support : `bourse/opcvm/cours/<code>/` (codes `0P…`) ou `bourse/trackers/cours/<code>/` (codes `1r…`) — le handler tente le plus probable puis l'autre en repli. Lit le `data-ist-last` du bloc `c-faceplate__price` (en-tête du fonds), **jamais la 1re occurrence** de la page : un bandeau d'indices servi avant avait fait valoriser Bourso Monde au cours du CAC 40 (8 391 €, déc. 2026, test `tests/vl.test.js`). Format FR : espace = milliers, virgule = décimale. Cache CDN 30 min (+1 h périmé).
- Client : `fetchVLs` appelle l'endpoint, remplit `vlMap`, et **met en cache** `lastVL` dans chaque ligne (reste lisible si la source échoue). Rafraîchi au chargement + bouton MAJ.

### Crypto (page dédiée)

- Suivi de cryptos par **volume détenu**, valorisées au **cours Coinbase EUR**. Même patron que le PEA. Valeur = `round(qty × cours)` (arrondi à l'euro). Total « Portefeuille Crypto » = Σ, **page autonome** (n'impacte pas le Cash Dispo ni l'Épargne).
- Stockées dans `savings_accounts` avec `kind:'crypto'` → filtrées hors Épargne (`savingsView` / `cryptoAssets`). Registre `CRYPTOS` (portée module) : nom → ticker Coinbase. **ASI = ticker `FET`** sur Coinbase (`ASI-EUR` n'existe pas). 11 cryptos suivies (BTC, ADA, FET, ONDO, DOT, ICP, JASMY, ENJ, ATOM, IMX, GRT).
- [`api/crypto.js`](api/crypto.js) : `?symbols=BTC,ADA,…` → interroge `api.coinbase.com/v2/prices/<SYM>-EUR/spot` côté serveur (un seul appel groupé). Liste blanche `ALLOWED` = les 11 tickers. Client : `fetchCryptoPrices` remplit `cryptoPrices`, cache `lastPrice` dans chaque ligne. Rafraîchi au chargement + bouton MAJ.

### Plan Bitcoin (page Crypto)

- Stratégie DCA long terme de Thomas, **règles figées** dans [`src/btcplan.js`](src/btcplan.js) (constantes en tête, fonctions pures testées par `npm test`). **Jamais de seuil éditable dans l'UI** : c'est voulu (tenir le plan écrit à froid). Spec : `docs/superpowers/specs/2026-12-09-plan-bitcoin-design.md`. **Règles v4 (déc. 2026)**, choisies après backtests (100 départs, 5 et 7 ans depuis 2018, scripts hors dépôt) — ne pas les retoucher sans nouvelle décision de Thomas.
- Jauge = cours ÷ moyenne des **`MA_DAYS` = 300** dernières clôtures (préférée à la MM200 classique ; champ `market.ma`, ancien cache `ma200` encore relu). Zones (`ZONES` : `mult` du DCA, `resPct` de la réserve) : **Fond** < 0,6 (×2 + toute la réserve, à tout moment) · **Soldes profondes** < 0,7 (×2 + 15 % de la réserve, une fois par mois au DCA) · **Soldes** < 0,8 (×1,5 + 5 %) · Normal < 1,3 · Cher < 1,8 (×0,5) · Euphorie (pause). Le surplus du DCA ×1,5 / ×2 vient du budget. Le non-investi (`dcaBase − €`) part en réserve (€) au pointage. `currentAdvice().zoneRes` = part de réserve liée à la zone, incluse dans `buyTotal` et ventilée en `renfort` par `categorize`.
- Renforts à −40 / −55 / −70 % de l'ATH du cycle (25 % / 35 % de la réserve photographiée au 1er renfort, puis le reste). **Réserve vide** → renfort conseillé « de ta poche » = 1 / 2 / 3 mois de DCA de base (`POCKET_MONTHS`), notable à 0 € si impossible. Profits à **×3 / ×5 / ×10** le PRU **et** jauge ≥ 1,3 : 1/3 de la part active photographiée, convertis en **EURC** (jamais de sortie en euros, jamais de vente à perte). Coffre = 50 % de `qty + soldQty`, jamais vendu. PRU pondéré à l'achat, inchangé à la vente. Nouvel ATH → renforts réarmés ; cours < 1,5 × PRU → profits réarmés (`syncCycle`).
- **Réserve en deux poches** (dérivées par `reserveOf`) : `reserveEur` (DCA non investis, restés en € sur Coinbase) et `reserveEurc` (profits des ventes). Un renfort puise **l'EURC d'abord, puis les €**. Les réglages calent les deux montants sur le compte réel : `updatePlan` ajoute une entrée datée `plan.reserveSets = [{ id, date, eur, eurc }]` qui fait foi à ce moment-là (les ordres postérieurs s'appliquent ensuite ; un ordre antérieur saisi plus tard ne la modifie pas). `reserveInit` / `eurcInit` = réserve de départ.
- État dans la ligne BTC de `savings_accounts`, clé `plan` : `{ pru, dcaBase, reserve, soldQty, market, months: { 'YYYY-MM': { zone, planned, eur, btc } }, cycle: { ath, buyDone, buyBase, sellDone, sellBase } }`. Aucune colonne.
- [`api/btc.js`](api/btc.js) : bougies quotidiennes Coinbase Exchange BTC-EUR (toute l'histoire, lots de 4 fenêtres de 300 j) → `{ price, ma, mayer, ath, athAt }`, cache 6 h. `plan.market` garde le dernier marché (repli si l'API échoue, mention « Données du »).
- Tiroirs : `btc_plan` (PRU, DCA de base, réserve + cases des paliers déjà franchis, fait ou sauté) et `btc_done` (pointage « Fait » d'un mois, d'un renfort ou d'un profit : met à jour `qty`, PRU, réserve). Un mois pointé ne se repointe pas.
- N'entre dans aucun autre calcul (Cash Dispo, Épargne, Patrimoine).
- **Journal des ordres v3** (déc. 2026) : `plan.orders = [{ id, date, side 'buy'|'sell', eur, btc, price, parts: { dca, renfort, profit, libre }, month, planned, zone, dcaBase, tiers, mults }]`. **Un ordre Coinbase = une ligne**, ventilée automatiquement par `categorize` (achat : DCA restant du mois d'abord, puis renfort conseillé si l'ordre est du mois en cours, le reste en **libre** ; vente : profit si des paliers sont en attente, sinon libre) et **modifiable** dans le tiroir (bouton « Modifier » de la répartition, `form.partsManual`). Les ordres antérieurs sont permis (reconstituer un historique) : zone du jour tirée de l'historique de cours, jamais de renfort / profit automatique hors mois courant. **Tout est dérivé** (`derivePlan`) : quantité, PRU, soldQty, mois validés **et réserve** (`reserveInit` + DCA non investis par mois validé − renforts plafonnés + profits). `bare` retire ces champs avant stockage. `migratePlan` : v1 → journal vide (copie `plan.v1`), v2 (kind/ref/reserveDelta) → v3 en conservant la réserve. Réglages : la réserve saisie = réserve actuelle (recalcule `reserveInit`). Choix « zéro strict » : configurer le plan remet la quantité BTC à 0, seul le journal compte ; `qty` de la ligne BTC reste synchronisé.
- **Conseil unique** (`currentAdvice`) : un seul chiffre d'achat = DCA restant du mois + renfort (avec réserve : somme des paliers en attente ; réserve vide : renfort « de ta poche » du palier le plus profond, sans cumul), et une vente séparée seulement si des paliers de profit sont atteints. Carte au ton encourageant (soldes, réserve « faite pour ce moment »), boutons « C'est fait », « Valider un DCA » (date modifiable) et « + Autre ordre » : tous ouvrent le même tiroir `btc_order` (mode `advice` / `dca` / `pause` / `sell` / `libre` / `edit`). Contrôles : solde jamais négatif à une date (`minQty`), achat payé sans BTC ou vente sans BTC refusés, répartition sans part négative et de somme = montant. Suppression annulable (entrée `restore`). Les paliers portés par un ordre (`tiers` / `mults`) sont marqués faits dans le cycle **à l'ajout comme à la correction** (`markOrder`) : un DCA corrigé en DCA + renfort laissait l'alerte de renfort affichée (bug du 9/12/2026) ; réenregistrer un tel ordre répare le cycle. **Frais Coinbase saisis** (champ facultatif `fee` de l'ordre, recopié du détail Coinbase Advanced) : `orderFee` ne fait **aucune déduction** depuis le cours (la clôture du jour n'est pas le prix d'exécution : un achat dans un creux donnait des frais négatifs ramenés à 0, déc. 2026). Non renseigné → `null`. `ordersStats()` renvoie `fees` (somme des frais saisis) et `feesKnown` (nombre d'ordres renseignés) ; le tiroir affiche le prix effectif (€ ÷ BTC). `price` (cours du jour) reste stocké dans l'ordre mais ne sert plus aux frais.
- **Historique du DCA** : `plan.startMonth` ('YYYY-MM', début du DCA) et `plan.dcaSteps = [{ from, amount }]` (le DCA augmente avec les revenus ; `dcaAt(plan, mois)` = DCA en vigueur, les mois passés gardent celui de l'époque ; `dcaBase` = dernier palier). Chaque ordre porte `att` (mois de rattachement, champ « Compte pour le mois de » du tiroir, défaut = mois de la date) ; `month` = mois de DCA qu'il valide. `monthHistory` liste les mois du début à aujourd'hui (statut tenu / partiel / pause / à saisir / en cours, montants par catégorie) → section « Historique du DCA » de la page Mon Bitcoin, par année, avec + pour saisir un ordre sur un mois. `dcaStreak` = mois validés d'affilée. L'historique de cours est chargé depuis le début du DCA (≤ 5000 j). Carte du plan : dès qu'un ordre est rattaché au mois en cours, carte « Fait ce mois-ci » (montant final, puces par catégorie, message selon renfort / vente / pause / soldes / DCA tenu, série de mois) ; le conseil restant éventuel s'affiche en dessous (« Encore possible »).
- **Raccourci depuis Épargne** : la ligne Crypto porte un bouton orange « Mon Plan Bitcoin » (ouvre directement la page Mon Bitcoin ; « Configurer mon Plan Bitcoin » sans plan), dont le libellé suit `currentAdvice` : prise de profit, renfort conseillé, DCA du mois restant (avec la zone hors Normal). Même principe que « Mon DCA Bourse » sur la ligne PEA.
- Journal de la page Mon Bitcoin **regroupé par mois** (`<details>` fermés, résumé achats / ventes), on déroule au clic.
- **Page « Mon Bitcoin »** = sous-vue de l'onglet Crypto (state `cryptoView`, non persisté) : bilan (capital = valeur BTC + réserve, investi, gain total = valeur + ventes − achats, latent / réalisé), phase de marché (valeurs réelles : cours, moyenne 300 j, jauge, plus haut ; seuils des zones traduits en € du jour ; graphe log du cours vs moyenne 300 j avec lignes ×0,6 / ×0,8 / ×1,3 / ×1,8 ; bloc dépliable « Comment on calcule »), graphe `ComposedChart` (cours, achats verts / ventes rouges, PRU pointillé, fond par zone), verdict (`verdict` : prix moyen vs moyenne des cours entre 1er et dernier achat), journal. `/api/btc?days=` renvoie `history: [[date, close, mayer]]` (jamais stocké en base).

### DCA Bourse (onglet `bourse`, couleur lime)

- DCA pur de Thomas : versement programmé Boursorama sur **Bourso Monde** (`0P0001US9F`), prélevé le 10, **exécuté le 11** (nuit) à la VL. On renforce de sa poche en krach, **on ne vend jamais**. Règles figées dans [`src/dcaplan.js`](src/dcaplan.js) (tests `tests/dcaplan.test.js`) ; spec `docs/superpowers/specs/2026-12-09-dca-bourse-design.md`.
- Paliers de krach (baisse de l'indice MSCI World depuis son plus haut) **validés par Thomas le 9/12/2026 après backtest** (CW8 depuis 2009) : −10 % → 1 mois de DCA, −20 % → 2 mois, −30 % → 3 mois, de sa poche. Seul le plus profond atteint est conseillé ; un renfort (ou « Passer ce palier ») marque faits tous les paliers atteints ; nouveau plus haut → réarmés (`cycle: { ath, done }`).
- État : `dcaPlan` imbriqué dans la **ligne PEA** de `savings_accounts` : `{ fundId, startMonth, dcaSteps, orders: [{ id, date, eur, shares, price, fee, parts: { dca, renfort, libre }, month, auto? }], skipped, cycle, market }`. Le journal **fait foi** pour les parts Bourso Monde du PEA : toute écriture passe par `DP.withHolding(compte, plan)` (le tiroir portefeuille affiche cette ligne en lecture seule et garde le plan).
- **Ordres automatiques** : `DP.autoOrders(plan, historiqueVL, aujourd'hui)` crée, pour chaque mois écoulé, l'ordre à la première VL publiée à partir du 11 (`auto: true`), sauf mois déjà validé ou dans `skipped`. Effet gardé par `loadedFor`, recalculé dans le setState (pas de doublon). Corriger un ordre lui retire `auto` ; supprimer un ordre DCA met son mois dans `skipped` (bouton « Réactiver » dans l'historique, suppression annulable).
- [`api/stock.js`](api/stock.js) : Yahoo Finance chart (vérifié depuis Vercel) → `{ fund: { price, at, history }, index: { price, ath, athAt, drawdown, history } }` (fonds `0P0001US9F.F`, indice via l'ETF `CW8.PA` depuis 2009), cache 6 h. La valeur affichée du fonds reste la VL Boursorama (`vlMap` / `lastVL`) comme dans Épargne ; Yahoo sert aux historiques et au prix des ordres auto.
- **Simulateur de projection** (« Ta projection », rien d'enregistré : states `projRate` défaut 8 %, `projYears` 25, `projStep`, `projMonthly`, `projReal`) : `DP.projectDca` part de la valeur et du versé actuels, versements en fin de mois, intérêts composés mensuels, hausse annuelle du versement, option euros d'aujourd'hui (inflation 2 %). Préréglages 4 % / 8 % (long terme, choix de Thomas) / rendement de l'indice depuis 2009 (`DP.cagr`). Graphe versé vs gains, capital / gains / part des gains / multiplicateur, étapes (paliers de valeur, « boule de neige », gains > versé), tableau tous les 5 ans.
- Page : bilan (néon lime), « Ce mois-ci » (DCA du 11 enregistré / à venir / en attente, renfort conseillé en krach), marché (baisse, règle des paliers, graphe de la baisse depuis 2009), achats sur la VL, historique par année, journal par mois (fermé). Accès aussi depuis la ligne PEA d'Épargne (`goTab('bourse')`). Tiroirs `dca_plan` / `dca_order`. Frais saisis (facultatif), jamais déduits.

### Assurance vie (sous-page d'Épargne, déc. 2026)

- Contrat BoursoBank Vie suivi **au journal**, « très simple » : logique pure dans [`src/assurancevie.js`](src/assurancevie.js) (tests `tests/assurancevie.test.js`). Rangé dans la ligne « Assurance vie » de `savings_accounts`, clé `av: { openedOn, ops: [{ id, date, type, amount, support?, from?, to?, year?, rate?, note? }] }`. Aucune colonne.
- Types : **versement** (défaut sur `EURO_FUND` = « Fonds euros exclusif »), **interets** (rendement **net** crédité en janvier, saisi à la main ; `year` = année rémunérée, défaut = année précédente ; `rate` % facultatif, affiché seulement), **arbitrage** (`from` → `to`, total inchangé ; un nouveau support = nom libre, suivi au montant arbitré, pas de cours), **rachat**. Refus (null) si un support passe sous zéro à une date (`balances` chronologique), y compris en corrigeant ou supprimant une opération.
- **Le journal fait foi** : dès la 1re opération, `withAv` recopie le total dans `balance` (la ligne Épargne et le total Épargne suivent). Journal vide → solde saisi inchangé (choix de Thomas, prévenu dans le tiroir). Le sélecteur *Compte Cible* (Mouvement / avance épargne) exclut un contrat tenu au journal.
- Page (state `savingsView` 'list' | 'av', non persisté ; bouton « Mon assurance vie » / « Configurer mon assurance vie » sur la ligne) : héro cyan (total, versé net, intérêts, gain %), engrenage → tiroir `av_setup` (date d'ouverture + versement à l'ouverture), 4 boutons → tiroir `av_op`, rappel de janvier à mars si le rendement de l'année passée manque, antériorité fiscale (8 ans, abattement 4 600 / 9 200 €), supports, rendements par année, journal par année (suppression annulable via `restore`).

### Immobilier (page dédiée)

- **Actif net** = `value − CRD − IRA − releaseFees` (« net vendeur » : ce qui reste en poche si on vendait aujourd'hui), où le capital restant dû (CRD) vient d'un **tableau d'amortissement régénéré** par `buildSchedule(loan)` ([`src/realestate.js`](src/realestate.js)) : intérêts `round2(crd × taux/12)`, différé = intérêts seuls, dernière ligne solde exactement. Vérifié **au centime** contre le tableau prévisionnel BNP (offre du 31/12/2021 : 301 500 € à 1,20 % sur 300 mois, 2 mois de différé, 1 170,47 €/mois + 77,38 € d'assurance). Les 300 lignes ne sont donc pas embarquées.
- **Calendrier** : `firstDue` (`YYYY-MM-DD`) = date de l'échéance n° 1 **et** jour de prélèvement ; échéance n = `firstDue + (n − 1) mois`. `paidCount(loan, today)` compte les échéances atteintes (avant le jour de prélèvement, le mois courant n'est pas compté). Calage validé : **07/03/2022 = échéance 1** (différé) → premier amortissement 07/05/2022, fin 07/02/2047. Si ce calage est faux, changer la date dans le modal suffit.
- **Frais de vente** déduits de l'actif net (et de chaque point du graphe) : **IRA** (`iraFor`) = min(semestre d'intérêts au taux du prêt sur le CRD, 3 % du CRD), nulle une fois `loan.iraFreeAfter` échéances payées (180 = « gratuit à l'issue de la 15e année », offre p.7) ; **mainlevée** de l'hypothèque de rang 1 (offre p.8) = `item.releaseFees`, montant en € éditable (défaut 1 055 € ≈ 0,35 % du capital, ordre de grandeur). `grossEquity` = `value − CRD` reste disponible si besoin.
- **Lecture du crédit** (le seuil de rentabilité achat/location a été **retiré** en sept. 2026, ainsi que les champs `rent` / `ownerCosts` du modal) :
  - Carte **« Vous vous enrichissez de »** = part capital du prochain prélèvement (épargne) vs **coût réel** = intérêts + assurance, avec barre du % d'épargne dans la mensualité.
  - **Jalons** (`milestones`) : moitié du bien à vous (1re échéance où `valeur − CRD ≥ valeur / 2`), fin de l'IRA (échéance `iraFreeAfter`), fin du crédit.
  - **Coût du crédit payé** (`costPaid`) vs `totalCost` sur toute la durée.
  - Graphe à 2 onglets (state `reView`, non persisté) : **Mensualités** = `BarChart` empilé par année (`years` : capital violet / intérêts rouge / assurance gris, année en cours plus claire, tooltip `RealEstateYearTooltip`) ; **Propriété** = `AreaChart` **100 % empilé** : `ownPct` (violet, en bas, grandit) + `bankPct` (rose, en haut, rétrécit), axe Y 0/50/100 %. Lisible sans toucher : 2 cartes « À vous / Banque aujourd'hui » (% + €) au-dessus, étiquettes « Banque » (haut-gauche) et « À vous » (bas-droit) posées dans les zones, `ReferenceLine` « aujourd'hui » et « 50/50 · année ». Tooltip `RealEstateOwnTooltip` (€ + actif net vendeur).
  - **Revalorisation simulée** : curseur −2 % → +3 %/an (state `reGrowth`, **jamais enregistré**), passé en 3e argument de `realEstateStats(item, today, growth)`. Ne s'applique qu'aux échéances **futures** (`value × (1+g)^((n − paid)/12)`) : l'actif net du jour ne dépend pas du curseur. Modifie la Propriété, le jalon 50 % et la **mini-courbe d'actif net** : `netYears` = actif net fin d'année (dernière échéance de l'année) de l'année en cours à la fin du crédit ; on la parcourt du doigt (`onTouchStart/Move`, `onMouseDown/Move`, `onClick` → `activeTooltipIndex`) pour choisir l'année (state `reYear`, défaut 2030, non persisté), affichée en grand avec l'écart vs l'actif net du jour. Zone `touch-none` dans une carte `data-no-swipe`.
- Tout est dérivé au rendu (`realEstateStats`, dans un `useMemo`) : aucun `useEffect`, aucune écriture en base au fil des mois. **N'entre dans aucun autre calcul** (ni Cash Dispo, ni virement, ni Épargne, ni Crypto).
- **Apport** (15 486,41 €, plan de financement) = stat seulement (« fonds propres investis » = apport + capital remboursé ; « part de l'apport » = apport / (capital + apport)). Il **n'est pas ajouté** à l'actif net.
- Page : héro actif net, barre de progression du capital, grille de stats (valeur du bien sur toute la largeur, CRD, LTV, fonds propres, part apport, intérêts et assurance payés, mensualité, échéances restantes), prochain prélèvement, carte enrichissement, jalons, coût du crédit, graphe Mensualités / Propriété, curseur de revalorisation, engrenage (`Settings`) en haut à droite du héro → modal `realestate` (l'ancien bloc « Mon bien » avec crayon a été retiré) (12 champs, `form`), enregistré par `handleRealEstateSave` (édition en place). Sans bien : état vide + bouton Configurer pré-rempli avec `REALESTATE_DEFAULTS`.
- Sur la page **Épargne**, une section « Patrimoine immobilier » (violet) s'affiche **tout en bas de la liste des comptes, avant les avances** : ligne « Actif net immobilier » (clic → onglet Immobilier ; de même, la ligne Crypto de cette liste ouvre l'onglet Crypto au clic) + sous-total **Patrimoine total** = `savingsTotal + cryptoTotal + netAsset`. La carte héro « Épargne Totale » reste `savingsTotal + cryptoTotal` : c'est la « vraie » épargne disponible sur les comptes, l'immobilier n'y entre pas.
- Hors périmètre pour l'instant : plusieurs biens, remboursements anticipés / modulation (à ranger dans `loan.extra` le jour venu, pas de colonne).

## Commandes

```bash
npm run dev      # dev local (Vite). NB: /api/vl n'existe QUE sur Vercel, pas en local.
npm run build    # build prod (vite build)
npm run lint     # eslint . (le dossier api/ est ignoré)
npm test         # node --test tests/*.test.js (logique pure : btcplan, dcaplan, bankbalance, assurancevie, lecture VL)
```

## Déploiement & sécurité

- **Vercel** reconstruit et déploie à chaque `git push` sur `main`. Les fichiers `api/*.js` sont détectés comme fonctions serverless (projet Vite standard, pas de `vercel.json` nécessaire).
- **RLS activé** sur `nexus_data` (lecture anonyme bloquée — vérifié). La clé `VITE_SUPABASE_KEY` est une clé **publishable** (publique par nature, incluse dans le bundle). `.env` est **gitignoré** (`.env.example` documente les variables).

## Conventions & préférences de travail

- **Éditer un item = en place** : conserver `id` et position dans la liste (le crayon ne supprime PAS l'item ; `modal.data` porte l'item édité). Pour le perso, conserver aussi `isPaid` et `comment`.
- **build + lint AVANT chaque commit** ; garder **ESLint à zéro**.
- **Commit + push sur `main` après validation** de la tâche par l'utilisateur. Messages de commit en français, terminés par la ligne `Co-Authored-By: Claude …`.
- **Ne jamais altérer un solde / chiffre / calcul existant sans prévenir explicitement** l'utilisateur d'abord.
- UI, commits et échanges en français (convention observée).

## Effet néon (design)

`neon-pulse` (dans [`src/index.css`](src/index.css)) = liseré lumineux qui tourne lentement (conic-gradient floutée, 7 s) + halo ambiant coloré + liseré de verre. Variantes de couleur via classe additionnelle : `neon-pulse-cyan` (Épargne), `neon-pulse-orange` (Crypto), `neon-pulse-pink` (Charges communes), `neon-pulse-ruby` (Perso), `neon-pulse-platinum` (Journal), `neon-pulse-amethyst` (Immobilier), `neon-pulse-lime` (Bourse) ; défaut = **émeraude → menthe** (thème « Émeraude » choisi en août 2026, tout l'ancien violet/indigo a été remplacé).

**Code couleur par page** (validé août 2026) : Dashboard = émeraude · Charges communes = **rose** (section Mensuel Fixe) + **or/ambre** (section Provisions Annuelles, avec équivalent `/mois` affiché) · Perso = **rubis** (check « payé » reste vert néon, mais **fixe** : classe `.paid-check.is-paid`, sans rotation) · Épargne = cyan · Crypto = orange · Immobilier = **améthyste** (violet, seule teinte encore libre ; le bleu est exclu car trop proche du cyan) · Journal = **platine** (flux : rouge = paiement, émeraude = recette, teal = autre). La nav reflète la couleur de chaque page sur l'onglet actif (pastille `.nav-pill` teintée par `--pc`), et le nom de la page s'affiche en haut avec une pastille de sa couleur, sur les 7 onglets. L'ambre reste aussi la couleur des Avances (partout). Couleurs pilotées par les vars `--neon-1/2/-glow`. Respecte `prefers-reduced-motion` (rotation figée) ; rotation en pause quand l'app est en arrière-plan (classe `app-hidden` sur `<html>`). **Un seul néon qui tourne par écran** (la carte héro de la page). Pour un nouvel univers de couleur, ajouter une variante `.neon-pulse-xxx` plutôt que de bricoler inline.

## Interactions et design system (refonte nov. 2026, lots L0 → L6)

- **Onglets** : liste unique `TABS` (portée module : id, label, icône, couleur). La barre a autant de colonnes que `TABS` (`gridTemplateColumns`, jamais `grid-cols-N` en dur : un 8e onglet avait fait passer une icône à la ligne et décalé la pastille). Toujours changer d'onglet via `goTab(id)` : il retient le sens (`tabDir`) pour que la page arrive du bon côté (`.page-transition`, `--dx` ±16 px). Swipe : > 50 px ou geste vif (> 0,11 px/ms, ≥ 20 px).
- **Tiroir de saisie** (ex-modal) : `AnimatePresence` + `MotionDiv`, monte du bas en 320 ms, redescend en 200 ms. Fermer = `requestClose()` (poignée, croix, fond, Échap) : demande « Abandonner la saisie en cours ? » si `form` / `dueDraft` / `portfolioDraft` / `cryptoDraft` ont changé depuis l'ouverture. Après un enregistrement réussi, fermer directement avec `setModal({ open: false, … })`. Clavier iOS géré par `visualViewport` (`--kb`). Titres et boutons : tables `MODAL_TITLES` / `MODAL_CTA`.
- **Mouvement** : jetons `--ease`, `--ease-io`, `--m-in/out/press` dans `index.css`. Pas de rebond, jamais `transition: all`. Appui des boutons global (`button:active`) ; une ligne `div` cliquable prend la classe `.press` ; une ligne non cliquable ne réagit pas à l'appui.
- **Listes** : chaque `Reorder.Group` contient un `<AnimatePresence initial={false}>` (sortie en fondu à la suppression / à l'archivage). Un enfant hors `DraggableItem` (message de liste vide) doit avoir une `key`. Glisser = `scale 1.02` + ombre.
- **Cibles tactiles** : boutons-icônes en `.ib` (44 px avec marge négative) ou `.ib-solo`, toujours avec `aria-label`.
- **Montants** : chiffres à largeur fixe (`tabular-nums` sur `body`). Un total qui doit s'animer quand il change s'enveloppe dans `<Swap v={valeur}>…</Swap>` (fondu + léger flou en 150 ms, rien au premier affichage).
- **Arrondis** : 3 jetons seulement (`@theme` dans `index.css`) → `rounded-chip` (14 px : champs, puces, icônes), `rounded-tile` (22 px : lignes, boutons), `rounded-card` (30 px : cartes héro, tiroir), plus `rounded-full`. Ne pas réintroduire de `rounded-[…]`.
- **Libellés** : 11 px minimum, droits, `font-semibold` ; l'italique reste réservé aux montants et aux titres. Une liste vide affiche une phrase qui dit quoi faire.
- **Chargement** : squelette de page (pas de roue), `role="status"`.
- **Profil** : icône en haut à droite de chaque page → tiroir `modal.type === 'profile'` (contenu à part du formulaire de saisie) : organisé en **sous-réglages** (state `profileView` : liste groupée Mes données — Journal, Compte joint — / Sécurité — Mot de passe, Adresse e-mail — / Apparence, puis une sous-page par réglage avec retour « Réglages ») : e-mail du compte, changement de mot de passe (`supabase.auth.updateUser({ password })`, champs `form.pw1/pw2`), changement d'adresse (`updateUser({ email })`, lien de confirmation), déconnexion. « Mot de passe oublié ? » sur l'écran de connexion → `resetPasswordForEmail` ; au retour par le lien, l'événement `PASSWORD_RECOVERY` ouvre le profil sur « Choisis ton nouveau mot de passe ». Le site Vercel doit être déclaré dans Supabase (Authentication → URL Configuration). Ne touche jamais aux données budget.

## Mode clair (pastel)

- Choix **Sombre / Clair / Auto** dans le tiroir « Mon profil » (`theme`, `setTheme`). Préférence de l'appareil dans `localStorage` (`nexus-theme`), **jamais en base** ; défaut = sombre. Appliqué par `data-theme="light"` sur `<html>`, posé dès `index.html` (pas de flash) et par `applyTheme` (met aussi à jour `theme-color`).
- **Aucune classe n'est dupliquée** : le bloc « MODE CLAIR » de `index.css` redéfinit les couleurs de Tailwind (`--color-zinc-*` inversés, `--color-white` = encre, `--color-black` = papier ; pour chaque teinte : 300-400 = texte d'accent foncé, 500 = accent, 600 = aplat pastel, 700-950 = fonds pâles). Une nouvelle teinte Tailwind utilisée dans l'app doit y être ajoutée. Style sobre en clair : pas d'italique, graisse 700, titres en casse normale, pas de néon qui tourne (carte du même fond que la page, liseré fin et léger halo de la couleur de la page).
- Couleurs posées en JS (onglets) : `TABS[].light` via `tabColor(tab)`. Les couleurs hex des graphiques ne changent pas.

## Pièges connus

- Un seul fichier composant : les states mappent 1:1 aux colonnes DB. Ajouter une donnée = l'imbriquer dans un JSON existant, **pas** une nouvelle colonne.
- **Swipe d'onglet vs gestes horizontaux** : `handleTouchStart` ignore les touches qui démarrent sur un `input[type="range"]` ou dans un élément `data-no-swipe`. Tout nouveau curseur / carrousel horizontal doit en bénéficier, sinon le glisser change d'onglet.
- Les champs texte (Km essence, commentaire perso, parts) reposent sur l'auto-save anti-rebond.
- **Marges `space-y-*` sur un élément `fixed`** : dans une liste `space-y-*`, un enfant `fixed inset-0` hérite d'une marge basse qui le raccourcit (le tiroir flottait 24 px au-dessus du bas). Ajouter `m-0`.
- **ESLint et `motion.div`** : la règle `no-unused-vars` ne voit pas `motion` utilisé en `<motion.div>` → passer par l'alias `MotionDiv` (portée module).
- Fichiers hors périmètre app à ne pas committer : `.claude/` (config locale) et `supabase/`.
