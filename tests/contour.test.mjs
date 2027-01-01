import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encodeIndex, scanHash, rotateQuarter } from '../site/lib/fingerprint.js';
import { findCard, lookCard, lookAny, lookPhoto, poseFromCorners, cardCorners } from '../site/lib/contour.js';
import { createPoseSearch, acceptMatch, lookFrame, lookRect, POSES } from '../site/lib/scan.js';

// OpenCV n'est pas une dépendance du dépôt (le site le charge depuis un CDN) : ces tests ne tournent que s'il est installé
// (npm install --no-save @techstark/opencv-js@4.10.0-release.1).
let cv = null;
try {
  cv = createRequire(import.meta.url)('@techstark/opencv-js');
  if (!cv.Mat) await new Promise((resolve) => { cv.onRuntimeInitialized = resolve; });
} catch (error) {
  if (process.env.REQUIRE_OPENCV) throw error;
  cv = null;
}
const skip = cv ? false : 'OpenCV non installé';

/** « Carte » fabriquée : bord jaune, fond sombre, taches de couleur tirées d'une graine. */
function fakeCard(seed, w = 126, h = 176) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const blobs = Array.from({ length: 7 }, () => ({ x: rnd(), y: rnd(), r: 0.08 + rnd() * 0.3, c: [rnd() * 255, rnd() * 255, rnd() * 255] }));
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = [40, 40, 60];
    if (x < 5 || y < 5 || x >= w - 5 || y >= h - 5) c = [230, 200, 60];
    else for (const b of blobs) if ((x / w - b.x) ** 2 + ((y / h - b.y) * 1.4) ** 2 < b.r ** 2) c = b.c;
    px.set([...c, 255], (y * w + x) * 4);
  }
  return { rgba: px, width: w, height: h };
}
const W = 375, H = 524;
/** Aperçu : fond bruité, la carte tournée de `angle` degrés (et de `turn` quarts de tour), à l'échelle `scale`, décalée de dx. */
function scene(card, { angle = 0, scale = 0.75, dx = 0, turn = 0 } = {}) {
  const c = turn ? rotateQuarter(card.rgba, card.width, card.height, turn) : card;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { const n = ((i * 2654435761) >>> 28) * 3; out.set([120 + n, 110 + n, 100 + n, 255], i * 4); }
  const cw = Math.round(W * scale * (turn % 2 ? 88 / 63 : 1)), ch = Math.round((cw * c.height) / c.width);
  const a = (-angle * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), cx = W / 2 + dx, cy = H / 2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x - cx) * cos - (y - cy) * sin, v = (x - cx) * sin + (y - cy) * cos;
    const sx = Math.floor((u / cw + 0.5) * c.width), sy = Math.floor((v / ch + 0.5) * c.height);
    if (sx >= 0 && sy >= 0 && sx < c.width && sy < c.height) { const i = (sy * c.width + sx) * 4; out.set(c.rgba.subarray(i, i + 4), (y * W + x) * 4); }
  }
  return out;
}
const cards = Array.from({ length: 120 }, (_, i) => fakeCard(i + 1));
const index = encodeIndex(cards.map((c, i) => ({ id: i + 1, hash: scanHash(c.rgba, c.width, c.height) })));

test('contour : carte retrouvée penchée, décalée, à l’envers ou couchée', { skip }, () => {
  for (const opts of [{ angle: 12, scale: 0.7 }, { angle: -25, scale: 0.6, dx: 25 }, { angle: 5, turn: 2, scale: 0.7 }, { angle: 8, turn: 1, scale: 0.5 }]) {
    const f = scene(cards[41], opts);
    const r = lookCard(cv, index, f, W, H);
    assert.ok(r, `carte trouvée (${JSON.stringify(opts)})`);
    assert.equal(r.top[0].id, 42, JSON.stringify(opts));
    assert.ok(r.top[0].distance < lookFrame(index, f, W, H).top[0].distance, 'mieux que les découpages du cadre');
  }
});
test('contour : rien sur un fond sans carte', { skip }, () => {
  const f = scene({ rgba: new Uint8ClampedArray(4), width: 1, height: 1 }, { scale: 0 });
  assert.equal(findCard(cv, f, W, H), null);
});
test('contour : sens déduit des coins, pour lire le numéro', () => {
  const pts = (list) => list.map(([x, y]) => ({ x, y }));
  assert.deepEqual(poseFromCorners(pts([[0, 0], [63, 0], [63, 88], [0, 88]]), false), { turn: 0, tilt: 0 });
  assert.deepEqual(poseFromCorners(pts([[0, 0], [63, 0], [63, 88], [0, 88]]), true), { turn: 2, tilt: 0 });
  assert.deepEqual(poseFromCorners(pts([[0, 0], [88, 0], [88, 63], [0, 63]]), false), { turn: 1, tilt: 0 });
  const a = (10 * Math.PI) / 180, r = ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  assert.deepEqual(poseFromCorners(pts([[0, 0], [63, 0], [63, 88], [0, 88]].map(r)), false), { turn: 0, tilt: -10 });
});
test('contour puis découpages : sans OpenCV, mêmes résultats que la recherche du sens', () => {
  const f = scene(cards[7], { scale: 0.8 });
  const a = lookAny(null, index, createPoseSearch(), f, W, H, { rule: { maxDistance: 70, minGap: 12 }, accept: acceptMatch });
  const b = createPoseSearch().look(index, f, W, H);
  assert.deepEqual(a.top, b.top);
  assert.equal(a.contour, null);
});

/** Colle `card` (droite) dans `out` au rectangle de pixels (x, y, w, h), éventuellement coupé par les bords. */
function paste(out, card, x0, y0, w, h) {
  for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++) for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
    const sx = Math.floor(((x - x0) * card.width) / w), sy = Math.floor(((y - y0) * card.height) / h), i = (sy * card.width + sx) * 4;
    out.set(card.rgba.subarray(i, i + 4), (y * W + x) * 4);
  }
}
test('contour : la carte du cadre, pas ses voisines collées autour', { skip }, () => {
  const f = scene({ rgba: new Uint8ClampedArray(4), width: 1, height: 1 }, { scale: 0 });
  const cw = 250, ch = Math.round((cw * 88) / 63), x0 = Math.round((W - cw) / 2), y0 = Math.round((H - ch) / 2);
  paste(f, cards[5], x0 - cw - 4, y0 + 10, cw, ch); // à gauche, presque collée
  paste(f, cards[6], x0 + cw + 4, y0 - 20, cw, ch); // à droite
  paste(f, cards[7], x0 + 20, y0 - ch - 4, cw, ch); // au-dessus
  paste(f, cards[41], x0, y0, cw, ch);
  const r = lookCard(cv, index, f, W, H);
  assert.ok(r, 'carte trouvée');
  assert.equal(r.top[0].id, 42);
  assert.ok(r.top[0].distance <= 20, `distance ${r.top[0].distance}`);
});
test('contour : carte dans une pochette, c’est la carte qui est redressée', { skip }, () => {
  const f = scene({ rgba: new Uint8ClampedArray(4), width: 1, height: 1 }, { scale: 0 });
  const cw = 240, ch = Math.round((cw * 88) / 63), x0 = Math.round((W - cw) / 2), y0 = Math.round((H - ch) / 2);
  const m = 9; // pochette : bande claire un peu plus grande que la carte
  for (let y = y0 - m; y < y0 + ch + m; y++) for (let x = x0 - m; x < x0 + cw + m; x++) f.set([215, 215, 225, 255], (y * W + x) * 4);
  paste(f, cards[41], x0, y0, cw, ch);
  const r = lookCard(cv, index, f, W, H);
  assert.ok(r, 'carte trouvée');
  assert.equal(r.top[0].id, 42);
  assert.ok(r.top[0].distance <= 20, `distance ${r.top[0].distance}`);
});

test('cardCorners : coins remis dans le sens de la carte', () => {
  const q = ['hg', 'hd', 'bd', 'bg']; // dans l'image
  assert.deepEqual(cardCorners(q, { turn: 0 }), q);
  assert.deepEqual(cardCorners(q, { turn: 2 }), ['bd', 'bg', 'hg', 'hd']);
  assert.deepEqual(cardCorners(q, { turn: 1 }), ['bg', 'hg', 'hd', 'bd']); // couchée, haut à gauche : comme warpCard
});
test('lookPhoto : carte petite et loin du centre d’une photo', { skip }, () => {
  const f = scene(cards[41], { scale: 0.4, dx: 100 });
  const opts = { rule: { maxDistance: 70, minGap: 12 }, accept: acceptMatch, poses: POSES, lookRect };
  const r = lookPhoto(cv, index, f, W, H, opts);
  assert.equal(r.top[0].id, 42);
  assert.ok(r.contour);
  assert.ok(!acceptMatch(lookPhoto(null, index, f, W, H, opts).top, opts.rule), 'pas reconnue sans le contour');
});
