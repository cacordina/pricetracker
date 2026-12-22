// Reconnaissance par l'image hors du fil principal : l'aperçu reste fluide et la lecture du numéro (OCR) tourne en même
// temps sur un autre cœur. Reçoit l'index des empreintes une fois, puis les images de l'aperçu (RGBA, transférées).
// OpenCV (contour de la carte, voir contour.js) est chargé en arrière-plan ; en attendant, les découpages du cadre seuls.
import { createPoseSearch, acceptMatch, lookRect, GUIDE, POSES } from './scan.js';
import { nearest, cropRGBA, glareShare, rotateQuarter, SCAN_RULE } from './fingerprint.js';
import { loadOpenCV, lookAny, lookPhoto, warpCard } from './contour.js';
import { loadDeep } from './deep.js';

const RULE = SCAN_RULE;
let index = null;
let cv = null;
let cvReady = Promise.resolve(); // résolue quand OpenCV est chargé (ou a échoué)
let cvMs = null; // durée du chargement d'OpenCV
let cvError = null;
let canvas = null; // OffscreenCanvas où les ImageBitmap sont lues
const search = createPoseSearch();
let deep = null; // second recours (deep.js) : { embed, index }, une fois chargé
let deepState = 'absent'; // absent, chargement, prêt, ou « erreur : … »
let deepMs = null;
let last = null; // dernière image analysée et son contour, pour le second recours

/** Second recours sur la dernière image (ou `target`) : la carte (contour, sinon le cadre de visée) dans les deux sens. */
async function deepLook(target = last) {
  if (!deep || !target) return { top: [], ran: false };
  const t0 = performance.now();
  const { rgba, width, height, contour, rect = GUIDE } = target;
  const card = contour && cv ? warpCard(cv, rgba, width, height, contour) : cropRGBA(rgba, width, height, rect);
  const turned = { ...rotateQuarter(card.rgba, card.width, card.height, 2) };
  const vecs = await deep.embed([card, turned]);
  const tops = vecs.map((v) => deep.index.nearest(v, { limit: 5 }));
  const top = tops[0][0]?.sim >= (tops[1][0]?.sim ?? -1) ? tops[0] : tops[1];
  return { top, ran: true, ms: performance.now() - t0, contour: !!contour };
}

self.onmessage = ({ data }) => {
  if (data.type === 'index') {
    index = data.index;
    nearest(index, new Uint8Array(64), { limit: 1 }); // prépare l'index (recopie en mots de 32 bits) dès maintenant
    if (data.opencv !== false) {
      const t0 = performance.now();
      cvReady = loadOpenCV().then((m) => { cv = m.cv; cvMs = performance.now() - t0; }, (err) => { cvError = String(err?.message ?? err); });
    }
    if (data.deep) {
      deepState = 'chargement';
      const t0 = performance.now();
      loadDeep(data.deep).then((m) => { deep = m; deepState = 'prêt'; deepMs = performance.now() - t0; self.postMessage({ type: 'deep-ready' }); },
        (err) => { deepState = `erreur : ${String(err?.message ?? err)}`; });
    }
    // Images reçues toutes faites (ImageBitmap réduite par le navigateur) si l'on peut les lire ici.
    self.postMessage({ type: 'ready', bitmaps: typeof OffscreenCanvas === 'function' });
    return;
  }
  if (data.type === 'reset') { search.reset(); last = null; return; }
  if (data.type === 'deep') {
    deepLook().then((r) => self.postMessage({ id: data.id, ...r, deep: deepState }), (err) => self.postMessage({ id: data.id, error: String(err?.message ?? err) }));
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
      return Promise.resolve(help).then((r) => self.postMessage({ id, ...look, width, height, deepTop: r?.top ?? [] }));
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
