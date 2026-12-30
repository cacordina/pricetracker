// Reconnaissance par l'image hors du fil principal : l'aperçu reste fluide et la lecture du numéro (OCR) tourne en même
// temps sur un autre cœur. Reçoit l'index des empreintes une fois, puis les images de l'aperçu (RGBA, transférées).
// OpenCV (contour de la carte, voir contour.js) est chargé en arrière-plan ; en attendant, les découpages du cadre seuls.
import { createPoseSearch, acceptMatch, lookRect, GUIDE, POSES } from './scan.js';
import { nearest, cropRGBA, glareShare, rotateQuarter, CARD_RATIO, SCAN_RULE } from './fingerprint.js';
import { loadOpenCV, lookAny, lookPhoto, warpCard } from './contour.js';
import { lookLive, withDistances } from './live.js';
import { loadDeep, loadDetector, loadGpuRunner, DETECTOR, agreeing, acceptDeep, photoWindows, windowsAround, bestWindow, DEEP_MARGINS } from './deep.js';

import { nativeCalls } from './native.js';

const RULE = SCAN_RULE;
let index = null;
let cv = null;
let cvReady = Promise.resolve(); // résolue quand OpenCV est chargé (ou a échoué)
let cvMs = null; // durée du chargement d'OpenCV
let cvError = null;
let canvas = null; // OffscreenCanvas où les ImageBitmap sont lues
const search = createPoseSearch();
let detector = null; // cartes d'une image, pour le live (detect.js)
let deep = null; // second recours (deep.js) : { embed, index }, une fois chargé
let deepState = 'absent'; // absent, chargement, prêt, ou « erreur : … »
let deepMs = null;
let last = null; // dernière image analysée et son contour, pour le second recours

/**
 * Second recours sur la dernière image (ou `target`) : la carte trouvée par le contour (ou la partie `rect`), dans les deux
 * sens ; sans contour, ou avec `frame`, le cadre de visée, tourné de `turn` quarts de tour.
 */
async function deepLook(target = last, { turn = 0, frame = false } = {}) {
  if (!deep || !target) return { top: [], ran: false };
  const t0 = performance.now();
  const { rgba, width, height, contour, rect } = target;
  if ((frame || !contour) && !rect) {
    // Carte non trouvée par le contour (main, pochette, fond chargé) : deux découpages du cadre, qui doivent s'accorder.
    const cards = DEEP_MARGINS.map((m) => cropRGBA(rgba, width, height, { x: GUIDE.x + m, y: GUIDE.y + m, w: GUIDE.w - 2 * m, h: GUIDE.h - 2 * m }))
      .map((c) => (turn ? { ...rotateQuarter(c.rgba, c.width, c.height, turn) } : c));
    const [a, b] = (await deep.embed(cards)).map((v) => deep.index.nearest(v, { limit: 5 }));
    return { top: agreeing(a, b), best: (a[0].sim >= b[0].sim ? a : b)[0].sim, ran: true, ms: performance.now() - t0, contour: false };
  }
  const card = contour && cv ? warpCard(cv, rgba, width, height, contour) : cropRGBA(rgba, width, height, rect);
  const turned = { ...rotateQuarter(card.rgba, card.width, card.height, 2) };
  const vecs = await deep.embed([card, turned]);
  const tops = vecs.map((v) => deep.index.nearest(v, { limit: 5 }));
  const top = tops[0][0]?.sim >= (tops[1][0]?.sim ?? -1) ? tops[0] : tops[1];
  return { top, best: top[0]?.sim, ran: true, ms: performance.now() - t0, contour: !!contour };
}

/** Photo où rien n'a été reconnu : le modèle passe sur des fenêtres qui couvrent toute l'image (quelques secondes). */
async function deepWindows(rgba, width, height) {
  if (!deep) return [];
  const run = async (list) => {
    const tops = [];
    for (let i = 0; i < list.length; i += 2) {
      const vecs = await deep.embed(list.slice(i, i + 2).map((rect) => cropRGBA(rgba, width, height, rect)));
      tops.push(...vecs.map((v) => deep.index.nearest(v, { limit: 5 })));
    }
    return tops;
  };
  const list = photoWindows(width, height, CARD_RATIO);
  const tops = await run(list);
  const found = bestWindow(tops);
  if (found.length) return found;
  const at = tops.reduce((best, t, i) => (t[0].sim > tops[best][0].sim ? i : best), 0);
  return bestWindow([tops[at], ...await run(windowsAround(list[at]))]);
}

/**
 * Propose le processeur graphique au détecteur, en arrière-plan (voir engine.js). Pas au modèle : sur le téléphone de Cac, il n'y
 * répondait pas en 30 s et ralentissait le reste.
 */
const speedUp = ({ engine }, { gpu, live }) => gpu && !engine.state.native && loadGpuRunner(live, DETECTOR).then((run) => (run ? engine.accelerate(run) : engine.refuse('indisponible')), engine.refuse);

self.onmessage = ({ data }) => {
  if (data.type === 'index') {
    const options = { native: data.native ? nativeCalls(data.native) : null }; // dans l'application Android
    index = data.index;
    nearest(index, new Uint8Array(64), { limit: 1 }); // prépare l'index (recopie en mots de 32 bits) dès maintenant
    if (data.live) {
      const find = data.liveParts.includes('detector') ? loadDetector(data.live, options).then(async (d) => {
        await d.find(new Uint8ClampedArray(640 * 640 * 4), 640, 640); // la première analyse est deux fois plus lente : faite ici, à vide
        detector = d;
        self.postMessage({ type: 'live-ready' });
        speedUp(d, data);
      },
        (err) => { console.warn('Live :', err); self.postMessage({ type: 'live-failed' }); }) : Promise.resolve();
      // le modèle ensuite, sans faire attendre : il sert aux cartes que l'empreinte ne reconnaît pas
      if (data.liveParts.includes('model')) find.then(() => loadDeep(data.live, options)).then((m) => { deep = m; self.postMessage({ type: 'deep-ready' }); },
        (err) => { console.warn('Live, modèle :', err); self.postMessage({ type: 'deep-failed' }); });
    } else if (data.opencv !== false) {
      const t0 = performance.now();
      cvReady = loadOpenCV().then((m) => { cv = m.cv; cvMs = performance.now() - t0; }, (err) => { cvError = String(err?.message ?? err); });
    }
    if (data.deep) {
      deepState = 'chargement';
      const t0 = performance.now();
      loadDeep(data.deep, options).then((m) => { deep = m; deepState = 'prêt'; deepMs = performance.now() - t0; self.postMessage({ type: 'deep-ready' }); },
        (err) => { deepState = `erreur : ${String(err?.message ?? err)}`; self.postMessage({ type: 'deep-failed' }); });
    }
    // Images reçues toutes faites (ImageBitmap réduite par le navigateur) si l'on peut les lire ici.
    self.postMessage({ type: 'ready', bitmaps: typeof OffscreenCanvas === 'function' });
    return;
  }
  if (data.type === 'reset') { search.reset(); last = null; return; }
  if (data.type === 'deep') {
    deepLook(last, data).then((r) => self.postMessage({ id: data.id, ...r, deep: deepState }), (err) => self.postMessage({ id: data.id, error: String(err?.message ?? err) }));
    return;
  }
  if (data.type === 'live') {
    // Live (voir live.js) : les cartes de l'image, trouvées par le détecteur et comparées au catalogue.
    const { width, height, side } = data;
    const t0 = performance.now();
    let detectMs = 0;
    const find = async (...args) => { const t = performance.now(), quads = await detector.find(...args); detectMs = performance.now() - t; return quads; };
    lookLive({ index, detector: { find } }, new Uint8ClampedArray(data.buffer), width, height, side, {
      onCrop: (crop) => self.postMessage({ type: 'crop', id: data.id, crop }, [crop.rgba.buffer]),
    }).then((looks) => self.postMessage({ id: data.id, looks, engine: detector.engine.state, compareMs: performance.now() - t0 - detectMs }), (err) => self.postMessage({ id: data.id, error: String(err?.message ?? err) }));
    return;
  }
  if (data.type === 'recognise') {
    const card = { rgba: new Uint8ClampedArray(data.buffer), width: data.width, height: data.height };
    deep.embed([card])
      .then(([vec]) => self.postMessage({ id: data.id, top: withDistances(index, card, deep.index.nearest(vec, { limit: 5 })) }), (err) => self.postMessage({ id: data.id, error: String(err?.message ?? err) }));
    return;
  }
  if (data.type === 'photo') {
    // Une photo peut arriver dès l'ouverture : OpenCV est attendu, sans bloquer s'il ne vient pas.
    Promise.race([cvReady, new Promise((resolve) => setTimeout(resolve, 6000))]).then(() => {
      const { id, buffer, width, height } = data;
      const rgba = new Uint8ClampedArray(buffer);
      const look = lookPhoto(cv, index, rgba, width, height, { rule: RULE, accept: acceptMatch, poses: POSES, lookRect });
      // Second recours tout de suite, sur la photo : la caméra continue d'envoyer ses images entre-temps.
      const help = acceptMatch(look.top, RULE) ? null : deepLook({ rgba, width, height, contour: look.seen, rect: look.rect }).catch(() => null);
      return Promise.resolve(help)
        .then((r) => (!help || acceptDeep(r?.top ?? []) ? r?.top : deepWindows(rgba, width, height).catch(() => [])))
        .then((deepTop) => self.postMessage({ id, ...look, width, height, deepTop: deepTop ?? [] }));
    }).catch((err) => self.postMessage({ id: data.id, error: String(err?.message ?? err) }));
    return;
  }
  if (data.type !== 'frame') return;
  const { id } = data;
  try {
    let rgba, width, height;
    if (data.bitmap) {
      ({ width, height } = data.bitmap);
      canvas ??= new OffscreenCanvas(width, height);
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(data.bitmap, 0, 0);
      data.bitmap.close();
      rgba = ctx.getImageData(0, 0, width, height).data;
    } else {
      ({ width, height } = data);
      rgba = new Uint8ClampedArray(data.buffer);
    }
    const t0 = performance.now();
    const look = lookAny(cv, index, search, rgba, width, height, { rule: RULE, accept: acceptMatch });
    last = { rgba, width, height, contour: look.seen ?? null };
    const guide = cropRGBA(rgba, width, height, GUIDE);
    const glare = glareShare(guide.rgba, guide.width, guide.height);
    self.postMessage({ id, hash: look.hash, top: look.top, pose: look.pose, contour: look.contour, seen: look.seen ?? null, seenPose: look.seenPose ?? null, width, height, opencv: cv ? 'prêt' : cvError ? `erreur : ${cvError}` : 'chargement', cvMs, glare, deep: deepState, deepMs, ms: performance.now() - t0 });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
