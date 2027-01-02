// Fiche d'une carte : image, prix, courbe, liens Cardmarket et eBay, collection et envies.
import { loadHistory, loadUsSnapshot, loadUsHistory } from '../lib/data.js';
import { COL, priceOf, priceSource, displayName, RARITY_LABEL } from '../lib/model.js';
import { formatEuro, formatPct, formatGap, formatUsd } from '../lib/format.js';
import { cardmarketUrl, ebaySoldUrl, vintedUrl } from '../lib/links.js';
import { alignTo } from '../lib/series.js';
import { usdToEur, usGap } from '../lib/market.js';
import { cardHeroImg, preloadCards, chips, onChip, pctSpan, rarityTag, esc, RANGES, loadPrefs, savePrefs } from '../lib/ui.js';
import { renderPriceChart, frDate } from '../lib/chart.js';
import { renderMine } from '../lib/holding.js';
import { rememberCard } from '../lib/recent.js';
import { neighbours, cardNavBar, wireCardNav, takeArrival } from '../lib/cardnav.js';
import { CARDMARKET_FILTERS } from '../config.js';

const SOURCE_LABEL = {
  avg7: 'moyenne des ventes sur 7 jours',
  avg30: 'moyenne des ventes sur 30 jours (aucune vente sur 7 jours)',
  trend: 'tendance Cardmarket (aucune vente récente)',
  null: '',
};

export async function render(root, { catalog, snapshot, store, param }) {
  const asked = Number(param), id = catalog.byId.has(asked) ? asked : catalog.aliases?.[asked] ?? asked; // ancienne référence Cardmarket : sa remplaçante
  const card = catalog.byId.get(id);
  if (!card) {
    root.innerHTML = `<p class="state">Carte inconnue (n° ${esc(param)}).<br>Elle n’est pas, ou plus, dans le catalogue japonais.</p>
      <a class="btn sec" href="${esc(cardmarketUrl(id, CARDMARKET_FILTERS))}" target="_blank" rel="noopener">Voir sur Cardmarket ↗</a>`;
    return;
  }
  rememberCard(id);
  const row = snapshot.cards[id];
  const set = catalog.sets[card.s];
  const prefs = loadPrefs('card', { range: '30' });
  const price = priceOf(row);
  const priced = price !== null;
  const source = priceSource(row);
  const nav = neighbours(asked);
  const arrival = takeArrival();
  if (arrival) root.classList.add(`arrive-${arrival}`);
  root.innerHTML = `
    ${cardNavBar(nav)}
    <div class="card-head">
      ${cardHeroImg(card, catalog.sets)}
      <div class="info">
        <h1 style="margin-bottom:2px">${esc(displayName(card))}</h1>
        <div class="muted">${esc(card.ja)}${card.fr && card.en ? ` · ${esc(card.en.replace(/\s*\[.*\]\s*$/, ""))}` : ""}</div>
        <div class="muted">${esc(card.s)} ${esc(card.n)}${rarityTag(card)}</div>
        <a class="muted" href="#/extension/${encodeURIComponent(card.s)}" style="text-decoration:underline">${esc(set?.en ?? set?.name ?? card.s)}</a>
        ${priced ? `
          <div class="big" style="margin-top:10px">${formatEuro(price)}</div>
          <div class="muted" style="font-size:12px">${SOURCE_LABEL[source]}</div>
          ${row[COL.lowDays] ? `<div style="margin:4px 0"><span class="tag">Au plus bas depuis ${row[COL.lowDays]} jours</span> <span class="muted" style="font-size:12px">${formatGap(row[COL.lowGap])} sous la médiane</span></div>` : ''}
          <div>${row[COL.d7] === null && row[COL.d30] === null
            ? '<span class="muted" style="font-size:13px">Variations après 7 jours de relevés</span>'
            : `${pctSpan(row[COL.d7])} <span class="muted">7 j</span> &nbsp; ${pctSpan(row[COL.d30])} <span class="muted">30 j</span>`}</div>
          <div class="kv">
            <span>Moy. 30 j</span><span>${formatEuro(row[COL.avg30])}</span>
            <span>Plus bas</span><span>${formatEuro(row[COL.low])}</span>
            <span>Tendance</span><span>${formatEuro(row[COL.trend])}</span>
          </div>` : '<p class="muted" style="margin-top:10px">Pas de prix publié par Cardmarket pour cette carte.</p>'}
      </div>
    </div>
    <div id="mine"></div>
    <div id="us">${usBox('…')}</div>
    <div class="chart" id="chart"></div>
    <div class="muted readout" style="min-height:1.4em"></div>
    <p class="muted" id="chart-problem" role="status" hidden></p>
    <div class="legend"><span><i></i>moyenne 7 j</span><span><i class="dash"></i>plus bas en vente</span><span id="us-legend" hidden><i class="us"></i>TCGplayer (€)</span></div>
    ${chips('range', RANGES, prefs.range)}
    <div class="muted">Prix suivi : moyenne des ventes Cardmarket sur 7 jours (états Excellent ou mieux). Le plus bas en vente peut être un exemplaire abîmé ; la tendance Cardmarket est donnée pour information.</div>
    <a class="btn" href="${esc(cardmarketUrl(id, CARDMARKET_FILTERS))}" target="_blank" rel="noopener">Voir sur Cardmarket ↗</a>
    <div class="muted" style="text-align:center;margin-top:4px">Offres filtrées : cartes japonaises, vendeurs en France</div>
    <div class="btn-row">
      <a class="btn sec" href="${esc(ebaySoldUrl(card, catalog.sets))}" target="_blank" rel="noopener">eBay ↗<small>ventes conclues</small></a>
      <a class="btn sec" href="${esc(vintedUrl(card, catalog.sets))}" target="_blank" rel="noopener">Vinted ↗<small>annonces en cours</small></a>
    </div>`;

  const chartEl = root.querySelector('#chart');
  let loaded = null; // historiques et prix TCGplayer : la carte et son prix s'affichent sans les attendre
  function drawChart() {
    if (!loaded) { chartEl.innerHTML = '<p class="state" style="height:150px;margin:0">Chargement de la courbe…</p>'; return; }
    const { history, usSeries, failed } = loaded, series = history?.cards?.[id];
    if (failed) { chartEl.innerHTML = '<p class="state" style="height:150px;margin:0">Courbe non chargée.</p>'; return; }
    renderPriceChart(chartEl, {
      dates: history?.dates ?? [],
      series: [
        { label: 'Moy. 7 j', values: series?.p ?? [] },
        { label: 'Plus bas', values: series?.l ?? [], dash: true },
        ...(usSeries ? [{ label: 'TCGplayer', values: usSeries, color: 'var(--us)' }] : []),
      ],
    }, prefs.range, { empty: priced ? 'La courbe de la moyenne des ventes 7 j apparaîtra avec les prochains relevés.' : undefined });
  }
  root._draw = drawChart;
  drawChart();
  async function loadChart() {
    const usLoading = loadUsSnapshot();
    usLoading.then((us) => { root.querySelector('#us').innerHTML = usBlock(us); });
    let failed = false;
    const [history, us, usHistory] = await Promise.all([loadHistory(card.s).catch(() => { failed = true; return null; }), usLoading, loadUsHistory(card.s)]);
    // TCGplayer : prix en dollars, convertis au taux BCE du jour du relevé.
    const usSeries = usHistory?.cards?.[id]
      ? alignTo(history?.dates ?? [], usHistory.dates, usHistory.cards[id].map((v, i) => usdToEur(v, usHistory.rates?.[i] ?? us?.rate)))
      : null;
    loaded = { history, usSeries, failed };
    // Une panne de réseau ne doit pas passer pour une carte sans historique, ni pour un suivi tout juste commencé.
    const problem = root.querySelector('#chart-problem');
    problem.hidden = !failed && !history?.incomplete;
    problem.innerHTML = problem.hidden ? '' : `${failed ? 'Vérifiez la connexion.' : 'Courbe incomplète : une partie de l’historique n’a pas été reçue.'} <button type="button" class="link">Réessayer</button>`;
    if (!problem.hidden) problem.querySelector('button').onclick = (event) => { event.target.disabled = true; loadChart(); };
    root.querySelector('#us-legend').hidden = !usSeries?.some((v) => v !== null);
    drawChart();
  }
  loadChart();

  function usBox(dollars, euros = '', compared = '', note = '&nbsp;') {
    return `<div class="box us">
      <div class="line"><span>TCGplayer <span class="muted">États-Unis</span></span><b>${dollars}</b></div>
      <div class="line" style="margin-top:2px"><span class="muted">${euros || '&nbsp;'}</span><span class="muted">${compared}</span></div>
      <div class="muted" style="font-size:12px;margin-top:6px">${note}</div>
    </div>`;
  }
  function usBlock(us) {
    if (!us) return ''; // prix TCGplayer pas encore publiés
    const usd = us.cards?.[id] ?? null, usEur = usdToEur(usd, us.rate);
    if (usd === null) return '<p class="muted" style="margin-top:12px">Pas de prix de marché TCGplayer (États-Unis) pour cette carte.</p>';
    const gap = priced ? usGap(price, usEur) : null;
    return usBox(formatUsd(usd), usEur !== null ? `≈ ${formatEuro(usEur)}` : '',
      gap === null ? '' : gap ? `${formatPct(gap)} par rapport à Cardmarket` : 'même prix que Cardmarket',
      `Prix de marché (ventes récentes), relevé du ${esc(frDate(us.date))}${us.rate ? ` · 1 $ = ${us.rate.toFixed(4).replace('.', ',')} € (BCE)` : ''}`);
  }

  onChip(root, (group, value) => {
    if (group !== 'range') return;
    prefs.range = value;
    savePrefs('card', prefs);
    for (const chip of root.querySelectorAll('[data-group=range] .chip')) chip.classList.toggle('on', chip.dataset.value === value);
    drawChart();
  });

  wireCardNav(root, nav);
  // Glisser vers la carte voisine montre son image tout de suite : chargée une fois celle-ci arrivée.
  const around = [nav?.next, nav?.prev].map((other) => catalog.byId.get(other)).filter(Boolean);
  if (around.length) root.querySelector('.card-head img')?.addEventListener('load', () => preloadCards(around, catalog.sets), { once: true });
  renderMine(root.querySelector('#mine'), id, store, price);
}

export function mounted(root) {
  root._draw?.(); // le graphique a besoin d'être dans la page pour connaître sa largeur
}
