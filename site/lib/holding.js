// Bloc « ma collection / mes envies » d'une carte : quantité, prix et date d'achat, envie et prix cible.
// Sur la fiche carte, et dans la feuille d'ajout rapide (appui long sur une carte dans une liste).
import { formatEuro, formatPct } from './format.js';
import { esc } from './ui.js';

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

  function purchaseBlock() {
    const gain = paid !== null && trend !== null ? (trend - paid) * qty : null;
    return `
      <div class="line" style="margin-top:10px">
        <span class="muted">Prix d’achat</span>
        <span class="muted"><input class="small" type="number" id="paid" inputmode="decimal" min="0" step="0.01" placeholder="—" value="${paid !== null ? (paid / 100).toFixed(2) : ''}" aria-label="Prix d’achat par exemplaire en euros"> €</span>
      </div>
      <div class="line" style="margin-top:8px">
        <span class="muted">Date d’achat</span>
        <input class="small date" type="date" id="bought" max="${new Date().toISOString().slice(0, 10)}" value="${esc(bought ?? '')}" aria-label="Date d’achat">
      </div>
      <div class="line" style="margin-top:8px">
        <button type="button" class="link" data-act="purchase">Enregistrer l’achat</button>
        ${gain !== null ? `<span class="${gain >= 0 ? 'up' : 'down'}">${gain >= 0 ? '+' : ''}${formatEuro(gain)}${paid ? ` (${formatPct(((trend - paid) / paid) * 100)})` : ''}</span>` : ''}
      </div>
      ${qty > 1 ? '<div class="muted" style="margin-top:4px">Prix par exemplaire ; s’ils n’ont pas coûté pareil, indiquez la moyenne.</div>' : ''}`;
  }

  function draw(message = '') {
    box.innerHTML = `
      <div class="box"><div class="line">
        <span>${qty ? '✓ Dans ma collection' : 'Dans ma collection'}</span>
        <span class="stepper"><button type="button" data-act="minus" aria-label="Retirer un exemplaire" ${qty ? '' : 'disabled'}>−</button>
          <b>${qty}</b><button type="button" data-act="plus" aria-label="Ajouter un exemplaire">+</button></span>
      </div>
      ${qty ? purchaseBlock() : ''}</div>
      <div class="box"><div class="line">
        <span>${wish ? '★ Dans mes envies' : 'Mes envies'}</span>
        <span class="muted">prix cible <input class="small" type="number" id="target" inputmode="decimal" min="0" step="0.01" placeholder="—" value="${wish?.target_cents ? (wish.target_cents / 100).toFixed(2) : ''}" aria-label="Prix cible en euros"> €</span>
      </div>
      <div class="line" style="margin-top:8px">
        <button type="button" class="link" data-act="wish">${wish ? 'Mettre à jour la cible' : 'Ajouter à mes envies'}</button>
        ${wish ? '<button type="button" class="link" data-act="unwish">Retirer de mes envies</button>' : ''}
      </div></div>
      ${message ? `<p class="error">${esc(message)}</p>` : ''}`;
  }

  box.addEventListener('click', async (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    try {
      if (act === 'plus' || act === 'minus') {
        const next = Math.max(0, qty + (act === 'plus' ? 1 : -1));
        await store.setHolding(id, next);
        qty = next;
        if (!next) { paid = null; bought = null; } // la ligne est supprimée avec ses infos d’achat
      } else if (act === 'purchase') {
        const raw = box.querySelector('#paid').value.trim().replace(',', '.');
        const euros = raw === '' ? null : Number(raw);
        if (euros !== null && !(euros >= 0)) return draw('Le prix d’achat doit être un montant positif.');
        const date = box.querySelector('#bought').value || null;
        if (date && date > new Date().toISOString().slice(0, 10)) return draw('La date d’achat ne peut pas être dans le futur.');
        const cents = euros === null ? null : Math.round(euros * 100);
        await store.setPurchase(id, { paidCents: cents, boughtOn: date });
        paid = cents;
        bought = date;
      } else if (act === 'wish') {
        const raw = box.querySelector('#target').value.trim().replace(',', '.');
        const euros = raw === '' ? null : Number(raw);
        if (euros !== null && !(euros > 0)) return draw('Le prix cible doit être un montant positif.');
        const target = euros === null ? null : Math.round(euros * 100);
        await store.setWish(id, target);
        wish = { id_product: id, target_cents: target };
        window.dispatchEvent(new Event('wishes-changed'));
      } else if (act === 'unwish') {
        await store.removeWish(id);
        wish = null;
        window.dispatchEvent(new Event('wishes-changed'));
      }
      draw();
      onChange();
    } catch (err) {
      draw(err.message);
    }
  });
  draw();
}
