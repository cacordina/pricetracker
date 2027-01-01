import { priceOf } from './model.js';
import { usdToEur, usGap } from './market.js';

// Garder le premier exemplaire de chaque référence dans la collection.
export function extras(items) {
  return items.filter((i) => i.qty > 1).map((i) => ({ ...i, qty: i.qty - 1 }));
}

// Même panier des deux côtés, conversion arrondie par exemplaire comme sur les fiches.
export function compareMarkets(items, us) {
  let total = 0, matched = 0, europe = 0, usa = 0;
  for (const { id_product, row, qty } of items) {
    total += qty;
    const cm = priceOf(row);
    const tcg = usdToEur(us?.cards?.[id_product], us?.rate);
    if (cm === null || tcg === null) continue;
    matched += qty;
    europe += cm * qty;
    usa += tcg * qty;
  }
  return { total, matched, europe, usa, gap: usGap(europe, usa) };
}
