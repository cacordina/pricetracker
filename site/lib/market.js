// Marché et recherche : cartes qui montent, baissent, bonnes affaires, écart avec TCGplayer (États-Unis).
import { COL, priceOf, normalizeText, englishName, round1 } from './model.js';
import { frenchCharacters } from './characters.js';

const indexed = new WeakMap(); // carte → ses textes préparés pour la recherche

/** Texte de recherche : sans accents ni casse, avec une seule sorte d'apostrophe (les téléphones écrivent « ’ »). */
const searchText = (text) => normalizeText(text).replace(/[’‘`]/g, "'");
/** Mots entiers d'un nom ; le japonais n'a pas d'espaces, un changement d'écriture y fait office de limite (« ミュウex »). */
const wholeWords = (text) => text.match(/[\p{sc=Katakana}ー\p{M}]+|[\p{sc=Hiragana}\p{M}]+|\p{sc=Han}+|[\p{sc=Latin}']+|\p{N}+/gu) ?? [];
const bare = (number) => number.replace(/^0+(?=\d)/, '');

function indexCard(card, set) {
  const code = searchText(card.s), number = searchText(card.n);
  const en = englishName(card);
  const name = searchText(`${card.ja} ${card.fr ?? ''} ${en} ${frenchCharacters(en)}`);
  return {
    code, number: bare(number), name, words: new Set(wholeWords(name)),
    // dénominateur imprimé sur la carte : total officiel de l'extension, ou son code pour une promo (« 012/SV-P »)
    totals: set?.official ? [String(set.official), String(set.official).padStart(3, '0'), code] : [code],
    all: `${name} ${searchText(`${card.en ?? ''} ${set?.name ?? ''} ${set?.en ?? ''}`)} ${code} ${number} ${code}${number}`,
  };
}

function indexOf(card, catalog) {
  let index = indexed.get(card);
  if (!index) indexed.set(card, index = indexCard(card, catalog.sets[card.s]));
  return index;
}

/**
 * Prépare les textes de recherche par petits morceaux, pendant que l'appareil ne fait rien d'autre : préparés d'un coup à la
 * première lettre tapée, ils la bloquent près d'une demi-seconde sur un téléphone. `idle(suite)` lance un morceau plus tard.
 */
export function prepareSearch(catalog, idle = globalThis.requestIdleCallback ?? ((next) => setTimeout(next, 50)), size = 300) {
  let at = 0;
  const next = () => {
    for (const card of catalog.cards.slice(at, at + size)) indexOf(card, catalog);
    at += size;
    if (at < catalog.cards.length) idle(next);
  };
  idle(next);
}

/** Qualité d'un mot cherché pour une carte : 2 = mot entier, numéro ou extension ; 1 = partie du nom ; 0 = ailleurs ; -1 = absent. */
function matchWord(word, card) {
  if (word.printed) {
    const [number, total] = word.printed;
    return number === card.number && card.totals.some((t) => t.startsWith(total)) ? 2 : -1;
  }
  if (!card.all.includes(word.text)) return -1;
  if (word.text === card.code || bare(word.text) === card.number) return 2;
  if (!card.name.includes(word.text)) return 0;
  return word.parts.length && word.parts.every((part) => card.words.has(part)) ? 2 : 1;
}

/**
 * Recherche par nom japonais, français ou anglais (personnages compris), extension, numéro (« 77 » ou « 077/071 », comme sur la carte) ; tous
 * les mots doivent être présents. Les cartes qui portent les mots entiers passent d'abord : « mew » donne Mew avant Mewtwo.
 * `rarities` : raretés classées acceptées (null = toutes) ; `keep(card)` : filtre de plus (possédées…).
 */
export function searchCards(catalog, query, limit = 60, { rarities = null, keep = null } = {}) {
  const words = searchText(query).split(/\s+/).filter(Boolean).map((text) => {
    const printed = /^(\d+)\/(.*)$/.exec(text);
    return { text, parts: wholeWords(text), printed: printed && [bare(printed[1]), printed[2]] };
  });
  if (!words.length) return [];
  const out = [];
  for (const card of catalog.cards) {
    if (rarities && !rarities.includes(card.r)) continue;
    const index = indexOf(card, catalog);
    let score = 0;
    for (const word of words) {
      const quality = matchWord(word, index);
      if (quality < 0) { score = -1; break; }
      score += quality;
    }
    if (score >= 0 && (!keep || keep(card))) out.push({ card, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.card); // à égalité : ordre du catalogue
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
