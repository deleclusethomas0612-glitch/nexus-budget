# Journal Bitcoin et page d'analyse — design

Date : 2026-12-09 · Statut : brouillon à valider · Prolonge `2026-12-09-plan-bitcoin-design.md`

## Intention

Thomas veut **suivre précisément ce qu'il fait** sur le Bitcoin et voir d'un coup d'œil :
1. s'il a **bien acheté et bien vendu** ;
2. **dans quelle phase de marché** on est ;
3. son **capital total** ;
4. s'il est **en gain ou en perte** sur le total.

Chaque ordre (achat, vente) est saisi dans un **journal**. La quantité de BTC, le PRU et les gains en sont **déduits**, plus de saisie manuelle du PRU. Le bouton « Fait » du Plan Bitcoin **crée simplement un ordre** : la carte invite à investir (zone Soldes, renfort) ou à vendre (palier de profit), Thomas passe l'ordre sur Coinbase puis le saisit.

## Décisions de Thomas

- **Zéro strict** : le journal BTC part vide. À la mise en service, la ligne BTC ne compte plus que les ordres du journal : sa quantité passe à 0, le total crypto baisse d'autant. Pas d'import, pas de solde de départ. *(Changement de chiffre accepté explicitement.)*
- Les **autres cryptos ne changent pas** (volume saisi à la main, comme avant).
- Organisation **B** : la page Crypto garde la carte Plan Bitcoin (action du mois, alertes) ; **toucher la carte ou la ligne BTC ouvre une page « Bitcoin »** dédiée.

## Non-objectifs

- Import CSV Coinbase, ressaisie de l'historique.
- Journal pour les altcoins.
- Fiscalité (plus-values imposables).

## Anti-objectifs

- Une saisie plus lourde qu'avant : un ordre = date + € + BTC, pré-rempli.
- Des chiffres qui divergent : quantité, PRU et gains viennent **uniquement** du journal (une seule source).
- Toucher au Cash Dispo, à l'Épargne ou à l'Immobilier.

## Approches envisagées

- **A — Tout sur la page Crypto**, empilé : écarté, page trop longue, altcoins relégués.
- **B — Page Bitcoin ouverte au toucher** ✅ *choisie*.

## Données (aucune colonne)

Dans la ligne BTC de `savings_accounts`, `plan.orders` :

```js
{ id, date: 'YYYY-MM-DD', side: 'buy'|'sell', eur, btc,
  kind: 'dca'|'renfort'|'profit'|'libre',
  ref,           // 'YYYY-MM' (dca), dd (renfort), mult (profit), null (libre)
  planned,       // dca : montant conseillé au moment de la saisie (pour « Plan tenu »)
  reserveDelta } // effet de l'ordre sur la réserve, rejoué à l'envers si l'ordre est supprimé
```

Dérivés (fonctions pures, `src/btcplan.js`) :
- `qty = Σ btc achetés − Σ btc vendus` ; la ligne BTC garde un champ `qty` **synchronisé** à chaque écriture du journal (le reste de l'app — totaux, Épargne — le lit déjà).
- **PRU** = coût moyen pondéré des achats ; une vente ne change pas le PRU (elle retire `btc × PRU` du coût restant).
- `soldQty = Σ btc vendus` (coffre = 50 % de `qty + soldQty`, inchangé).
- **Plan tenu** : par mois, somme des ordres `dca` du mois vs `planned` (±10 %).
- Remplacent les champs `pru`, `soldQty`, `months` du plan v1 ; `dcaBase`, `reserve`, `cycle`, `market` restent.

**Réserve** (reste un solde stocké, corrigeable dans les Réglages) : un ordre `dca` crédite `max(0, dcaBase − eur)` ; un `renfort` débite `min(réserve, eur)` ; un `profit` crédite `eur` ; un ordre `libre` ne touche pas la réserve. Le delta est stocké dans l'ordre et annulé si l'ordre est supprimé ou corrigé.

**Paliers** : un ordre `renfort` marque son `dd` fait, un ordre `profit` son `mult` (comme v1). Supprimer l'ordre ne « dé-fait » pas le palier (on le décoche dans les Réglages si besoin) — *proposition Claude, plus simple et sans surprise*.

**Migration à la mise en service** : si la ligne BTC a un `plan` sans `orders` → `orders: []`, `qty: 0`, suppression de `pru`/`soldQty`/`months` ; `dcaBase`, `reserve`, `cycle` conservés. Sans plan, rien ne change tant qu'il n'est pas configuré. Le champ PRU disparaît du tiroir de configuration.

## Saisie d'un ordre

Tiroir `btc_order` (remplace `btc_done`) : **Achat / Vente** (puces), **date** (défaut aujourd'hui), **€** (achat : total payé frais inclus ; vente : encaissé frais déduits), **BTC**. Encadré « où trouver ces chiffres sur Coinbase » (repris de v1). Aperçu : PRU, quantité, réserve avant → après.
- Depuis « Fait » (mois / renfort / profit) : type et pré-remplissage fixés par le contexte.
- Depuis le bouton **+ Ordre** de la page Bitcoin : ordre `libre`.
- Chaque ordre du journal est **modifiable en place** (crayon) et **supprimable** via `commitWithUndo`.
- Un DCA déjà saisi pour le mois : le bouton du mois affiche « Fait ✓ » mais un second ordre `dca` du même mois reste possible depuis le journal (ex. achat en deux fois) — *proposition Claude*.
- La ligne BTC n'a plus de crayon « volume » : sa quantité vient du journal ; toucher la ligne ouvre la page Bitcoin.

## Page « Bitcoin »

Sous-vue de l'onglet Crypto (state `cryptoView: 'list'|'btc'`, non persisté), flèche retour en haut ; pas de nouvel onglet. Contenu, de haut en bas :

1. **Bilan** : capital total = valeur BTC + réserve ; investi = Σ achats € ; **gain total** = valeur BTC + Σ ventes € − Σ achats € (en € et % de l'investi), détaillé en **latent** (valeur − qty × PRU) et **réalisé** (Σ ventes € − coût des BTC vendus).
2. **Phase de marché** : jauge horizontale 4 couleurs (Soldes < 0,8 · Normal · Cher · Euphorie ≥ 1,8) avec curseur sur la valeur du jour, écart au plus haut historique.
3. **Graphe « bien acheté / bien vendu »** : cours BTC quotidien, ordres posés dessus (achats verts, ventes rouges), ligne pointillée du PRU, fond coloré par zone de jauge. Période : depuis 30 jours avant le premier ordre (au moins les 365 derniers jours). Toucher un point → infobulle (date, €, BTC, prix).
4. **Verdict chiffré** : « tu as acheté en moyenne X % moins cher que le cours moyen » (prix moyen d'achat vs moyenne des clôtures depuis le 1er achat) ; idem ventes (« X % plus cher »), affiché s'il y a des ventes.
5. **Journal** des ordres, du plus récent au plus ancien, avec type (DCA, Renfort, Profit, Libre), € , BTC, prix unitaire ; bouton **+ Ordre**.

État vide (aucun ordre) : bilan à 0, graphe du cours seul, phrase « Ton premier achat apparaîtra ici. Touche + Ordre ou Fait sur la carte du plan. »

## Serveur

`api/btc.js` renvoie en plus `history: [[date 'YYYY-MM-DD', close, mayer|null], …]` sur une période demandée (`?days=`, défaut 365, plafonné à l'histoire disponible) — la Mayer de chaque jour est calculée avec les 200 clôtures précédentes (déjà récupérées). Le client demande `jours depuis (1er ordre − 30 j)`, au moins 365.

## Laissé au builder

Composants, couleurs exactes (thème orange, mode clair), bibliothèque de graphe (recharts déjà présent), regroupement des zones en bandes de fond, format des dates, mise à jour de CLAUDE.md.
