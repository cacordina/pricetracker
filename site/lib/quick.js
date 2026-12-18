// Ajout rapide : un appui long sur une carte, dans n'importe quelle liste ou mosaïque, ouvre une feuille en bas de
// l'écran avec la quantité possédée, le prix et la date d'achat, l'envie et son prix cible, sans ouvrir la fiche.
// Clic droit à la souris : même chose.
import { displayName, priceOf } from './model.js';
import { formatEuro } from './format.js';
import { cardImg, esc, rarityTag } from './ui.js';
import { renderMine } from './holding.js';

const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE = 10; // px : au-delà, c'est un défilement, pas un appui long

/** Identifiant de la carte touchée (lien vers une fiche ou vignette du mode ajout), sinon null. */
export function cardIdOf(element) {
  const target = element?.closest?.('a[href^="#/carte/"], .tile.pick[data-id]');
  if (!target || target.closest('dialog')) return null;
  const id = Number(target.dataset.id ?? target.getAttribute('href').slice('#/carte/'.length));
  return Number.isInteger(id) && id > 0 ? { target, id } : null;
}

/**
 * Appui long sur une carte dans `container` → `onPress(id)`. Le toucher qui suit l'appui long n'ouvre pas la fiche
 * (ni n'ajoute un exemplaire en mode ajout).
 */
export function wireLongPress(container, onPress) {
  let timer = null;
  let start = null;
  let fired = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const fire = (id) => {
    fired = true;
    navigator.vibrate?.(25);
    onPress(id);
  };

  container.addEventListener('pointerdown', (event) => {
    fired = false;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const hit = cardIdOf(event.target);
    if (!hit || event.target.closest('button, input, select')) return; // − et + gardent leur rôle
    start = { x: event.clientX, y: event.clientY };
    cancel();
    timer = setTimeout(() => { timer = null; fire(hit.id); }, LONG_PRESS_MS);
  });
  container.addEventListener('pointermove', (event) => {
    if (timer && Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_TOLERANCE) cancel();
  });
  for (const type of ['pointerup', 'pointercancel', 'scroll']) container.addEventListener(type, cancel, { passive: true });
  window.addEventListener('scroll', cancel, { passive: true });
  // Le relâcher d'un appui long produit un clic : il ne doit rien faire.
  container.addEventListener('click', (event) => {
    if (!fired) return;
    fired = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // Menu contextuel (clic droit, ou appui long sur Android) : on le remplace par la feuille.
  container.addEventListener('contextmenu', (event) => {
    const hit = cardIdOf(event.target);
    if (!hit) return;
    event.preventDefault();
    if (!fired && !document.querySelector('dialog.sheet[open]')) fire(hit.id);
  });
}

/**
 * Feuille d'ajout rapide d'une carte. `onClose(changed)` est appelé à la fermeture ; `changed` dit si quelque chose
 * a été enregistré (l'écran en dessous doit alors être redessiné).
 */
export function openQuickSheet({ id, catalog, snapshot, store, onClose = () => {} }) {
  if (document.querySelector('dialog.sheet[open]')) return null;
  const card = catalog.byId.get(id);
  if (!card) return null;
  const price = priceOf(snapshot.cards[id]);
  let changed = false;

  const sheet = document.createElement('dialog');
  sheet.className = 'sheet';
  sheet.setAttribute('aria-label', `Ajout rapide : ${displayName(card)}`);
  sheet.innerHTML = `
    <div class="sheet-head">
      ${cardImg(card, catalog.sets)}
      <div class="name"><b>${esc(displayName(card))}</b>
        <div class="muted">${esc(card.s)} ${esc(card.n)}${rarityTag(card)}</div>
        <div class="price">${formatEuro(price)}</div></div>
      <button type="button" class="sheet-close" data-close aria-label="Fermer">✕</button>
    </div>
    <div class="sheet-body"></div>
    <a class="btn sec" href="#/carte/${id}" data-close>Voir la fiche et la courbe</a>
    <button type="button" class="btn" data-close>Terminé</button>`;
  document.body.append(sheet);

  const body = sheet.querySelector('.sheet-body');
  if (!store.isConfigured()) body.innerHTML = '<p class="muted">La sauvegarde en ligne n’est pas configurée.</p>';
  else renderMine(body, id, store, price, { onChange: () => { changed = true; } });

  // Un clic sur le fond ferme la feuille, à condition d'avoir aussi commencé sur le fond (le relâcher de
  // l'appui long qui vient d'ouvrir la feuille ne doit pas la refermer).
  let downOnBackdrop = false;
  sheet.addEventListener('pointerdown', (event) => { downOnBackdrop = event.target === sheet; });
  sheet.addEventListener('click', (event) => {
    if ((event.target === sheet && downOnBackdrop) || event.target.closest('[data-close]')) sheet.close();
  });
  sheet.addEventListener('close', () => {
    sheet.remove();
    onClose(changed);
  });
  window.addEventListener('hashchange', () => sheet.open && sheet.close(), { once: true });
  sheet.showModal();
  return sheet;
}
