// Reconnaissance par l'image hors du fil principal : l'aperçu reste fluide et la lecture du numéro (OCR) tourne en même
// temps sur un autre cœur. Reçoit l'index des empreintes une fois, puis les images de l'aperçu (RGBA, transférées).
// OpenCV (contour de la carte, voir contour.js) est chargé en arrière-plan ; en attendant, les découpages du cadre seuls.
import { createPoseSearch, acceptMatch, GUIDE } from './scan.js';
import { nearest, cropRGBA, glareShare, SCAN_MAX_DISTANCE, SCAN_MIN_GAP } from './fingerprint.js';
import { loadOpenCV, lookAny } from './contour.js';

const RULE = { maxDistance: SCAN_MAX_DISTANCE, minGap: SCAN_MIN_GAP };
let index = null;
let cv = null;
const search = createPoseSearch();

self.onmessage = ({ data }) => {
  if (data.type === 'index') {
    index = data.index;
    nearest(index, new Uint8Array(64), { limit: 1 }); // prépare l'index (recopie en mots de 32 bits) dès maintenant
    if (data.opencv !== false) loadOpenCV().then((m) => { cv = m.cv; }, (err) => console.warn('OpenCV :', err));
    return;
  }
  if (data.type === 'reset') { search.reset(); return; }
  if (data.type !== 'frame') return;
  const { id, width, height } = data;
  try {
    const rgba = new Uint8ClampedArray(data.buffer);
    const t0 = performance.now();
    const look = lookAny(cv, index, search, rgba, width, height, { rule: RULE, accept: acceptMatch });
    const guide = cropRGBA(rgba, width, height, GUIDE);
    const glare = glareShare(guide.rgba, guide.width, guide.height);
    self.postMessage({ id, hash: look.hash, top: look.top, pose: look.pose, contour: look.contour, opencv: !!cv, glare, ms: performance.now() - t0 });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
