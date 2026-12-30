// Format publié du catalogue (data/catalog.json) : une colonne par champ ({ cols: { id: [...], s: [...], … } }) au lieu
// d'une liste d'objets qui répète chaque nom de champ 19 000 fois. Le fichier pèse environ deux fois moins une fois
// compressé et s'analyse plus vite. Le site, les tests et les outils retrouvent la liste habituelle avec unpackCatalog.
// Utilisé dans le navigateur et par les scripts Node.

/** Catalogue en colonnes : un champ absent d'une carte vaut null dans sa colonne. */
export function packCatalog({ cards, ...rest }) {
  const keys = [...new Set(cards.flatMap((card) => Object.keys(card)))];
  const cols = Object.fromEntries(keys.map((key) => [key, cards.map((card) => card[key] ?? null)]));
  return { ...rest, cols };
}

/**
 * Liste des cartes ({ cards: [{ id, s, n, … }] }) à partir du format publié. Un champ null est omis, comme avant.
 * Accepte aussi l'ancien format (liste d'objets), qu'une copie gardée hors connexion peut encore contenir.
 */
export function unpackCatalog(published) {
  if (!published?.cols) return published;
  const { cols, ...rest } = published;
  const keys = Object.keys(cols);
  const count = cols[keys[0]]?.length ?? 0;
  const cards = new Array(count);
  for (let i = 0; i < count; i++) {
    const card = {};
    for (const key of keys) {
      const value = cols[key][i];
      if (value !== null) card[key] = value;
    }
    cards[i] = card;
  }
  return { ...rest, cards };
}
