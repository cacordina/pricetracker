/** Instantané du jour et variations. Prix en centimes, variations en % à une décimale. */
import { lowestSince, LOW_WINDOWS } from '../../site/lib/series.js';
import { lowSignals } from '../../site/lib/deals.js';
const TOLERANCE_DAYS = 3;

const shift = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
const round1 = (x) => Math.round(x * 10) / 10;
const pct = (now, ref) => (now === null || now === undefined || !ref ? null : round1(((now - ref) / ref) * 100));

/** Index de la date de référence pour une variation sur `days` jours, ou -1. */
function refIndex(dates, date, days) {
  const target = shift(date, days);
  const oldest = shift(target, TOLERANCE_DAYS);
  for (let i = dates.length - 1; i >= 0; i--) {
    if (dates[i] <= target) return dates[i] >= oldest ? i : -1;
  }
  return -1;
}

/** Variation du prix retenu (p) entre `date` et `days` jours plus tôt (dernière date connue ≤ J−N, à 3 jours près). */
export function pctChange(history, id, date, days) {
  const series = history?.cards?.[id]?.p;
  if (!series) return null;
  const now = history.dates.indexOf(date);
  const ref = refIndex(history.dates, date, days);
  if (now < 0 || ref < 0) return null;
  return pct(series[now], series[ref]);
}

/**
 * snapshot = { date, approx: { d7, d30 }, lowReady: { 30, 90 },
 *   cards: { [id]: [trend, low, avg1, avg7, avg30, d7, d30, lowDays, lowGap, lowStreak, prevLow, medLow, sales, salesN] } }
 * lowDays / lowGap : « au plus bas depuis 30 ou 90 jours » et écart à la médiane (lowestSince) ; lowReady dit si
 * l'historique remonte déjà assez loin pour chaque durée.
 * lowStreak … salesN : signaux de l'annonce la moins chère pour « À saisir » (lowSignals), null sans annonce.
 * Les variations portent sur le prix retenu (moyenne 7 j). Tant que l'historique ne remonte pas assez loin,
 * elles valent null (on n'estime plus) et `approx` le signale (true = pas encore disponible).
 */
export function buildSnapshot({ date, prices, histories, catalog }) {
  const all = Object.values(histories);
  // Une variation est disponible s'il existe un prix retenu (p) à la date de référence, pas seulement une date.
  const ready = (days) => all.some((h) => {
    const i = refIndex(h.dates, date, days);
    return i >= 0 && Object.values(h.cards).some((c) => c.p?.[i] !== null && c.p?.[i] !== undefined);
  });
  const approx = { d7: !ready(7), d30: !ready(30) };
  const cards = {};
  for (const card of catalog.cards) {
    const p = prices.get(card.id);
    if (!p || [p.t, p.l, p.a, p.a7, p.a30].every((v) => v === null || v === undefined)) continue;
    const h = histories[card.s];
    const d7 = approx.d7 ? null : pctChange(h, card.id, date, 7);
    const d30 = approx.d30 ? null : pctChange(h, card.id, date, 30);
    const at = h?.dates.indexOf(date) ?? -1;
    const low = at >= 0 ? lowestSince(h.dates, h.cards[card.id]?.p, at) : null;
    const series = h?.cards[card.id];
    const sig = at >= 0 && p.l !== null && p.l !== undefined && series ? lowSignals(series.l, series.a, at) : null;
    cards[card.id] = [p.t ?? null, p.l ?? null, p.a ?? null, p.a7 ?? null, p.a30 ?? null, d7, d30, low?.days ?? null, low?.gapPct ?? null,
      sig?.streak ?? null, sig?.prevLow ?? null, sig?.medLow ?? null, sig?.sales ?? null, sig?.salesN ?? null];
  }
  // Le signal « au plus bas depuis N jours » existe-t-il déjà ? (l'historique doit remonter assez loin)
  const firstDate = all.map((h) => h.dates[0]).filter(Boolean).sort()[0];
  const lowReady = Object.fromEntries(LOW_WINDOWS.map(({ days }) => [days, Boolean(firstDate) && Date.parse(`${shift(date, days)}T00:00:00Z`) + 3 * 86400000 >= Date.parse(`${firstDate}T00:00:00Z`)]));
  return { date, approx, lowReady, since: firstDate ?? null, cards };
}
