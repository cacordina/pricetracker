// Recherche d'une carte par nom (japonais ou anglais), extension ou numéro, filtrée par rareté, prix et possession,
// triée par pertinence, prix ou variation.
import { COL, displayName, priceOf } from '../lib/model.js';
import { searchCards, refineSearch, prepareSearch } from '../lib/market.js';
import { cardImg, cardRow, chips, onChip, esc, loadPrefs, savePrefs, mineSoon, OWN_CHIPS, ownFilter, MAX_CHIPS, maxCents } from '../lib/ui.js';
import { filterPanel, trackPanel } from '../lib/cardgrid.js';
import { actionButtons, wireActions } from '../lib/actions.js';
import { recentSearches, recentCards, rememberSearch, forgetRecent } from '../lib/recent.js';
import { formatEuro } from '../lib/format.js';

const LIMIT = 60;
const SORT_CHIPS = [{ value: 'relevance', label: 'Pertinence', quiet: true }, { value: 'desc', label: 'Prix ↓' }, { value: 'asc', label: 'Prix ↑' }, { value: 'up', label: 'Hausse 7 j' }, { value: 'down', label: 'Baisse 7 j' }];
const RARITY_CHIPS = [{ value: 'AR', label: 'AR' }, { value: 'SAR', label: 'SAR' }, { value: 'secret', label: 'Secrètes' }, { value: 'promo', label: 'Promos' }, { value: 'all', label: 'Tout' }];

let lastQuery = '';

export async function render(root, { catalog, snapshot, store }) {
  const defaults = { rarities: null, sort: 'relevance', maxEuros: 0, own: 'all' };
  const prefs = loadPrefs('search', defaults); // rarities null = toutes
  let mine = await mineSoon(store, (late) => { mine = late; draw(); }, { required: prefs.own !== 'all' });
  root.innerHTML = `
    <h1>Recherche</h1>
    <input type="search" id="q" placeholder="Nom, extension, numéro — ex. « 212/187 »" value="${esc(lastQuery)}" autocomplete="off" enterkeyhint="search" aria-label="Rechercher une carte">
    <div id="filters"></div>
    <a class="link" href="#/extensions" style="display:inline-block;margin-top:6px">Parcourir les extensions ›</a>
    <div id="results"></div>`;
  const input = root.querySelector('#q');
  const filters = root.querySelector('#filters');
  const results = root.querySelector('#results');
  if (!mine) prefs.own = 'all'; // hors connexion : pas de filtre sur la collection
  const panel = { open: false };
  trackPanel(root, panel);

  function draw() {
    filters.innerHTML = chips('rarity', RARITY_CHIPS, prefs.rarities ?? 'all') + filterPanel([
      { key: 'sort', label: 'Trier', options: SORT_CHIPS, value: prefs.sort },
      { key: 'max', label: 'Prix maximum', options: MAX_CHIPS, value: String(prefs.maxEuros) },
      ...(mine ? [{ key: 'own', label: 'Ma collection', options: OWN_CHIPS, value: prefs.own }] : []),
    ], { open: panel.open });
    if (!input.value.trim()) {
      const count = prefs.rarities ? catalog.cards.filter((c) => prefs.rarities.includes(c.r)).length : catalog.cards.length;
      results.innerHTML = `${recent()}<p class="state">${count.toLocaleString('fr-FR')} cartes japonaises${prefs.rarities ? ` ${prefs.rarities.map((r) => RARITY_CHIPS.find((c) => c.value === r).label).join(', ')}` : ''} dans ${Object.keys(catalog.sets).length} extensions.<br><span class="muted">Tapez un nom, une extension ou un numéro.</span></p>`;
      return;
    }
    // Toutes les cartes trouvées sont filtrées et triées, puis on n'en affiche que les premières.
    const all = refineSearch(
      searchCards(catalog, input.value, Infinity, { rarities: prefs.rarities, keep: ownFilter(mine, prefs.own) }),
      snapshot, { maxCents: maxCents(prefs.maxEuros), sort: prefs.sort },
    );
    const found = all.slice(0, LIMIT);
    const filtered = prefs.rarities || prefs.maxEuros || prefs.own !== 'all';
    results.innerHTML = found.length
      ? `<p class="muted" style="margin:10px 0 0">${all.length.toLocaleString('fr-FR')} carte${all.length > 1 ? 's' : ''}</p>` + found.map((card) => {
        const row = snapshot.cards[card.id];
        return cardRow(card, catalog.sets, { trend: priceOf(row), change: row?.[COL.d7] ?? null, acts: actionButtons(card, mine) });
      }).join('') + (all.length > LIMIT ? `<p class="muted" style="text-align:center;margin-top:12px">${LIMIT} premiers résultats : précisez la recherche ou les filtres.</p>` : '')
      : `<p class="state">Aucune carte trouvée${filtered ? ' avec ces filtres' : ''}.</p>
         ${filtered ? '<button type="button" class="btn sec" id="reset-search">Effacer les filtres</button>' : ''}`;
  }
  /** Champ vide : de quoi reprendre où l'on en était. */
  function recent() {
    const searches = recentSearches(), cards = recentCards().map((id) => catalog.byId.get(id)).filter(Boolean);
    if (!searches.length && !cards.length) return '';
    return `${searches.length ? `<div class="section-head"><h2>Recherches récentes</h2></div>
        <div class="chips" data-group="again">${searches.map((s) => `<button type="button" class="chip" data-value="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
      ${cards.length ? `<div class="section-head"><h2>Cartes vues récemment</h2></div>
        <div class="strip">${cards.map((card) => `<a class="tile" href="#/carte/${card.id}">${cardImg(card, catalog.sets)}
          <b>${esc(displayName(card))}</b>${formatEuro(priceOf(snapshot.cards[card.id]))}</a>`).join('')}</div>` : ''}
      <p style="text-align:right;margin:8px 0 0"><button type="button" class="link" id="forget">Effacer l’historique</button></p>`;
  }

  // Une recherche compte quand elle a servi : résultat ouvert, ou saisie finie avec des résultats.
  const keep = () => { if (results.querySelector('.row')) rememberSearch(input.value); };
  input.addEventListener('input', () => { lastQuery = input.value; draw(); });
  input.addEventListener('change', keep);
  results.addEventListener('click', (event) => {
    if (event.target.closest('#reset-search')) {
      Object.assign(prefs, defaults);
      savePrefs('search', prefs);
      panel.open = false;
      draw();
      filters.querySelector('summary').focus();
    }
    if (event.target.closest('#forget')) { forgetRecent(); draw(); }
    if (event.target.closest('a.row')) keep();
  });
  wireActions(root, { mine: () => mine, store, cardOf: (id) => catalog.byId.get(id) });
  onChip(root, (group, value) => {
    if (group === 'again') { input.value = lastQuery = value; rememberSearch(value); draw(); return; }
    if (group === 'sort') prefs.sort = value;
    else if (group === 'max') prefs.maxEuros = Number(value);
    else if (group === 'own') prefs.own = value;
    else if (group !== 'rarity') return;
    else if (value === 'all') prefs.rarities = null;
    else {
      const current = new Set(prefs.rarities ?? []);
      current.has(value) ? current.delete(value) : current.add(value);
      prefs.rarities = current.size ? RARITY_CHIPS.map((c) => c.value).filter((v) => current.has(v)) : null;
    }
    savePrefs('search', prefs);
    draw();
  });
  draw();
  prepareSearch(catalog);
}

export function mounted(root) {
  if (!lastQuery) root.querySelector('#q')?.focus();
}
