// Deux boutons posés sur chaque carte, dans toutes les listes et mosaïques : envie, et « je l'ai ». Un toucher suffit, et se
// défait avec « Annuler » pendant quelques secondes. Carte déjà possédée : le bouton ouvre la feuille d'ajout rapide
// (quantité, achat), pour ne rien retirer par erreur.
import { displayName } from './model.js';
import { formatEuro } from './format.js';
import { esc } from './ui.js';
import { toast } from './toast.js';

const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 4 2.4 5 5.4.7-4 3.800 1 5.400L12 16.3 7.2 18.9l1-5.4-4-3.800 5.400-.700z"/></svg>';
const PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>';

function buttons(card, mine) {
  const qty = mine.owned.get(card.id) ?? 0, wished = mine.wished.has(card.id), name = esc(displayName(card));
  return `<button type="button" class="act wish${wished ? ' on' : ''}" data-do="wish" aria-pressed="${wished}" aria-label="${wished ? `Retirer ${name} de mes envies` : `Ajouter ${name} à mes envies`}">${STAR}</button>
    <button type="button" class="act own${qty ? ' on' : ''}" data-do="own" aria-label="${qty ? `${name}, ${qty} dans ma collection : modifier` : `Ajouter ${name} à ma collection`}">${qty > 1 ? `<b>×${qty}</b>` : qty ? CHECK : PLUS}</button>`;
}

/** Les deux boutons d'une carte ; rien hors connexion (`mine` null, voir loadMine). */
export const actionButtons = (card, mine) => (mine ? `<span class="acts" data-of="${card.id}">${buttons(card, mine)}</span>` : '');

/**
 * Une valeur par carte, enregistrée après chaque changement : `show(id, value)` l'affiche tout de suite, `send(id, value)` l'enregistre.
 * Un enregistrement à la fois par carte : envoyés ensemble, deux appuis rapides pourraient arriver dans le désordre.
 * En cas d'échec, la valeur vraiment enregistrée est remise et `failed(error)` appelé.
 */
export function saver({ read, show, send, failed }) {
  const saving = new Set();
  return async function change(id, next) {
    let saved = read(id);
    show(id, next);
    if (saving.has(id)) return; // la boucle déjà en cours enverra cette valeur
    saving.add(id);
    try {
      while (read(id) !== saved) {
        const sent = read(id);
        await send(id, sent);
        saved = sent;
      }
    } catch (error) {
      show(id, saved);
      failed(error);
    } finally {
      saving.delete(id);
    }
  };
}

/**
 * Branche les boutons de `root`. `mine()` : { owned, wished, targets } (voir loadMine), tenu à jour ici ; `cardOf(id)`.
 * L'écran est mis à jour sur place ; `onChange(id)` suit chaque changement, pour les compteurs et les filtres.
 */
export function wireActions(root, { mine, store, cardOf, onChange = () => {} }) {
  function redraw(id) {
    const card = cardOf(id);
    for (const box of root.querySelectorAll(`.acts[data-of="${id}"]`)) {
      box.innerHTML = buttons(card, mine());
      box.closest('.tile.pick')?.classList.toggle('owned', mine().owned.has(id));
    }
    onChange(id);
  }
  const failed = (error) => toast(`Non enregistré : ${error.message}`, { error: true });
  const setQty = saver({
    read: (id) => mine().owned.get(id) ?? 0,
    show(id, qty) { qty > 0 ? mine().owned.set(id, qty) : mine().owned.delete(id); redraw(id); },
    send: (id, qty) => store.setHolding(id, qty),
    failed,
  });
  // Une envie : son prix cible, null sans cible, undefined si la carte n'est pas dans les envies.
  const setWish = saver({
    read: (id) => (mine().wished.has(id) ? mine().targets.get(id) ?? null : undefined),
    show(id, target) {
      if (target === undefined) { mine().wished.delete(id); mine().targets.delete(id); } else { mine().wished.add(id); mine().targets.set(id, target); }
      redraw(id);
    },
    async send(id, target) {
      await (target === undefined ? store.removeWish(id) : store.setWish(id, target));
      window.dispatchEvent(new Event('wishes-changed'));
    },
    failed,
  });
  // Prix cibles des envies retirées sur cet écran : une étoile touchée deux fois, même sans « Annuler », garde sa cible.
  const dropped = new Map();
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-do]');
    if (!button || !mine()) return;
    event.preventDefault(); // la vignette est un lien vers la fiche
    const id = Number(button.closest('.acts').dataset.of), name = displayName(cardOf(id));
    if (button.dataset.do === 'wish') {
      const { wished, targets } = mine(), before = wished.has(id) ? targets.get(id) ?? null : undefined;
      const adding = before === undefined, target = adding ? dropped.get(id) ?? null : undefined;
      dropped.delete(id);
      if (before) dropped.set(id, before);
      setWish(id, target);
      const added = target ? `${name} remise dans vos envies, cible ${formatEuro(target)}` : `${name} ajoutée à vos envies`;
      toast(adding ? added : `${name} retirée de vos envies`, {
        undo() {
          if (target) dropped.set(id, target); // retirée de nouveau : sa cible reste connue
          setWish(id, before);
        },
      });
    } else if (mine().owned.has(id)) {
      window.dispatchEvent(new CustomEvent('card-sheet', { detail: id }));
    } else {
      setQty(id, 1);
      toast(`${name} ajoutée à votre collection`, { undo: () => setQty(id, 0) });
    }
  });
}
