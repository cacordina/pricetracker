// Accueil : la collection en vitrine, puis ce qui mérite un coup d'œil aujourd'hui.
import { COL, displayName, priceOf } from '../lib/model.js';
import { formatEuro, formatPct } from '../lib/format.js';
import { marketList } from '../lib/market.js';
import { collectionValue, completion, wishStatus, sortWishes, topOwned, collectionMovers } from '../lib/collection.js';
import { cardImg, cardRow, listChange, esc, loadPrefs, savePrefs } from '../lib/ui.js';
import { actionButtons, wireActions } from '../lib/actions.js';
import { frDate } from '../lib/chart.js';
import { patchHtml } from '../lib/patch.js';

const WAIT_MS = 300; // au-delà, l'accueil s'affiche sans attendre la sauvegarde

const ICON = {
  add: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3.500" width="14" height="17" rx="2"/><path d="M12 8.500v7M8.500 12h7"/></svg>',
  deals: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.500 12.200V4.500a1 1 0 0 1 1-1h7.700l8.300 8.300a1 1 0 0 1 0 1.400l-7 7a1 1 0 0 1-1.400 0z"/><circle cx="8.500" cy="8.500" r="1.600"/></svg>',
  sets: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5 12 4l8 3.5-8 3.5z"/><path d="m4 12 8 3.500 8-3.500"/><path d="m4 16.500 8 3.500 8-3.500"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.800-3.800"/></svg>',
};

export async function render(root, { catalog, snapshot, store }) {
  // Sans connexion, l'accueil reste utile : seules les parties « ma collection » changent. `mine` : pour les boutons des cartes.
  let holdings = null, wishes = [], mine = null, waiting = false;
  const loading = Promise.all([store.listHoldings(), store.listWishes()]).catch(() => null); // non connecté ou service indisponible
  function received(answer) {
    waiting = false;
    [holdings, wishes] = answer ?? [null, []];
    mine = holdings && { owned: new Map(holdings.map((h) => [h.id_product, h.qty])), wished: new Set(wishes.map((w) => w.id_product)), targets: new Map(wishes.map((w) => [w.id_product, w.target_cents ?? null])) };
  }
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, WAIT_MS, 'late'); });
  const first = await Promise.race([loading, late]);
  clearTimeout(timer);
  if (first !== 'late') received(first);
  else {
    // La réponse tarde : la dernière collection connue, sans boutons car elle peut dater, sinon une place réservée.
    waiting = true;
    ({ holdings, wishes } = store.lastKnown() ?? { holdings, wishes });
    loading.then((answer) => { received(answer); draw(); });
  }

  const movers = (tab) => marketList(catalog, snapshot, { rarities: ['AR', 'SAR'], tab, window: 7, minCents: 500, limit: 12 });
  const ups = movers('up');
  // Bonnes affaires : au plus bas depuis 30 jours dès que l'historique le permet, sinon sous la moyenne 30 jours.
  const lowReady = Boolean(snapshot.lowReady?.[30]);
  const deals = marketList(catalog, snapshot, { rarities: ['AR', 'SAR'], tab: 'deals', deal: lowReady ? 'low30' : 'avg', minCents: 500, limit: 12 });

  // Repérées par une clé : une partie qui apparaît plus tard ne fait pas recréer les autres (voir patch.js).
  const block = (key, html) => (html ? `<section data-key="${key}">${html}</section>` : '');
  const draw = () => patchHtml(root, `
    <a class="searchbox" href="#/recherche">${ICON.search}Nom, extension ou numéro</a>
    ${block('hero', hero())}
    <div class="quick">
      <a href="#/ajout">${ICON.add}Ajouter des cartes</a>
      <a href="#/extensions">${ICON.sets}Extensions</a>
      <a href="#/marche" id="to-deals">${ICON.deals}Bonnes affaires</a>
    </div>
    ${block('wishes', wishBlock())}
    ${block('moves', movesBlock())}
    ${block('ups', strip('Hausses AR et SAR sur 7 jours', ups, 'Aucune hausse notable aujourd’hui.'))}
    ${block('deals', strip(lowReady ? 'Au plus bas depuis 30 jours' : 'Sous leur moyenne 30 jours', deals, 'Aucune bonne affaire aujourd’hui.'))}
    ${block('done', doneBlock())}
    <p class="muted" style="text-align:center;margin-top:26px">Prix Cardmarket du ${esc(frDate(snapshot.date))}</p>`);

  // « Bonnes affaires » ouvre le Marché directement sur cet onglet ; « Voir tout » la collection triée par variation.
  root.addEventListener('click', (event) => {
    if (event.target.closest('#to-deals')) savePrefs('market', { ...loadPrefs('market', {}), tab: 'deals' });
    if (event.target.closest('#to-moves')) savePrefs('collection', { ...loadPrefs('collection', {}), sort: 'change' });
  });

  wireActions(root, { mine: () => mine, store, cardOf: (id) => catalog.byId.get(id) });

  function fan(cards) {
    return cards.length ? `<div class="fan" aria-hidden="true">${cards.map((c) => cardImg(c, catalog.sets)).join('')}</div>` : '';
  }

  function hero() {
    if (holdings === null && waiting) {
      return `<a class="hero" href="#/collection" id="hero">
        <div class="txt"><div class="muted">Ma collection</div>
          <div class="big">…</div>
          <div id="hero-change" class="muted">Chargement…</div></div></a>`;
    }
    if (holdings === null) {
      return `<a class="hero" href="#/connexion">
        <div class="txt"><div class="muted">Votre collection</div>
          <h1 style="margin:4px 0 6px">Suivez la valeur de vos cartes japonaises</h1>
          <span class="link">Se connecter</span></div>
        ${fan(ups.slice(0, 3).map((m) => m.card))}</a>`;
    }
    if (!holdings.length) {
      return `<a class="hero" href="#/scan">
        <div class="txt"><div class="muted">Votre collection</div>
          <h1 style="margin:4px 0 6px">Elle est encore vide</h1>
          <span class="link">Scanner une première carte</span></div>
        ${fan(ups.slice(0, 3).map((m) => m.card))}</a>`;
    }
    const value = collectionValue(holdings, snapshot);
    // Variation sur 30 jours tirée de l'instantané (d30 de chaque carte) : aucun historique à charger.
    const change = collectionMovers(holdings, catalog, snapshot, { days: 30 });
    const changeText = change.known && change.pct !== null
      ? `<span class="${change.deltaCents >= 0 ? 'up' : 'down'}">${change.deltaCents >= 0 ? '+' : ''}${formatEuro(change.deltaCents)} (${formatPct(change.pct)})</span> sur 30 jours`
      : 'Variation dès le deuxième relevé';
    return `<a class="hero" href="#/collection" id="hero">
      <div class="txt"><div class="muted">Ma collection · ${value.count} carte${value.count > 1 ? 's' : ''}</div>
        <div class="big">${formatEuro(value.totalCents)}</div>
        <div id="hero-change" class="muted">${changeText}</div></div>
      ${fan(topOwned(holdings, catalog, snapshot, 3))}</a>`;
  }

  function wishBlock() {
    const under = sortWishes(wishes
      .map((wish) => ({ wish, card: catalog.byId.get(wish.id_product), row: snapshot.cards[wish.id_product] }))
      .filter((i) => i.card)
      .map((i) => ({ ...i, status: wishStatus(i.wish, i.row) })))
      .filter((i) => i.status.underTarget);
    if (!under.length) return '';
    return `<div class="section-head"><h2>Sous votre prix cible</h2><a class="link" href="#/envies">Mes envies</a></div>
      ${under.slice(0, 3).map((i) => cardRow(i.card, catalog.sets, {
        trend: priceOf(i.row), change: i.row?.[COL.d7] ?? null,
        sub: `Cible ${formatEuro(i.wish.target_cents)}`, tagsHtml: '<span class="tag">Sous la cible</span>', acts: actionButtons(i.card, mine),
      })).join('')}`;
  }

  /** Ma collection sur 7 jours : évolution des cartes possédées, plus fortes hausses et baisses (lignes compactes). */
  function movesBlock() {
    if (!holdings?.length) return '';
    const moves = collectionMovers(holdings, catalog, snapshot, { n: 3 });
    const head = `<div class="section-head"><h2>Ma collection sur 7 jours</h2><a class="link" href="#/collection" id="to-moves">Voir tout</a></div>`;
    if (!moves.known) return `${head}<p class="muted">Les variations de vos cartes apparaîtront après 7 jours de relevés.</p>`;
    const rows = [...moves.ups, ...moves.downs].map(({ card, price, change }) => cardRow(card, catalog.sets, { trend: price, change }));
    return `${head}
      <p style="margin:2px 0 4px"><span class="${moves.deltaCents >= 0 ? 'up' : 'down'}">${moves.deltaCents >= 0 ? '+' : '−'}${formatEuro(Math.abs(moves.deltaCents))} (${formatPct(moves.pct)})</span> <span class="muted">en 7 jours</span></p>
      ${rows.length ? rows.join('') : '<p class="muted">Aucune de vos cartes n’a bougé cette semaine.</p>'}`;
  }

  function strip(title, list, empty) {
    return `<div class="section-head"><h2>${esc(title)}</h2><a class="link" href="#/marche">Tout le marché</a></div>
      ${list.length ? `<div class="strip">${list.map(({ card, trend, change }) => `
        <a class="tile" href="#/carte/${card.id}"><span class="pic">${cardImg(card, catalog.sets)}${actionButtons(card, mine)}</span>
          <b>${esc(displayName(card))}</b>${formatEuro(trend)} ${listChange(change)}</a>`).join('')}</div>`
        : `<p class="muted">${esc(empty)}</p>`}`;
  }

  function doneBlock() {
    if (!holdings?.length) return '';
    const done = completion(holdings, catalog, ['AR']);
    const started = done.sets.filter((s) => s.owned > 0).slice(0, 3);
    return `<div class="section-head"><h2>Complétion AR</h2><a class="link" href="#/album">Voir toutes les AR</a></div>
      <a class="meter-row total" href="#/album"><div class="line"><b>Toutes les séries</b><span>${done.owned}/${done.total}</span></div>
        <div class="meter"><i style="width:${done.pct}%"></i></div></a>
      ${started.map((s) => `<a class="meter-row" href="#/album/${encodeURIComponent(s.set)}">
        <div class="line"><span>${esc(s.set)} <span class="muted">${esc(s.name)}</span></span><span>${s.owned}/${s.total}</span></div>
        <div class="meter${s.owned === s.total ? ' full' : ''}"><i style="width:${s.pct}%"></i></div></a>`).join('')}`;
  }

  draw();
}
