// Trouver les cartes d'une image par leurs quatre coins : détecteur QuadDet de CardCorpus (scripts/export-detector.py), exécuté
// par ONNX Runtime Web. Contrairement au contour (contour.js), il voit une carte tenue à la main, en partie cachée ou devant un
// fond chargé. Fonctions pures testées avec node --test ; le moteur est celui de deep.js.
import { createEngine } from './engine.js';
import { CARD_RATIO } from './fingerprint.js';

const STRIDE = 4; // une case de la sortie = 4 × 4 pixels
const GREY = 114 / 255; // remplissage autour de l'image
const SCALE = { low: [0, 0, 0], step: [1 / 255, 1 / 255, 1 / 255] }; // d'un niveau de couleur à l'entrée du réseau (voir pack, native.js)
const MULTIPLE = 32; // côtés acceptés par le réseau
export const DETECT_SIDE = 640; // grand côté de l'image analysée

/** Entrée du réseau : l'image réduite à `side` pixels au plus, en haut à gauche d'un fond gris. { x, w, h, gain } */
export function detectorInput(rgba, width, height, side = DETECT_SIDE) {
  const gain = Math.min(1, side / Math.max(width, height));
  const nw = Math.max(1, Math.round(width * gain)), nh = Math.max(1, Math.round(height * gain));
  const w = Math.ceil(nw / MULTIPLE) * MULTIPLE, h = Math.ceil(nh / MULTIPLE) * MULTIPLE, plane = w * h;
  const x = new Float32Array(3 * plane).fill(GREY);
  for (let j = 0; j < nh; j++) {
    const fy = Math.max(0, Math.min(height - 1, ((j + 0.5) * height) / nh - 0.5)), y0 = Math.floor(fy), y1 = Math.min(height - 1, y0 + 1), v = fy - y0;
    for (let i = 0; i < nw; i++) {
      const fx = Math.max(0, Math.min(width - 1, ((i + 0.5) * width) / nw - 0.5)), x0 = Math.floor(fx), x1 = Math.min(width - 1, x0 + 1), u = fx - x0;
      const a = (y0 * width + x0) * 4, b = (y0 * width + x1) * 4, c = (y1 * width + x0) * 4, d = (y1 * width + x1) * 4;
      for (let k = 0; k < 3; k++) {
        x[k * plane + j * w + i] = ((rgba[a + k] * (1 - u) + rgba[b + k] * u) * (1 - v) + (rgba[c + k] * (1 - u) + rgba[d + k] * u) * v) / 255;
      }
    }
  }
  return { x, w, h, gain };
}

/**
 * Sortie du réseau (15 × rows × cols) → [{ score, quad: [[x, y] × 4] }], la plus sûre d'abord, en pixels de l'entrée. Par case :
 * score d'un centre de carte, décalage du centre (2), logarithme de la taille, quatre coins (8) ; puis score d'un coin et son
 * décalage (2). Chaque coin est recalé sur le coin le plus sûr trouvé tout près.
 */
export function decodeCards(out, cols, rows, { conf = 0.2, cornerConf = 0.1, snap = 0.08, limit = 20 } = {}) {
  const plane = cols * rows, at = (channel, i) => out[channel * plane + i];
  const centres = [], peaks = [];
  for (let i = 0; i < plane; i++) {
    const cx = i % cols, cy = Math.floor(i / cols);
    if (at(0, i) > conf) centres.push(i);
    if (at(12, i) > cornerConf) peaks.push({ x: (cx + 0.5 + at(13, i)) * STRIDE, y: (cy + 0.5 + at(14, i)) * STRIDE, score: at(12, i) });
  }
  return centres.sort((a, b) => at(0, b) - at(0, a)).slice(0, limit).map((i) => {
    const x = ((i % cols) + 0.5 + at(1, i)) * STRIDE, y = (Math.floor(i / cols) + 0.5 + at(2, i)) * STRIDE;
    const size = Math.exp(Math.max(-4, Math.min(8, at(3, i)))) * STRIDE;
    const quad = [0, 1, 2, 3].map((k) => {
      const corner = [x + at(4 + 2 * k, i) * size, y + at(5 + 2 * k, i) * size];
      let best = null;
      for (const p of peaks) if (Math.hypot(p.x - corner[0], p.y - corner[1]) <= snap * size && (!best || p.score > best.score)) best = p;
      return best ? [best.x, best.y] : corner;
    });
    return { score: at(0, i), quad };
  });
}

export const quadArea = (q) => Math.abs(q.reduce((t, [x, y], i) => { const [u, v] = q[(i + 1) % 4]; return t + x * v - u * y; }, 0)) / 2;

/** Coins dans l'ordre haut gauche, haut droit, bas droit, bas gauche, pour une carte tenue à peu près droite. */
export function uprightQuad(quad) {
  const cx = quad.reduce((t, p) => t + p[0], 0) / 4, cy = quad.reduce((t, p) => t + p[1], 0) / 4;
  const round = [...quad].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx)); // sens des aiguilles
  const side = (i) => Math.hypot(round[(i + 1) % 4][0] - round[i % 4][0], round[(i + 1) % 4][1] - round[i % 4][1]);
  // le côté du haut est l'un des deux petits côtés, celui dont le milieu est le plus haut
  const short = side(0) + side(2) <= side(1) + side(3) ? [0, 2] : [1, 3];
  const height = (i) => round[i][1] + round[(i + 1) % 4][1];
  const first = height(short[0]) <= height(short[1]) ? short[0] : short[1];
  return [0, 1, 2, 3].map((k) => round[(first + k) % 4]);
}

/** Quadrilatère agrandi (ou réduit) autour de son centre : `x` et `y` en part de la largeur et de la hauteur. */
export function growQuad([a, b, c, d], x, y = x) {
  const mix = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const at = (u, v) => mix(mix(a, b, u), mix(d, c, u), v);
  return [at(-x, -y), at(1 + x, -y), at(1 + x, 1 + y), at(-x, 1 + y)];
}

const VARIANT_GROW = [-0.03, 0, 0.03];
const VARIANT_INSET = [0.07, 0.14];
/**
 * Façons de redresser une carte trouvée : un coin caché (doigt, texte par-dessus) est souvent mal placé, il est alors déduit des
 * trois autres (parallélogramme), ou ramené vers son voisin (doigt pris pour le bord) ; et les bords, un peu plus serrés ou
 * plus larges. Un tableau par forme : 9 tailles, la 5e inchangée.
 */
export function quadVariants(quad) {
  const swap = (k, p) => quad.map((q, i) => (i === k ? p : q));
  const shapes = [quad];
  for (let k = 0; k < 4; k++) {
    const [a, b, c] = [1, 2, 3].map((n) => quad[(k + n) % 4]);
    shapes.push(swap(k, [a[0] + c[0] - b[0], a[1] + c[1] - b[1]]));
    const beside = quad[k ^ 1]; // l'autre coin du même bord, haut ou bas
    for (const t of VARIANT_INSET) shapes.push(swap(k, [quad[k][0] + (beside[0] - quad[k][0]) * t, quad[k][1] + (beside[1] - quad[k][1]) * t]));
  }
  return shapes.map((q) => VARIANT_GROW.flatMap((x) => VARIANT_GROW.map((y) => growQuad(q, x, y))));
}

/**
 * Entourage d'une carte (la moitié de sa taille de chaque côté), réduit `step` fois par moyenne de blocs, avec ses coins dans cette
 * image ; `restore` : des coins trouvés là, dans l'image d'origine.
 */
export function shrinkAround(rgba, width, height, quad, step) {
  if (step <= 1) return { rgba, width, height, quad, restore: (q) => q };
  const [xs, ys] = [0, 1].map((k) => quad.map((p) => p[k]));
  const span = (list, size) => {
    const lo = Math.min(...list), hi = Math.max(...list), margin = (hi - lo) / 2;
    const from = Math.max(0, Math.min(size - step, Math.floor(lo - margin)));
    return [from, Math.max(1, Math.floor((Math.min(size, Math.ceil(hi + margin)) - from) / step))];
  };
  const [left, w] = span(xs, width), [top, h] = span(ys, height);
  const out = new Uint8ClampedArray(w * h * 4), n = step * step;
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < step; j++) {
      let i = ((top + y * step + j) * width + left + x * step) * 4;
      for (let k = 0; k < step; k++, i += 4) { r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; }
    }
    out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
  }
  return {
    rgba: out, width: w, height: h, quad: quad.map(([x, y]) => [(x - left) / step, (y - top) / step]),
    restore: (q) => q.map(([x, y]) => [x * step + left, y * step + top]),
  };
}

/** Carte redressée à partir de ses coins (perspective), w × h pixels ; hors de l'image, le bord est répété (`outside` : son opacité). */
export function warpQuad(rgba, width, height, [a, b, c, d], w = 252, h = Math.round(w / CARD_RATIO), { outside = 255 } = {}) {
  const dx1 = b[0] - c[0], dx2 = d[0] - c[0], sx = a[0] - b[0] + c[0] - d[0], dy1 = b[1] - c[1], dy2 = d[1] - c[1], sy = a[1] - b[1] + c[1] - d[1];
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9, g = (sx * dy2 - dx2 * sy) / det, k = (dx1 * sy - sx * dy1) / det;
  const out = new Uint8ClampedArray(w * h * 4);
  const xu = b[0] - a[0] + g * b[0], xv = d[0] - a[0] + k * d[0], yu = b[1] - a[1] + g * b[1], yv = d[1] - a[1] + k * d[1];
  const right = width - 1, bottom = height - 1, line = width * 4;
  // écrit pour la vitesse : le live redresse une centaine de fois par image
  for (let j = 0, o = 0; j < h; j++) {
    const v = (j + 0.5) / h, zv = k * v + 1, px0 = xv * v + a[0], py0 = yv * v + a[1];
    for (let i = 0; i < w; i++, o += 4) {
      const u = (i + 0.5) / w, z = 1 / (g * u + zv);
      const px = (xu * u + px0) * z - 0.5, py = (yu * u + py0) * z - 0.5;
      const fx = px < 0 ? 0 : px > right ? right : px, fy = py < 0 ? 0 : py > bottom ? bottom : py;
      const x0 = fx | 0, y0 = fy | 0, p = fx - x0, q = fy - y0;
      const at = y0 * line + x0 * 4, east = x0 < right ? 4 : 0, south = y0 < bottom ? line : 0;
      const wb = p * (1 - q), wc = (1 - p) * q, wd = p * q, wa = 1 - p - wc;
      out[o] = rgba[at] * wa + rgba[at + east] * wb + rgba[at + south] * wc + rgba[at + south + east] * wd;
      out[o + 1] = rgba[at + 1] * wa + rgba[at + east + 1] * wb + rgba[at + south + 1] * wc + rgba[at + south + east + 1] * wd;
      out[o + 2] = rgba[at + 2] * wa + rgba[at + east + 2] * wb + rgba[at + south + 2] * wc + rgba[at + south + east + 2] * wd;
      out[o + 3] = px < -0.5 || py < -0.5 || px > right + 0.5 || py > bottom + 0.5 ? outside : 255;
    }
  }
  return { rgba: out, width: w, height: h };
}

const SAME = 0.02; // écart permis entre les scores (0 à 1) des deux moteurs
/** Les deux moteurs voient-ils les mêmes cartes ? Compare les scores des centres et des coins. */
export function sameScores(a, b, [, , h, w]) {
  const plane = (w / STRIDE) * (h / STRIDE);
  if (a.length !== b.length) return false;
  for (const channel of [0, 12]) for (let i = channel * plane; i < (channel + 1) * plane; i++) if (!(Math.abs(a[i] - b[i]) <= SAME)) return false;
  return true;
}

/** Le détecteur : `find(rgba, width, height)` → [{ score, quad }] en pixels de l'image. `run` : le réseau (createRunner). */
export function createDetector(run, options) {
  const engine = createEngine(run, { same: sameScores, ...options });
  return {
    engine,
    async find(rgba, width, height, { side = DETECT_SIDE, ...decode } = {}) {
      const { x, w, h, gain } = detectorInput(rgba, width, height, side);
      const out = await engine.run({ x, dims: [1, 3, h, w], scale: SCALE });
      return decodeCards(out, w / STRIDE, h / STRIDE, decode).map(({ score, quad }) => ({ score, quad: quad.map(([px, py]) => [px / gain, py / gain]) }));
    },
  };
}
