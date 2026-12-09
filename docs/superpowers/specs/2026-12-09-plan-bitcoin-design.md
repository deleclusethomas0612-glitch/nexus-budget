# Plan Bitcoin — design

Date : 2026-12-09 · Statut : brouillon à valider

## Intention

Thomas investit en DCA sur le Bitcoin, horizon 20-25 ans. Conviction : le BTC deviendra un placement courant (comme un ETF ou une assurance-vie), avec des cycles qui s'amortissent. Il ne peut pas rester aussi passif qu'avec ses ETF : il veut **renforcer dans les fortes baisses, mettre en pause quand c'est trop cher, prendre des profits dans l'euphorie**, tout en gardant toujours une base exposée.

Le plus dur est de **tenir le plan écrit à l'avance**. L'app sert à ça : elle dit quoi faire ce mois-ci, d'après des règles fixées à froid, pour que l'émotion ne décide pas.

## Objectifs

- Afficher sur la page Crypto une carte **« Plan Bitcoin »** : zone de marché, action du mois, PRU, coffre / part active, réserve, prochains seuils.
- Calculer **automatiquement** la jauge (Mayer Multiple) et le plus haut historique (ATH) à partir des cours Coinbase.
- Signaler quand un palier de **renfort** ou de **prise de profit** est atteint, avec le montant précis à engager / vendre.
- Pointer ce qui a été fait (« Fait ») pour suivre le respect du plan et ne pas répéter un palier déjà exécuté.

## Non-objectifs

- Les altcoins (traités plus tard, règles à part).
- La bourse / PEA (stratégie passive, seuil −40 % sous PRU : chantier séparé).
- Passer des ordres : l'app conseille, Thomas achète/vend chez son courtier.
- Notifications push.

## Anti-objectifs (échec même si « ça marche »)

- **Seuils modifiables d'un geste** : si on peut changer les seuils depuis l'UI au moment où l'émotion monte, le plan ne sert à rien. Les seuils sont des constantes du code (modifiables par une session de dev, pas dans l'app).
- Toucher au Cash Dispo, au virement, à l'Épargne ou à l'Immobilier : le plan reste confiné à la page Crypto.
- Une saisie lourde qui pousse à abandonner le suivi.

## La stratégie (règles validées)

**Trois poches**
| Poche | Règle |
|---|---|
| **Coffre** (50 % des BTC) | Jamais vendu. |
| **Part active** (50 %) | Vendue par paliers lors des prises de profit. |
| **Réserve** (€) | Munitions pour les krachs ; alimentée par le DCA non dépensé et les profits pris. |

Coffre = 50 % de tout ce qui a été accumulé : `vault = 0,5 × (qty + soldQty)` ; `active = qty − vault`. Ainsi une vente ne fait pas fondre le coffre.

**Jauge = Mayer Multiple** = cours ÷ moyenne mobile 200 jours (clôtures quotidiennes BTC-EUR).

| Zone | Jauge | DCA du mois | Le non-investi |
|---|---|---|---|
| Soldes | < 0,8 | ×1,5 | — (le surplus vient du budget, pas de la réserve) |
| Normal | 0,8 – 1,3 | ×1 | — |
| Cher | 1,3 – 1,8 | ×0,5 | 50 % du DCA de base → réserve |
| Euphorie | ≥ 1,8 | pause | 100 % du DCA de base → réserve |

**Renforts** (écart au plus haut historique, en EUR) : −40 % → 25 % de la réserve ; −55 % → 35 % ; −70 % → le reste. Les pourcentages s'appliquent à la **réserve photographiée au déclenchement du 1er palier du cycle** (sinon chaque palier tape dans une réserve déjà entamée).

**Prises de profit** : sur la part active, quand cours ≥ ×2, ×3, ×5 le PRU **et** jauge ≥ 1,3 → vendre 1/3 de la **part active photographiée au 1er palier de profit du cycle**. Le produit de la vente va en réserve.

**Cycle** : les paliers de renfort et de profit repartent à zéro quand le cours fait un **nouveau plus haut historique** (renforts) / repasse **sous 1,5× PRU** (profits) — à affiner par le builder si un cas limite se présente, en gardant l'idée « un palier ne se déclenche qu'une fois par cycle ».

## Approches envisagées

- **A — Jauge et ATH automatiques, PRU saisi** ✅ *choisie* : une fonction serveur récupère l'historique, l'app décide de la zone seule ; saisie légère.
- B — Tout manuel (écart à l'ATH + PRU seulement) : écarté, perd les zones Cher/Euphorie donc la mise en pause.
- C — Journal complet de chaque achat : écarté pour l'instant, saisie trop lourde. (La saisie « Fait » ci-dessous en garde l'avantage principal sans l'historique.)

## Ce qui est décidé sur le « comment »

**Données** — aucune colonne. Tout est imbriqué dans la ligne BTC existante de `savings_accounts` (`kind:'crypto', sym:'BTC'`) sous `plan` :

```js
plan: {
  pru,            // € / BTC, saisi puis recalculé à chaque achat « Fait »
  dcaBase,        // € / mois
  reserve,        // € disponibles pour les renforts
  soldQty,        // BTC vendus cumulés (prises de profit)
  cycle: {        // remis à zéro selon les règles de cycle
    ath,          // ATH de référence du cycle de renforts
    buyDone: [],  // paliers de renfort exécutés : [0.40, 0.55]
    buyBase,      // réserve photographiée au 1er renfort
    sellDone: [], // paliers de profit exécutés : [2, 3]
    sellBase,     // part active photographiée au 1er profit
  },
  months: { 'YYYY-MM': { zone, planned, eur, btc } }, // pointage du DCA mensuel
}
```

**Serveur** — nouvelle fonction `api/btc.js` (même patron que `api/crypto.js`) : interroge `api.exchange.coinbase.com/products/BTC-EUR/candles?granularity=86400` (testé : 300 bougies max par appel, sans clé). Renvoie `{ price, ma200, mayer, ath, athAt }`. L'ATH vient de toute l'histoire BTC-EUR (pagination par fenêtres de 300 jours depuis 2015) ; cache `s-maxage` de quelques heures.

**Logique** — fonctions pures dans `src/btcplan.js` (comme `src/realestate.js`), vérifiables par script node : `zoneFor(mayer)`, `monthAction(plan, market)`, `nextThresholds(...)`, `applyBuy(plan, eur, btc)` (PRU pondéré), `applySell(...)`. Constantes des seuils en tête de module.

**UI** — carte « Plan Bitcoin » en haut de la page Crypto (thème orange, pas de néon tournant : il y en a déjà un sur le héro) :

```
┌─ PLAN BITCOIN ──────────────────────────┐
│  🔵 Zone Soldes          jauge 0,72     │
│  Ce mois-ci → achète 150 €   [ Fait ]   │
│  PRU 48 200 €   cours 44 600 €  (×0,93) │
│  Coffre 0,045 BTC 🔒 │ Active 0,045 BTC │
│  Réserve 1 250 €                         │
│  ⚠ Renfort palier 2 (−55 %) : 340 €  [Fait]│
│  Prochains : renfort −70 % à 32 200 €    │
│              profit ×2 PRU à 96 400 €    │
│  Plan tenu : 11 mois / 12                │
└──────────────────────────────────────────┘
```

- **« Fait »** ouvre le tiroir avec € investis et BTC obtenus (pré-remplis avec le montant conseillé et le cours du jour). Enregistrer : `qty += btc`, PRU recalculé en moyenne pondérée, mois pointé ; pour un renfort, `reserve −= €` et palier marqué ; pour un profit, `qty −= btc`, `soldQty += btc`, `reserve += €`. Les zones Cher/Euphorie créditent la réserve du non-investi au pointage du mois.
- Engrenage → tiroir **« Réglages du plan »** : PRU, DCA de base, réserve (correction manuelle). Pas les seuils.
- Sans plan configuré : bouton « Configurer mon plan Bitcoin ».
- Aucune écriture automatique en base au fil des jours : tout est dérivé au rendu, seuls les « Fait » et réglages écrivent (via l'auto-save existant).

## Précisions (après relecture)

- **Réserve et pointage** *(proposition Claude)* : le budget mensuel est `dcaBase`. Au pointage d'un mois, `reserve += max(0, dcaBase − € réellement investis)`, quelle que soit la zone. En Soldes (×1,5), le surplus vient du budget, la réserve ne bouge pas. Un mois compte comme **« tenu »** s'il est pointé avec un montant à ±10 % du conseillé. Un mois oublié n'est pas crédité automatiquement : il reste « non tenu » et la réserve se corrige à la main dans les Réglages si besoin.
- **Zone du mois** *(proposition Claude)* : c'est la zone **au moment du pointage** qui compte, avec le montant conseillé recalculé à ce moment-là et figé dans `months`. Rien n'est écrit à l'affichage.
- **Quantité BTC** *(proposition Claude)* : tous les BTC détenus font partie du plan. Le crayon existant (`edit_crypto`) reste possible comme **correction**, sans toucher au PRU ni à `soldQty`. La suppression de la ligne BTC passe déjà par `commitWithUndo`, donc le plan est récupérable pendant 5 s.
- **PRU après une vente** *(proposition Claude)* : inchangé (convention habituelle). Seuls les achats le recalculent en moyenne pondérée.
- **État initial à la configuration** *(décidé par Thomas)* : le tiroir de configuration montre les paliers de renfort **et** de profit déjà franchis au moment présent (ATH du cycle pré-rempli par `api/btc.js`). Thomas coche ceux qu'il considère comme faits ou sautés ; ils entrent dans `cycle.buyDone` / `cycle.sellDone`. Les paliers non cochés s'affichent tout de suite comme alertes actives. Même tiroir accessible plus tard depuis les Réglages pour reconfigurer le cycle.
- **Réserve vide** *(décidé par Thomas : ça marche même sans réserve)* : un palier de renfort atteint avec une réserve à 0 € reste affiché, avec la mention « Palier atteint — réserve vide » et un montant de 0 €. Il peut quand même être pointé « Fait » (avec un montant libre, apporté hors réserve : la réserve ne descend pas sous 0). `buyBase` = réserve au 1er palier, éventuellement 0.

## Laissé au builder

- Découpage exact des composants, libellés, couleurs des zones (cohérentes avec le mode clair).
- Gestion d'erreur de `api/btc.js` (repli sur le dernier marché mis en cache dans `plan`, comme `lastPrice`).
- Affichage du pointage mensuel (compteur simple suffit).
- Mise à jour de `CLAUDE.md` (nouvelle section « Plan Bitcoin »).
