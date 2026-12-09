# Mon DCA Bourse : conception

Date : 9 décembre 2026. Statut : relu, en attente de validation par Thomas (paliers à choisir).

## Intention

Thomas fait un **DCA pur** sur le MSCI World dans son PEA Boursorama : versement programmé de **50 €/mois depuis septembre 2026**, sur le fonds **Bourso Monde** (code Boursorama `0P0001US9F`, ISIN `FR001400RWK6`). Prélèvement le 10, **exécution le 11 dans la nuit (≈ 4 h 34)** à la valeur liquidative (VL) du jour.

La stratégie tient en une phrase : **on achète tous les mois, on renforce de sa poche quand le marché est en krach, on ne vend jamais.** Il veut une page sœur de « Mon Bitcoin » pour suivre ce DCA, voir où en est le marché et être alerté des krachs, sans rien avoir à faire chaque mois puisque le versement est automatique.

## Objectifs

- Le DCA du mois s'**enregistre tout seul** dans le journal (ordre du 11, VL réelle), et reste **modifiable** pour coller au relevé Boursorama (parts, prix, frais) ou **supprimable** (prélèvement sauté).
- Saisie manuelle d'autres ordres (renforts, achats libres, ordres anciens), comme sur le plan Bitcoin.
- Mesure du marché : **baisse de l'indice MSCI World depuis son plus haut**, et conseil de renfort à des paliers figés.
- Le journal **fait foi** pour les parts de Bourso Monde du PEA : la valeur du PEA dans Épargne suit sans saisie.
- Bilan, historique mois par mois, journal regroupé par mois, graphe des achats.

## Non-objectifs

- Aucune vente, aucun conseil de vente, aucune prise de profit, aucune réserve à gérer.
- Pas de zones « cher / euphorie » ni de modulation du DCA à la hausse ou à la baisse : le DCA est fixe.
- Pas de notification push : l'alerte vit dans l'app.
- Un seul support suivi (Bourso Monde). Les autres lignes du PEA (Bourso US, ACWI, cash) ne sont pas touchées.

## Anti-objectifs (échec même si « ça marche »)

- Un ordre automatique créé deux fois, ou recréé après avoir été corrigé ou supprimé.
- Les parts du PEA modifiées sans que Thomas le sache, ou une valeur PEA différente entre Épargne et la page.
- Toucher au plan Bitcoin (`src/btcplan.js`, ses tests, ses données).
- Des seuils éditables dans l'UI (même principe que le Bitcoin : règles écrites à froid).

## Contraintes

- Pas de nouvelle colonne Supabase : le plan est imbriqué dans la ligne PEA de `savings_accounts` (clé `dcaPlan`).
- Logique pure dans un module testé par `npm test` (node:test), ESLint à zéro, build + lint avant commit, UI en français, mobile d'abord, mode clair à vérifier (teinte cyan déjà définie dans `index.css`).
- Aucune écriture en base avant un chargement réussi (garde `loadedFor`, comme le reste de l'app).
- Données de marché via une fonction serverless Vercel same-origin, sans clé.

## Approches envisagées

- **A. Module dédié `src/dcaplan.js` + `api/stock.js` (choisie par Thomas).** Code court et indépendant ; quelques idées du Bitcoin recopiées (mois, prix moyen, journal par mois) sans toucher à son code. Coût : un peu de logique en double.
- B. Moteur DCA commun extrait de `btcplan.js`. Plus propre à long terme, mais retouche un plan Bitcoin tout juste stabilisé, pour deux stratégies qui partagent peu. Écartée.
- C. Réutiliser `btcplan.js` avec des options coupées. Rend le plan Bitcoin illisible. Écartée.

## Ce qui a été décidé

### Données de marché : `api/stock.js`

Source vérifiée le 9/12/2026 : l'API chart de Yahoo Finance (`query1.finance.yahoo.com/v8/finance/chart/<sym>?period1=…&period2=…&interval=1d`), appelée côté serveur.

- **VL de Bourso Monde** : symbole Yahoo `0P0001US9F.F`, quotidien depuis le 14/03/2025 (ex. 11/09/2026 = 119,83 € ; 12/10/2026 = 125,09 € ; pas de VL le 11/11, férié). Sert à **prixer les ordres** et au graphe des achats.
- **Indice MSCI World** : ETF Amundi `CW8.PA` (EUR, depuis 2009). Sert à la **baisse depuis le plus haut** (plus haut = plus haute clôture depuis 2009) et au graphe de la baisse. Bourso Monde est trop jeune (2025) pour mesurer un krach.
- Réponse : `{ fund: { price, at, history: [[date, vl]] }, index: { price, ath, athAt, drawdown, history: [[date, close, drawdown]] } }`, valeurs nulles filtrées. Cache CDN 6 h. Le client garde le dernier marché dans `dcaPlan.market` (repli hors ligne, mention « Données du … »), l'historique n'est jamais stocké.

### Le plan : `dcaPlan` dans la ligne PEA

```
dcaPlan: {
  fundId: '0P0001US9F',
  startMonth: '2026-09',                 // début du DCA
  dcaSteps: [{ from: '2026-09', amount: 50 }],   // augmentations dans le temps
  day: 11,                               // jour d'exécution
  orders: [{ id, date, eur, shares, price, parts: { dca, renfort, libre }, month, auto? }],
  skipped: ['YYYY-MM'],                  // mois dont l'ordre auto a été supprimé
  cycle: { ath, done: [0.15, …] },       // paliers de krach déjà conseillés dans ce cycle
  market: { … dernier marché connu, at }
}
```

- `dcaAt(plan, mois)` = montant en vigueur ce mois-là (dernier palier `from ≤ mois`).
- **Prix moyen** = Σ € investis ÷ Σ parts. **Frais par déduction** = € − parts × prix (souvent 0 sur Bourso Monde).
- **Parts du PEA** : la ligne `holdings` dont `fundId = '0P0001US9F'` prend `shares = Σ parts du journal` (créée si absente) à chaque modification du journal. À la configuration, si des parts existaient déjà, le tiroir le dit et propose de les saisir comme un ordre ancien (sinon elles sont remplacées par le journal). `lastVL` / `vlAt` continuent d'être gérés par `fetchVLs`.

### Les ordres automatiques

- Pour chaque mois M de `startMonth` à aujourd'hui, si **aujourd'hui ≥ le 11 de M** (heure de Paris), **aucun ordre `month = M` avec `parts.dca > 0`** n'existe, et M n'est **pas dans `skipped`** : créer un ordre `auto: true` daté de la **première VL publiée à partir du 11 de M**, `eur = dcaAt(M)`, `price` = cette VL, `shares = eur ÷ price` arrondi à 4 décimales, `parts = { dca: eur }`, `month = M`.
- Si la VL de ce jour n'est pas encore publiée, on n'invente rien : l'ordre apparaît au prochain chargement où elle l'est.
- Création côté client après chargement réussi et marché disponible, dans un `useEffect` gardé par `loadedFor` ; une fonction pure `autoOrders(plan, fundHistory, today)` rend la liste à ajouter, ce qui la rend testable et rejouable sans doublon.
- **Corriger** un ordre auto lui retire `auto` (il devient un ordre normal du même mois, qui ne sera plus jamais recréé). **Supprimer** un ordre qui porte `parts.dca > 0` ajoute son mois à `skipped` (suppression annulable via `commitWithUndo` : l'annulation retire aussi le mois de `skipped`). Le tiroir permet de « réactiver » un mois sauté.
- Configuration initiale (septembre 2026) : les ordres du 11/09, 12/10 et 12/11 apparaissent d'eux-mêmes au premier chargement ; celui de décembre le 11/12.

### Les krachs et le conseil de renfort

- Baisse = 1 − clôture CW8 ÷ plus haute clôture du cycle.
- Paliers **figés** dans `dcaplan.js` (valeurs de départ, à confirmer par le backtest ci-dessous) : **Correction −15 %** → 1 mois de DCA en plus ; **Krach −25 %** → 2 mois ; **Krach majeur −35 %** → 3 mois. Montants « de ta poche ».
- Chaque palier se conseille **une fois par cycle**. Plusieurs paliers franchis d'un coup : on conseille le **plus profond seulement** (pas de cumul), comme le renfort « de ta poche » du Bitcoin. Nouveau plus haut → paliers réarmés.
- Un palier est « fait » quand un ordre avec `parts.renfort > 0` est saisi pendant que le palier est en attente, ou quand Thomas coche « passer ce palier ».
- Ventilation d'un ordre manuel (modifiable dans le tiroir, comme le Bitcoin) : si un palier est en attente → `renfort`, sinon `libre` ; un ordre manuel d'un mois sans DCA peut être rattaché au DCA de ce mois (« compte pour le mois de »).
- **Backtest fait le 9/12/2026** (CW8 depuis 2009, DCA 50 €/mois le 11, 150 départs sur 5 ans et 90 sur 10 ans, avantage = valeur finale − (DCA seul + € de renfort gardés en cash)). Baisses > 10 % depuis 2009 en euros : 2011 −21 %, 2015-16 −22 %, 2018 −15 %, 2020 −34 %, 2022 −17 %, 2025 −22 %. Avantage médian sur 10 ans : −10/−20/−30 → +537 € pour 550 € de renforts ; −15/−25/−35 → +229 € pour 300 € ; −20/−30/−40 → +203 € pour 200 €. **Les paliers figés sont choisis par Thomas** à la validation de ce document ; le code ne s'écrit qu'après.
- Un renfort fait au palier le plus profond marque **aussi faits les paliers moins profonds** : une remontée ne refait pas conseiller un palier déjà dépassé dans ce cycle (décision du concepteur).

### L'interface

- **Accès** : sur l'onglet Épargne, la ligne PEA affiche un bouton « Mon DCA Bourse » (ou « Configurer mon DCA » sans plan) ; sous-vue `savingsView: 'list' | 'dca'` (non persistée), bouton retour, couleur **cyan** de la page Épargne. En krach avec palier en attente, la ligne PEA porte une mention courte (« Krach −25 % : renfort conseillé »).
- **Page**, de haut en bas :
  1. **Bilan** (carte héro néon cyan) : valeur Bourso Monde, investi, gain € et %, parts, prix moyen, frais payés.
  2. **Ce mois-ci** : DCA du mois fait (date, montant, parts) ou à venir le 11 ; série de mois tenus ; si palier en attente, carte de renfort au ton encourageant (« le marché est −27 % sous son plus haut : c'est là que le DCA fait sa performance ») avec « C'est fait » et « Passer ce palier ». Boutons « + Ordre » et réglages.
  3. **Le marché** : baisse actuelle depuis le plus haut, plus haut et sa date, règle colorée des paliers avec le repère du jour, prochain palier en € de l'indice et en %. Graphe **de la baisse** (« sous-l'eau ») de CW8 depuis 2009 avec les lignes des paliers, et bloc « Comment on calcule ».
  4. **Tes achats sur le cours** : VL de Bourso Monde, points d'achat (DCA / renfort / libre), prix moyen en pointillé.
  5. **Historique du DCA** par année (statuts tenu / sauté / à venir / en cours, montants par catégorie, + pour saisir).
  6. **Journal** regroupé par mois, fermé par défaut, crayon et corbeille ; badge « auto » sur les ordres automatiques non corrigés.
- **Tiroirs** : `dca_plan` (début, montant et augmentations, jour d'exécution affiché) et `dca_order` (date, € , parts, prix proposé = VL du jour choisi, frais déduits, répartition, mois de rattachement), sur le modèle des tiroirs Bitcoin.

## Décisions prises après relecture (calls du concepteur)

- **Source de la VL du jour** : la valeur actuelle de Bourso Monde reste celle d'Épargne (`vlMap` / `lastVL`, Boursorama) pour qu'Épargne et la page affichent le même chiffre ; Yahoo ne sert qu'à l'historique (prix des ordres, graphes) et au repli si Boursorama ne répond pas.
- **Yahoo depuis Vercel** : vérifié seulement depuis un poste. Première tâche du plan : déployer `api/stock.js` et l'appeler en production. Si Yahoo refuse les IP Vercel (401/429), on tente avec le cookie/crumb de session Yahoo ; à défaut, on revient vers Thomas avant d'aller plus loin.
- **Tiroir du portefeuille PEA** : quand un plan existe, la ligne Bourso Monde y est en lecture seule (« gérée par ton journal DCA ») ; `handlePortfolioSave` préserve `dcaPlan` et la ligne Bourso Monde, y compris quand toutes les autres lignes sont vidées (le compte ne doit jamais redevenir `{ id, name, balance }` en perdant le plan).
- **Visibilité des ordres auto** : la carte « Ce mois-ci » affiche « DCA du 11/12 enregistré : 50 € · 0,4123 part » dès qu'il est créé ; pas d'état « vu » supplémentaire. C'est l'ordre réel de Thomas, reflété, pas une décision de l'app.

## Laissé au bâtisseur

- Le découpage exact des fonctions de `dcaplan.js` et des composants dans `App.jsx`, les textes d'encouragement au-delà de l'esprit ci-dessus, le pas d'échantillonnage des graphes, les couleurs exactes des paliers (dans la gamme existante).
- La gestion fine des erreurs Yahoo (format inattendu → 502 et repli sur le dernier marché connu).
