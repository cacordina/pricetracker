// Démarrage du site : routes (par le hash de l'adresse) et affichage d'un écran.
import { loadCatalog, loadSnapshot, newDay } from './lib/data.js';
import { esc } from './lib/ui.js';
import * as store from './lib/store.js';
import { beginNavigation, placePage, endNavigation, addingPage } from './lib/nav.js';
import { wireLongPress, openQuickSheet } from './lib/quick.js';
import { wireCardList } from './lib/cardnav.js';
import { appVersion, APP_SCANNER } from './lib/native.js'; // tout de suite : l'application Android envoie son port dès la page chargée
import { hideToast } from './lib/toast.js';
import { applyTheme } from './lib/theme.js';
import { skeleton, refreshWishDot, refreshStale, refreshOffline, registerServiceWorker } from './lib/shell.js';

const ROUTES = {
  accueil: () => import('./views/home.js'),
  marche: () => import('./views/market.js'),
  collection: () => import('./views/collection.js'),
  album: () => import('./views/album.js'),
  envies: () => import('./views/wishlist.js'),
  recherche: () => import('./views/search.js'),
  scan: () => import('./views/scan.js'),
  live: () => import('./views/live.js'),
  bulle: () => import('./views/bubble.js'),
  natif: () => import('./views/natif.js'),
  carte: () => import('./views/card.js'),
  extensions: () => import('./views/sets.js'),
  extension: () => import('./views/set.js'),
  connexion: () => import('./views/login.js'),
};
// Onglet de la barre du bas allumé pour chaque écran (null : aucun).
const TAB_OF = { live: 'scan', marche: 'explorer', extensions: 'explorer', extension: 'explorer', album: 'explorer', recherche: null, carte: null, connexion: null };

// Dans l'application Android, le lien du scanner ouvre un autre écran (voir index.html).
if (appVersion() >= APP_SCANNER) {
  document.addEventListener('click', (event) => {
    if (!event.target.closest('a[href="carnet:scan"]')) return; // adresse posée à l'instant par index.html
    // Au retour, l'écran montre les cartes ajoutées pendant ce temps.
    document.addEventListener('visibilitychange', function back() {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', back);
      if (!/^#\/(scan|live)/.test(location.hash)) redraw();
    });
  }, true);
}

const view = document.getElementById('view');
let renderId = 0;

// Un second appui sur la destination courante remonte la liste sans la recharger.
document.querySelector('.tabs').addEventListener('click', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const link = event.target.closest('a');
  if (!link || link.getAttribute('href') !== (location.hash || '#/accueil')) return;
  event.preventDefault();
  window.scrollTo(0, 0);
});

async function render() {
  // Les liens de confirmation Supabase reviennent avec un hash qui n'est pas une route : on l'ignore.
  const [, name = 'accueil', param] = location.hash.match(/^#\/([a-z]+)(?:\/(.+))?$/) ?? [];
  // « Ajouter des cartes » n'est pas un écran : c'est la page d'une extension.
  if (name === 'ajout') {
    location.replace(addingPage(await loadCatalog()));
    return;
  }
  const load = ROUTES[name] ?? ROUTES.accueil;
  const id = ++renderId;
  const tab = name in TAB_OF ? TAB_OF[name] : name;
  for (const link of document.querySelectorAll('.tabs a')) {
    link.classList.toggle('on', link.dataset.tab === tab);
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const link of document.querySelectorAll('.top [data-top]')) link.classList.toggle('on', link.dataset.top === name);
  beginNavigation(name);
  // Au-delà d'un instant, la silhouette de l'écran attendu remplace l'ancien écran.
  const waiting = setTimeout(() => { if (id === renderId) view.innerHTML = skeleton(name); }, 150);
  try {
    const [module, catalog, snapshot] = await Promise.all([load(), loadCatalog(), loadSnapshot()]);
    if (id !== renderId) return; // une autre navigation a eu lieu entre-temps
    const root = document.createElement('div');
    await module.render(root, { catalog, snapshot, store, param: param ? decodeURIComponent(param) : null, refresh: render });
    if (id !== renderId) return;
    view.replaceChildren(root);
    placePage(() => module.mounted?.(root));
  } catch (err) {
    if (id !== renderId) return;
    console.error(err);
    view.innerHTML = `<p class="state">Impossible de charger les données.<br><span class="muted">${esc(err.message)}</span></p>
      <button class="btn sec" id="retry">Réessayer</button>`;
    view.querySelector('#retry').onclick = render;
  } finally {
    clearTimeout(waiting);
    if (id === renderId) endNavigation(); // une navigation plus récente garde la main
  }
}

/** Quantités changées : extension et album se mettent à jour sur place, sans recréer les images ; les autres écrans sont redessinés. */
function redraw() {
  const refresh = view.firstElementChild?._refresh;
  if (refresh) refresh().catch(render); else render();
}

// Appui long sur une carte, dans n'importe quel écran, ou bouton d'une carte déjà possédée : ajout rapide à la collection ou
// aux envies. Le scanner et le live ne sont pas redessinés (ils perdraient la caméra ou le partage d'écran).
async function openSheet(id) {
  const [catalog, snapshot] = await Promise.all([loadCatalog(), loadSnapshot()]);
  openQuickSheet({
    id, catalog, snapshot, store,
    onClose: (changed) => {
      if (!changed) return;
      window.dispatchEvent(new Event('wishes-changed'));
      if (/^#\/(scan|live|natif)/.test(location.hash)) return;
      redraw();
    },
  });
}
wireLongPress(view, openSheet);
window.addEventListener('card-sheet', (event) => openSheet(event.detail));

wireCardList(view);

const updateReady = registerServiceWorker();
window.addEventListener('hashchange', hideToast); // « Annuler » ne vaut que pour l'écran où le geste a été fait
window.addEventListener('hashchange', () => (updateReady() ? location.reload() : render()));
window.addEventListener('online', () => { refreshOffline(); refreshWishDot(store); });
window.addEventListener('offline', refreshOffline);
// Retour sur le site laissé ouvert : les prix publiés entre-temps remplacent ceux de la veille. Une saisie ou une feuille ouverte
// n'est pas interrompue, le scanner et le live non plus : l'écran suivant aura les nouveaux prix.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !(await newDay())) return;
  refreshStale();
  refreshOffline();
  refreshWishDot(store);
  if (/^#\/(scan|live|bulle|natif)/.test(location.hash) || document.querySelector('dialog[open]') || document.activeElement?.matches('input, select')) return;
  render();
});
window.addEventListener('wishes-changed', () => refreshWishDot(store));
// Thème changé (réglage ou appareil) : l'écran est redessiné pour les courbes, sauf le scanner et le live (image en cours).
window.addEventListener('theme-changed', () => { if (!/^#\/(scan|live|bulle|natif)/.test(location.hash)) render(); });
applyTheme();
store.onAuthChange(() => { render(); refreshWishDot(store); });
render();
refreshWishDot(store);
refreshOffline();
refreshStale();
