// Reconnaissance par l'image hors du fil principal : l'aperçu reste fluide et la lecture du numéro (OCR) tourne en même
// temps sur un autre cœur. Reçoit l'index des empreintes une fois, puis les images de l'aperçu (RGBA, transférées).
import { createPoseSearch, GUIDE } from './scan.js';
import { nearest, cropRGBA, glareShare } from './fingerprint.js';

let index = null;
const search = createPoseSearch();

self.onmessage = ({ data }) => {
  if (data.type === 'index') {
    index = data.index;
    nearest(index, new Uint8Array(64), { limit: 1 }); // prépare l'index (recopie en mots de 32 bits) dès maintenant
    return;
  }
  if (data.type === 'reset') { search.reset(); return; }
  if (data.type !== 'frame') return;
  const { id, width, height } = data;
  try {
    const rgba = new Uint8ClampedArray(data.buffer);
    const t0 = performance.now();
    const look = search.look(index, rgba, width, height);
    const guide = cropRGBA(rgba, width, height, GUIDE);
    const glare = glareShare(guide.rgba, guide.width, guide.height);
    self.postMessage({ id, hash: look.hash, top: look.top, pose: look.pose, glare, ms: performance.now() - t0 });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
