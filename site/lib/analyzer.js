// Analyse des images de l'aperçu : dans un worker quand le navigateur le permet (modules dans les workers), sinon sur le
// fil principal, avec le même code (createPoseSearch). `look(rgba, width, height)` → { hash, top, pose, glare, ms }.
import { createPoseSearch, acceptMatch, lookRect, GUIDE, POSES } from './scan.js';
import { cropRGBA, glareShare, SCAN_RULE } from './fingerprint.js';
import { lookPhoto } from './contour.js';
import { nativePort } from './native.js';

/**
 * Adresse (absolue) du dossier des modèles, chargés en arrière-plan dans le worker : `deepBase` pour le scanner (second
 * recours, deep.js), `liveBase` pour un live (pas OpenCV), avec `liveParts` : 'detector' (cartes d'une image), puis 'model'
 * (second recours). Rien sans. `gpu` : essayer le processeur graphique pour le live (engine.js).
 */
export function createAnalyzer(index, { deepBase = null, liveBase = null, liveParts = ['detector', 'model'], gpu = false } = {}) {
  const inline = () => {
    const search = createPoseSearch();
    return {
      threaded: false,
      bitmaps: false,
      async look(rgba, width, height) {
        const t0 = performance.now();
        const look = search.look(index, rgba, width, height);
        const guide = cropRGBA(rgba, width, height, GUIDE);
        return { ...look, glare: glareShare(guide.rgba, guide.width, guide.height), ms: performance.now() - t0 };
      },
      async photo(rgba, width, height) {
        return { ...lookPhoto(null, index, rgba, width, height, { rule: SCAN_RULE, accept: acceptMatch, poses: POSES, lookRect }), width, height };
      },
      deepReady: false,
      async whenLive() { return false; },
      async whenDeep() { return false; },
      async deep() { return { top: [], ran: false }; },
      reset() { search.reset(); },
      close() {},
    };
  };
  let worker;
  try {
    worker = new Worker(new URL('./scan-worker.js', import.meta.url), { type: 'module' });
  } catch {
    return inline();
  }
  let fallback = null; // worker refusé (navigateur sans modules dans les workers) : analyse sur le fil principal
  let next = 1;
  let bitmaps = false; // le worker sait lire des ImageBitmap (OffscreenCanvas)
  let deepReady = false; // second recours chargé dans le worker
  let settleDeep;
  const deepSettled = new Promise((resolve) => { settleDeep = resolve; }); // true : second recours chargé ; false : il ne viendra pas
  let liveReady = false; // détecteur du live chargé dans le worker
  let last = {}; // dernière image d'un live : { engine, compareMs }, moteur du détecteur (voir engine.js) et temps de la comparaison
  let settleLive;
  const liveSettled = new Promise((resolve) => { settleLive = resolve; }); // true : détecteur chargé ; false : il ne viendra pas
  if (!liveBase || !liveParts.includes('detector')) settleLive(false);
  if (!deepBase && !(liveBase && liveParts.includes('model'))) settleDeep(false);
  const waiting = new Map();
  const fail = () => {
    fallback ??= inline();
    settleLive(false);
    settleDeep(false);
    worker.terminate();
    for (const [, { reject }] of waiting) reject(new Error('worker indisponible'));
    waiting.clear();
  };
  worker.onerror = fail;
  worker.onmessage = ({ data }) => {
    if (data.type === 'ready') { bitmaps = data.bitmaps; return; }
    if (data.type === 'deep-ready') { deepReady = true; settleDeep(true); return; }
    if (data.type === 'deep-failed') { settleDeep(false); return; }
    if (data.type === 'live-ready') { liveReady = true; settleLive(true); return; }
    if (data.type === 'live-failed') { settleLive(false); return; }
    const job = waiting.get(data.id);
    if (!job) return;
    if (data.type === 'crop') { job.onCrop?.(data.crop); return; }
    waiting.delete(data.id);
    if (data.error) job.reject(new Error(data.error)); else job.resolve(data);
  };
  const native = deepBase || liveBase ? nativePort() : null;
  worker.postMessage({ type: 'index', index, deep: deepBase, live: liveBase, liveParts, gpu, native }, native ? [native] : []);
  return {
    get threaded() { return !fallback; },
    get bitmaps() { return !fallback && bitmaps; },
    /** Image déjà réduite par le navigateur (createImageBitmap), lue dans le worker : rien à faire sur le fil principal. */
    lookBitmap(bitmap) {
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        worker.postMessage({ type: 'frame', id, bitmap }, [bitmap]);
      });
    },
    look(rgba, width, height) {
      if (fallback) return fallback.look(rgba, width, height);
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        worker.postMessage({ type: 'frame', id, buffer: rgba.buffer, width, height }, [rgba.buffer]);
      });
    },
    /** Photo entière : la carte y est cherchée par son contour, où qu'elle soit (voir lookPhoto dans contour.js). */
    photo(rgba, width, height) {
      if (fallback) return fallback.photo(rgba, width, height);
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        worker.postMessage({ type: 'photo', id, buffer: rgba.buffer, width, height }, [rgba.buffer]);
      });
    },
    get deepReady() { return !fallback && deepReady; },
    get liveReady() { return !fallback && liveReady; },
    get engine() { return last.engine; },
    get compareMs() { return last.looks?.length ? last.compareMs : null; },
    /** Attend la fin du chargement du détecteur du live : true s'il est prêt, false s'il n'est pas disponible. */
    whenLive: () => liveSettled.then((ok) => ok && !fallback),
    /** De même pour le second recours. */
    whenDeep: () => deepSettled.then((ok) => ok && !fallback),
    /** Live (voir lookLive dans live.js) : les cartes d'une image, `side` étant le grand côté donné au détecteur ; `onCrop` : voir lookLive. */
    live(rgba, width, height, side, onCrop) {
      if (fallback || !liveReady) return Promise.reject(new Error('détecteur indisponible'));
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve: (data) => { last = data; resolve(data.looks); }, reject, onCrop });
        worker.postMessage({ type: 'live', id, buffer: rgba.buffer, width, height, side }, [rgba.buffer]);
      });
    },
    /** Live : réponse du modèle pour une carte redressée, [{ id, sim }]. */
    recognise(rgba, width, height) {
      if (fallback || !deepReady) return Promise.resolve([]);
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve: ({ top }) => resolve(top), reject });
        const { buffer } = rgba.slice(); // une copie : l'image sert encore si la carte n'est pas reconnue
        worker.postMessage({ type: 'recognise', id, buffer, width, height }, [buffer]);
      });
    },
    /** Second recours sur la dernière image analysée : { top: [{ id, sim }], ran, ms }. */
    deep({ turn = 0, frame = false } = {}) {
      if (fallback || !deepReady) return Promise.resolve({ top: [], ran: false });
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        worker.postMessage({ type: 'deep', id, turn, frame });
      });
    },
    reset() { if (fallback) fallback.reset(); else worker.postMessage({ type: 'reset' }); },
    close() { worker.terminate(); fallback?.close(); },
  };
}

// Analyseur gardé d'une ouverture du scanner (ou du live) à l'autre : les modèles ne sont pas relancés à chaque fois. Libéré
// (avec sa mémoire) après IDLE_MS sans scanner.
const IDLE_MS = 3 * 60 * 1000;
let kept = null; // { analyzer, index, live, timer }

/** L'analyseur gardé s'il convient encore, sinon un nouveau (`create`). À rendre avec releaseAnalyzer. */
export function acquireAnalyzer(index, options, { create = createAnalyzer } = {}) {
  const live = !!options.liveBase;
  if (kept) {
    clearTimeout(kept.timer);
    if (kept.index === index && kept.live === live && kept.analyzer.threaded) { kept.analyzer.reset(); return kept.analyzer; }
    kept.analyzer.close();
  }
  kept = { analyzer: create(index, options), index, live, timer: null };
  return kept.analyzer;
}

/** Scanner quitté : l'analyseur reste prêt quelque temps, puis est fermé. */
export function releaseAnalyzer(analyzer, { idleMs = IDLE_MS } = {}) {
  if (kept?.analyzer !== analyzer) { analyzer.close(); return; }
  clearTimeout(kept.timer);
  kept.timer = setTimeout(() => { analyzer.close(); if (kept?.analyzer === analyzer) kept = null; }, idleMs);
  kept.timer.unref?.(); // sous Node (tests), ne retient pas le processus
}
