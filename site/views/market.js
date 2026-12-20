// Écran Marché : hausses, baisses, bonnes affaires et annonces à saisir parmi les cartes japonaises.
import { formatEuro } from '../lib/format.js';
import { marketList, cheaperInEurope } from '../lib/market.js';
import { dealList } from '../lib/deals.js';
import { cardmarketUrl } from '../lib/links.js';
import { CARDMARKET_FILTERS } from '../config.js';
import { loadUsSnapshot } from '../lib/data.js';
import { cardRow, chips, onChip, loadPrefs, savePrefs, esc, exploreTabs, loadMine, OWN_CHIPS, ownFilter, MAX_CHIPS, maxCents } from '../lib/ui.js';
import { frDate } from '../lib/chart.js';
import { filterPanel, trackPanel } from '../lib/cardgrid.js';

const DEFAULTS = { rarities: ['AR', 'SAR'], tab: 'up', window: 7, minEuros: 10, maxEuros: 0, own: 'all', dealPct: 15, usPct: 20, deal: 'low30', snapCond: 'any', snapStale: false };
// Bonnes affaires : au plus bas sur l'historique du site (le plus fiable), ou moyenne 7 j sous la moyenne 30 j.
const DEAL_KIND_CHIPS = [{ value: 'low30', label: 'Au plus bas 30 j' }, { value: 'low90', label: 'Au plus bas 90 j' }, { value: 'avg', label: 'Sous la moyenne 30 j' }];
const RARITY_CHIPS = [{ value: 'AR', label: 'AR' }, { value: 'SAR', label: 'SAR' }, { value: 'secret', label: 'Secrètes' }, { value: 'promo', label: 'Promos' }, { value: 'all', label: 'Tout' }];
const TAB_CHIPS = [{ value: 'up', label: 'Hausses' }, { value: 'down', label: 'Baisses' }, { value: 'deals', label: 'Bonnes affaires' }, { value: 'snap', label: 'À saisir' }, { value: 'us', label: 'Écart US' }];
// À saisir : l'annonce la moins chère (état inconnu) sous la valeur Poor (40 %) ou Good (75 %) de la carte.
const SNAP_COND_CHIPS = [{ value: 'any', label: 'Quel que soit l’état' }, { value: 'good', label: 'Si bon état' }];
const SNAP_STALE_CHIPS = [{ value: 'hide', label: 'Masquées' }, { value: 'show', label: 'Affichées' }];
const US_CHIPS = [10, 20, 40].map((v) => ({ value: String(v), label: `+${v} % ou plus` }));
const WINDOW_CHIPS = [{ value: '7', label: '7 j' }, { value: '30', label: '30 j' }];
const MIN_CHIPS = [0, 5, 10, 50].map((v) => ({ value: String(v), label: v ? `≥ ${v} €` : 'Pas de minimum', quiet: !v }));
const DEAL_CHIPS = [10, 15, 25].map((v) => ({ value: String(v), label: `−${v} % ou plus` }));

export async function render(root, { catalog, snapshot, store }) {
  const prefs = loadPrefs('market', DEFAULTS);
  const [us, mine] = await Promise.all([loadUsSnapshot(), loadMine(store)]);
  if (prefs.tab === 'us' && !us?.rate) prefs.tab = 'up'; // prix TCGplayer pas encore publiés
  if (!mine) prefs.own = 'all'; // hors connexion : pas de filtre sur la collection
  const panel = { open: false };
  trackPanel(root, panel);

  function draw() {
    const all = prefs.rarities === null;
    const range = { minCents: prefs.minEuros * 100, maxCents: maxCents(prefs.maxEuros), keep: ownFilter(mine, prefs.own) };
    const list = prefs.tab === 'snap'
      ? dealList(catalog, snapshot, { rarities: prefs.rarities, ...range, condition: prefs.snapCond, showStale: prefs.snapStale })
        .map(({ card, deal }) => ({ card, trend: deal.low, change: deal.gapPct, sub: snapLine(deal) }))
      : prefs.tab === 'us'
      ? cheaperInEurope(catalog, snapshot, us, { rarities: prefs.rarities, ...range, minGap: prefs.usPct })
      : marketList(catalog, snapshot, {
        rarities: prefs.rarities, tab: prefs.tab, window: prefs.window,
        ...range, dealRatio: 1 - prefs.dealPct / 100, deal: prefs.deal,
      });
    // « Au plus bas » demande 30 (ou 90) jours d'historique : en attendant, on le dit, avec la date.
    const lowDays = prefs.deal === 'low90' ? 90 : 30;
    const lowWaiting = prefs.tab === 'deals' && prefs.deal !== 'avg' && !snapshot.lowReady?.[lowDays];
    const readyOn = snapshot.since ? new Date(Date.parse(`${snapshot.since}T00:00:00Z`) + (lowDays - 3) * 86400000).toISOString().slice(0, 10) : null;
    const approx = !['deals', 'us', 'snap'].includes(prefs.tab) && snapshot.approx?.[prefs.window === 30 ? 'd30' : 'd7'];
    const empty = approx
      ? 'Pas encore de variation calculée.'
      : prefs.tab === 'us'
      ? 'Aucune carte avec un tel écart avec ces filtres.'
      : prefs.tab === 'snap'
      ? 'Aucune annonce à saisir avec ces filtres.'
      : prefs.tab === 'deals'
      ? (lowWaiting ? 'Pas encore assez d’historique.' : 'Aucune bonne affaire avec ces filtres.')
      : `Aucune ${prefs.tab === 'up' ? 'hausse' : 'baisse'} avec ces filtres.`;
    root.innerHTML = `
      ${exploreTabs('marche')}
      <h1>Marché japonais</h1>
      <div class="muted">Prix Cardmarket du ${esc(frDate(snapshot.date))}${prefs.tab === 'us' ? ` · TCGplayer du ${esc(frDate(us.date))}` : ''}</div>
      <div class="hscroll">${chips('tab', us?.rate ? TAB_CHIPS : TAB_CHIPS.filter((c) => c.value !== 'us'), prefs.tab)}</div>
      ${filterPanel([
        prefs.tab === 'us'
          ? { key: 'us', label: 'TCGplayer (en euros) plus cher que Cardmarket d’au moins', options: US_CHIPS, value: String(prefs.usPct) }
          : prefs.tab === 'snap'
          ? { key: 'snapCond', label: 'Affaire', options: SNAP_COND_CHIPS, value: prefs.snapCond }
          : prefs.tab === 'deals'
          ? { key: 'dealKind', label: 'Critère', options: DEAL_KIND_CHIPS, value: prefs.deal }
          : { key: 'window', label: 'Période', options: WINDOW_CHIPS, value: String(prefs.window) },
        ...(prefs.tab === 'deals' && prefs.deal === 'avg'
          ? [{ key: 'deal', label: 'Moyenne 7 j sous la moyenne 30 j d’au moins', options: DEAL_CHIPS, value: String(prefs.dealPct) }] : []),
        ...(prefs.tab === 'snap'
          ? [{ key: 'snapStale', label: 'Annonces douteuses (déjà à ce prix, rarement vendue)', options: SNAP_STALE_CHIPS, value: prefs.snapStale ? 'show' : 'hide' }] : []),
        { key: 'rarity', label: 'Rareté', options: RARITY_CHIPS, value: all ? 'all' : prefs.rarities },
        { key: 'min', label: 'Prix minimum', options: MIN_CHIPS, value: String(prefs.minEuros) },
        { key: 'max', label: 'Prix maximum', options: MAX_CHIPS, value: String(prefs.maxEuros) },
        ...(mine ? [{ key: 'own', label: 'Ma collection', options: OWN_CHIPS, value: prefs.own }] : []),
      ], { open: panel.open })}
      ${prefs.tab === 'deals' && prefs.deal !== 'avg' ? `<div class="muted" style="font-size:13px">Cartes dont le prix est le plus bas depuis ${lowDays} jours et nettement sous leur médiane sur la période ; écart à cette médiane à droite.</div>` : ''}
      ${prefs.tab === 'snap' ? `<div class="muted" style="font-size:13px">Annonce la moins chère sur Cardmarket (état et vendeur inconnus) nettement sous la valeur de la carte (moyenne des ventes 7 j) : sous 40 %, c’est une affaire même abîmée ; sous 75 %, si elle est en bon état. Prix de l’annonce et écart à la valeur à droite. Une vraie affaire part vite : regardez dans la journée.</div><div class="banner">Attention : ce prix vaut pour toutes les langues (japonais, coréen, chinois), Cardmarket ne publie pas de plus bas par langue. Le lien sous chaque carte ouvre ses offres en japonais pour vérifier.</div>` : ''}
      ${lowWaiting ? `<div class="banner">Ce critère demande ${lowDays} jours d’historique${readyOn ? ` : disponible vers le ${esc(frDate(readyOn))}` : ''}. En attendant, choisissez « Sous la moyenne 30 j » dans les filtres.</div>` : ''}
      ${approx ? `<div class="banner">Les variations sur ${prefs.window} jours apparaîtront après ${prefs.window} jours de relevés de la moyenne des ventes 7 j (prix suivi par le site depuis le changement). En attendant, voyez les bonnes affaires.</div>` : ''}
      ${list.length
        ? list.map(({ card, trend, change, usEur, sub }) => cardRow(card, catalog.sets, { trend, change, mine, ...(usEur !== undefined ? { sub: `TCGplayer ≈ ${formatEuro(usEur)}` } : sub ? { sub } : {}) })
          + (prefs.tab === 'snap' ? `<a class="muted snaplink" href="${esc(cardmarketUrl(card.id, CARDMARKET_FILTERS))}" target="_blank" rel="noopener">Offres en japonais sur Cardmarket ↗</a>` : '')).join('')
        : `<p class="state">${empty}</p>`}
      ${list.length === 100 ? '<p class="muted" style="text-align:center;margin-top:12px">100 premières cartes affichées.</p>' : ''}`;
  }

  onChip(root, (group, value) => {
    if (group === 'rarity') {
      if (value === 'all') prefs.rarities = null;
      else {
        const current = new Set(prefs.rarities ?? []);
        current.has(value) ? current.delete(value) : current.add(value);
        prefs.rarities = current.size ? [...current] : null;
      }
    } else if (group === 'tab') prefs.tab = value;
    else if (group === 'window') prefs.window = Number(value);
    else if (group === 'min') prefs.minEuros = Number(value);
    else if (group === 'max') prefs.maxEuros = Number(value);
    else if (group === 'own') prefs.own = value;
    else if (group === 'deal') prefs.dealPct = Number(value);
    else if (group === 'dealKind') prefs.deal = value;
    else if (group === 'us') prefs.usPct = Number(value);
    else if (group === 'snapCond') prefs.snapCond = value;
    else if (group === 'snapStale') prefs.snapStale = value === 'show';
    savePrefs('market', prefs);
    draw();
  });
  draw();
}

/** Sous-titre d'une annonce à saisir : valeur, état requis, puis ce qui fait douter ou ce qu'il faut savoir. */
function snapLine(deal) {
  const head = `Valeur ≈ ${formatEuro(deal.value)} · ${deal.kind === 'any' ? 'affaire même abîmée' : 'affaire si bon état'}`;
  return [head, ...deal.reasons, ...deal.notes].join(' · ');
}
