// « À saisir » : l'annonce la moins chère de Cardmarket nettement sous la valeur de la carte.
// Fonctions pures, partagées par le relevé quotidien (scripts/lib/snapshot.mjs), le site et les tests.
//
// Cardmarket publie chaque jour le prix de l'annonce la moins chère (`low`), tous états confondus : on ne sait pas
// si c'est une carte Near Mint ou abîmée. On compare donc ce prix à la valeur de la carte dans chaque état
// (fraction de la moyenne des ventes 7 j) :
//   - sous la valeur « Poor » : une affaire quel que soit l'état ;
//   - sous la valeur « Good » : une affaire seulement si la carte est en bon état.
// Une vraie affaire part vite : une annonce basse déjà au même prix les jours précédents est presque toujours
// une carte abîmée ou dont personne ne veut ; et une annonce basse à son niveau habituel (médiane des relevés) ne dit
// rien de neuf : l'écart vient de ce que les ventes portent sur de meilleurs états. Idée reprise de github.com/nubeslunae/cardmarket-dealfinder.
import { COL, priceOf, round1 } from './model.js';

/** Valeur d'une carte dans un état, en fraction de sa valeur Near Mint (moyenne des ventes 7 j). */
export const CONDITION_RATIO = { excellent: 0.9, good: 0.75, played: 0.6, poor: 0.4 };
export const SAME_LOW_TOLERANCE = 0.02; // « même prix » : à 2 % près
export const MIN_LOW_CENTS = 100; // sous 1 €, l'annonce la moins chère est du bruit
const MED_LOW_POINTS = 60; // médiane de l'annonce basse sur les 60 derniers relevés
const SALES_POINTS = 30; // rythme des ventes sur les 30 derniers relevés
export const USUAL_LOW_RATIO = 0.9; // annonce basse à moins de 10 % sous sa médiane : rien d'inhabituel
const euros = (cents) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;

const known = (v) => v !== null && v !== undefined;

/**
 * Signaux calculés sur l'historique d'une carte, au relevé `at` :
 *   streak  nombre de relevés précédents consécutifs où l'annonce basse était déjà au même prix (à 2 % près) ;
 *   prevLow plus bas des 7 relevés précédents ;
 *   medLow  médiane de l'annonce basse sur les 60 derniers relevés (au moins 5), ou null ;
 *   sales   nombre de relevés (sur les 30 derniers) où la moyenne des ventes 1 j a changé, donc où il y a eu au
 *           moins une vente (Cardmarket la reconduit tant qu'il n'y a pas de vente) ; salesN = relevés comparables.
 * @param lows  série `l` de l'historique ; @param avg1 série `a` ; en centimes, alignées sur les dates.
 */
export function lowSignals(lows = [], avg1 = [], at = lows.length - 1) {
  const today = lows[at];
  let streak = 0;
  if (known(today)) {
    for (let i = at - 1; i >= 0; i -= 1) {
      if (!known(lows[i]) || Math.abs(lows[i] - today) > SAME_LOW_TOLERANCE * today) break;
      streak += 1;
    }
  }
  const before = lows.slice(Math.max(0, at - 7), at).filter(known);
  const prevLow = before.length ? Math.min(...before) : null;
  const window = lows.slice(Math.max(0, at + 1 - MED_LOW_POINTS), at + 1).filter(known).sort((a, b) => a - b);
  const m = window.length >> 1;
  const medLow = window.length < 5 ? null : window.length % 2 ? window[m] : Math.round((window[m - 1] + window[m]) / 2);
  let sales = 0;
  let salesN = 0;
  for (let i = Math.max(1, at + 1 - SALES_POINTS); i <= at; i += 1) {
    if (!known(avg1[i]) || !known(avg1[i - 1])) continue;
    salesN += 1;
    if (avg1[i] !== avg1[i - 1]) sales += 1;
  }
  return { streak, prevLow, medLow, sales, salesN };
}

/**
 * L'annonce la moins chère d'une ligne du relevé est-elle une affaire ?
 * @returns null, ou { kind: 'any' | 'good', low, value, gapPct, fresh, reasons: [], notes: [] }
 *   kind 'any'  : sous la valeur « Poor », une affaire quel que soit l'état ;
 *   kind 'good' : sous la valeur « Good », une affaire si la carte est en bon état ;
 *   fresh       : prix nouveau aujourd'hui (pas déjà au même niveau au relevé précédent) ;
 *   reasons     : ce qui fait douter (la carte est masquée par défaut) ; notes : à savoir, sans écarter la carte.
 */
export function dealOf(row) {
  if (!row) return null;
  const value = priceOf(row);
  const low = row[COL.low];
  if (!known(value) || !known(low) || value <= 0 || low < MIN_LOW_CENTS) return null;
  const kind = low <= value * CONDITION_RATIO.poor ? 'any' : low <= value * CONDITION_RATIO.good ? 'good' : null;
  if (!kind) return null;
  const streak = row[COL.lowStreak];
  const medLow = row[COL.medLow];
  const sales = row[COL.sales];
  const salesN = row[COL.salesN];
  const reasons = [];
  const notes = [];
  if (streak >= 1) reasons.push(`déjà à ce prix ${streak === 1 ? 'au relevé précédent' : `depuis ${streak + 1} relevés`} : sans doute abîmée ou pas recherchée`);
  if (!(streak >= 1) && known(medLow) && low >= medLow * USUAL_LOW_RATIO) reasons.push(`l’annonce la moins chère est d’habitude à ce prix (médiane ${euros(medLow)}) : les ventes portent sans doute sur des cartes en meilleur état`);
  if (salesN >= 10 && sales < 3) reasons.push(`rarement vendue (${sales} jour${sales > 1 ? 's' : ''} sur ${salesN}) : la valeur est peu sûre`);
  if (low < value * 0.3) notes.push('moins de 30 % de la valeur : vérifier l’état, la langue et le vendeur');
  if (known(medLow) && low < medLow * 0.5 && !(streak >= 1)) notes.push('nouvelle et à moins de la moitié de l’habitude : erreur de prix ou vraie occasion, regarder vite');
  if (salesN >= 10 && sales >= 3) notes.push(`vendue environ ${sales} jours sur ${salesN}`);
  return { kind, low, value, gapPct: round1(((low - value) / value) * 100), fresh: !(streak >= 1), reasons, notes };
}

/**
 * Liste « À saisir » : `condition` 'any' (quel que soit l'état) ou 'good' (si bon état, inclut 'any') ;
 * `showStale` : garder les annonces qui doutent (reasons). Triée par écart à la valeur.
 */
export function dealList(catalog, snapshot, { rarities = null, minCents = 0, maxCents = null, keep = null, condition = 'any', showStale = false, limit = 100 } = {}) {
  const out = [];
  for (const card of catalog.cards) {
    if (rarities && !rarities.includes(card.r)) continue;
    if (keep && !keep(card)) continue;
    const deal = dealOf(snapshot.cards[card.id]);
    if (!deal) continue;
    if (deal.value < minCents || (maxCents !== null && deal.low > maxCents)) continue;
    if (condition === 'any' && deal.kind !== 'any') continue;
    if (!showStale && deal.reasons.length) continue;
    out.push({ card, deal });
  }
  return out.sort((a, b) => a.deal.gapPct - b.deal.gapPct).slice(0, limit);
}
