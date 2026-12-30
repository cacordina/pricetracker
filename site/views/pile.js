// Pile de la rafale, commune au scanner du site (scan.js) et à celui de l'application (natif.js) : cartes prises l'une après l'autre,
// corrigées, comptées, puis ajoutées d'un coup à la collection. Gardée sur l'appareil (aller voir une fiche, app fermée par le téléphone…).
import { pushToPile, pileTotal, savePileTo } from '../lib/scan.js';
import { displayName } from '../lib/model.js';
import { formatEuro } from '../lib/format.js';
import { cardImg, esc } from '../lib/ui.js';

const PILE_KEY = 'carnet:scanpile';
const ALTERNATIVES = 2; // autres possibilités gardées pour chaque carte

function load(catalog) {
  try {
    const pile = JSON.parse(localStorage.getItem(PILE_KEY) ?? '[]');
    return Array.isArray(pile) ? pile.filter((e) => catalog.byId.has(e.id) && e.qty > 0) : [];
  } catch {
    return [];
  }
}

/**
 * `box` : où l'afficher ; `price(card)` ; `owned()` : Map des quantités possédées ; `connected()` ; `active()` : la pile est-elle à l'écran ?
 * `onClear` : pile vidée, ou enregistrée en entier.
 */
export function createPile({ box, catalog, price, store, owned, connected, active, onClear = () => {} }) {
  const pile = load(catalog); // [{ id, qty, others: [id], check }], la dernière carte prise en tête
  let saving = false; // en cours d'enregistrement
  let openEntry = null; // entrée dont on affiche les autres possibilités
  const save = () => { try { localStorage.setItem(PILE_KEY, JSON.stringify(pile)); } catch { /* stockage bloqué : la pile vit le temps de l'écran */ } };

  /** Après un changement de carte, une entrée qui en double une autre s'y ajoute. */
  function mergeDuplicate(entry) {
    const twin = pile.find((e) => e !== entry && e.id === entry.id);
    if (!twin) return;
    twin.qty += entry.qty;
    pile.splice(pile.indexOf(entry), 1);
  }

  function draw(message = '') {
    const total = pileTotal(pile, (id) => price(catalog.byId.get(id)));
    const hint = '<div class="muted" style="text-align:center">Présentez les cartes l’une après l’autre dans le cadre : chacune rejoint la pile, sans rien toucher. Deux fois la même carte de suite : touchez + dans la pile.</div>';
    if (!pile.length) {
      box.innerHTML = `${message ? `<div class="banner">${esc(message)}</div>` : ''}${hint}`;
      return;
    }
    const rows = pile.map((entry) => {
      const card = catalog.byId.get(entry.id);
      const have = owned().get(entry.id) ?? 0;
      const status = entry.check === 'checking' ? '' : entry.check === 'corrected' ? ' · <span class="up">corrigée</span>' : entry.check === 'confirmed' ? ' · <span class="up">✓ n°</span>' : '';
      const alternatives = openEntry === entry && entry.others.length ? `<div class="grid pile-alts">${entry.others.map((id) => {
        const c = catalog.byId.get(id);
        return c ? `<button type="button" class="tile choice" data-act="swap" data-of="${entry.id}" data-id="${id}">
          ${cardImg(c, catalog.sets)}<div class="muted"><b>${esc(c.s)} ${esc(c.n)}</b></div><div class="muted">${formatEuro(price(c))}</div></button>` : '';
      }).join('')}</div>` : '';
      return `<div class="row pile-row">
        ${cardImg(card, catalog.sets)}
        <div class="name"><b>${esc(displayName(card))}</b>
          <div class="muted">${esc(card.s)} ${esc(card.n)}${status}${have ? ` · déjà ×${have}` : ''}</div>
          ${entry.others.length ? `<button type="button" class="link" data-act="alts" data-of="${entry.id}">${openEntry === entry ? 'Masquer' : 'Pas la bonne ?'}</button>` : ''}</div>
        <div class="price">${formatEuro(price(card) === null ? null : price(card) * entry.qty)}
          <span class="stepper"><button type="button" data-act="less" data-of="${entry.id}" aria-label="Un exemplaire de moins">−</button><b>${entry.qty}</b><button type="button" data-act="more" data-of="${entry.id}" aria-label="Un exemplaire de plus">+</button></span></div>
      </div>${alternatives}`;
    }).join('');
    box.innerHTML = `
      <div class="pile-head"><span><b>${total.count} carte${total.count > 1 ? 's' : ''}</b> · ${formatEuro(total.cents)}${total.unpriced ? ` <span class="muted">(${total.unpriced} sans prix)</span>` : ''}</span>
        <button type="button" class="link" data-act="clear">Vider la pile</button></div>
      ${message ? `<div class="banner">${esc(message)}</div>` : ''}
      ${rows}
      ${connected()
        ? `<button type="button" class="btn" data-act="addall"${saving ? ' disabled' : ''}>${saving ? 'Enregistrement…' : 'Tout ajouter à ma collection'}</button>`
        : '<a class="btn" href="#/connexion">Se connecter pour ajouter la pile à ma collection</a>'}
      ${hint}`;
  }

  /** Ajoute toute la pile à la collection ; en cas d'échec, ce qui n'est pas enregistré reste dans la pile. */
  async function addAll() {
    if (saving) return;
    saving = true;
    draw();
    const { saved, error } = await savePileTo(pile, store, (id, qty) => { owned().set(id, qty); save(); });
    saving = false;
    save();
    if (!pile.length) onClear();
    if (!active()) return;
    if (error) {
      draw(`Non enregistré : ${error.message}. Les cartes restantes sont toujours dans la pile.`);
      return;
    }
    const done = pileTotal(saved, (id) => price(catalog.byId.get(id)));
    draw(`✓ ${done.count} carte${done.count > 1 ? 's' : ''} ajoutée${done.count > 1 ? 's' : ''} à votre collection (${formatEuro(done.cents)}).`);
  }

  return {
    draw,
    /** Une carte prise : son entrée dans la pile. */
    take(card, others, check) {
      const entry = pushToPile(pile, { id: card.id, others: others.slice(0, ALTERNATIVES).map((c) => c.id), check });
      save();
      draw();
      return entry;
    },
    /** L'entrée est-elle encore telle que la machine l'a mise (ni retirée, ni choisie à la main) ? */
    untouched: (entry) => pile.includes(entry) && !entry.picked,
    /** Numéro lu (voir checkWithNumber) : confirme l'entrée ou la corrige ; renvoie vrai si la carte change. */
    checked(entry, { ids: [id, ...others], status }) {
      const corrected = id !== entry.id;
      entry.check = status;
      if (corrected) {
        entry.others = [entry.id, ...others.filter((o) => o !== entry.id)].slice(0, ALTERNATIVES);
        entry.id = id;
        mergeDuplicate(entry);
      }
      save();
      if (active()) draw();
      return corrected;
    },
    /** Un bouton de la pile a été touché (`data` : son dataset) ; faux si ce n'en est pas un. */
    act(data) {
      const { act } = data, entry = pile.find((e) => e.id === Number(data.of)); // par carte : la pile a pu avancer pendant l'appui
      if (act === 'addall') { addAll(); return true; }
      if (act === 'clear') { pile.length = 0; onClear(); } else if (!entry || !['more', 'less', 'alts', 'swap'].includes(act)) return false;
      if (act === 'more' || act === 'less') {
        entry.qty += act === 'more' ? 1 : -1;
        if (entry.qty <= 0) pile.splice(pile.indexOf(entry), 1);
      }
      if (act === 'alts') openEntry = openEntry === entry ? null : entry;
      if (act === 'swap') {
        const id = Number(data.id);
        entry.others = [entry.id, ...entry.others.filter((o) => o !== id)];
        entry.id = id;
        entry.picked = true;
        entry.check = null;
        openEntry = null;
        mergeDuplicate(entry);
      }
      save();
      draw();
      return true;
    },
  };
}
