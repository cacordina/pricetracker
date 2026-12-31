// Petits utilitaires d'affichage partagés par les écrans.
import { displayName, RARITY_LABEL } from './model.js';
import { formatEuro, formatPct } from './format.js';
import { imageUrls, setImageUrl } from './links.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/** Image d'une carte : essaie chaque adresse connue, puis affiche un repli. */
export function cardImg(card, sets, quality = 'low') {
  const urls = card ? imageUrls(card, sets, quality) : [];
  const label = card ? esc(displayName(card)) : 'Carte inconnue';
  if (!urls.length) return `<div class="noimg">${label}</div>`;
  return `<img src="${esc(urls[0])}" alt="${label}" loading="lazy" referrerpolicy="no-referrer" data-next="${esc(urls.slice(1).join(' '))}" onerror="imgFallback(this)">`;
}

/**
 * Grande image de la fiche, demandée en premier. En attendant qu'elle arrive, la vignette, le plus souvent déjà chargée par la
 * liste d'où l'on vient, est affichée à sa place (fond de l'image).
 */
export function cardHeroImg(card, sets) {
  const [thumb] = imageUrls(card, sets, 'low');
  const html = cardImg(card, sets, 'high');
  if (!thumb) return html;
  return html.replace('loading="lazy"', `fetchpriority="high" style="${esc(`background-image:url(${JSON.stringify(thumb)})`)}"`);
}

/** Charge d'avance les images de cartes qui vont sans doute être ouvertes (voisines de la fiche). */
export function preloadCards(cards, sets) {
  for (const quality of ['low', 'high']) for (const card of cards) {
    const [url] = imageUrls(card, sets, quality);
    if (!url) continue;
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.fetchPriority = 'low';
    img.src = url;
  }
}

/**
 * Image d'une extension : son produit scellé (display, booster) ; à défaut, ou si elle ne charge pas,
 * la carte donnée (en général la plus chère de l'extension).
 */
export function setImg(set, card, sets) {
  const urls = [setImageUrl(set), ...(card ? imageUrls(card, sets) : [])].filter(Boolean);
  const label = esc(set?.en ?? set?.name ?? '');
  if (!urls.length) return `<div class="noimg setimg" role="img" aria-label="${label}"></div>`; // le nom est déjà écrit à côté
  return `<img class="setimg" src="${esc(urls[0])}" alt="${label}" loading="lazy" referrerpolicy="no-referrer" data-next="${esc(urls.slice(1).join(' '))}" onerror="imgFallback(this)">`;
}

// Appelée quand une image ne charge pas : passe à l'adresse suivante, sinon affiche le repli.
window.imgFallback = (img) => {
  const [next, ...rest] = (img.dataset.next || '').split(' ').filter(Boolean);
  if (next) {
    img.dataset.next = rest.join(' ');
    img.src = next;
    return;
  }
  const box = document.createElement('div');
  box.className = img.classList.contains('setimg') ? 'noimg setimg' : 'noimg';
  // Image d'extension : case vide, le nom est déjà écrit à côté ; carte : son nom dans la case.
  if (img.classList.contains('setimg')) { box.setAttribute('role', 'img'); box.setAttribute('aria-label', img.alt); } else box.textContent = img.alt || 'Image indisponible';
  img.replaceWith(box);
};

/** Pastille de rareté : AR cerclée d'or, SAR en reflet holo, « secrète » discrète. */
export function rarityTag(card) {
  if (card.r === 'AR') return ' <span class="rar ar">AR</span>';
  if (card.r === 'SAR') return ' <span class="rar sar">SAR</span>';
  if (card.r === 'secret') return ' <span class="rar sec">Secrète</span>';
  if (card.r === 'promo') return ' <span class="rar sec">Promo</span>';
  return '';
}

export function pctSpan(value) {
  if (value === null || value === undefined) return '<span class="muted">—</span>';
  const cls = value > 0 ? 'up' : value < 0 ? 'down' : 'muted';
  return `<span class="${cls}">${formatPct(value)}</span>`;
}

/** Variation dans une liste : rien quand elle est nulle (un « 0,0 % » par ligne n'apprend rien). */
export const listChange = (value) => (value === 0 ? '' : pctSpan(value));

/** Onglets en haut de l'écran Explorer : Marché | Extensions. */
export function exploreTabs(active) {
  const tab = (route, label) => `<a href="#/${route}" class="${route === active ? 'on' : ''}"${route === active ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<nav class="seg" aria-label="Explorer">${tab('marche', 'Marché')}${tab('extensions', 'Extensions')}</nav>`;
}

const asMine = (holdings, wishes) => ({ owned: new Map(holdings.map((h) => [h.id_product, h.qty])), wished: new Set(wishes.map((w) => w.id_product)), targets: new Map(wishes.map((w) => [w.id_product, w.target_cents ?? null])) });

/**
 * Ce que l'utilisateur possède et convoite, pour le signaler dans les listes : { owned: Map id → quantité,
 * wished: Set id, targets: Map id → prix cible (centimes ou null) }. null hors connexion ou si le service ne répond pas : les listes s'affichent sans.
 */
export async function loadMine(store) {
  try {
    const [holdings, wishes] = await Promise.all([store.listHoldings(), store.listWishes()]);
    return asMine(holdings, wishes);
  } catch {
    return null;
  }
}

/**
 * La même chose pour une liste qui se passe de la collection : si elle n'arrive pas en `waitMs`, rend null pour afficher la liste
 * sans attendre, puis `onLate(mine)` quand elle est là. `required` : l'écran en a besoin (filtre « possédées »), attendre.
 */
export async function mineSoon(store, onLate, { waitMs = 300, required = false } = {}) {
  const loading = loadMine(store);
  if (required) return loading;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, 'late'); });
  const first = await Promise.race([loading, late]);
  clearTimeout(timer);
  if (first !== 'late') return first;
  loading.then((mine) => { if (mine) onLate(mine); });
  return null;
}

/**
 * Collection et envies pour un écran qui en montre l'état (accueil, extensions, album, collection, envies), sans le bloquer : si elles n'arrivent pas
 * en `waitMs`, l'écran s'affiche avec la dernière copie de l'appareil, puis `onFresh()` est appelé quand elles sont lues.
 * Rend { holdings, wishes, owned, mine, waiting, error }, tenu à jour : `holdings` et `owned` (Map id → quantité) sont null si rien n'est
 * connu ; `mine` (boutons des cartes, voir loadMine) reste null tant que seule la copie, peut-être ancienne, est connue.
 * `needed` : l'écran n'a pas de sens sans collection (filtre « manquantes »), attendre s'il n'y a pas de copie.
 */
export async function collectionSoon(store, onFresh, { waitMs = 300, needed = false } = {}) {
  const state = {
    holdings: null, wishes: [], mine: null, waiting: false, error: null,
    get owned() { return this.mine?.owned ?? (this.holdings && asMine(this.holdings, []).owned); },
  };
  let read = false;
  const loading = Promise.all([store.listHoldings(), store.listWishes()]).catch((error) => { state.error = error; }).then((answer) => { // rien : non connecté, ou panne
    const [holdings, wishes] = answer ?? [null, []];
    Object.assign(state, { holdings, wishes, mine: holdings && asMine(holdings, wishes), waiting: false });
    read = true;
  });
  let timer;
  await Promise.race([loading, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  clearTimeout(timer);
  if (read) return state;
  const copy = store.lastKnown();
  if (!copy && needed) { await loading; return state; }
  Object.assign(state, copy, { waiting: true });
  loading.then(onFresh);
  return state;
}

/**
 * Ce que rend loadMine, pour un écran qui reste ouvert longtemps (live, bulle) : `refresh()`, appelé à chaque carte montrée, relit la
 * collection si la dernière lecture a plus de `maxAgeMs`, et `onChange` est appelé si elle a changé. Une lecture qui échoue
 * garde ce qui était connu. `edited()` : `value` vient d'être modifié sur place, une lecture partie avant est ignorée.
 */
export async function followMine(store, onChange, { maxAgeMs = 60000, now = () => performance.now() } = {}) {
  const print = (mine) => mine && JSON.stringify([[...mine.owned], [...mine.wished]]);
  let readAt = now(), reading = false, edits = 0;
  const mine = {
    value: await loadMine(store),
    edited() { edits += 1; },
    async refresh() {
      if (reading || now() - readAt < maxAgeMs) return;
      reading = true;
      const before = edits;
      const next = await loadMine(store);
      reading = false;
      readAt = now();
      if (!next || edits !== before || print(next) === print(mine.value)) return;
      mine.value = next;
      onChange();
    },
  };
  return mine;
}

/** Filtre « possédées ou non » : choix proposés, et filtre correspondant (null : pas de filtre). */
export const OWN_CHIPS = [{ value: 'all', label: 'Possédées ou non', quiet: true }, { value: 'owned', label: 'Possédées' }, { value: 'missing', label: 'Non possédées' }];
export function ownFilter(mine, value) {
  if (!mine) return null;
  if (value === 'owned') return (card) => mine.owned.has(card.id);
  if (value === 'missing') return (card) => !mine.owned.has(card.id);
  return null;
}

/** Prix maximum : choix proposés (0 = pas de plafond) ; en euros. */
export const MAX_CHIPS = [{ value: '0', label: 'Pas de maximum', quiet: true }, ...[20, 50, 100, 200].map((v) => ({ value: String(v), label: `≤ ${v} €` }))];
export const maxCents = (euros) => (euros > 0 ? euros * 100 : null);

/** Pastilles « possédée ×N » et « envie » d'une carte (rien sans `mine`, voir loadMine). */
export function mineTags(id, mine) {
  if (!mine) return '';
  const qty = mine.owned.get(id) ?? 0;
  return [
    qty ? `<span class="mine own" title="Dans ma collection" aria-label="Dans ma collection${qty > 1 ? `, ${qty} exemplaires` : ''}">✓${qty > 1 ? ` ×${qty}` : ''}</span>` : '',
    mine.wished.has(id) ? '<span class="mine wish" title="Dans mes envies" aria-label="Dans mes envies">★</span>' : '',
  ].join('');
}

/**
 * Ligne d'une carte (liste du marché, recherche, envies) : image, nom, extension · numéro, prix et variation.
 * `sub` est du texte, échappé ici ; `tagsHtml` est du HTML déjà construit (pastilles), à ne remplir qu'avec
 * des valeurs sûres. `mine` (voir loadMine) ajoute les pastilles « possédée » et « envie » ; `acts` : les boutons
 * « envie » et « je l'ai » de la carte à la place (voir actions.js).
 */
export function cardRow(card, sets, { trend, change, sub = '', tagsHtml = '', mine = null, acts = '' }) {
  return `<a class="row" data-key="${card.id}" href="#/carte/${card.id}">
    ${cardImg(card, sets)}
    <div class="name"><b>${esc(displayName(card))}</b>
      <div class="muted">${esc(card.s)} ${esc(card.n)}${rarityTag(card)} ${mineTags(card.id, mine)} ${tagsHtml}</div>
      ${sub ? `<div class="muted">${esc(sub)}</div>` : ''}</div>
    <div class="price">${formatEuro(trend)}<div>${listChange(change)}</div></div>${acts}
  </a>`;
}

/** Groupe de puces ; `options` = [{ value, label }], `selected` = valeur ou tableau de valeurs. */
export function chips(name, options, selected) {
  const on = (v) => (Array.isArray(selected) ? selected.includes(v) : selected === v);
  return `<div class="chips" data-group="${name}">${options.map((o) =>
    `<button type="button" class="chip${on(o.value) ? ' on' : ''}" data-value="${esc(o.value)}" aria-pressed="${on(o.value)}">${esc(o.label)}</button>`).join('')}</div>`;
}

/** Appelle `handler(groupe, valeur)` quand une puce est touchée. */
export function onChip(root, handler) {
  root.addEventListener('click', (event) => {
    const chip = event.target.closest('button.chip');
    const group = chip?.closest('[data-group]');
    if (group) handler(group.dataset.group, chip.dataset.value);
  });
}

export const RANGES = [{ value: '7', label: '7 j' }, { value: '30', label: '30 j' }, { value: '90', label: '90 j' }, { value: 'all', label: 'Tout' }];

/** Préférences d'affichage par appareil ; le site doit fonctionner sans. */
export function loadPrefs(key, defaults) {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
  } catch {
    return { ...defaults };
  }
}
export function savePrefs(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* stockage indisponible : tant pis */ }
}

/** Écran affiché quand collection ou envies ne sont pas accessibles. */
export function storeProblem(error) {
  if (error?.code === 'auth') {
    return `<p class="state">Connexion requise pour voir cette page.</p><a class="btn" href="#/connexion">Se connecter</a>`;
  }
  if (error?.code === 'config') {
    return `<p class="state">${esc(error.message)}<br>Le marché, la recherche et les fiches fonctionnent déjà.</p>
      <button class="btn sec" onclick="location.reload()">Recharger la page</button>`;
  }
  return `<p class="state">Service indisponible, réessayez.</p><button class="btn sec" onclick="location.reload()">Réessayer</button>`;
}
