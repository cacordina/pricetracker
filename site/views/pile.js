// Pile de la rafale, commune au scanner du site (scan.js) et à celui de l'application (natif.js) : cartes prises l'une après l'autre,
// corrigées, comptées, puis ajoutées d'un coup à la collection. Gardée sur l'appareil (aller voir une fiche, app fermée par le téléphone…).
import { pushToPile, pileTotal, savePileTo, ownedNow } from '../lib/scan.js';
import { displayName } from '../lib/model.js';
import { lotSummary, lotOffer, needsReview } from '../lib/lot.js';
import { formatEuro, formatPct } from '../lib/format.js';
import { cardImg, esc } from '../lib/ui.js';
import { toast } from '../lib/toast.js';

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
 * `onClear` : pile vidée, ou enregistrée en entier ; `onChange` : pile redessinée.
 */
export function createPile({ box, catalog, price, store, owned, connected, active, onClear = () => {}, onChange = () => {} }) {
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

  // Garder le champ et le clavier ouverts même pendant les corrections OCR.
  const panel = document.createElement('details');
  panel.className = 'box';
  panel.innerHTML = `<summary>Analyser le lot</summary>
    <div class="lot-counts"></div>
    <label class="line">Prix demandé (€) <input class="small" type="text" inputmode="decimal" maxlength="11" placeholder="0,00"></label>
    <div class="lot-gap" aria-live="polite"></div>
    <small class="muted">Cote Cardmarket hors frais. Le prix de revente dépend de l’état.</small>`;
  const offer = panel.querySelector('input');
  const list = document.createElement('div');
  const headline = document.createElement('div');
  headline.className = 'pile-head';
  let reviewing = false;

  function drawAnalysis({ total, distinct, duplicates }) {
    const label = connected() ? 'Nouvelles références' : 'Références distinctes';
    panel.querySelector('.lot-counts').innerHTML = `<div class="line">${label}<b>${distinct}</b></div>
      <div class="line">${duplicates.count} doublon${duplicates.count > 1 ? 's' : ''}${connected() ? '' : ' dans le lot'}<b>${formatEuro(duplicates.unpriced ? null : duplicates.cents)}</b></div>`;
    offer.oninput = () => {
      const out = panel.querySelector('.lot-gap');
      const result = lotOffer(total, offer.value);
      if (!offer.value.trim()) out.textContent = '';
      else if (!result) out.textContent = 'Montant attendu en euros, par exemple 12,50.';
      else if (result.gap === null) out.textContent = 'Écart indisponible · lot partiellement coté.';
      else out.textContent = `Écart · ${formatEuro(result.gap)}${result.pct === null ? '' : ` (${formatPct(result.pct)} du prix demandé)`}`;
    };
    offer.oninput();
  }

  function draw(message = '') { drawBox(message); onChange(); }
  function drawBox(message) {
    const analysis = lotSummary(pile, (id) => price(catalog.byId.get(id)), connected() ? owned() : null);
    const { total } = analysis;
    const hint = '<div class="muted" style="text-align:center">Présentez les cartes l’une après l’autre dans le cadre : chacune rejoint la pile, sans rien toucher. Deux fois la même carte de suite : touchez + dans la pile.</div>';
    if (!pile.length) {
      reviewing = false;
      offer.value = '';
      panel.open = false;
      box.innerHTML = `${message ? `<div class="banner">${esc(message)}</div>` : ''}${hint}`;
      return;
    }
    if (panel.parentNode !== box) box.replaceChildren(headline, panel, list);
    drawAnalysis(analysis);
    const pending = pile.filter(needsReview);
    if (!pending.length) reviewing = false;
    const rows = (reviewing ? pending : pile).map((entry) => {
      const card = catalog.byId.get(entry.id);
      const have = owned().get(entry.id) ?? 0;
      const status = entry.picked ? ' · validée' : entry.check === 'corrected' ? ' · <span class="up">corrigée</span>'
        : entry.check === 'confirmed' ? ' · <span class="up">✓ n°</span>' : ' · À vérifier';
      const alternatives = openEntry === entry && entry.others.length ? `<div class="grid pile-alts">${entry.others.map((id) => {
        const c = catalog.byId.get(id);
        return c ? `<button type="button" class="tile choice" data-act="swap" data-of="${entry.id}" data-id="${id}">
          ${cardImg(c, catalog.sets)}<div class="muted"><b>${esc(c.s)} ${esc(c.n)}</b></div><div class="muted">${formatEuro(price(c))}</div></button>` : '';
      }).join('')}</div>` : '';
      return `<div class="row pile-row">
        ${cardImg(card, catalog.sets)}
        <div class="name"><b>${esc(displayName(card))}</b>
          <div class="muted">${esc(card.s)} ${esc(card.n)}${status}${have ? ` · déjà ×${have}` : ''}</div>
          ${needsReview(entry) ? `<button type="button" class="link" data-act="confirm" data-of="${entry.id}">Valider</button> ` : ''}
          ${entry.others.length ? `<button type="button" class="link" data-act="alts" data-of="${entry.id}">${openEntry === entry ? 'Masquer' : 'Pas la bonne ?'}</button>` : ''}</div>
        <div class="price">${formatEuro(price(card) === null ? null : price(card) * entry.qty)}
          <span class="stepper"><button type="button" data-act="less" data-of="${entry.id}" aria-label="Un exemplaire de moins">−</button><b>${entry.qty}</b><button type="button" data-act="more" data-of="${entry.id}" aria-label="Un exemplaire de plus">+</button></span></div>
      </div>${alternatives}`;
    }).join('');
    headline.innerHTML = `<span><b>${total.count} carte${total.count > 1 ? 's' : ''}</b> · ${formatEuro(total.unpriced === total.count ? null : total.cents)}${total.unpriced ? ` <span class="muted">(${total.unpriced} sans prix)</span>` : ''}</span>
        <button type="button" class="link" data-act="clear">Vider la pile</button>`;
    list.innerHTML = `
      ${pending.length ? `<button class="link" data-act="review" aria-pressed="${reviewing}">${reviewing ? 'Revoir toute la pile' : `À vérifier · ${pending.length}`}</button>` : ''}
      ${message ? `<div class="banner">${esc(message)}</div>` : ''}
      ${rows}
      ${reviewing ? '' : connected()
        ? `<button type="button" class="btn" data-act="addall"${saving ? ' disabled' : ''}>${saving ? 'Enregistrement…' : 'Tout ajouter à ma collection'}</button>`
        : '<a class="btn" href="#/connexion">Se connecter pour ajouter la pile à ma collection</a>'}
      ${hint}`;
  }

  /** Remet des cartes dans la pile, en bas ; celles déjà reprises entre-temps s'y ajoutent. */
  function putBack(entries) {
    for (const entry of entries) {
      const twin = pile.find((e) => e.id === entry.id);
      if (twin) twin.qty += entry.qty; else pile.push({ ...entry });
    }
    save();
    if (active()) draw();
  }

  /** Défait un ajout à la collection : les exemplaires ajoutés en sortent et reviennent dans la pile. */
  async function takeOut(entries) {
    const back = [];
    try {
      const now = await ownedNow(store);
      for (const entry of entries) {
        const next = Math.max(0, (now.get(entry.id) ?? 0) - entry.qty);
        await store.setHolding(entry.id, next);
        owned().set(entry.id, next);
        back.push(entry);
      }
    } catch (error) { toast(`Non annulé : ${error.message}`, { error: true }); }
    putBack(back);
  }

  /** Ajoute à la collection toute la pile, ou une seule carte (`only`) ; en cas d'échec, ce qui n'est pas enregistré reste dans la pile. */
  let queue = Promise.resolve(); // un ajout à la fois : deux cartes touchées à la suite comptent toutes les deux
  function add(only = null) {
    if (saving && !only) return;
    queue = queue.then(() => addNow(only));
  }
  async function addNow(only) {
    if (only && !pile.includes(only)) return;
    saving = true;
    const before = pile.map((e) => ({ ...e }));
    const batch = only ? [only] : pile;
    if (only) pile.splice(pile.indexOf(only), 1); // sortie avant l'envoi, comme savePileTo : reprise pendant ce temps, elle forme une nouvelle entrée
    draw();
    const { saved, error } = await savePileTo(batch, store, (id, qty) => { owned().set(id, qty); save(); });
    if (only) putBack(batch);
    saving = false;
    save();
    if (!pile.length) onClear();
    if (!active()) return;
    if (error) {
      draw(`Non enregistré : ${error.message}. Les cartes restantes sont toujours dans la pile.`);
      return;
    }
    const done = pileTotal(saved, (id) => price(catalog.byId.get(id)));
    const entries = saved.map(({ id, qty }) => ({ ...before.find((e) => e.id === id), id, qty }));
    draw();
    toast(only ? `✓ ${displayName(catalog.byId.get(only.id))} ajoutée à votre collection`
      : `✓ ${done.count} carte${done.count > 1 ? 's' : ''} ajoutée${done.count > 1 ? 's' : ''} à votre collection (${formatEuro(done.cents)})`, { undo: () => takeOut(entries) });
  }

  return {
    draw,
    entries: () => pile,
    total: () => pileTotal(pile, (id) => price(catalog.byId.get(id))),
    saving: () => saving,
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
      if (act === 'review') { reviewing = !reviewing; draw(); return true; }
      if (act === 'confirm' && entry) {
        entry.picked = true;
        entry.check = null;
        openEntry = null;
        save();
        draw();
        return true;
      }
      if (act === 'addall') { add(); return true; }
      if (act === 'clear') {
        const gone = pile.splice(0), { count } = pileTotal(gone, () => null);
        onClear();
        toast(`Pile vidée (${count} carte${count > 1 ? 's' : ''})`, { undo: () => putBack(gone) });
      } else if (!entry || !['more', 'less', 'alts', 'swap', 'drop', 'addone'].includes(act)) return false;
      if (act === 'addone') { add(entry); return true; }
      if (act === 'drop') {
        pile.splice(pile.indexOf(entry), 1);
        toast(`${displayName(catalog.byId.get(entry.id))} retirée de la pile`, { undo: () => putBack([entry]) });
      }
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
