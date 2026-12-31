// Bloc « ma collection / mes envies » d'une carte : quantité, prix et date d'achat, envie et prix cible.
// Sur la fiche carte, et dans la feuille d'ajout rapide (appui long sur une carte dans une liste).
import { formatEuro, formatPct, localDay } from './format.js';
import { esc } from './ui.js';

/** Saisie que le champ ne sait pas lire (« 12 € », date incomplète) : il se dit alors vide, ce qui effacerait la valeur enregistrée. */
const unreadable = (input) => Boolean(input.validity?.badInput);

/**
 * Remplit `box` ; n'empêche jamais l'affichage de ce qui l'entoure. `trend` : prix suivi de la carte (centimes),
 * pour la plus-value. `onChange` est appelé après chaque enregistrement réussi.
 */
export async function renderMine(box, id, store, trend, { onChange = () => {} } = {}) {
  if (!store.isConfigured()) return;
  if (!(await store.getSession())) {
    box.innerHTML = '<a class="btn sec" href="#/connexion">Se connecter pour l’ajouter à ma collection ou à mes envies</a>';
    return;
  }
  let qty = 0;
  let paid = null;   // prix d'achat par exemplaire, en centimes
  let bought = null; // date d'achat "AAAA-MM-JJ"
  let wish = null;
  try {
    const [holdings, wishes] = await Promise.all([store.listHoldings(), store.listWishes()]);
    const holding = holdings.find((h) => h.id_product === id);
    qty = holding?.qty ?? 0;
    paid = holding?.paid_cents ?? null;
    bought = holding?.bought_on ?? null;
    wish = wishes.find((w) => w.id_product === id) ?? null;
  } catch (err) {
    box.innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }

  /** Prix et date d'achat : une ligne qui les résume, dépliée pour les saisir. */
  function purchaseBlock(open) {
    const gain = paid !== null && trend !== null ? (trend - paid) * qty : null;
    const known = [paid !== null ? `Payé ${formatEuro(paid)}${qty > 1 ? ' pièce' : ''}` : '', bought ? new Date(`${bought}T12:00:00`).toLocaleDateString('fr-FR') : ''].filter(Boolean).join(' · ');
    return `<details class="fold" id="buying"${open ? ' open' : ''}>
      <summary><span>${known || '+ Prix, date d’achat'}</span>
        ${gain !== null ? `<span class="${gain >= 0 ? 'up' : 'down'}">${gain >= 0 ? '+' : ''}${formatEuro(gain)}${paid ? ` (${formatPct(((trend - paid) / paid) * 100)})` : ''}</span>` : ''}</summary>
      <div class="line" style="margin-top:4px">
        <span class="muted">Prix d’achat</span>
        <span class="muted"><input class="small" type="number" id="paid" inputmode="decimal" min="0" step="0.01" placeholder="—" value="${paid !== null ? (paid / 100).toFixed(2) : ''}" aria-label="Prix d’achat par exemplaire en euros"> €</span>
      </div>
      <div class="line" style="margin-top:8px">
        <span class="muted">Date d’achat</span>
        <input class="small date" type="date" id="bought" max="${localDay()}" value="${esc(bought ?? '')}" aria-label="Date d’achat">
      </div>
      <div class="line" style="margin-top:8px">
        <button type="button" class="link" data-act="purchase">Enregistrer l’achat</button>
      </div>
      ${qty > 1 ? '<div class="muted" style="margin-top:4px">Prix par exemplaire ; s’ils n’ont pas coûté pareil, indiquez la moyenne.</div>' : ''}
    </details>`;
  }

  /** Redessine le bloc. Une saisie pas encore enregistrée est gardée, sauf dans les champs `saved`, qui viennent de l'être. */
  function draw(message = '', saved = []) {
    const drafts = ['paid', 'bought', 'target'].filter((name) => !saved.includes(name))
      .map((name) => [name, box.querySelector(`#${name}`)])
      .filter(([, input]) => input && !unreadable(input) && input.value !== input.defaultValue)
      .map(([name, input]) => [name, input.value]);
    const open = box.querySelector('#buying')?.open && !saved.includes('paid'); // replié une fois enregistré
    box.innerHTML = `
      <div class="box"><div class="line">
        <span>${qty ? '✓ Dans ma collection' : 'Dans ma collection'}</span>
        <span class="stepper"><button type="button" data-act="minus" aria-label="Retirer un exemplaire" ${qty ? '' : 'disabled'}>−</button>
          <b>${qty}</b><button type="button" data-act="plus" aria-label="Ajouter un exemplaire">+</button></span>
      </div>
      ${qty ? purchaseBlock(open) : ''}</div>
      <div class="box"><div class="line">
        <span>${wish ? '★ Dans mes envies' : 'Mes envies'}</span>
        <span class="muted">prix cible <input class="small" type="number" id="target" inputmode="decimal" min="0" step="0.01" placeholder="—" value="${wish?.target_cents ? (wish.target_cents / 100).toFixed(2) : ''}" aria-label="Prix cible en euros"> €</span>
      </div>
      <div class="line" style="margin-top:8px">
        <button type="button" class="link" data-act="wish">${wish ? 'Mettre à jour la cible' : 'Ajouter à mes envies'}</button>
        ${wish ? '<button type="button" class="link" data-act="unwish">Retirer de mes envies</button>' : ''}
      </div></div>
      ${message ? `<p class="error">${esc(message)}</p>` : ''}`;
    for (const [name, value] of drafts) {
      const input = box.querySelector(`#${name}`);
      if (input) input.value = value;
    }
  }

  /** Montant saisi en centimes ; null : champ vide ; NaN : illisible. */
  const centsOf = (selector) => {
    const input = box.querySelector(selector);
    if (unreadable(input)) return NaN;
    const raw = input.value.trim().replace(',', '.');
    return raw === '' ? null : Math.round(Number(raw) * 100);
  };

  /** L'enregistrement demandé par un bouton (une fonction qui rend les champs enregistrés), ou null si la saisie est refusée. */
  function saveFor(act) {
    if (act === 'plus' || act === 'minus') {
      return async () => {
        const next = Math.max(0, qty + (act === 'plus' ? 1 : -1)); // lue ici : les appuis précédents sont déjà enregistrés
        if (next === qty) return [];
        const back = await store.setHolding(id, next);
        qty = next;
        if (!next) { paid = null; bought = null; } // la ligne est supprimée avec ses infos d’achat
        else if (back) { paid = back.paid_cents; bought = back.bought_on; } // remise juste après : l’achat revient avec elle
        return [];
      };
    }
    if (act === 'purchase') {
      const cents = centsOf('#paid');
      if (cents !== null && !(cents >= 0)) { draw('Le prix d’achat doit être un montant positif, par exemple 12,50.'); return null; }
      if (unreadable(box.querySelector('#bought'))) { draw('La date d’achat est incomplète.'); return null; }
      const date = box.querySelector('#bought').value || null;
      if (date && date > localDay()) { draw('La date d’achat ne peut pas être dans le futur.'); return null; }
      return async () => {
        if (!qty) return []; // carte retirée entre-temps
        await store.setPurchase(id, { paidCents: cents, boughtOn: date });
        paid = cents;
        bought = date;
        return ['paid', 'bought'];
      };
    }
    if (act === 'wish') {
      const target = centsOf('#target');
      if (target !== null && !(target > 0)) { draw('Le prix cible doit être un montant positif, par exemple 12,50.'); return null; }
      return async () => {
        await store.setWish(id, target);
        wish = { id_product: id, target_cents: target };
        window.dispatchEvent(new Event('wishes-changed'));
        return ['target'];
      };
    }
    return async () => {
      await store.removeWish(id);
      wish = null;
      window.dispatchEvent(new Event('wishes-changed'));
      return ['target'];
    };
  }

  // Un enregistrement à la fois, dans l'ordre des appuis : plusieurs appuis rapides sur + comptent tous.
  let queue = Promise.resolve();
  box.addEventListener('click', (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    const save = act ? saveFor(act) : null;
    if (!save) return undefined;
    queue = queue.then(async () => {
      try {
        draw('', await save());
        onChange();
      } catch (err) {
        draw(err.message);
      }
    });
    return queue;
  });
  draw();
}
