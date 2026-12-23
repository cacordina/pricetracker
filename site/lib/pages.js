// Lecture complète d'une table Supabase, qui rend au plus 1 000 lignes par réponse et n'avertit pas quand il en reste.
// Partagé par le site (store.js) et les alertes (scripts/lib/supabase.mjs).
export const PAGE_SIZE = 1000;

/**
 * Toutes les lignes. `readPage(from)` rend { rows, count } : les lignes à partir de `from`, et le nombre total de lignes.
 * L'ordre demandé doit être sans égalité possible, sinon une ligne peut manquer ou revenir d'une page à l'autre.
 */
export async function readAll(readPage) {
  const out = [];
  for (;;) {
    const { rows, count } = await readPage(out.length);
    if (!Number.isInteger(count)) throw new Error('Nombre total de lignes absent de la réponse');
    out.push(...rows);
    if (!rows.length || out.length >= count) return out;
  }
}
