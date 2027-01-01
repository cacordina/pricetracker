// Écran Collection : valeur totale, courbe et mosaïque des cartes possédées.
import { extras, compareMarkets } from '../lib/valuation.js';
import { loadHistories, loadUsSnapshot } from '../lib/data.js';
import { COL, priceOf } from '../lib/model.js';
import { formatEuro, formatPct } from '../lib/format.js';
import { completion, collectionValue, collectionSeries, collectionChange, collectionGain, paidSeries } from '../lib/collection.js';
import { cardImg, chips, onChip, esc, RANGES, loadPrefs, savePrefs, storeProblem, collectionSoon } from '../lib/ui.js';
import { frDate, renderPriceChart } from '../lib/chart.js';
import { staleBanner, wireStale } from '../lib/migrate.js';
import { filterPanel, trackPanel, tileArt } from '../lib/cardgrid.js';
import { actionButtons, wireActions } from '../lib/actions.js';
import { patchHtml } from '../lib/patch.js';

const SORTS = [{ value: 'value', label: 'Par valeur', quiet: true }, { value: 'change', label: 'Par variation' }, { value: 'gain', label: 'Par plus-value' }];
const RARITY = [{ value: 'all', label: 'Toutes', quiet: true }, { value: 'AR', label: 'AR' }, { value: 'SAR', label: 'SAR' }];

/** Plus-value d'une possession (centimes), ou null si le prix d'achat ou le prix du jour manque. */
const gainOf = (item) => {
  const trend = priceOf(item.row);
  return trend === null || item.paid_cents === null || item.paid_cents === undefined ? null : (trend - item.paid_cents) * item.qty;
};

export async function render(root, { catalog, snapshot, store, refresh }) {
  let holdings, mine, items, ownedSets; // de `state`, relus quand la vraie collection remplace la dernière copie
  let histories = null;
  const state = await collectionSoon(store, () => { read(); draw(); }, { needed: true });
  wireActions(root, { mine: () => mine, store, cardOf: (id) => catalog.byId.get(id) });
  const panel = { open: false };
  trackPanel(root, panel);
  const prefs = loadPrefs('collection', { range: '30', filter: 'all', set: '', sort: 'value', done: ['AR'], doneAll: false });

  function read() {
    ({ holdings, mine } = state);
    // Chaque possession avec sa carte (ou null si elle a disparu du catalogue).
    items = (holdings ?? []).map((h) => ({ ...h, card: catalog.byId.get(h.id_product) ?? null, row: snapshot.cards[h.id_product] }));
    ownedSets = [...new Set(items.filter((i) => i.card).map((i) => i.card.s))];
    if (prefs.set && !state.waiting && !ownedSets.includes(prefs.set)) prefs.set = '';
    // Un fichier par extension possédée : les cartes et la valeur du jour s'affichent sans les attendre.
    const wanted = ownedSets;
    loadHistories(wanted).then((loaded) => { if (wanted === ownedSets) { histories = loaded; drawPrices(); } });
  }

  let duplicates = false, comparing = false, us;
  const filtered = () => items.filter((i) =>
    (prefs.filter === 'all' || i.card?.r === prefs.filter) && (!prefs.set || i.card?.s === prefs.set));

  const visible = () => duplicates ? extras(filtered()) : filtered();

  function comparison() {
    if (us === undefined) return 'Chargement des prix américains…';
    if (!us?.rate) return 'Comparaison indisponible. Vérifiez la connexion et le taux de change.';
    const { total, matched, europe, usa, gap } = compareMarkets(visible(), us);
    if (!matched) return 'Aucun exemplaire coté sur les deux marchés.';
    return `<div class="line"><b>${matched} / ${total} exemplaires comparables</b><b>${formatPct(gap)}</b></div>
      <div class="line"><span>Cardmarket · ${frDate(snapshot.date)}</span><b>${formatEuro(europe)}</b></div>
      <div class="line"><span>TCGplayer · ${frDate(us.date)}</span><b>${formatEuro(usa)}</b></div>
      <div class="muted">Écart US − Europe · ${formatEuro(usa - europe)} · hors frais${us.rateDate ? ` · taux BCE du ${frDate(us.rateDate)}` : ''}</div>`;
  }

  function draw() {
    if (!holdings) {
      patchHtml(root, `<h1>Ma collection</h1>${storeProblem(state.error)}`);
      return;
    }
    if (!holdings.length) {
      patchHtml(root, `<h1>Ma collection</h1>
        <p class="state">Votre collection est vide.</p>
        <a class="btn" href="#/ajout">Ajouter des cartes par extension</a>
        <p class="muted" style="text-align:center;margin-top:10px">Ou touchez « + » sur une carte, dans n’importe quelle liste.</p>`);
      return;
    }
    const shown = visible();
    const value = collectionValue(shown, snapshot);
    const SORT_KEY = {
      value: (i) => (priceOf(i.row) ?? -1) * i.qty,
      change: (i) => i.row?.[COL.d7] ?? -Infinity,
      gain: (i) => gainOf(i) ?? -Infinity,
    };
    const key = SORT_KEY[prefs.sort] ?? SORT_KEY.value;
    const sorted = [...shown].sort((a, b) => key(b) - key(a));
    const done = completion(holdings, catalog, prefs.done);
    const doneSets = done.sets.filter((e) => prefs.doneAll || e.owned > 0);

    patchHtml(root, `
      <div class="toolbar"><h1>Ma collection</h1><a class="link" href="#/ajout">+ Ajouter des cartes</a></div>
      ${state.waiting ? '' : staleBanner(holdings, catalog.aliases, 'votre collection')}
      <div class="chips" data-group="scope">
        <button class="chip${duplicates ? '' : ' on'}" aria-pressed="${!duplicates}" data-value="all">Collection</button>
        <button class="chip${duplicates ? ' on' : ''}" aria-pressed="${duplicates}" data-value="extra">Doublons · ${extras(filtered()).reduce((n, i) => n + i.qty, 0)}</button>
      </div>
      ${duplicates ? '<p class="muted">Un exemplaire conservé par référence. Les boutons sur les cartes indiquent le stock total.</p>' : ''}
      <div class="big">${formatEuro(shown.length && shown.length === value.unpriced ? null : value.totalCents)}</div>
      <div class="muted">${value.count} carte${value.count > 1 ? 's' : ''}${value.unpriced ? ` · ${value.unpriced} référence${value.unpriced > 1 ? 's' : ''} sans prix` : ''}</div>
      <button class="link" id="compare" aria-expanded="${comparing}">${comparing ? 'Masquer la comparaison' : 'Comparer Cardmarket et TCGplayer'}</button>
      ${comparing ? `<section class="box" data-key="comparison" id="comparison" aria-live="polite">${comparison()}</section>` : ''}
      <div id="stats" data-key="stats"></div>
      <div class="chart" id="chart" data-key="chart" data-keep="chart"></div>
      <div class="muted readout" style="min-height:1.4em"></div>
      ${shown.some((i) => i.card && i.paid_cents !== null && i.paid_cents !== undefined) ? '<div class="legend"><span><i></i>valeur</span><span><i class="dash"></i>payé</span></div>' : ''}
      ${chips('range', RANGES, prefs.range)}
      ${filterPanel([
        { key: 'filter', label: 'Rareté', options: RARITY, value: prefs.filter },
        { label: 'Extension', summary: prefs.set, html: `<select class="setpick" id="set" aria-label="Filtrer par extension" style="margin-top:4px">
          <option value="">Toutes les extensions</option>
          ${[...ownedSets].sort().map((s) => `<option value="${esc(s)}"${prefs.set === s ? ' selected' : ''}>${esc(s)} — ${esc(catalog.sets[s]?.en ?? catalog.sets[s]?.name ?? '')}</option>`).join('')}
        </select>` },
        { key: 'sort', label: 'Trier', options: SORTS, value: prefs.sort },
      ], { open: panel.open })}
      ${sorted.length ? `<div class="grid" data-key="grid" style="margin-top:12px">${sorted.map(tile).join('')}</div>` : '<p class="state">Aucune carte avec ces filtres.</p>'}
      <h2 id="done">Complétion</h2>
      <div class="chips" data-group="done">
        ${['AR', 'SAR'].map((r) => `<button type="button" class="chip${prefs.done.includes(r) ? ' on' : ''}" data-value="${r}">${r}</button>`).join('')}
      </div>
      <div class="meter-row total"><div class="line"><b>Toutes les extensions</b><span>${done.owned}/${done.total} · ${done.pct} %</span></div>
        <div class="meter" role="img" aria-label="${done.pct} % complété"><i style="width:${done.pct}%"></i></div></div>
      ${doneSets.map((e) => `<a class="meter-row" href="#/album/${encodeURIComponent(e.set)}">
        <div class="line"><span>${esc(e.set)} <span class="muted">${esc(e.name)}</span></span><span>${e.owned}/${e.total} · ${e.pct} %${e.owned === e.total ? ' ✓' : ''}</span></div>
        <div class="meter" role="img" aria-label="${e.pct} % complété"><i style="width:${e.pct}%"></i></div></a>`).join('')}
      <p style="text-align:center"><button type="button" class="link" id="done-all">${prefs.doneAll ? 'Seulement les extensions commencées' : `Voir les ${done.sets.length} extensions`}</button></p>
      <p class="muted">Cartes distinctes possédées parmi celles classées ${esc(prefs.done.join(' ou '))} ; les doublons ne comptent qu’une fois. Touchez une extension pour voir toutes ses cartes, possédées ou non.</p>
      <p style="text-align:center;margin-top:22px"><button type="button" class="link" id="signout">Se déconnecter</button></p>`);

    drawPrices();
    root.querySelector('#compare').onclick = async () => {
      comparing = !comparing;
      if (comparing && !us) us = undefined;
      draw();
      if (comparing && !us) {
        us = await loadUsSnapshot();
        const box = root.querySelector('#comparison');
        if (box) box.innerHTML = comparison();
      }
    };
    root.querySelector('#set').onchange = (e) => { prefs.set = e.target.value; savePrefs('collection', prefs); draw(); };
    root.querySelector('#signout').onclick = () => store.signOut();
    root.querySelector('#done-all').onclick = () => { prefs.doneAll = !prefs.doneAll; savePrefs('collection', prefs); draw(); root.querySelector('#done').scrollIntoView(); };
    wireStale(root, holdings, catalog.aliases, 'holdings', store, refresh);
  }

  /** Ce qui dépend des historiques : la courbe, et la variation des prix sur la période. */
  function drawPrices() {
    const box = root.querySelector('#stats'), chart = root.querySelector('#chart');
    if (!box) return; // écran pas encore dessiné
    const shown = visible(), known = shown.filter((i) => i.card);
    const change = histories && collectionChange(known, histories, prefs.range);
    box.innerHTML = stats(change, RANGES.find((r) => r.value === prefs.range).label.toLowerCase(), collectionGain(shown, snapshot));
    if (!histories) { chart.innerHTML = '<p class="state" style="height:150px;margin:0">Chargement de la courbe…</p>'; return; }
    // La courbe suit les achats (une carte compte à partir de sa date d'achat) ;
    // la variation affichée ne regarde que l'évolution des prix des cartes possédées.
    const series = collectionSeries(known, histories, { fromPurchase: true });
    const paid = paidSeries(series.dates, known);
    renderPriceChart(chart, {
      dates: series.dates,
      series: [{ label: 'Valeur', values: series.values }, ...(paid ? [{ label: 'Payé', values: paid, dash: true }] : [])],
    }, prefs.range, { empty: 'La courbe de valeur apparaîtra avec les prochains relevés.' });
  }

  /** Trois chiffres d'un coup d'œil : variation des prix sur la période, somme payée, plus-value. */
  function stats(change, rangeLabel, g) {
    const signed = (cents) => `${cents >= 0 ? '+' : '−'}${formatEuro(Math.abs(cents))}`;
    const cell = (label, value, note = '', cls = '') => `<div><span>${esc(label)}</span><b class="${cls}">${value}</b><small>${note}</small></div>`;
    const period = rangeLabel === 'tout' ? 'depuis le début' : `sur ${rangeLabel}`;
    return `<div class="stats">
      ${change
        ? cell(`Prix ${period}`, signed(change.deltaCents), formatPct(change.pct), change.deltaCents >= 0 ? 'up' : 'down')
        : cell(`Prix ${period}`, histories ? '—' : '…', histories ? 'dès le 2ᵉ relevé' : '')}
      ${g.count ? cell('Payé', formatEuro(g.paidCents), `pour ${g.count} carte${g.count > 1 ? 's' : ''}`) : cell('Payé', '—', 'prix d’achat sur les fiches')}
      ${g.count ? cell('Plus-value', signed(g.gainCents), g.pct !== null ? formatPct(g.pct) : '', g.gainCents >= 0 ? 'up' : 'down') : cell('Plus-value', '—')}
    </div>
    ${g.count && (g.missing || g.unpriced) ? `<div class="muted" style="font-size:12px">Plus-value sur ${g.count} carte${g.count > 1 ? 's' : ''} : ${[g.missing ? `${g.missing} sans prix d’achat` : '', g.unpriced ? `${g.unpriced} sans prix du jour` : ''].filter(Boolean).join(', ')}.</div>` : ''}`;
  }

  function tile(item) {
    const trend = priceOf(item.row);
    const d7 = item.row?.[COL.d7] ?? null;
    const arrow = d7 > 0 ? ' <span class="up">▲</span>' : d7 < 0 ? ' <span class="down">▼</span>' : '';
    const image = item.card
      ? `<span class="pic">${tileArt(item.card, catalog.sets)}${actionButtons(item.card, mine)}</span>`
      : `<div class="noimg">Carte inconnue<br>(n° ${item.id_product})</div>`;
    return `<a class="tile" data-key="${item.id_product}" href="#/carte/${item.id_product}">
      ${image}${!item.card && item.qty > 1 ? `<span class="qty">×${item.qty}</span>` : ''}
      ${trend === null ? '<span class="muted">pas de prix</span>' : formatEuro(trend)}${arrow}
      ${duplicates ? `<span class="muted" style="display:block">${item.qty} en plus · ${formatEuro(trend === null ? null : trend * item.qty)}</span>` : ''}
      ${prefs.sort === 'gain' && gainOf(item) !== null ? `<span class="${gainOf(item) >= 0 ? 'up' : 'down'}" style="display:block;font-size:12px">${gainOf(item) >= 0 ? '+' : ''}${formatEuro(gainOf(item))}</span>` : ''}</a>`;
  }

  onChip(root, (group, value) => {
    if (group === 'scope') { duplicates = value === 'extra'; draw(); return; }
    if (group === 'done') {
      const next = prefs.done.includes(value) ? prefs.done.filter((r) => r !== value) : [...prefs.done, value];
      prefs.done = next.length ? ['AR', 'SAR'].filter((r) => next.includes(r)) : prefs.done; // au moins une rareté
      savePrefs('collection', prefs);
      draw();
      root.querySelector('#done').scrollIntoView();
      return;
    }
    if (!(group in prefs)) return;
    prefs[group] = value;
    savePrefs('collection', prefs);
    if (group !== 'range') { draw(); return; }
    // La période ne touche ni aux cartes ni aux comptes : les redessiner bloquait l'écran près d'une seconde pour une grande collection.
    for (const chip of root.querySelectorAll('[data-group=range] .chip')) {
      chip.classList.toggle('on', chip.dataset.value === value);
      chip.setAttribute('aria-pressed', chip.dataset.value === value);
    }
    drawPrices();
  });
  // L'album s'ouvre sur les mêmes raretés que la complétion affichée ici.
  root.addEventListener('click', (event) => {
    if (event.target.closest('a.meter-row')) savePrefs('album', { ...loadPrefs('album', { show: 'all' }), rarities: prefs.done });
  });
  root._draw = drawPrices;
  read();
  draw();
}

export function mounted(root) {
  root._draw?.(); // la courbe, redessinée une fois dans la page pour connaître sa largeur
}
