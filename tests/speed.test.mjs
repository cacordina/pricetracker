import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speedTest, speedLines, STEPS } from '../site/lib/speed-test.js';

const open = (gpu) => () => ({
  terminate() {},
  postMessage(m) { setTimeout(() => this.onmessage({ data: m.type === 'same' ? { same: true } : m.engine === 'gpu' ? gpu : { median: 100, slow: 120, out: [] } })); },
});
test('vitesse : chaque calcul seul, ensemble, puis sur le processeur graphique', async () => {
  const lines = speedLines(await speedTest('x', undefined, { open: open({ median: 20, slow: 30, out: [] }), forMs: 1 }));
  assert.equal(lines[0], 'Principal, seul : rapide 100 à 120 ms, fin 100 à 120 ms, modèle 100 à 120 ms');
  assert.equal(lines[2], 'Graphique : rapide 20 à 30 ms, fin 20 à 30 ms, modèle 20 à 30 ms');
  assert.equal(STEPS.length, 3);
});
test('vitesse : sans processeur graphique, le reste est donné', async () => {
  const lines = speedLines(await speedTest('x', undefined, { open: open({ error: 'indisponible' }), forMs: 1 }));
  assert.deepEqual(lines.slice(2), ['Graphique arrêté : indisponible']);
});
