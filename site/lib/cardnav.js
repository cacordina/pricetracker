// Passer d'une carte à l'autre sur la fiche : la liste d'où l'on vient (marché, recherche, extension, collection…)
// est retenue au moment où l'on ouvre une carte ; sur la fiche, glisser à gauche ou à droite, les flèches à l'écran
// ou celles du clavier mènent à la carte voisine. « Retour » ramène toujours à la liste, au même endroit.
import { cardIdOf } from './quick.js';

const KEY = 'carnet:cardlist';
const SWIPE_MIN = 60; // px

/** Cartes affichées autour de `target`, dans l'ordre de l'écran : la rangée de l'accueil, sinon tout l'écran. */
export function listAround(target, view) {
  const scope = target.closest('.strip') ?? view;
  const ids = [];
  for (const el of scope.querySelectorAll('a[href^="#/carte/"], .tile.pick[data-id]')) {
    if (el.closest('details:not([open]), dialog')) continue; // extension repliée : cartes invisibles
    const hit = cardIdOf(el);
    if (hit && !ids.includes(hit.id)) ids.push(hit.id);
  }
  return ids;
}

/** À l'ouverture d'une carte depuis une liste : retient la liste. */
export function wireCardList(view) {
  view.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="#/carte/"]');
    if (!link || event.defaultPrevented || location.hash.startsWith('#/carte/')) return;
    const ids = listAround(link, view);
    try {
      if (ids.length > 1) sessionStorage.setItem(KEY, JSON.stringify(ids));
      else sessionStorage.removeItem(KEY);
    } catch { /* stockage bloqué : pas de navigation entre cartes */ }
  });
}

/** Cartes voisines de `id` dans la liste retenue : { prev, next, index, total }, ou null. */
export function neighbours(id) {
  let ids = [];
  try { ids = JSON.parse(sessionStorage.getItem(KEY) ?? '[]'); } catch { /* liste illisible */ }
  const index = Array.isArray(ids) ? ids.indexOf(id) : -1;
  if (index < 0) return null;
  return { prev: ids[index - 1] ?? null, next: ids[index + 1] ?? null, index, total: ids.length };
}

let arriving = null; // 'next' | 'prev' : sens de la dernière navigation, pour l'animation d'arrivée

/** Sens d'arrivée sur la fiche (une seule lecture). */
export function takeArrival() {
  const value = arriving;
  arriving = null;
  return value;
}

/**
 * Va à une carte voisine sans ajouter de page à l'historique : la fiche courante est remplacée, et « Retour »
 * ramène directement à la liste.
 */
export function goToCard(id, direction) {
  arriving = direction;
  const entry = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  history.replaceState({ ...(history.state ?? {}), carnet: entry }, '', `#/carte/${id}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Barre « ‹ 3 / 24 › » de la fiche (vide hors liste). */
export function cardNavBar(nav) {
  if (!nav) return '';
  const arrow = (to, dir, label, glyph) => (to
    ? `<a class="cardnav-btn" href="#/carte/${to}" data-nav="${dir}" aria-label="${label}">${glyph}</a>`
    : `<span class="cardnav-btn" aria-hidden="true"></span>`);
  return `<div class="cardnav">
    ${arrow(nav.prev, 'prev', 'Carte précédente', '‹')}
    <span class="muted">${nav.index + 1} / ${nav.total} <span class="hint">· glissez pour changer de carte</span></span>
    ${arrow(nav.next, 'next', 'Carte suivante', '›')}
  </div>`;
}

/** Flèches, glisser et clavier sur la fiche. */
export function wireCardNav(root, nav) {
  if (!nav) return;
  const go = (dir) => {
    const to = dir === 'next' ? nav.next : nav.prev;
    if (to) goToCard(to, dir);
  };
  root.addEventListener('click', (event) => {
    const link = event.target.closest('[data-nav]');
    if (!link) return;
    event.preventDefault();
    go(link.dataset.nav);
  });
  let start = null;
  root.addEventListener('touchstart', (event) => {
    // Le graphique (lecture au doigt), les puces et les champs gardent leurs gestes.
    start = event.touches.length === 1 && !event.target.closest('.chart, .chips, input, select, .stepper')
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  }, { passive: true });
  root.addEventListener('touchend', (event) => {
    if (!start) return;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    start = null;
    if (Math.abs(dx) >= SWIPE_MIN && Math.abs(dy) < Math.abs(dx) / 2) go(dx < 0 ? 'next' : 'prev');
  }, { passive: true });
  const onKey = (event) => {
    if (event.target.closest?.('input, select, textarea') || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowRight') go('next');
    else if (event.key === 'ArrowLeft') go('prev');
  };
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', () => document.removeEventListener('keydown', onKey), { once: true });
}
