// Petite courbe sans axes, en SVG : la bulle Android n'a pas la place du graphique de la fiche (chart.js).
import { sliceRange } from './series.js';

const known = (v) => v !== null && v !== undefined;

/**
 * Courbes de prix superposées, à la même échelle, ou '' s'il n'y a pas deux relevés à relier.
 * @param dates   dates croissantes ("AAAA-MM-JJ")
 * @param series  [{ values (centimes, null : pas de relevé), className }] ; un jour sans relevé reste un trou
 */
export function sparkline(dates, series, { range = '30', width = 240, height = 30, pad = 2 } = {}) {
  const from = sliceRange(dates, range);
  const day = dates.slice(from).map((d) => Date.parse(`${d}T00:00:00Z`));
  const lines = series.map((s) => ({ ...s, values: s.values.slice(from) }));
  const all = lines.flatMap((s) => s.values.filter(known));
  if (!lines.some((s) => s.values.some((v, i) => known(v) && known(s.values[i + 1])))) return '';
  const low = Math.min(...all), high = Math.max(...all);
  const x = (i) => pad + ((day[i] - day[0]) / (day.at(-1) - day[0])) * (width - 2 * pad);
  const y = (v) => (high === low ? height / 2 : pad + ((high - v) / (high - low)) * (height - 2 * pad));
  const path = (values) => values.map((v, i) => (known(v) ? `${known(values[i - 1]) ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}` : '')).join('');
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${
    lines.map((s) => `<path class="${s.className}" d="${path(s.values)}"/>`).reverse().join('')}</svg>`;
}
