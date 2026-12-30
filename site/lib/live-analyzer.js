// Analyse d'un live sur plusieurs cœurs. Un moteur WebAssembly n'en occupe qu'un (GitHub Pages ne permet pas la mémoire partagée) :
// au lieu de se suivre, le passage rapide, le passage fin et le modèle ont donc chacun leur worker (createAnalyzer).
import { acquireAnalyzer, createAnalyzer } from './analyzer.js';
import { LIVE_SIDES } from './live.js';

const FINE_ENOUGH_MS = 450; // calculs dans l'application : au-delà, le passage rapide reste utile
const GPU_KEY = 'carnet:live-gpu';
/**
 * Essayer le processeur graphique ? Le choix fait dans le diagnostic de l'écran Live, sinon oui sur Android seulement : mesuré sur
 * un vrai téléphone, 0,6 s pour 200 cartes (22/12/2026). Sur l'iPad de Cac, son moteur ne tient pas en mémoire.
 */
export function gpuWanted(store = globalThis.localStorage, agent = globalThis.navigator?.userAgent ?? '') {
  let choice = null;
  try { choice = store?.getItem(GPU_KEY) ?? null; } catch { /* stockage refusé */ }
  return choice === null ? /Android/.test(agent) : choice === '1';
}
export function wantGpu(on, store = globalThis.localStorage) {
  try { store.setItem(GPU_KEY, on ? '1' : '0'); } catch { /* stockage refusé */ }
}

export function createLiveAnalyzer(index, { liveBase, onTime = () => {} }, { create = createAnalyzer, cores = globalThis.navigator?.hardwareConcurrency ?? 4, gpu = gpuWanted() } = {}) {
  let closed = false;
  const all = new Set();
  const fast = create(index, { liveBase, gpu: gpu && cores < 3, liveParts: cores < 3 ? ['detector', 'model'] : ['detector'] });
  let fine = fast, model = cores < 3 ? fast : null;
  // les autres ensuite : la première carte n'attend que le passage rapide
  const started = fast.whenLive().then((ok) => {
    if (!ok || closed || model) return;
    const second = create(index, { liveBase, gpu, liveParts: cores < 4 ? ['detector', 'model'] : ['detector'] });
    const third = cores < 4 ? second : create(index, { liveBase, liveParts: ['model'] });
    model = third;
    all.add(second).add(third);
    second.whenLive().then((ready) => { if (ready) fine = second; });
  });
  all.add(fast);
  const timed = async (step, job, by) => { const t0 = performance.now(), out = await job; onTime(step, performance.now() - t0, by?.engine); return out; };
  return {
    get threaded() { return fast.threaded; },
    get liveReady() { return fast.liveReady; },
    get deepReady() { return !!model?.deepReady; },
    whenLive: () => fast.whenLive(),
    /** Le modèle est-il chargé ? Attend la fin de son chargement. */
    whenDeep: () => started.then(() => (model ? model.whenDeep() : false)),
    /** Les cartes d'une image (voir lookLive) ; `side` dit quel passage. */
    async live(rgba, width, height, side, onCrop) {
      const [step, by] = side === LIVE_SIDES[0] ? ['rapide', fast] : ['fin', fine];
      const looks = await timed(step, by.live(rgba, width, height, side, onCrop), by);
      if (by.compareMs != null) onTime('comparaison', by.compareMs);
      return looks;
    },
    /** Passage fin sur le processeur graphique, ou assez rapide dans l'application : il voit mieux que le rapide, il suffit. */
    get fineOnly() { return !!fine.engine?.gpu || fine.engine?.nativeMs < FINE_ENOUGH_MS; },
    /** Où se font les calculs, pour comparer les temps : 'application', 'graphique' ou 'principal'. */
    get mode() { const e = fine.engine ?? fast.engine; return e?.native ? 'application' : e?.gpu ? 'graphique' : 'principal'; },
    /** Réponse du modèle pour une carte redressée : [{ id, sim }] ; vide s'il n'est pas chargé. */
    recognise: ({ rgba, width, height }) => (model?.deepReady ? timed('modèle', model.recognise(rgba, width, height)) : Promise.resolve([])),
    reset() { for (const a of all) a.reset(); },
    close() { closed = true; for (const a of all) a.close(); },
  };
}

/** L'analyseur du live gardé d'une ouverture à l'autre, ou un nouveau. À rendre avec releaseAnalyzer. */
export const acquireLiveAnalyzer = (index, options) => acquireAnalyzer(index, options, { create: createLiveAnalyzer });
