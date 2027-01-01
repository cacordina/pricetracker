// Briques communes aux écrans de cartes (extension, toutes les AR/SAR, marché) :
// filtres regroupés derrière un bouton, et vignettes.
import { displayName } from './model.js';
import { formatEuro } from './format.js';
import { cardImg, chips, esc, loadMine, rarityTag } from './ui.js';
import { actionButtons } from './actions.js';

/**
 * Filtres repliés derrière un bouton qui résume les choix en cours.
 * groups : [{ key, label, options: [{ value, label, quiet? }], value (ou tableau de valeurs) }]
 *          ou [{ label, html, summary }] pour un champ libre ; une option `quiet` (valeur par défaut) n'apparaît pas dans le résumé.
 * open : le panneau reste ouvert d'un affichage à l'autre tant que l'utilisateur ne le ferme pas.
 */
export function filterPanel(groups, { open = false } = {}) {
  const summary = groups
    .map((g) => {
      if (g.html !== undefined) return g.summary ?? ''; // champ libre (liste déroulante…) : résumé fourni
      const values = Array.isArray(g.value) ? g.value : [g.value];
      return g.options.filter((o) => values.includes(o.value) && !o.quiet).map((o) => o.label).join(' + ');
    })
    .filter(Boolean)
    .join(' · ');
  return `<details class="filters"${open ? ' open' : ''}>
    <summary><span class="ico" aria-hidden="true">⚙︎</span> Filtres <span class="muted">${esc(summary)}</span></summary>
    ${groups.map((g) => `<div class="frow"><span class="flabel">${esc(g.label)}</span>${g.html ?? chips(g.key, g.options, g.value)}</div>`).join('')}
    <div class="frow"><button type="button" class="btn show-results">Voir les résultats</button></div>
  </details>`;
}

/** Retient l'ouverture du panneau de filtres d'un écran. */
export function trackPanel(root, state) {
  root.addEventListener('click', (event) => {
    const panel = event.target.closest('.show-results')?.closest('details.filters');
    if (!panel) return;
    state.open = panel.open = false;
    panel.querySelector('summary').focus({ preventScroll: true });
    panel.scrollIntoView();
  });
  root.addEventListener('toggle', (event) => {
    if (event.target.matches?.('details.filters')) state.open = event.target.open;
  }, true);
}

/** Image d'une vignette, avec la pastille de rareté (AR, SAR, Secrète, Promo) dans le coin. */
export const tileArt = (card, sets) => `<span class="art" data-keep="${card.id}">${cardImg(card, sets)}${rarityTag(card).trim()}</span>`;

/**
 * Vignette d'une carte : lien vers la fiche, avec les boutons « envie » et « je l'ai » (`mine`, voir loadMine ; null hors connexion).
 * `owned` : cartes possédées à distinguer, même sans boutons.
 */
export function cardTile({ card, price }, { sets, mine = null, owned = mine?.owned ?? null, showSet = false }) {
  return `<a class="tile${owned ? ` pick${owned.has(card.id) ? ' owned' : ''}` : ''}" data-key="${card.id}" href="#/carte/${card.id}" title="${esc(displayName(card))}">
    <span class="pic">${tileArt(card, sets)}${actionButtons(card, mine)}</span>
    <div class="muted">${showSet ? `${esc(card.s)} ` : ''}${esc(card.n)} · ${formatEuro(price)}</div></a>`;
}

/** Collection et envies relues dans `mine`, sans changer l'objet que l'écran tient déjà. */
export async function rereadMine(mine, store) {
  const next = await loadMine(store);
  if (next) Object.assign(mine, next);
}
