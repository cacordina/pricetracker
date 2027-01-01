// Toutes les AR (et/ou SAR) du catalogue, possédées ou non, par extension ou par prix : la même vue que la page
// d'une extension, appliquée à toutes les extensions (mêmes filtres, mêmes vignettes).
import { priceOf } from '../lib/model.js';
import { album, albumByPrice } from '../lib/sets.js';
import { onChip, esc, collectionSoon, loadPrefs, savePrefs } from '../lib/ui.js';
import { filterPanel, trackPanel, cardTile, rereadMine } from '../lib/cardgrid.js';
import { wireActions } from '../lib/actions.js';
import { patchHtml } from '../lib/patch.js';

const RARITIES = [{ value: 'AR', label: 'AR' }, { value: 'SAR', label: 'SAR' }];
const SHOW = [{ value: 'all', label: 'Possédées ou non', quiet: true }, { value: 'missing', label: 'Manquantes' }, { value: 'owned', label: 'Possédées' }];
const SORT = [{ value: 'set', label: 'Par extension', quiet: true }, { value: 'desc', label: 'Prix ↓' }, { value: 'asc', label: 'Prix ↑' }];
const PAGE = 60;

// Gardés tant que l'app est ouverte : extensions dépliées et nombre de cartes affichées en tri par prix,
// pour retrouver l'écran tel qu'on l'a laissé en revenant d'une fiche.
const openSets = new Set();
let shownByPrice = PAGE;

export async function render(root, { catalog, snapshot, store, param }) {
  // L'album reste consultable sans connexion : on n'affiche alors simplement pas ce qui est possédé.
  const prefs = loadPrefs('album', { rarities: ['AR'], show: 'all', sort: 'set' });
  const state = await collectionSoon(store, () => draw(), { needed: prefs.show !== 'all' });
  let mine, owned, connected, show; // relus à chaque affichage
  // Arrivée sur une extension précise (depuis la complétion) : il faut les extensions, quel que soit le tri choisi.
  let sort = param ? 'set' : prefs.sort;
  const panel = { open: false };
  trackPanel(root, panel);
  if (param) openSets.add(param);
  root.addEventListener('toggle', (event) => {
    const group = event.target.closest?.('details.setgroup');
    if (!group) return;
    if (!group.open) { openSets.delete(group.dataset.set); return; }
    openSets.add(group.dataset.set);
    fill(group);
  }, true);
  root.addEventListener('click', (event) => {
    if (event.target.closest('#more')) { shownByPrice += PAGE; draw(); }
    if (event.target.closest('#toggle-all')) {
      const groups = [...root.querySelectorAll('details.setgroup')];
      const open = !openSets.size;
      openSets.clear();
      for (const g of groups) { g.open = open; if (open) { openSets.add(g.dataset.set); fill(g); } }
      root.querySelector('#toggle-all').textContent = open ? 'Tout replier' : 'Tout déplier';
    }
  });

  function draw() {
    ({ mine, owned } = state);
    connected = !!owned;
    show = connected ? prefs.show : 'all';
    const holdings = [...owned ?? []].map(([id, qty]) => ({ id_product: id, qty }));
    const full = album(catalog, holdings, { rarities: prefs.rarities, show: 'all' });
    const filters = [
      { key: 'rarities', label: 'Rareté', options: RARITIES, value: prefs.rarities },
      ...(connected ? [{ key: 'show', label: 'Afficher', options: SHOW, value: show }] : []),
      { key: 'sort', label: 'Trier', options: SORT, value: sort },
    ];
    patchHtml(root, `
      <h1>Toutes les ${esc(prefs.rarities.join(' + '))}</h1>
      <div class="muted" id="progress">${progress(full)}</div>
      ${filterPanel(filters, { open: panel.open })}
      ${sort === 'set' ? bySet(holdings) : byPrice(holdings)}`);
  }

  /** Compte de cartes possédées, en tête et par extension. */
  function progress(groups) {
    const have = groups.reduce((n, g) => n + g.owned, 0), total = groups.reduce((n, g) => n + g.total, 0);
    return `${total} cartes dans ${groups.length} extensions${connected ? ` · ${have} possédées (${total ? Math.round((have / total) * 100) : 0} %)` : state.waiting ? '' : ' · connectez-vous pour voir celles que vous possédez'}`;
  }
  const count = (group) => (connected ? `${group.owned}/${group.total}${group.owned === group.total ? ' ✓' : ''}` : group.total);

  /**
   * Une carte vient de changer. Sans filtre sur la collection, seuls les comptes bougent (la vignette est mise à jour par
   * wireActions) : redessiner les centaines de vignettes de l'album bloquait chaque appui près d'une demi-seconde sur un téléphone.
   */
  function changed() {
    if (show !== 'all') { draw(); return; }
    const holdings = [...mine.owned].map(([id, qty]) => ({ id_product: id, qty }));
    const groups = album(catalog, holdings, { rarities: prefs.rarities, show });
    root.querySelector('#progress').textContent = progress(groups);
    const counts = new Map(groups.map((g) => [g.set, count(g)]));
    for (const box of root.querySelectorAll('details.setgroup')) box.querySelector('summary .count').textContent = counts.get(box.dataset.set);
  }

  const tile = (item, showSet = false) => cardTile(item, { sets: catalog.sets, mine, owned, showSet });

  // Vignettes d'une extension : écrites quand elle est dépliée. Les préparer toutes, des centaines cachées, ralentissait chaque filtre.
  const tiles = (group) => group.cards.map(({ card }) => tile({ card, price: priceOf(snapshot.cards[card.id]) })).join('');
  let shownGroups = new Map(); // extension → son groupe, tel qu'affiché
  function fill(box) {
    const grid = box.querySelector('.grid'), group = shownGroups.get(box.dataset.set);
    if (group && !grid.childElementCount) grid.innerHTML = tiles(group);
  }

  function bySet(holdings) {
    const groups = album(catalog, holdings, { rarities: prefs.rarities, show });
    shownGroups = new Map(groups.map((g) => [g.set, g]));
    if (!groups.length) return '<p class="state">Aucune carte avec ces filtres.</p>';
    // Une extension par bloc repliable : la liste dépliée entière ferait plus de 40 écrans de haut.
    return `<p style="text-align:right;margin:8px 0 0"><button type="button" class="link" id="toggle-all">${openSets.size ? 'Tout replier' : 'Tout déplier'}</button></p>`
      + groups.map((group) => `<details class="setgroup" data-key="${esc(group.set)}" id="set-${esc(group.set)}" data-set="${esc(group.set)}"${openSets.has(group.set) ? ' open' : ''}>
      <summary><span class="one"><b>${esc(group.set)}</b> <span class="muted">${esc(catalog.sets[group.set]?.en ?? group.name)}</span></span>
        <span class="muted count">${count(group)}</span></summary>
      <div class="grid">${openSets.has(group.set) ? tiles(group) : ''}</div>
      <a class="link" href="#/extension/${encodeURIComponent(group.set)}" style="display:inline-block;margin:8px 0 4px">Toute l’extension ${esc(group.set)} ›</a>
    </details>`).join('');
  }

  function byPrice(holdings) {
    const list = albumByPrice(catalog, holdings, snapshot, { rarities: prefs.rarities, show, dir: sort });
    if (!list.length) return '<p class="state">Aucune carte avec ces filtres.</p>';
    const rest = list.length - shownByPrice;
    return `<div class="grid" data-key="grid" style="margin-top:12px">${list.slice(0, shownByPrice).map(({ card, trend }) => tile({ card, price: trend }, true)).join('')}</div>
      ${rest > 0 ? `<button type="button" class="btn sec" id="more">Afficher ${Math.min(PAGE, rest)} de plus <span class="muted">(${rest} restantes)</span></button>` : ''}`;
  }

  onChip(root, (group, value) => {
    if (group === 'rarities') {
      const next = prefs.rarities.includes(value) ? prefs.rarities.filter((r) => r !== value) : [...prefs.rarities, value];
      if (next.length) prefs.rarities = ['AR', 'SAR'].filter((r) => next.includes(r)); // au moins une rareté
    } else if (group === 'show') {
      prefs[group] = value;
    } else if (group === 'sort') {
      sort = prefs.sort = value;
      shownByPrice = PAGE;
      window.scrollTo(0, 0);
    } else return;
    savePrefs('album', prefs);
    draw();
  });
  wireActions(root, { mine: () => state.mine, store, cardOf: (id) => catalog.byId.get(id), onChange: changed });
  root._target = param;
  root._refresh = async () => {
    if (state.waiting) throw new Error('collection pas encore lue'); // app.js reprend l'écran en entier : cette lecture date d'avant le changement
    if (state.mine) await rereadMine(state.mine, store);
    draw();
  };
  draw();
}

export function mounted(root) {
  // Arrivée depuis la complétion d'une extension : on se place directement dessus.
  if (!root._target) return;
  const go = () => document.getElementById(`set-${root._target}`)?.scrollIntoView();
  go();
  setTimeout(go, 400); // une seconde fois, quand la mise en page s'est stabilisée
}
