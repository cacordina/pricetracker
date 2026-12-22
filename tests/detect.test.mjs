import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineText } from '../site/lib/engine.js';
import { sameVectors } from '../site/lib/deep.js';
import { detectorInput, decodeCards, uprightQuad, growQuad, quadVariants, quadArea, warpQuad, shrinkAround, createDetector } from '../site/lib/detect.js';

test('entrée : image réduite, côtés multiples de 32, reste gris', () => {
  const { x, w, h, gain } = detectorInput(new Uint8ClampedArray(1000 * 500 * 4).fill(255), 1000, 500, 640);
  assert.deepEqual([w, h, gain], [640, 320, 0.64]);
  assert.equal(x.length, 3 * w * h);
  assert.equal(x[0], 1);
  const small = detectorInput(new Uint8ClampedArray(40 * 40 * 4).fill(255), 40, 40, 640); // jamais agrandie
  assert.deepEqual([small.w, small.h, small.gain], [64, 64, 1]);
  assert.ok(Math.abs(small.x[63] - 114 / 255) < 1e-6);
});
test('sortie : centre, taille et coins ; un coin sûr tout près corrige le sien', () => {
  const cols = 20, rows = 20, out = new Float32Array(15 * cols * rows), i = 10 * cols + 10;
  const set = (channel, cell, v) => { out[channel * cols * rows + cell] = v; };
  set(0, i, 0.9);
  set(3, i, Math.log(10)); // 40 pixels
  [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].forEach(([dx, dy], k) => { set(4 + 2 * k, i, dx); set(5 + 2 * k, i, dy); });
  set(12, 5 * cols + 5, 0.8); // coin vu en (22, 24), à 2 pixels de (22, 22)
  set(14, 5 * cols + 5, 0.5);
  const [card, ...rest] = decodeCards(out, cols, rows);
  assert.equal(rest.length, 0);
  const near = (p, q) => assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-3, `${p} au lieu de ${q}`);
  near(card.quad[0], [22, 24]);
  near(card.quad[2], [62, 62]);
});
const CARD = [[10, 10], [73, 10], [73, 98], [10, 98]];
test('coins remis dans l’ordre, quel que soit le premier', () => {
  for (let k = 0; k < 4; k++) assert.deepEqual(uprightQuad([0, 1, 2, 3].map((i) => CARD[(i + k) % 4])), CARD);
  assert.deepEqual(uprightQuad([...CARD].reverse()), CARD);
});
test('variantes : la forme trouvée, et chaque coin caché redéduit des trois autres', () => {
  assert.equal(Math.round(quadArea(growQuad(CARD, 0.5))), Math.round(4 * 63 * 88));
  const hidden = [[0, 30], ...CARD.slice(1)];
  assert.ok(quadVariants(hidden).flat().some((q) => q.every((p, i) => Math.hypot(p[0] - CARD[i][0], p[1] - CARD[i][1]) < 1e-6)));
});
test('redressement : la partie entre les coins, à la taille demandée', () => {
  const w = 100, h = 120, rgba = new Uint8ClampedArray(w * h * 4).fill(0);
  for (let y = 10; y < 98; y++) for (let x = 10; x < 73; x++) rgba[(y * w + x) * 4] = 200;
  const c = warpQuad(rgba, w, h, CARD, 63, 88);
  assert.deepEqual([c.width, c.height], [63, 88]);
  assert.ok(c.rgba.every((v, i) => (i % 4 === 0 ? v > 190 : i % 4 === 3 ? v === 255 : v === 0)));
  assert.equal(warpQuad(rgba, w, h, [[-50, -50], [50, -50], [50, 50], [-50, 50]], 10, 10, { outside: 0 }).rgba[3], 0);
});
test('entourage réduit : coins replacés dans l’image d’origine, couleurs moyennées', () => {
  const [w, h] = [80, 100], rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) rgba[i * 4] = i % 2 ? 100 : 50;
  const quad = [[30, 30], [50, 30], [50, 60], [30, 60]];
  const small = shrinkAround(rgba, w, h, quad, 2);
  assert.deepEqual([small.width, small.height], [20, 30]);
  assert.deepEqual([...small.rgba.slice(0, 4)], [75, 255, 255, 255]);
  assert.deepEqual(small.restore(small.quad), quad);
  assert.equal(shrinkAround(rgba, w, h, quad, 1).rgba, rgba);
});

// Processeur graphique : réseaux factices, dont la durée est lue sur une fausse horloge
const px = new Uint8ClampedArray(32 * 32 * 4), OUT = 15 * 8 * 8;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
function rig({ cpuMs = 100, gpuMs = 10, shift = 0, failAt = 0 } = {}) {
  let t = 0;
  const calls = { cpu: 0, gpu: 0 };
  const detector = createDetector(async () => { calls.cpu += 1; t += cpuMs; return new Float32Array(OUT); }, { now: () => t });
  detector.engine.accelerate(async () => { calls.gpu += 1; t += gpuMs; if (calls.gpu === failAt) throw new Error('perdu'); return new Float32Array(OUT).fill(shift); });
  return { calls, engine: detector.engine, look: async (n) => { for (let k = 0; k < n; k++) { assert.deepEqual(await detector.find(px, 32, 32), []); await settle(); } } };
}
test('processeur graphique : gardé s’il trouve la même chose plus vite', async () => {
  const { calls, engine, look } = rig();
  await look(4);
  assert.deepEqual(calls, { cpu: 2, gpu: 6 }); // 1re image et comparaison ; essai (3), puis les 3 images suivantes
  assert.deepEqual(engine.state, { gpu: true, gpuMs: 10, cpuMs: 100 });
  assert.equal(engineText(engine.state), 'processeur graphique (10 ms contre 100 ms)');
});
test('processeur graphique : écarté s’il est plus lent, différent ou en panne', async () => {
  for (const options of [{ gpuMs: 90 }, { shift: 0.1 }, { failAt: 1 }, { failAt: 5 }]) {
    const { calls, engine, look } = rig(options);
    await look(4);
    const before = calls.gpu;
    await look(2);
    assert.equal(engine.state.gpu, false, JSON.stringify(options));
    assert.equal(calls.gpu, before);
  }
});
test('processeur graphique : bloqué, les images continuent sur le processeur principal', async () => {
  const detector = createDetector(async () => new Float32Array(OUT), { firstMs: 20 });
  detector.engine.accelerate(() => new Promise(() => {}));
  for (let k = 0; k < 3; k++) await detector.find(px, 32, 32); // sans attendre la fin de l’essai
  assert.equal(detector.engine.state.error, undefined);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.match(engineText(detector.engine.state), /sans réponse/);
});
test('processeur graphique : vecteurs du modèle comparés carte par carte', () => {
  assert.ok(sameVectors([1, 0, 0, 1], [2, 0.01, 0, 3], [2]));
  assert.ok(!sameVectors([1, 0, 0, 1], [1, 0, 1, 0], [2]));
  assert.ok(!sameVectors([1, 0], [NaN, 0], [1]));
});
