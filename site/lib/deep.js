// Second recours du scanner : le modèle de reconnaissance de CardCorpus (DINOv3 ViT-S/16 affiné sur les cartes Pokémon,
// https://github.com/cardcorpus/pokemon-card-scanner, « Built with DINOv3 »), lancé quand l'empreinte ne reconnaît
// rien depuis un moment. Meilleur qu'elle sur les reflets, les cartes de biais et les photos réelles ; moins bon sur les
// images très floues : les deux se complètent (mesure : scripts/experiment-cardcorpus.py).
// Le modèle (ONNX sur 8 bits, environ 22 Mo) et les vecteurs du catalogue sont publiés avec les données
// (data/cardcorpus/), téléchargés à la première utilisation du scanner et gardés dans le cache du navigateur.
// ONNX Runtime Web vient de jsDelivr, comme OpenCV.

import { createDetector } from './detect.js';
import { createRunner } from './engine.js';
import { nativeRunner } from './native.js';

export const MATCHER = 'matcher-int8.onnx';
export const DETECTOR = 'detector.onnx'; // cartes d'une image, par leurs coins (live)
// 1.20.1 ne sait pas lire le modèle publié (« Could not find an implementation for ConvInteger ») : avant de changer de
// version ou de compression, lancer scripts/check-model.mjs (fait aussi avant chaque publication du modèle).
export const ORT_VERSION = '1.31.1';
export const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
export const IN_W = 224, IN_H = 313; // carte redressée vue par le modèle ; il n'en garde que le carré central
export const DEEP_W = IN_W, DEEP_H = IN_H;
/**
 * Acceptation d'un résultat du modèle, si l'une des règles convient : similarité de la meilleure carte, et écart avec la
 * 5e (gapRank 4), comme pour l'empreinte : les rééditions d'une même illustration, presque à égalité, ne bloquent pas ; le
 * numéro lu les départage. Mesure (400 cartes × 7 situations, 239 images sans carte) : 92 % reconnues avec chacune des
 * deux règles, aucune fausse reconnaissance. La seconde sert aux cartes brillantes tenues à la main : très ressemblantes
 * (0,86 à 0,89 sur une capture réelle), mais dont l'écart ne dépasse pas 0,15.
 */
export const DEEP_RULES = [{ minSim: 0.75, minGap: 0.2, gapRank: 4 }, { minSim: 0.85, minGap: 0.1, gapRank: 4 }];

/**
 * Sans contour, la place exacte de la carte est inconnue : deux découpages du cadre de visée (rentrés de tant, en fraction de
 * l'aperçu), qui doivent désigner la même carte (voir agreeing). Une carte tenue à la main remplit rarement tout le cadre.
 */
export const DEEP_MARGINS = [0.05, 0.12];
/**
 * Règles pour ces découpages, en plus de leur accord. L'écart y
 * compte plus que la similarité : aucune fausse reconnaissance sur 389 scènes sans carte (scripts/measure-deep.mjs), contre
 * 1 % avec 0,82 et 0,1.
 */
export const DEEP_FRAME_RULES = [{ minSim: 0.75, minGap: 0.15, gapRank: 4 }, { minSim: 0.85, minGap: 0.12, gapRank: 4 }];
/** Résultats de deux découpages : le meilleur s'ils désignent la même carte (à une réédition près), sinon rien. */
export function agreeing(a, b) {
  const names = (top, id) => top.slice(0, 3).some((r) => r.id === id);
  if (!a[0] || !b[0] || !names(a, b[0].id) || !names(b, a[0].id)) return [];
  return a[0].sim >= b[0].sim ? a : b;
}

/** Image RGBA réduite (ou agrandie) en bilinéaire à w × h. */
export function resizeRGBA(rgba, width, height, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = width / w, sy = height / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(height - 1, y0 + 1), wy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(width - 1, x0 + 1), wx = fx - x0;
      const a = (y0 * width + x0) * 4, b = (y0 * width + x1) * 4, c = (y1 * width + x0) * 4, d = (y1 * width + x1) * 4;
      const o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        out[o + k] = (rgba[a + k] * (1 - wx) + rgba[b + k] * wx) * (1 - wy) + (rgba[c + k] * (1 - wx) + rgba[d + k] * wx) * wy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * Entrée du modèle (Float32Array 3 × 224 × 224, normalisée) pour une carte redressée (portrait, RGBA), comme dans la
 * mesure : réduite à 224 × 313, carré central.
 */
export function modelInput(rgba, width, height, { mean, std }) {
  const img = width === IN_W && height === IN_H ? rgba : resizeRGBA(rgba, width, height, IN_W, IN_H);
  const top = Math.floor((IN_H - IN_W) / 2);
  const plane = IN_W * IN_W;
  const x = new Float32Array(3 * plane);
  for (let y = 0; y < IN_W; y++) {
    for (let i = 0; i < IN_W; i++) {
      const s = ((y + top) * IN_W + i) * 4, d = y * IN_W + i;
      for (let k = 0; k < 3; k++) x[k * plane + d] = (img[s + k] / 255 - mean[k]) / std[k];
    }
  }
  return x;
}

/**
 * Vecteurs du catalogue : ACP à 128 dimensions sur 8 bits (voir experiment-cardcorpus.py).
 * { ids: Uint32Array, mean: Float32Array(D), pca: Float32Array(D × 128), scale: Float32Array(128), rows: Int8Array(N × 128) }
 */
export function createDeepIndex({ ids, mean, pca, scale, rows }) {
  const K = scale.length, D = mean.length;
  return {
    size: ids.length,
    /** Les `limit` cartes les plus proches d'un vecteur du modèle : [{ id, sim }], la plus proche d'abord. */
    nearest(vec, { limit = 5 } = {}) {
      const p = new Float32Array(K);
      for (let d = 0; d < D; d++) {
        const v = vec[d] - mean[d];
        if (!v) continue;
        for (let k = 0, o = d * K; k < K; k++) p[k] += v * pca[o + k];
      }
      let n = 0;
      for (let k = 0; k < K; k++) n += p[k] * p[k];
      n = Math.sqrt(n) || 1;
      for (let k = 0; k < K; k++) p[k] = (p[k] / n) * scale[k]; // le facteur de chaque dimension passe dans la requête
      const best = [];
      for (let i = 0, o = 0; i < ids.length; i++, o += K) {
        let s = 0;
        for (let k = 0; k < K; k++) s += p[k] * rows[o + k];
        if (best.length < limit || s > best[best.length - 1].sim) {
          best.push({ id: ids[i], sim: s });
          best.sort((a, b) => b.sim - a.sim);
          if (best.length > limit) best.pop();
        }
      }
      return best;
    },
  };
}

/** Fenêtres aux proportions d'une carte qui couvrent une photo (fractions), pour une carte que le contour n'a pas trouvée. */
export function photoWindows(width, height, ratio, { sizes = [0.6], steps = 4 } = {}) {
  const full = Math.min(width, height * ratio); // plus grande carte qui tient dans la photo
  return sizes.flatMap((size) => {
    const w = (full * size) / width, h = (full * size) / ratio / height;
    return Array.from({ length: steps * steps }, (_, i) => ({ x: ((1 - w) * (i % steps)) / (steps - 1), y: ((1 - h) * Math.floor(i / steps)) / (steps - 1), w, h }));
  });
}
/** Fenêtres resserrées et décalées autour de `r`, pour préciser une première trouvaille. */
export function windowsAround(r) {
  const around = [[0.85, 0, 0], [0.7, 0, 0], [0.85, -1, 0], [0.85, 1, 0], [0.85, 0, -1], [0.85, 0, 1]];
  return around.map(([k, dx, dy]) => {
    const w = r.w * k, h = r.h * k;
    const inside = (v, size) => Math.max(0, Math.min(1 - size, v));
    return { x: inside(r.x + (r.w - w) / 2 + dx * r.w * 0.12, w), y: inside(r.y + (r.h - h) / 2 + dy * r.h * 0.12, h), w, h };
  });
}
/**
 * Fenêtres d'une photo : le meilleur résultat sûr, si une autre fenêtre met aussi cette carte en tête ; sinon rien. Règles moins
 * strictes que pour la caméra (2 photos sans carte sur 80 reconnues à tort) : une photo est choisie parce qu'elle montre une carte.
 */
export function bestWindow(tops) {
  const sure = tops.filter((t) => acceptDeep(t)).sort((a, b) => b[0].sim - a[0].sim);
  return sure.find((t) => tops.some((o) => o !== t && o[0]?.id === t[0].id)) ?? [];
}

/** Le modèle donne-t-il une carte sûre ? */
export const acceptDeep = (top, rules = DEEP_RULES) => rules.some(({ minSim, minGap, gapRank = 1 }) =>
  !!top[0] && top[0].sim >= minSim && (!top[1] || top[0].sim - top[Math.min(gapRank, top.length - 1)].sim >= minGap));

const openCache = async () => (typeof caches !== 'undefined' ? caches.open('scanner-models').catch(() => null) : null);

/**
 * Un fichier, depuis le cache du navigateur s'il y est déjà (clé : son adresse, qui porte l'empreinte du contenu).
 * `no-store` : pas de seconde copie dans le cache HTTP (le service worker laisse aussi passer ces adresses, voir sw.js).
 */
async function cachedBytes(cache, url, fetchImpl) {
  let res = cache && await cache.match(url);
  if (!res) {
    res = await fetchImpl(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${url} : HTTP ${res.status}`);
    if (cache) await cache.put(url, res.clone()).catch(() => {});
  }
  return res.arrayBuffer();
}

/** Efface les fichiers du modèle qui ne servent plus (versions précédentes). */
export async function dropStale(cache, urls) {
  const keep = new Set(urls.map((url) => new URL(url, globalThis.location?.href).href));
  for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
}

/** Adresse d'un fichier du modèle : elle ne change que si son contenu change (`files`, voir assemble-site.mjs). */
export const modelUrl = (base, name, spec) => `${base}/${name}?v=${spec.files?.[name] ?? spec.version ?? ''}`;

async function readSpec(base, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${base}/spec.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`modèle non publié (HTTP ${res.status})`);
  return res.json();
}

/** Prépare la lecture des fichiers de `base` (data/cardcorpus)  et, sauf `engine: false`, le moteur : { ort, spec, bytes(name) }. */
async function openModels(base, { fetchImpl = fetch, ortImpl = null, engine = true } = {}) {
  const spec = await readSpec(base, { fetchImpl });
  const cache = await openCache();
  if (cache && spec.files) await dropStale(cache, Object.keys(spec.files).map((name) => modelUrl(base, name, spec))).catch(() => {});
  const ort = ortImpl ?? (engine ? await import(/* @vite-ignore */ `${ORT_BASE}ort.wasm.min.mjs`) : null);
  if (ort && !ortImpl) {
    ort.env.wasm.wasmPaths = ORT_BASE;
    // Plusieurs fils seulement si la page est isolée (SharedArrayBuffer) ; GitHub Pages ne l'est pas.
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  }
  return { ort, spec, bytes: (name) => cachedBytes(cache, modelUrl(base, name, spec), fetchImpl) };
}

/** Charge le détecteur de cartes (detect.js) : le live commence avec lui seul. */
export async function loadDetector(base, options) {
  return createDetector(await loadCpuRunner(base, DETECTOR, options));
}

/** Le réseau du fichier `name` sur le processeur principal ; `native` : par l'application Android, si possible (voir native.js). */
export async function loadCpuRunner(base, name, { native = null, ...options } = {}) {
  if (native) return nativeRunner(native, name, modelUrl(base, name, await readSpec(base, options)), () => loadCpuRunner(base, name, options));
  const { ort, bytes } = await openModels(base, options);
  return createRunner(ort, await bytes(name));
}

/**
 * Le réseau du fichier `name` sur le processeur graphique (WebGPU), pour `accelerate` ; null si l'appareil n'en a pas. Moteur à part,
 * environ 29 Mo avant compression, gardé par le navigateur : à charger une fois le live lancé.
 */
export async function loadGpuRunner(base, name) {
  if (!await globalThis.navigator?.gpu?.requestAdapter()) return null;
  const { bytes } = await openModels(base);
  const ort = await import(/* @vite-ignore */ `${ORT_BASE}ort.webgpu.min.mjs`);
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = 1;
  return createRunner(ort, await bytes(name), 'webgpu');
}

/**
 * Charge le modèle et le catalogue (dans le worker). `base` : dossier des fichiers (data/cardcorpus).
 * Renvoie { embed(rgba, w, h) → Float32Array, index, spec }, ou lève une erreur (fichiers pas encore publiés…).
 */
export async function loadDeep(base, { native = null, ...options } = {}) {
  const { ort, spec, bytes } = await openModels(base, { ...options, engine: !native });
  const [run, ids, mean, pca, scale, rows] = await Promise.all([
    native ? loadCpuRunner(base, MATCHER, { native, ...options }) : bytes(MATCHER).then((model) => createRunner(ort, model)), bytes('ids.u32'), bytes('pca-mean.f32'), bytes('pca-128.f32'), bytes('pca-scale.f32'), bytes('catalog-pca128.i8'),
  ]);
  const index = createDeepIndex({
    ids: new Uint32Array(ids), mean: new Float32Array(mean), pca: new Float32Array(pca), scale: new Float32Array(scale), rows: new Int8Array(rows),
  });
  const pixel = { low: spec.mean.map((m, k) => -m / spec.std[k]), step: spec.std.map((s) => 1 / 255 / s) }; // voir modelInput, et pack (native.js)
  return {
    spec,
    index,
    /** Vecteurs (normalisés) de une ou plusieurs cartes redressées [{ rgba, width, height }]. */
    async embed(cards) {
      const plane = 3 * IN_W * IN_W;
      const x = new Float32Array(plane * cards.length);
      cards.forEach((c, i) => x.set(modelInput(c.rgba, c.width, c.height, spec), i * plane));
      const f = await run({ x, dims: [cards.length, 3, IN_W, IN_W], scale: pixel }), D = f.length / cards.length;
      return cards.map((_, i) => {
        const vec = f.slice(i * D, (i + 1) * D);
        let n = 0;
        for (let d = 0; d < D; d++) n += vec[d] * vec[d];
        n = Math.sqrt(n) || 1;
        for (let d = 0; d < D; d++) vec[d] /= n;
        return vec;
      });
    },
  };
}
