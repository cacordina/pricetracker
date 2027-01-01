// Mise en forme des montants et pourcentages, à la française (espaces fines, virgule décimale).

const NBSP = ' ';
const THIN = ' ';

export function formatEuro(cents) {
  if (cents === null || cents === undefined) return '—';
  const [int, dec] = (Math.abs(cents) / 100).toFixed(2).split('.');
  return `${cents < 0 ? '−' : ''}${int.replace(/\B(?=(\d{3})+$)/g, THIN)},${dec}${NBSP}€`;
}

/** Centimes de dollar → « 85,20 $ ». */
export const formatUsd = (cents) => formatEuro(cents).replace('€', '$');

export function formatPct(value) {
  if (value === null || value === undefined) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(1).replace('.', ',')}${NBSP}%`;
}

/** Écart sans son signe, quand la phrase dit déjà le sens : « 25,6 % sous sa médiane ». */
export const formatGap = (value) => formatPct(value).replace(/^[+−]/, '');

/** Temps mis pour reconnaître une carte, et images qu'il a fallu regarder : « 0,6 s », « 2,4 s (5 images) ». */
export const delay = (ms, tries = 1) => `${(ms / 1000).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s${tries > 1 ? ` (${tries} images)` : ''}`;

/** Jour « AAAA-MM-JJ » à l'heure de l'appareil. `toISOString` donne celui de Londres : encore la veille à Paris juste après minuit. */
export const localDay = (now = new Date()) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
