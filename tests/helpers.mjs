import { readFile } from 'node:fs/promises';
const fx = (name) => new URL(`./fixtures/${name}`, import.meta.url);
export const readJson = async (name) => JSON.parse(await readFile(fx(name), 'utf8'));

/** Client TCGdex simulé, servi par les fixtures ; `calls` trace les appels. */
export async function fakeClient() {
  const set = await readJson('tcgdex-set-SV8a.json');
  const cards = {};
  for (const n of ['001', '190', '212']) cards[`SV8a-${n}`] = await readJson(`tcgdex-card-SV8a-${n}.json`);
  const calls = [];
  return {
    calls,
    async listSets() { calls.push('sets'); return [{ id: 'SV8a', name: set.name, cardCount: { total: 3, official: 187 } }]; },
    async getSet(id) { calls.push(`set:${id}`); return set; },
    async getCard(id) { calls.push(`card:${id}`); return cards[id]; },
  };
}

/**
 * Exécute `run` avec une horloge factice : les attentes (setTimeout) passent sans attendre et performance.now() avance d'autant.
 * Le résultat ne dépend plus de la vitesse de la machine. Réservé au code sans lecture de fichier ni réseau.
 */
export async function withFakeTime(run) {
  const real = { setTimeout: globalThis.setTimeout, now: performance.now };
  let now = 0, order = 0, timers = [], stopped = false;
  globalThis.setTimeout = (fn, ms = 0) => { timers.push({ fn, at: now + Math.max(1, ms), order: order++ }); };
  performance.now = () => now;
  const step = () => { // setImmediate passe quand toutes les promesses en cours ont avancé
    if (stopped) return;
    timers.sort((a, b) => a.at - b.at || a.order - b.order);
    const next = timers.shift();
    if (next) { now = next.at; next.fn(); }
    setImmediate(step);
  };
  setImmediate(step);
  try {
    return await run();
  } finally {
    stopped = true;
    globalThis.setTimeout = real.setTimeout;
    performance.now = real.now;
  }
}
