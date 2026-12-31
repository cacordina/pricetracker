// Une extension : toutes ses cartes avec leur prix. En tête, sa progression : anneau, et compteurs par rareté qui filtrent les
// cartes. Les boutons de chaque vignette ajoutent la carte à la collection ou aux envies sans quitter l'écran.
import { formatEuro } from '../lib/format.js';
import { setsOverview, setCards, seriesOf, SERIES } from '../lib/sets.js';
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

  function draw() {
    const { mine, owned } = state, connected = !!owned, show = connected ? prefs.show : 'all';
    const holdings = [...owned ?? []].map(([id, qty]) => ({ id_product: id, qty }));
    const info = setsOverview({ ...catalog, cards }, snapshot, holdings)[0];
    const items = setCards(catalog, snapshot, holdings, setId, {
      rarities: prefs.rarity === 'all' ? null : [prefs.rarity], show, sort: prefs.sort,
    });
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
      ${filterPanel(filters, { open: panel.open })}
      ${items.length
        ? `<div class="grid" data-key="grid" style="margin-top:12px">${items.map((item) => cardTile(item, { sets: catalog.sets, mine, owned })).join('')}</div>`
        : '<p class="state">Aucune carte avec ces filtres.</p>'}
      <p class="muted" style="margin-top:10px">Valeur de l’extension complète : un exemplaire de chaque carte cotée, au prix suivi (moyenne des ventes 7 j).</p>`);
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
