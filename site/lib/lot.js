import { pileTotal } from './scan.js';

// Un exemplaire inédit par référence au maximum. Sans collection,
// seuls les doublons internes au lot sont identifiables.
export function lotSummary(pile, price, owned = null) {
  const total = pileTotal(pile, price);
  const extra = pile.map(({ id, qty }) => ({ id, qty: qty - (owned?.get(id) > 0 ? 0 : 1) }))
    .filter((e) => e.qty > 0);
  const duplicates = pileTotal(extra, price);
  return { total, duplicates, distinct: total.count - duplicates.count };
}

export function lotOffer(total, value) {
  const amount = value.trim().replace(',', '.');
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amount)) return null;
  const cost = Math.round(Number(amount) * 100);
  if (total.unpriced) return { cost, gap: null, pct: null };
  const gap = total.cents - cost;
  return { cost, gap, pct: cost ? gap / cost * 100 : null };
}

export const needsReview = (e) => !e.picked && !['confirmed', 'corrected'].includes(e.check);
