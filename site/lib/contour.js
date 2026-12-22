// Contour de la carte (OpenCV) : la carte est cherchée dans l'image (bords nets, quadrilatère aux proportions d'une
// carte), puis redressée par une transformation de perspective. Une carte penchée, de travers, vue un peu de biais ou
// mal placée dans le cadre redevient une image droite de la carte seule : une seule empreinte suffit. OpenCV (`cv`) est
// passé en paramètre : chargé à la demande dans le navigateur (voir loadOpenCV), depuis npm pour les tests et la mesure.
import { scanHash, nearest, rotateQuarter, CARD_RATIO } from './fingerprint.js';

export const OPENCV_URL = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js';
export const WARP_W = 252, WARP_H = 352; // carte redressée (proportions 63 × 88)

/**
 * OpenCV dans un worker en module (importScripts y est interdit) : le script est téléchargé puis exécuté comme un module
 * CommonJS. Environ 10 Mo (3 Mo compressés) au premier usage, gardés en cache par le navigateur.
 */
export async function loadOpenCV(url = OPENCV_URL, fetchImpl = fetch) {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`OpenCV indisponible (HTTP ${res.status})`);
  const module = { exports: {} };
  new Function('module', 'exports', await res.text())(module, module.exports); // eslint-disable-line no-new-func
  const cv = module.exports;
  // Ne pas attendre `cv` lui-même : l'objet d'Emscripten a une méthode then qui se résout en lui-même (boucle sans fin).
  if (!cv.Mat) await new Promise((resolve) => { cv.onRuntimeInitialized = resolve; });
  return { cv };
}

/** Coins dans l'ordre haut-gauche, haut-droit, bas-droit, bas-gauche (repère de l'image). */
function orderCorners(pts) {
  const bySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const byDiff = [...pts].sort((a, b) => (a.x - a.y) - (b.x - b.y));
  return [bySum[0], byDiff[3], bySum[3], byDiff[0]];
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * La carte dans l'image RGBA : ses 4 coins [{ x, y }] (haut-gauche, haut-droit, bas-droit, bas-gauche), ou null.
 * Bords (Canny) épaissis, puis tous les contours (pas seulement les extérieurs : une carte posée contre ses voisines ou
 * sur une table chargée a ses bords soudés au reste). Sont candidats les quadrilatères convexes qui couvrent de `minArea`
 * à `maxArea` de l'image, aux proportions d'une carte (à `slack` près, dans un sens ou dans l'autre), et dont le centre
 * est dans le cadre de visée (`zone`, en fractions) : une carte voisine qui dépasse sur le bord de l'aperçu est ignorée.
 * On part du plus grand, puis on descend vers un candidat emboîté presque aussi grand (≥ `nested` de sa surface) : la
 * carte dans sa pochette, ou l'intérieur de son bord, plus proche de l'image du catalogue.
 */
export function findCard(cv, rgba, width, height, opts = {}) {
  return findCards(cv, rgba, width, height, { ...opts, limit: 1 })[0] ?? null;
}

/** Médiane d'octets (histogramme). */
function median(bytes) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) hist[bytes[i]]++;
  for (let v = 0, n = 0; v < 256; v++) { n += hist[v]; if (n * 2 >= bytes.length) return v; }
  return 128;
}

/**
 * Les `limit` meilleurs contours candidats (voir findCard), du plus grand au plus petit.
 * Réglages par défaut choisis sur les vraies images (mesure « Réglages du contour », 6 situations × 150 cartes) :
 * Canny fixe 40/120 (le seuil automatique perdait 5 à 15 points sur les cartes penchées, de biais ou petites),
 * un seul candidat (3 candidats : +1,5 point mais 1,4 % de fausses reconnaissances au lieu de 0,3 %), sans descente vers
 * un contour emboîté (aucun gain mesuré, et c'est ce qui prenait l'intérieur de la carte pour la carte).
 */
export function findCards(cv, rgba, width, height, {
  limit = 1, minArea = 0.08, maxArea = 0.97, slack = 0.2, nested = 1, zone = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
  retr = 'list', canny = [40, 120], fill = 0.85,
} = {}) {
  const src = cv.matFromImageData({ data: rgba, width, height });
  const gray = new cv.Mat(), edges = new cv.Mat(), contours = new cv.MatVector(), hierarchy = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  const found = [];
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    // seuils réglés sur l'image (médiane des gris) : une carte sur un fond peu contrasté garde des bords nets
    if (canny === 'auto') {
      const med = median(gray.data);
      cv.Canny(gray, edges, Math.max(10, 0.66 * med), Math.min(255, Math.max(40, 1.33 * med)));
    } else {
      cv.Canny(gray, edges, canny[0], canny[1]);
    }
    cv.dilate(edges, edges, kernel);
    cv.findContours(edges, contours, hierarchy, retr === 'list' ? cv.RETR_LIST : cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const total = width * height;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const area = cv.contourArea(c);
      if (area < minArea * total || area > maxArea * total) { c.delete(); continue; }
      const approx = new cv.Mat();
      cv.approxPolyDP(c, approx, 0.03 * cv.arcLength(c, true), true);
      let pts = null;
      if (approx.rows === 4 && cv.isContourConvex(approx)) {
        pts = Array.from({ length: 4 }, (_, k) => ({ x: approx.data32S[k * 2], y: approx.data32S[k * 2 + 1] }));
      } else {
        // contour presque rectangulaire mais coins arrondis ou un doigt dessus : son rectangle minimal, s'il le remplit bien
        const box = cv.minAreaRect(c);
        if (area / (box.size.width * box.size.height) > fill) pts = cv.RotatedRect.points(box).map((p) => ({ x: p.x, y: p.y }));
      }
      approx.delete();
      c.delete();
      if (!pts) continue;
      const q = orderCorners(pts);
      const w = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, h = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
      if (Math.abs(Math.min(w, h) / Math.max(w, h) - CARD_RATIO) > slack) continue;
      const cx = q.reduce((t, p) => t + p.x, 0) / 4 / width, cy = q.reduce((t, p) => t + p.y, 0) / 4 / height;
      if (zone && (cx < zone.x || cx > zone.x + zone.w || cy < zone.y || cy > zone.y + zone.h)) continue;
      found.push({ area: w * h, corners: q, cx, cy });
    }
  } finally {
    [src, gray, edges, contours, hierarchy, kernel].forEach((m) => m.delete());
  }
  found.sort((a, b) => b.area - a.area);
  // le même contour peut sortir deux fois (deux bords d'un même trait épaissi) : « emboîté » veut dire nettement plus petit
  const inside = (a, b) => a.area < b.area * 0.97 && a.area >= b.area * nested
    && Math.abs(a.cx - b.cx) < 0.05 && Math.abs(a.cy - b.cy) < 0.05;
  const same = (a, b) => a.area >= b.area * 0.97 && a.area <= b.area / 0.97 && Math.abs(a.cx - b.cx) < 0.03 && Math.abs(a.cy - b.cy) < 0.03;
  const out = [];
  const used = new Set();
  for (const top of found) {
    if (out.length >= limit) break;
    if (used.has(top)) continue;
    let best = top;
    used.add(top);
    for (let next = found.find((f) => !used.has(f) && inside(f, best)); next; next = found.find((f) => !used.has(f) && inside(f, best))) { best = next; used.add(next); }
    for (const f of found) if (same(f, best) || same(f, top)) used.add(f);
    out.push(best.corners);
  }
  return out;
}

/**
 * Carte redressée (WARP_W × WARP_H, en portrait) à partir de ses coins. Une carte couchée (côté le plus long à
 * l'horizontale) est mise en portrait d'un quart de tour ; elle peut alors être à l'endroit ou à l'envers.
 */
export function warpCard(cv, rgba, width, height, corners, { inset = 0.015 } = {}) {
  // Le contour passe sur le bord des bords (épaissis) : coins rapprochés du centre, pour que la carte redressée commence
  // dans son propre bord (uni, retiré ensuite par trimBorders comme sur les images du catalogue) et pas sur la table.
  const cx = corners.reduce((t, p) => t + p.x, 0) / 4, cy = corners.reduce((t, p) => t + p.y, 0) / 4;
  let q = corners.map((p) => ({ x: p.x + (cx - p.x) * inset * 2, y: p.y + (cy - p.y) * inset * 2 }));
  const w = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, h = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
  if (w > h) q = [q[3], q[0], q[1], q[2]]; // couchée : le bord gauche devient le haut
  const src = cv.matFromImageData({ data: rgba, width, height });
  const from = cv.matFromArray(4, 1, cv.CV_32FC2, q.flatMap((p) => [p.x, p.y]));
  const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, WARP_W, 0, WARP_W, WARP_H, 0, WARP_H]);
  const m = cv.getPerspectiveTransform(from, to);
  const out = new cv.Mat();
  try {
    cv.warpPerspective(src, out, m, new cv.Size(WARP_W, WARP_H), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    return { rgba: new Uint8ClampedArray(out.data), width: WARP_W, height: WARP_H };
  } finally {
    [src, from, to, m, out].forEach((x) => x.delete());
  }
}

/**
 * Reconnaissance par le contour : { hash, top, corners, upsideDown } ou null si aucune carte n'est trouvée. La carte
 * redressée est comparée au catalogue à l'endroit et à l'envers ; le meilleur des deux est gardé.
 * `full` (facultatif) : la même image en plus grand ({ rgba, width, height }) ; le contour est cherché sur l'image réduite
 * (rapide), mais la carte est découpée dans la grande (plus de détails quand elle est petite dans l'aperçu).
 */
export function lookCard(cv, index, rgba, width, height, opts = {}, full = null) {
  let best = null;
  const k = full ? full.width / width : 1;
  const src = full ?? { rgba, width, height };
  for (const corners of findCards(cv, rgba, width, height, opts)) {
    const scaled = k === 1 ? corners : corners.map((p) => ({ x: p.x * k, y: p.y * k }));
    const card = warpCard(cv, src.rgba, src.width, src.height, scaled);
    for (const turn of [0, 2]) {
      const img = turn ? rotateQuarter(card.rgba, card.width, card.height, 2) : card;
      const hash = scanHash(img.rgba, img.width, img.height);
      const top = nearest(index, hash, { limit: 8 });
      if (top[0] && (!best || top[0].distance < best.top[0].distance)) best = { hash, top, corners, upsideDown: turn === 2 };
    }
  }
  return best;
}

/** Sens approximatif d'une carte d'après ses coins (pour lire son numéro sur l'aperçu) : { turn, tilt }, voir POSES. */
export function poseFromCorners(corners, upsideDown) {
  const [tl, tr, , bl] = corners;
  const w = dist(tl, tr), h = dist(tl, bl);
  // bord qui devient le haut de la carte redressée : le haut, ou le bord gauche pour une carte couchée
  const [a, b] = w > h ? [bl, tl] : [tl, tr];
  const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI; // 0 : carte droite ; −90 : couchée, haut à gauche
  const turn = ((w > h ? 1 : 0) + (upsideDown ? 2 : 0)) % 4;
  return { turn, tilt: Math.round(-(angle + (w > h ? 90 : 0))) || 0 };
}

/**
 * Coins de la carte dans son propre sens (haut-gauche, haut-droit, bas-droit, bas-gauche de la carte), à partir des coins
 * dans l'image et des quarts de tour de `pose` (voir poseFromCorners).
 */
export const cardCorners = (corners, { turn = 0 } = {}) => corners.map((_, i) => corners[(i - turn + 4) % 4]);

/** Partie centrale d'une image aux proportions `ratio`, en fractions. */
function centered(width, height, ratio) {
  const w = Math.min(1, (height * ratio) / width), h = Math.min(1, width / ratio / height);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/**
 * Photo choisie (RGBA, entière) : la carte cherchée par son contour, où qu'elle soit, sinon la photo supposée cadrée sur
 * la carte, dans tous les sens. Même forme de résultat que lookAny ; `rect` : partie de la photo analysée sans contour.
 */
export function lookPhoto(cv, index, rgba, width, height, { rule, accept, poses, lookRect }) {
  const card = cv ? lookCard(cv, index, rgba, width, height, { zone: null }) : null;
  const byContour = card && { hash: card.hash, top: card.top, pose: poseFromCorners(card.corners, card.upsideDown), contour: card.corners, seen: card.corners };
  if (byContour && accept(card.top, rule)) return byContour;
  let best = byContour;
  for (const pose of poses) {
    const rect = centered(width, height, pose.turn % 2 ? 1 / CARD_RATIO : CARD_RATIO);
    const look = lookRect(index, rgba, width, height, rect, pose);
    if (look.top[0] && (!best?.top[0] || look.top[0].distance < best.top[0].distance)) best = { ...look, pose, rect, contour: null, seen: byContour?.seen ?? null, seenPose: byContour?.pose ?? null };
  }
  return best ?? { hash: null, top: [], pose: poses[0], contour: null, seen: null };
}

/**
 * Une image de l'aperçu : contour d'abord (si OpenCV est prêt), et s'il donne une carte acceptée par `rule`, rien d'autre.
 * Sinon les découpages du cadre dans les différents sens (`search`, voir createPoseSearch), et le meilleur des deux.
 * Renvoie { hash, top, pose, contour, seen } (`contour` : coins de la carte retenue, ou null ; `seen` : coins de la carte
 * trouvée par le contour, retenue ou non ; `seenPose` : son sens).
 */
export function lookAny(cv, index, search, rgba, width, height, { rule, accept, contour = {}, full = null }) {
  const card = cv ? lookCard(cv, index, rgba, width, height, contour, full) : null;
  const seen = card?.corners ?? null; // carte trouvée par le contour, même si le cadre donne une meilleure empreinte
  if (card && accept(card.top, rule)) return { hash: card.hash, top: card.top, pose: poseFromCorners(card.corners, card.upsideDown), contour: card.corners, seen };
  const seenPose = card && poseFromCorners(card.corners, card.upsideDown);
  const look = search.look(index, rgba, width, height);
  if (card && card.top[0] && (!look.top[0] || card.top[0].distance < look.top[0].distance)) {
    return { hash: card.hash, top: card.top, pose: poseFromCorners(card.corners, card.upsideDown), contour: card.corners, seen };
  }
  return { ...look, contour: null, seen, seenPose };
}
