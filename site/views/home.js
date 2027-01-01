// Accueil : la collection en vitrine, puis ce qui mérite un coup d'œil aujourd'hui.
import { COL, displayName, priceOf } from '../lib/model.js';
import { formatEuro, formatPct } from '../lib/format.js';
import { marketList } from '../lib/market.js';
import { collectionValue, completion, wishStatus, sortWishes, topOwned, collectionMovers } from '../lib/collection.js';
import { cardImg, cardRow, listChange, esc, collectionSoon, loadPrefs, savePrefs } from '../lib/ui.js';
import { actionButtons, wireActions } from '../lib/actions.js';
import { frDate } from '../lib/chart.js';
import { patchHtml } from '../lib/patch.js';

const ICON = {
  add: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3.500" width="14" height="17" rx="2"/><path d="M12 8.500v7M8.500 12h7"/></svg>',
  album: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 3v18M12 8h4"/></svg>',
  sets: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5 12 4l8 3.5-8 3.5z"/><path d="m4 12 8 3.500 8-3.500"/><path d="m4 16.500 8 3.500 8-3.500"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.800-3.800"/></svg>',
};

export async function render(root, { catalog, snapshot, store }) {
  // Sans connexion, l'accueil reste utile : seules les parties « ma collection » changent.
  let holdings, wishes, mine, waiting; // voir collectionSoon
  const state = await collectionSoon(store, () => draw());

  const movers = (tab) => marketList(catalog, snapshot, { rarities: ['AR', 'SAR'], tab, window: 7, minCents: 500, limit: 12 });
  const ups = movers('up');
  let downs;
  const tabs = { up: 'Hausses', down: 'Baisses', deals: 'Bons plans' };
  const last = loadPrefs('home', {}).tab;
  let tab = Object.hasOwn(tabs, last) ? last : 'up';
  // Bonnes affaires : au plus bas depuis 30 jours dès que l'historique le permet, sinon sous la moyenne 30 jours.
  const lowReady = Boolean(snapshot.lowReady?.[30]);
  const deals = marketList(catalog, snapshot, { rarities: ['AR', 'SAR'], tab: 'deals', deal: lowReady ? 'low30' : 'avg', minCents: 500, limit: 12 });

  // Repérées par une clé : une partie qui apparaît plus tard ne fait pas recréer les autres (voir patch.js).
  const block = (key, html) => (html ? `<section data-key="${key}">${html}</section>` : '');
  function draw() {
    ({ holdings, wishes, mine, waiting } = state);
    patchHtml(root, `
    <a class="searchbox" aria-label="Rechercher une carte par nom, extension ou numéro" href="#/recherche">${ICON.search}Nom, extension ou numéro</a>
    ${block('hero', hero())}
    <div class="quick">
      <a href="#/ajout">${ICON.add}Ajouter</a>
      <a href="#/extensions">${ICON.sets}Extensions</a>
      <a href="#/album">${ICON.album}Album AR</a>
    </div>
    ${block('wishes', wishBlock())}
    ${block('market', trends())}
    ${block('moves', movesBlock())}
    ${block('done', doneBlock())}
    <p class="muted" style="text-align:center;margin-top:26px">Prix Cardmarket du ${esc(frDate(snapshot.date))}</p>`);
  }

  // « Tout voir » conserve la tendance sélectionnée ; « Voir tout » la collection triée par variation.
  root.addEventListener('click', (event) => {
    const choice = event.target.closest('[data-trend]');
    if (choice && tab !== choice.dataset.trend) {
      tab = choice.dataset.trend;
      savePrefs('home', { tab });
      draw();
    }
    const market = event.target.closest('#to-market');
    if (market) savePrefs('market', { ...loadPrefs('market', {}), tab });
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
          <h1 style="margin:4px 0 6px">Suivez vos cartes japonaises</h1>
          <span class="link">Se connecter</span></div>
        ${fan(ups.slice(0, 3).map((m) => m.card))}</a>`;
    }
    if (!holdings.length) {
      return `<a class="hero" href="#/scan">
        <div class="txt"><div class="muted">Votre collection</div>
          <h1 style="margin:4px 0 6px">Votre première carte</h1>
          <span class="link">Ouvrir le scanner</span></div>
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

  /** Mes cartes · 7 jours : évolution des cartes possédées, plus fortes hausses et baisses (lignes compactes). */
  function movesBlock() {
    if (!holdings?.length) return '';
    const moves = collectionMovers(holdings, catalog, snapshot, { n: 3 });
    const head = `<div class="section-head"><h2>Mes cartes · 7 jours</h2><a class="link" href="#/collection" id="to-moves">Voir tout</a></div>`;
    if (!moves.known) return `${head}<p class="muted">Les variations de vos cartes apparaîtront après 7 jours de relevés.</p>`;
    const rows = [...moves.ups, ...moves.downs].map(({ card, price, change }) => cardRow(card, catalog.sets, { trend: price, change }));
    return `${head}
      <p style="margin:2px 0 4px"><span class="${moves.deltaCents >= 0 ? 'up' : 'down'}">${moves.deltaCents >= 0 ? '+' : '−'}${formatEuro(Math.abs(moves.deltaCents))} (${formatPct(moves.pct)})</span> <span class="muted">en 7 jours</span></p>
      ${rows.length ? rows.join('') : '<p class="muted">Aucune de vos cartes n’a bougé cette semaine.</p>'}`;
  }

  function trends() {
    const list = tab === 'up' ? ups : tab === 'down' ? (downs ??= movers('down')) : deals;
    const period = tab !== 'deals' ? '7 jours' : lowReady ? 'Plus bas sur 30 jours' : 'Sous la moyenne 30 jours';
    return `<div class="section-head"><h2>Marché japonais</h2><a class="link" id="to-market" href="#/marche">Tout voir →</a></div>
      <div class="seg three" role="group" aria-label="Tendances du marché">
        ${Object.entries(tabs).map(([key, label]) => `<button type="button" class="${tab === key ? 'on' : ''}" aria-pressed="${tab === key}" data-trend="${key}">${label}</button>`).join('')}
      </div>
      <div class="muted">AR et SAR dès 5 € · ${period}</div>
      ${list.length ? `<div class="strip" data-key="${tab}">${list.map(({ card, trend, change }) => `
        <a class="tile" href="#/carte/${card.id}"><span class="pic">${cardImg(card, catalog.sets)}${actionButtons(card, mine)}</span>
          <b>${esc(displayName(card))}</b>${formatEuro(trend)} ${listChange(change)}</a>`).join('')}</div>`
        : '<p class="muted">Aucune carte pour cette sélection.</p>'}`;
  }

  function doneBlock() {
    if (!holdings?.length) return '';
    const done = completion(holdings, catalog, ['AR']);
    const started = done.sets.filter((s) => s.owned > 0).slice(0, 3);
    return `<div class="section-head"><h2>Mon album AR</h2><a class="link" href="#/album">Voir toutes les AR</a></div>
      <a class="meter-row total" href="#/album"><div class="line"><b>Toutes les séries</b><span>${done.owned}/${done.total}</span></div>
        <div class="meter"><i style="width:${done.pct}%"></i></div></a>
      ${started.map((s) => `<a class="meter-row" href="#/album/${encodeURIComponent(s.set)}">
        <div class="line"><span>${esc(s.set)} <span class="muted">${esc(s.name)}</span></span><span>${s.owned}/${s.total}</span></div>
        <div class="meter${s.owned === s.total ? ' full' : ''}"><i style="width:${s.pct}%"></i></div></a>`).join('')}`;
  }

  draw();
}
