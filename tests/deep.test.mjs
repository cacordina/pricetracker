import test from 'node:test';
import assert from 'node:assert/strict';
import { resizeRGBA, modelInput, createDeepIndex, acceptDeep, loadDeep, dropStale, modelUrl, IN_W, IN_H } from '../site/lib/deep.js';

const solid = (w, h, [r, g, b]) => {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([r, g, b, 255], i * 4);
  return px;
};

test('resizeRGBA : couleur unie conservée, taille demandée', () => {
  const out = resizeRGBA(solid(252, 352, [10, 120, 250]), 252, 352, IN_W, IN_H);
  assert.equal(out.length, IN_W * IN_H * 4);
  assert.deepEqual([...out.slice(0, 4)], [10, 120, 250, 255]);
  assert.deepEqual([...out.slice(-4)], [10, 120, 250, 255]);
});

test('modelInput : carré central normalisé, plans R, G, B', () => {
  const spec = { mean: [0.5, 0.5, 0.5], std: [0.25, 0.5, 1] };
  const x = modelInput(solid(252, 352, [255, 0, 128]), 252, 352, spec);
  assert.equal(x.length, 3 * IN_W * IN_W);
  assert.ok(Math.abs(x[0] - 2) < 1e-6); // (1 − 0,5) / 0,25
  assert.ok(Math.abs(x[IN_W * IN_W] + 1) < 1e-6); // (0 − 0,5) / 0,5
  assert.ok(Math.abs(x[2 * IN_W * IN_W] - (128 / 255 - 0.5)) < 1e-6);
});

/** Petit catalogue : ACP identité sur 4 dimensions, vecteurs sur 8 bits. */
function tinyIndex() {
  const D = 4, K = 4;
  const pca = new Float32Array(D * K);
  for (let d = 0; d < D; d++) pca[d * K + d] = 1;
  const rows = new Int8Array([127, 0, 0, 0, 0, 127, 0, 0, 90, 90, 0, 0]);
  return createDeepIndex({ ids: new Uint32Array([11, 22, 33]), mean: new Float32Array(D), pca, scale: new Float32Array(K).fill(1 / 127), rows });
}

test('createDeepIndex : la carte la plus proche en tête, similarité cosinus', () => {
  const top = tinyIndex().nearest(new Float32Array([1, 0.05, 0, 0]), { limit: 3 });
  assert.deepEqual(top.map((t) => t.id), [11, 33, 22]);
  assert.ok(top[0].sim > 0.99 && top[0].sim <= 1.001);
});

test('acceptDeep : similarité, et écart avec la dernière candidate comparée', () => {
  assert.equal(acceptDeep([{ sim: 0.9 }, { sim: 0.6 }]), true);
  assert.equal(acceptDeep([{ sim: 0.9 }, { sim: 0.89 }]), false);
  assert.equal(acceptDeep([{ sim: 0.5 }]), false);
  assert.equal(acceptDeep([]), false);
  // écart mesuré avec une candidate plus lointaine : les rééditions de la même illustration ne bloquent plus
  assert.equal(acceptDeep([{ sim: 0.9 }, { sim: 0.89 }, { sim: 0.6 }], { minSim: 0.8, minGap: 0.06, gapRank: 2 }), true);
});

test('loadDeep : modèle non publié, erreur claire', async () => {
  const fetchImpl = async () => ({ ok: false, status: 404 });
  await assert.rejects(loadDeep('https://exemple.test/data/cardcorpus', { fetchImpl, ortImpl: {} }), /non publié/);
});

test('modelUrl : change avec le contenu du fichier, pas avec le reste du modèle', () => {
  const spec = { version: 'v2', files: { 'matcher-int8.onnx': 'aaa' } };
  assert.equal(modelUrl('d', 'matcher-int8.onnx', spec), 'd/matcher-int8.onnx?v=aaa');
  assert.equal(modelUrl('d', 'ids.u32', { version: 'v2' }), 'd/ids.u32?v=v2'); // ancien spec.json
});

test('dropStale : efface les anciennes versions, garde les fichiers utilisés', async () => {
  let urls = ['https://x.test/m?v=1', 'https://x.test/m?v=2', 'https://x.test/ids?v=1'];
  const cache = { keys: async () => urls.map((url) => ({ url })), delete: async ({ url }) => { urls = urls.filter((u) => u !== url); } };
  await dropStale(cache, ['https://x.test/m?v=2', 'https://x.test/ids?v=1']);
  assert.deepEqual(urls, ['https://x.test/m?v=2', 'https://x.test/ids?v=1']);
});
