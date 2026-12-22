import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vote, acceptVote, createLiveTracker, fitFrame, liveRects, liveCards, addSeen, sketch, sameImage, followLive, LIVE_PASSES, LIVE_GRID } from '../site/lib/live.js';
import { CARD_RATIO } from '../site/lib/fingerprint.js';

const prints = (id, n) => Array.from({ length: n }, () => ({ id, distance: 70 }));
const top = (...ids) => ids.map((id, i) => ({ id, sim: 0.88 - (i ? 0.15 + i * 0.01 : 0) }));

test('vote : la carte sur laquelle les découpages s’accordent', () => {
  const v = vote([top(1, 2, 3, 4, 5), top(1, 6, 7, 8, 9), top(1, 2, 3, 4, 5), top(9, 1, 3, 4, 5)]);
  assert.equal(v.id, 1);
  assert.equal(v.share, 1); // le 4e la met en deuxième
  assert.ok(!acceptVote(v)); // le modèle seul ne suffit pas
  assert.ok(acceptVote(vote([top(1, 2), top(1, 2)], prints(1, 3))));
  assert.ok(!acceptVote(vote([top(1, 2), top(1, 2)], prints(7, 9))));
});
test('vote : des découpages en désaccord ne donnent rien', () => {
  assert.ok(!acceptVote(vote([top(1, 2), top(3, 4), top(5, 6), top(7, 8)])));
  assert.equal(vote([]), null);
  assert.equal(vote([[]]), null);
  assert.ok(!acceptVote(null));
});
test('vote : les rééditions presque à égalité sont proposées', () => {
  const v = vote([[{ id: 1, sim: 0.9 }, { id: 2, sim: 0.89 }, { id: 3, sim: 0.7 }]]);
  assert.deepEqual(v.others, [2]);
});
test('suivi : annoncée dès un passage net, une seule fois, puis de nouveau après une autre', () => {
  const t = createLiveTracker();
  const pass = (id, n = 3) => ({ tops: Array.from({ length: 4 }, () => top(id, 90, 91, 92, 93)), prints: prints(id, n) });
  assert.equal(t.push(pass(1)).id, 1);
  assert.equal(t.push(pass(1)), null);
  assert.equal(t.push(pass(2, 2)), null); // pas assez d'empreintes en un passage
  assert.equal(t.push(pass(2, 2)).id, 2); // … mais assez en deux
  assert.equal(t.push(pass(1)).id, 1);
});
test('image : identique ou changée', () => {
  const img = (v) => new Uint8ClampedArray(64 * 88 * 4).fill(v);
  const s = sketch(img(100), 64, 88);
  assert.ok(sameImage(s, sketch(img(101), 64, 88)));
  assert.ok(!sameImage(s, sketch(img(110), 64, 88)));
});
test('grille d’empreintes : toute la grille, partagée entre les deux passages', () => {
  assert.equal(LIVE_GRID.flat().length, 162);
});
test('cadre : proportions d’une carte, toujours dans l’image', () => {
  for (const [w, h] of [[1080, 2400], [2732, 2048]]) {
    for (const f of [{ x: 0, y: 1, w: 0.4 }, { x: 0.5, y: 0.5, w: 3 }, { x: 0.9, y: 0.1, w: 0 }]) {
      const r = fitFrame(f, w, h);
      assert.ok(Math.abs((r.w * w) / (r.h * h) - CARD_RATIO) < 1e-6);
      assert.ok(r.x - r.w / 2 >= -1e-9 && r.x + r.w / 2 <= 1 + 1e-9 && r.y - r.h / 2 >= -1e-9 && r.y + r.h / 2 <= 1 + 1e-9);
    }
  }
});
test('découpages : dans la partie envoyée, un par essai', () => {
  for (const pass of LIVE_PASSES) {
    for (const r of liveRects(pass)) assert.ok(r.x >= 0 && r.x + r.w <= 1 + 1e-9);
    assert.equal(liveCards(new Uint8ClampedArray(63 * 88 * 4), 63, 88, pass).length, pass.length);
  }
});
test('cartes vues : la dernière en tête, sans doublon', () => {
  assert.deepEqual(addSeen([{ id: 1 }, { id: 2 }], { id: 2 }).map((e) => e.id), [2, 1]);
});
test('suivre un live : images absentes ignorées, image inchangée analysée une fois par passage', async () => {
  const img = (v) => ({ rgba: new Uint8ClampedArray(64 * 88 * 4).fill(v), width: 64, height: 88 });
  const frames = [null, img(100), img(100), img(100), img(100), img(200)];
  const looked = [], hits = [];
  await followLive({
    pauseMs: 0, tracker: createLiveTracker(), current: () => frames.length > 0, grab: () => frames.shift(), onHit: (h) => hits.push(h.id),
    look: async (part, pass) => { looked.push([part.rgba[0], pass]); return { tops: Array.from({ length: 4 }, () => top(5, 90, 91, 92, 93)), prints: prints(5, 3) }; },
  });
  assert.deepEqual(looked, [[100, 0], [100, 1]]); // la dernière image : `current` est déjà faux
  assert.deepEqual(hits, [5]);
});
