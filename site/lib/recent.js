// Dernières recherches et dernières cartes ouvertes, gardées sur l'appareil pour les retrouver sur l'écran de recherche.
const SEARCHES = 'carnet:searches', CARDS = 'carnet:cards';
const MAX_SEARCHES = 8, MAX_CARDS = 12;

function read(key, valid) {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? list.filter(valid) : [];
  } catch { return []; }
}
function write(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* stockage bloqué : tant pis */ }
}

export const recentSearches = () => read(SEARCHES, (s) => typeof s === 'string' && s !== '');
export const recentCards = () => read(CARDS, Number.isInteger);

/** Retient une recherche, la dernière en tête ; la même écrite autrement (majuscules, espaces) n'y est qu'une fois. */
export function rememberSearch(text) {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length < 2) return;
  const same = clean.toLowerCase();
  write(SEARCHES, [clean, ...recentSearches().filter((s) => s.toLowerCase() !== same)].slice(0, MAX_SEARCHES));
}

export function rememberCard(id) {
  write(CARDS, [id, ...recentCards().filter((c) => c !== id)].slice(0, MAX_CARDS));
}

export function forgetRecent() {
  write(SEARCHES, []);
  write(CARDS, []);
}
