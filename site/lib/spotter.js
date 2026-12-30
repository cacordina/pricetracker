// Renfort du scanner : quand ni le cadre ni le contour ne reconnaissent la carte (tenue à la main, en pochette, fond chargé), le
// détecteur de coins du live (detect.js) la cherche dans l'image, avec la comparaison et la règle du live (live.js). Dans un worker
// à part : la caméra et le scanner continuent pendant ce temps. Mesure : scripts/measure-deep.mjs.
import { createAnalyzer } from './analyzer.js';
import { judge, LIVE_SIDES } from './live.js';
import { engineText } from './engine.js';
import { hamming, SCAN_BYTES } from './fingerprint.js';

export const SPOT_AFTER_MS = 200; // rien de reconnu depuis ce temps : le renfort commence
const NEW_SCENE_BITS = 90; // empreintes plus éloignées que cela : l'image a changé, l'attente repart de zéro
const REST_MS = 150, SLOWEST_MS = 3000, SLOWER = 1.5; // carte vue sans être reconnue (souvent floue, le temps de la poser) : attente entre deux essais, allongée peu à peu
const EMPTY_MS = 1000, EMPTIEST_MS = 5000; // aucune carte vue : attente doublée à chaque fois
const MODEL_MS = 2500, MODEL_SLOWEST_MS = 20000; // de même pour le modèle, plus lent

/**
 * `nameOf(id)` : nom d'une carte ; `recognise({ rgba, width, height })` : réponse du modèle pour une carte redressée, null s'il n'est
 * pas libre. À fermer en quittant l'écran.
 */
export function createSpotter(index, { liveBase, nameOf, recognise = async () => null }, { create = createAnalyzer, now = () => performance.now() } = {}) {
  const analyzer = create(index, { liveBase, liveParts: ['detector'] });
  let busy = false, nextAt = 0, scene = null, maybe = null, ms = null, seeing = false, found = 0;
  let rest = REST_MS, empty = EMPTY_MS, modelAt = -Infinity, modelRest = MODEL_MS;
  const fresh = () => { nextAt = 0; rest = REST_MS; empty = EMPTY_MS; modelAt = -Infinity; modelRest = MODEL_MS; };
  return {
    /** Pour le diagnostic : { ready, ms (durée du dernier essai), seeing (une carte y était vue), found (cartes reconnues), engine (voir engineText) }. */
    get state() { return { ready: analyzer.liveReady, ms, seeing, found, engine: analyzer.engine }; },
    /** Est-ce le moment de lui donner une image ? `hash` : l'empreinte de l'image actuelle. */
    due(hash) {
      if (!analyzer.liveReady || busy) return false;
      if (!scene || (hash && hamming(hash, scene, 0, SCAN_BYTES) > NEW_SCENE_BITS)) { scene = hash; fresh(); }
      return now() >= nextAt;
    },
    /** Cherche une carte : { ids, corners } (la carte, puis celles qui lui ressemblent ; ses coins en fractions de l'image), ou null. */
    async look(rgba, width, height) {
      busy = true;
      const t0 = now();
      try {
        let crop = null;
        const looks = await analyzer.live(rgba, width, height, LIVE_SIDES[0], (c) => { crop = c; });
        ms = now() - t0;
        seeing = looks.length > 0;
        let sure = null, quad = null, name = null;
        for (const look of looks) {
          const hit = judge(look, nameOf);
          if (!hit) continue;
          name ??= nameOf(hit.id);
          if (hit.level === 2 || nameOf(hit.id) === maybe) { sure = hit; quad = look.quad; break; }
        }
        maybe = name; // probable seulement : à confirmer sur l'image suivante
        if (!sure && !name && crop && now() - modelAt >= modelRest) {
          const deep = await recognise(crop);
          if (deep) {
            modelAt = now();
            modelRest = Math.min(MODEL_SLOWEST_MS, modelRest * 2);
            sure = judge({ cards: [], deep }, nameOf);
            quad = looks[0]?.quad;
          }
        }
        if (!sure) return null;
        found += 1;
        maybe = null;
        fresh();
        return { ids: [sure.id, ...sure.others], corners: quad?.map(([x, y]) => ({ x: x / width, y: y / height })) ?? null };
      } finally {
        busy = false;
        if (maybe) nextAt = 0;
        else if (seeing) { nextAt = now() + rest; rest = Math.min(SLOWEST_MS, rest * SLOWER); } else { nextAt = now() + empty; empty = Math.min(EMPTIEST_MS, empty * 2); }
      }
    },
    /** Carte reconnue autrement : la prochaine sera cherchée sans attendre. */
    reset() { maybe = null; scene = null; seeing = false; },
    close() { analyzer.close(); },
  };
}

/** L'état du renfort en une phrase, pour le diagnostic. */
export function spotterText({ ready, ms, seeing, found, engine }) {
  if (!ready) return 'Renfort (détecteur du live) : pas chargé';
  if (ms === null) return 'Renfort (détecteur du live) : prêt';
  return `Renfort (détecteur du live) : ${Math.round(ms)} ms, ${seeing ? 'carte vue' : 'aucune carte vue'}, ${found} reconnue${found > 1 ? 's' : ''} grâce à lui${engine ? ` ; ${engineText(engine)}` : ''}`;
}
