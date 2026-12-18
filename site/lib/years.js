// Historiques découpés par année : history/<année>/<ext>.json (et us/history/<année>/<ext>.json).
// Les années passées ne changent plus : la branche data ne réécrit chaque jour que l'année en cours, et le
// navigateur revalide les années passées sans les retélécharger.
// Un historique est { dates, [autres colonnes alignées sur dates, comme rates], cards: { [id]: série } }, où une
// série est soit un tableau (TCGplayer), soit un objet de tableaux (Cardmarket : { p, t, l, a }).

export const yearOf = (date) => String(date).slice(0, 4);

/** Années de `first` à `last` incluses (« 2026 », « 2027 »…). */
export function yearsBetween(first, last) {
  const out = [];
  for (let y = Number(yearOf(first)); y <= Number(yearOf(last)); y++) out.push(String(y));
  return out;
}

const hasValue = (values) => values.some((v) => v !== null && v !== undefined);
const sliceSeries = (series, start, end) => (Array.isArray(series)
  ? series.slice(start, end)
  : Object.fromEntries(Object.entries(series).map(([k, a]) => [k, a.slice(start, end)])));

/** { [année]: historique de l'année }. Une carte sans aucune valeur dans une année n'y figure pas. */
export function splitByYear(history) {
  const { dates, cards, ...columns } = history;
  const out = {};
  for (let start = 0; start < dates.length;) {
    const year = yearOf(dates[start]);
    let end = start;
    while (end < dates.length && yearOf(dates[end]) === year) end++;
    const part = { dates: dates.slice(start, end) };
    for (const [key, values] of Object.entries(columns)) if (Array.isArray(values)) part[key] = values.slice(start, end);
    part.cards = {};
    for (const [id, series] of Object.entries(cards ?? {})) {
      const slice = sliceSeries(series, start, end);
      if (hasValue(Array.isArray(slice) ? slice : Object.values(slice).flat())) part.cards[id] = slice;
    }
    out[year] = part;
    start = end;
  }
  return out;
}

/** Recolle des historiques annuels (dans l'ordre des années ; null = année absente). null si aucun. */
export function mergeYears(parts) {
  const list = parts.filter(Boolean);
  if (list.length <= 1) return list[0] ?? null;
  const blank = (part) => Array(part.dates.length).fill(null);
  const merged = { dates: list.flatMap((p) => p.dates) };
  const columns = [...new Set(list.flatMap((p) => Object.keys(p)))].filter((k) => k !== 'dates' && k !== 'cards');
  for (const key of columns) merged[key] = list.flatMap((p) => p[key] ?? blank(p));
  const shapes = new Map(); // id → null (tableau) ou liste des clés (objet de tableaux)
  for (const part of list) {
    for (const [id, series] of Object.entries(part.cards ?? {})) {
      if (Array.isArray(series)) { shapes.set(id, null); continue; }
      const keys = shapes.get(id) ?? [];
      for (const k of Object.keys(series)) if (!keys.includes(k)) keys.push(k);
      shapes.set(id, keys);
    }
  }
  merged.cards = {};
  for (const [id, keys] of shapes) {
    merged.cards[id] = keys === null
      ? list.flatMap((p) => p.cards?.[id] ?? blank(p))
      : Object.fromEntries(keys.map((k) => [k, list.flatMap((p) => p.cards?.[id]?.[k] ?? blank(p))]));
  }
  return merged;
}
