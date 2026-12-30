import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSpotter, spotterText } from '../site/lib/spotter.js';

const QUAD = [[10, 20], [90, 20], [90, 180], [10, 180]];
const card = (id, distance) => ({ quad: QUAD, cards: [{ id, distance }, { id: 9, distance: distance + 30 }] });
function setup(answers, recognise) {
  let time = 0;
  const analyzer = {
    liveReady: true, closed: false,
    async live(rgba, width, height, side, onCrop) { time += 100; const looks = answers.shift() ?? []; if (looks.length) onCrop({ rgba, width: 1, height: 1 }); return looks; },
    close() { this.closed = true; },
  };
  const spotter = createSpotter(null, { liveBase: 'x', nameOf: (id) => `carte ${id}`, recognise }, { create: () => analyzer, now: () => time });
  return { spotter, analyzer, wait: (ms) => { time += ms; }, look: () => spotter.look(new Uint8ClampedArray(4), 100, 200) };
}
const hash = (v = 0) => new Uint8Array(64).fill(v);

test('renfort : une carte sûre est rendue tout de suite, avec ses coins en fractions', async () => {
  const { look } = setup([[card(1, 40)]]);
  assert.deepEqual(await look(), { ids: [1], corners: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }] });
});

test('renfort : une carte probable doit revenir à l’image suivante', async () => {
  const { spotter, look } = setup([[card(1, 68)], [card(2, 68)], [card(2, 68)]]);
  assert.equal(await look(), null);
  assert.equal(spotter.due(hash()), true); // confirmée sans attendre
  assert.equal(await look(), null);
  assert.deepEqual((await look()).ids, [2]);
});

test('renfort : le modèle tranche quand l’empreinte ne dit rien, de moins en moins souvent', async () => {
  let asked = 0, deep = [{ id: 5, sim: 0.7 }];
  const { look, wait } = setup(Array.from({ length: 5 }, () => [card(1, 100)]), async () => { asked += 1; return deep; });
  assert.equal(await look(), null);
  assert.equal(await look(), null);
  assert.equal(asked, 1);
  wait(2500); await look(); assert.equal(asked, 1);
  wait(2500); deep = [{ id: 5, sim: 0.95 }, { id: 6, sim: 0.6 }];
  assert.deepEqual((await look()).ids, [5]);
  assert.equal(asked, 2);
});

test('renfort : table vide, l’attente s’allonge ; image changée, elle repart de zéro', async () => {
  const { spotter, look, wait } = setup([]);
  assert.equal(spotter.due(hash()), true);
  await look();
  assert.equal(spotter.due(hash()), false);
  wait(1000);
  assert.equal(spotter.due(hash()), true);
  await look();
  wait(1000);
  assert.equal(spotter.due(hash()), false);
  assert.equal(spotter.due(hash(255)), true);
});

test('renfort : phrase du diagnostic', () => {
  assert.match(spotterText({ ready: false }), /pas chargé/);
  assert.match(spotterText({ ready: true, ms: 812.3, seeing: true, found: 2 }), /812 ms, carte vue, 2 reconnues/);
});
