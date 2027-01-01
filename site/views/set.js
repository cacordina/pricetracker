// Une extension : toutes ses cartes avec leur prix. En tête, sa progression : anneau, et compteurs par rareté qui filtrent les
// cartes. Les boutons de chaque vignette ajoutent la carte à la collection ou aux envies sans quitter l'écran.
import { displayName } from '../lib/model.js';
import { formatEuro } from '../lib/format.js';
import { completionBudget, setsOverview, setCards, seriesOf, SERIES } from '../lib/sets.js';
import { setImg, onChip, esc, collectionSoon, loadPrefs, savePrefs } from '../lib/ui.js';
import { filterPanel, trackPanel, cardTile, rereadMine } from '../lib/cardgrid.js';
import { wireActions } from '../lib/actions.js';
import { frDate } from '../lib/chart.js';
import { patchHtml } from '../lib/patch.js';

const RARITY = [{ value: 'all', label: 'Toutes' }, { value: 'AR', label: 'AR' }, { value: 'SAR', label: 'SAR' }, { value: 'secret', label: 'Secrètes' }, { value: 'promo', label: 'Promos' }];
const SHOW = [{ value: 'all', label: 'Possédées ou non', quiet: true }, { value: 'missing', label: 'Manquantes' }, { value: 'owned', label: 'Possédées' }];
const SORT = [{ value: 'num', label: 'Par numéro', quiet: true }, { value: 'desc', label: 'Prix ↓' }, { value: 'asc', label: 'Prix ↑' }];

/** Liste déroulante de toutes les extensions, rangées par grande série, pour changer d'extension sans revenir à la liste. */
export function setPicker(catalog, current) {
  const used = new Set(catalog.cards.map((c) => c.s));
  const sets = Object.entries(catalog.sets).filter(([id]) => used.has(id))
    .sort(([a, x], [b, y]) => (y.date ?? '').localeCompare(x.date ?? '') || a.localeCompare(b));
  const groups = Map.groupBy(sets, ([id, s]) => seriesOf(id, s.date));
  return `<select class="setpick" id="setpick" aria-label="Changer d'extension">
    ${SERIES.filter((x) => groups.has(x)).map((x) => `<optgroup label="${esc(x.name)}">
      ${groups.get(x).map(([id, s]) => `<option value="${esc(id)}"${id === current ? ' selected' : ''}>${esc(s.en ?? s.name)} (${esc(id)})</option>`).join('')}
    </optgroup>`).join('')}
  </select>`;
}

/** Anneau de progression : part des cartes possédées. */
function ring(owned, total) {
  const pct = total ? (owned / total) * 100 : 0, shown = owned && pct < 1 ? '<1' : String(Math.floor(pct));
  return `<div class="ring${owned === total ? ' full' : ''}" role="img" aria-label="${owned} cartes possédées sur ${total}">
    <svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17"/><circle class="done" cx="20" cy="20" r="17" pathLength="100" stroke-dasharray="${pct.toFixed(1)} 100"${owned ? '' : ' hidden'}/></svg>
    <b>${shown}<small>%</small></b></div>`;
}

export async function render(root, { catalog, snapshot, store, param }) {
  const setId = param;
  const set = catalog.sets[setId];
  if (!set) {
    root.innerHTML = `<p class="state">Extension inconnue (${esc(setId)}).</p><a class="btn sec" href="#/extensions">Toutes les extensions</a>`;
    return;
  }

  // Les raretés proposées sont celles qui existent dans cette extension ; aucune si elles couvrent toutes ses cartes à elles seules.
  const cards = catalog.cards.filter((c) => c.s === setId);
  const byRarity = RARITY.map((r) => ({ ...r, ids: cards.filter((c) => r.value === 'all' || c.r === r.value).map((c) => c.id) })).filter((r) => r.ids.length);
  const rarities = byRarity.some((r) => r.ids.length < cards.length) ? byRarity : [];
  const prefs = loadPrefs('set', { rarity: 'all', show: 'all', sort: 'num' });
  if (!rarities.some((r) => r.value === prefs.rarity)) prefs.rarity = 'all';
  const state = await collectionSoon(store, () => draw(), { needed: prefs.show !== 'all' });
  const panel = { open: false };
  trackPanel(root, panel);

  let limit = '';
  let expanded = false;
  function draw() {
    const { mine, owned } = state, connected = !!owned, show = connected ? prefs.show : 'all';
    const holdings = [...owned ?? []].map(([id, qty]) => ({ id_product: id, qty }));
    const info = setsOverview({ ...catalog, cards }, snapshot, holdings)[0];
    const selectedRarities = prefs.rarity === 'all' ? null : [prefs.rarity];
    const list = (mode, sort) => setCards({ cards }, snapshot, holdings, setId, { rarities: selectedRarities, show: mode, sort });
    const items = list(show, prefs.sort);
    const missing = connected ? list('missing', 'asc') : [];
    const budget = completionBudget(missing);
    const scope = byRarity.find((r) => r.value === prefs.rarity)?.label ?? 'Toutes';
    const estimate = budget.count ? formatEuro(budget.spend) : 'Prix indisponibles';
    const filters = [
      ...(connected ? [{ key: 'show', label: 'Afficher', options: SHOW, value: show }] : []),
      { key: 'sort', label: 'Trier', options: SORT, value: prefs.sort },
    ];
    const count = ({ ids }) => (connected ? `${ids.filter((id) => owned.has(id)).length}/${ids.length}` : ids.length);
    patchHtml(root, `
      <div class="set-head">
        <span data-keep="${esc(setId)}">${setImg(set, info.top, catalog.sets)}</span>
        <div class="txt">
          <h1>${esc(setId)}</h1>
          ${setPicker(catalog, setId)}
          <div class="muted">${connected ? `<b>${info.owned}/${info.total}</b> cartes` : `<b>${info.total}</b> cartes`} · complète <b>${formatEuro(info.valueCents || null)}</b></div>
          <div class="muted">${esc(seriesOf(setId, set.date).name)}${set.date ? ` · ${esc(frDate(set.date))}` : ''}</div>
        </div>
        ${connected ? ring(info.owned, info.total) : ''}
      </div>
      ${rarities.length ? `<div class="hscroll"><div class="chips" data-group="rarity">${rarities.map((r) => `<button type="button" class="chip${r.value === prefs.rarity ? ' on' : ''}" data-value="${r.value}" aria-pressed="${r.value === prefs.rarity}">${esc(r.label)} <span class="n">${count(r)}</span></button>`).join('')}</div></div>` : ''}
      ${connected ? `<section class="box" data-key="budget" aria-label="Budget de complétion">
        <div class="line"><b>${missing.length ? 'Reste à acheter' : 'Série complète ✓'} · ${scope}</b>
          ${missing.length ? `<b>${budget.unknown && budget.count ? '≥ ' : ''}${estimate}</b>` : ''}</div>
        ${missing.length ? `<div class="muted">${missing.length} manquante${missing.length > 1 ? 's' : ''}${budget.unknown ? ` · ${budget.unknown} sans prix` : ''} · hors frais</div>
          <div class="line"><button class="link" id="missing-first">Voir par prix croissant</button>
          ${budget.count ? `<button class="link" id="plan" aria-expanded="${expanded}">${expanded ? 'Fermer' : 'Mon budget'}</button>` : ''}</div>
          ${expanded && budget.count ? `<label>Budget en euros<input id="limit" type="text" maxlength="11" inputmode="decimal" placeholder="Ex. 20" value="${esc(limit)}"></label>
          <div id="affordable" aria-live="polite"></div>` : ''}` : ''}
      </section>` : ''}
      ${filterPanel(filters, { open: panel.open })}
      ${items.length
        ? `<div class="grid" data-key="grid" style="margin-top:12px">${items.map((item) => cardTile(item, { sets: catalog.sets, mine, owned })).join('')}</div>`
        : '<p class="state">Aucune carte avec ces filtres.</p>'}
      <p class="muted" style="margin-top:10px">Valeur de l’extension complète : un exemplaire de chaque carte cotée, au prix suivi (moyenne des ventes 7 j).</p>`);
    const first = root.querySelector('#missing-first');
    if (first) first.onclick = () => {
      Object.assign(prefs, { show: 'missing', sort: 'asc' });
      savePrefs('set', prefs);
      draw();
      root.querySelector('.grid')?.scrollIntoView();
    };
    const plan = root.querySelector('#plan');
    if (plan) plan.onclick = () => { expanded = !expanded; draw(); };
    const input = root.querySelector('#limit');
    if (input) {
      input.oninput = () => {
        limit = input.value;
        const out = root.querySelector('#affordable');
        const amount = limit.trim().replace(',', '.');
        if (!amount) { out.textContent = ''; return; }
        if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amount)) {
          out.textContent = 'Saisissez un montant en euros, par exemple 12,50.';
          return;
        }
        const { count, spend } = completionBudget(missing, Math.round(Number(amount) * 100));
        if (!count) { out.textContent = `Première carte cotée à ${formatEuro(missing[0].price)}`; return; }
        const preview = missing.slice(0, Math.min(count, 3));
        out.innerHTML = `<b>${count} carte${count > 1 ? 's' : ''} · ${formatEuro(spend)}</b>
          ${preview.map(({ card, price }) => `<a class="line" href="#/carte/${card.id}">
            <span>${esc(card.n)} · ${esc(displayName(card))}</span><b>${formatEuro(price)}</b></a>`).join('')}
          ${count > preview.length ? `<small>+ ${count - preview.length} autres par prix croissant</small>` : ''}`;
      };
      input.oninput();
    }
    root.querySelector('#setpick').onchange = (event) => { location.hash = `#/extension/${encodeURIComponent(event.target.value)}`; };
  }

  onChip(root, (group, value) => {
    if (!(group in prefs)) return;
    prefs[group] = value;
    savePrefs('set', prefs);
    draw();
  });
  // « Ajouter des cartes » (collection, accueil) rouvre la dernière extension où une carte a été ajoutée.
  const remember = (id) => { if (state.mine.owned.has(id)) savePrefs('quickadd', { ...loadPrefs('quickadd', {}), set: setId }); };
  wireActions(root, { mine: () => state.mine, store, cardOf: (id) => catalog.byId.get(id), onChange: (id) => { remember(id); draw(); } });
  draw();
  root._refresh = async () => {
    if (state.waiting) throw new Error('collection pas encore lue'); // app.js reprend l'écran en entier : cette lecture date d'avant le changement
    if (state.mine) await rereadMine(state.mine, store);
    draw();
  };
}
