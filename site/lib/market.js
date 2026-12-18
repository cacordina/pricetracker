// Marché et recherche : cartes qui montent, baissent, bonnes affaires, écart avec TCGplayer (États-Unis).
import { COL, priceOf, normalizeText, round1 } from './model.js';

const haystacks = new WeakMap();

/**
 * Recherche par nom japonais ou anglais, extension, numéro ; tous les mots doivent être présents.
 * `rarities` : raretés classées acceptées (null = toutes) ; `keep(card)` : filtre de plus (possédées…).
 */
export function searchCards(catalog, query, limit = 60, { rarities = null, keep = null } = {}) {
  const words = normalizeText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const card of catalog.cards) {
    if (rarities && !rarities.includes(card.r)) continue;
    let hay = haystacks.get(card);
    if (!hay) {
      hay = normalizeText(`${card.ja} ${card.fr ?? ''} ${card.en ?? ''} ${card.s} ${card.n} ${catalog.sets[card.s]?.name ?? ''}`);
      haystacks.set(card, hay);
    }
    if (words.every((w) => hay.includes(w)) && (!keep || keep(card))) {
      out.push(card);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Prix connu et dans la tranche [min, max] (max null : pas de plafond). */
const inRange = (cents, min = 0, max = null) => cents !== null && cents !== undefined && cents >= min && (max === null || cents <= max);

/**
 * Filtre et trie des résultats de recherche : `minCents` / `maxCents` (une carte sans prix est écartée dès qu'une
 * borne est donnée), tri "relevance" (ordre de la recherche), "desc" / "asc" (prix), "up" / "down" (variation 7 j).
 * Les cartes sans prix, ou sans variation pour "up" / "down", vont en fin de liste.
 */
export function refineSearch(cards, snapshot, { minCents = 0, maxCents = null, sort = 'relevance' } = {}) {
  const price = (card) => priceOf(snapshot.cards[card.id]);
  const bounded = minCents > 0 || maxCents !== null;
  const kept = bounded ? cards.filter((card) => inRange(price(card), minCents, maxCents)) : [...cards];
  const key = {
    desc: (card) => { const p = price(card); return p === null ? null : -p; },
    asc: price,
    up: (card) => { const d = snapshot.cards[card.id]?.[COL.d7]; return d === null || d === undefined ? null : -d; },
    down: (card) => snapshot.cards[card.id]?.[COL.d7] ?? null,
  }[sort];
  if (!key) return kept;
  const keyed = kept.map((card, i) => ({ card, i, k: key(card) }));
  keyed.sort((a, b) => (a.k === null) - (b.k === null) || (a.k ?? 0) - (b.k ?? 0) || a.i - b.i);
  return keyed.map((x) => x.card);
}

/**
 * Liste du marché : hausses, baisses ou bonnes affaires.
 * Bonnes affaires (`deal`) : "low30" / "low90" = au plus bas depuis 30 / 90 jours (lowestSince, calculé à
 * l'ingestion), triées par écart à la médiane de la période ; "avg" = moyenne 7 j sous la moyenne 30 j × dealRatio.
 */
export function marketList(catalog, snapshot, {
  rarities = null, tab = 'up', window = 7, minCents = 0, maxCents = null, keep = null, dealRatio = 0.85, deal = 'avg', limit = 100,
}) {
  const col = window === 30 ? COL.d30 : COL.d7;
  const out = [];
  for (const card of catalog.cards) {
    if (rarities && !rarities.includes(card.r)) continue;
    if (keep && !keep(card)) continue;
    const row = snapshot.cards[card.id];
    const trend = priceOf(row);
    if (!inRange(trend, minCents, maxCents)) continue;
    let change;
    if (tab === 'deals' && deal !== 'avg') {
      const days = deal === 'low90' ? 90 : 30;
      if (!(row[COL.lowDays] >= days)) continue;
      change = row[COL.lowGap];
    } else if (tab === 'deals') {
      const avg30 = row[COL.avg30];
      if (!avg30 || trend > avg30 * dealRatio) continue;
      change = round1(((trend - avg30) / avg30) * 100);
    } else {
      change = row[col];
      if (change === null || change === undefined) continue;
      if (tab === 'up' ? change <= 0 : change >= 0) continue;
    }
    out.push({ card, trend, change });
  }
  out.sort((a, b) => (tab === 'up' ? b.change - a.change : a.change - b.change));
  return out.slice(0, limit);
}

/** Prix TCGplayer en centimes de dollar → centimes d'euro au taux donné (euros pour un dollar), ou null. */
export function usdToEur(usdCents, rate) {
  if (usdCents === null || usdCents === undefined || !(rate > 0)) return null;
  return Math.round(usdCents * rate);
}

/** Écart du prix américain (converti en euros) par rapport à Cardmarket, en %, ou null. */
export function usGap(cardmarketCents, usEurCents) {
  if (!cardmarketCents || usEurCents === null || usEurCents === undefined) return null;
  return round1(((usEurCents - cardmarketCents) / cardmarketCents) * 100);
}

/**
 * Cartes nettement moins chères sur Cardmarket qu'aux États-Unis : écart TCGplayer ≥ `minGap` %.
 * Triées par écart décroissant.
 */
export function cheaperInEurope(catalog, snapshot, us, { rarities = null, minCents = 0, maxCents = null, keep = null, minGap = 20, limit = 100 }) {
  if (!us?.rate) return [];
  const out = [];
  for (const card of catalog.cards) {
    if (rarities && !rarities.includes(card.r)) continue;
    if (keep && !keep(card)) continue;
    const trend = priceOf(snapshot.cards[card.id]);
    if (!inRange(trend, minCents, maxCents)) continue;
    const usEur = usdToEur(us.cards[card.id], us.rate);
    const change = usGap(trend, usEur);
    if (change === null || change < minGap) continue;
    out.push({ card, trend, change, usEur });
  }
  return out.sort((a, b) => b.change - a.change).slice(0, limit);
}
