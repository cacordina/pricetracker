import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, createLiveTracker, matchQuad, lookLive, fitZone, nameOfCard, addSeen, sketch, sameImage, followLive, LIVE_SIDES } from '../site/lib/live.js';
import { encodeIndex, scanHash } from '../site/lib/fingerprint.js';

// 1 et 11 : deux éditions de la même carte
const nameOf = (id) => ({ 1: 'Mew', 11: 'Mew', 2: 'Abra', 3: 'Onix' })[id];
const look = (...pairs) => ({ cards: pairs.map(([id, distance]) => ({ id, distance })) });

test('conclusion : sûre, à confirmer, ou rien', () => {
  assert.equal(judge(look([1, 55], [2, 75]), nameOf).level, 2);
  assert.equal(judge(look([1, 69], [2, 76]), nameOf).level, 1);
  assert.equal(judge(look([1, 60], [2, 62]), nameOf), null); // une autre carte colle presque aussi bien
  assert.equal(judge(look([1, 79], [2, 95]), nameOf), null);
  assert.equal(judge(look(), nameOf), null);
});
test('conclusion : une réédition n’est pas une rivale, elle est proposée', () => {
  assert.deepEqual(judge(look([1, 55], [11, 56], [2, 75]), nameOf), { id: 1, distance: 55, others: [11], level: 2 });
});
test('suivi : sûre tout de suite, probable à la deuxième image, une seule annonce', () => {
  const t = createLiveTracker(nameOf);
  assert.equal(t.push([look([1, 55], [2, 75])]).id, 1);
  assert.equal(t.push([look([1, 55], [2, 75])]), null);
  assert.equal(t.push([look([2, 68], [3, 76])]), null);
  assert.equal(t.push([look([2, 69], [3, 76])]).id, 2);
  assert.equal(t.push([]), null);
  assert.equal(t.push([look([3, 90]), look([1, 50], [2, 75])]).id, 1); // la deuxième carte de l'image
});
test('suivi : l’édition est corrigée si une autre se révèle plus proche', () => {
  const t = createLiveTracker(nameOf);
  assert.equal(t.push([look([11, 63], [1, 64], [2, 80])]).id, 11);
  assert.equal(t.push([look([1, 62], [11, 63], [2, 80])]), null); // presque à égalité : on ne change pas
  assert.equal(t.push([look([1, 55], [11, 63], [2, 80])]).id, 1);
});
test('nom : le même pour toutes les éditions, sans les attaques', () => {
  const byId = new Map([[1, { en: 'Gengar [Catastrophe | Prime]' }], [2, { en: 'Gengar' }]]);
  assert.equal(nameOfCard({ byId })(1), nameOfCard({ byId })(2));
  assert.equal(nameOfCard({ byId })(9), '9');
});
test('zone : toujours dans l’image, jamais trop petite', () => {
  assert.deepEqual(fitZone({ x: 0.8, y: -1, w: 0.5, h: 2 }), { x: 0.5, y: 0, w: 0.5, h: 1 });
  assert.equal(fitZone({ x: 0, y: 0, w: 0, h: 0 }).w, 0.1);
});

/** Carte de couleurs unies, différente selon `seed`. */
function painted(seed, w = 126, h = 176) {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const cell = Math.floor((x * 4) / w) + 4 * Math.floor((y * 5) / h);
    for (let k = 0; k < 3; k++) rgba[(y * w + x) * 4 + k] = 40 + ((Math.imul(seed * 97 + cell * 31 + k * 57, 2654435761) >>> 8) % 180);
  }
  return { rgba, width: w, height: h };
}
const cards = [1, 2, 3].map((id) => ({ id, card: painted(id) }));
const index = encodeIndex(cards.map(({ id, card }) => ({ id, hash: scanHash(card.rgba, card.width, card.height) })));
/** Image grise de 300 × 400 où la carte 2 est posée entre `quad`. */
function scene(quad) {
  const [width, height] = [300, 400], rgba = new Uint8ClampedArray(width * height * 4).fill(128), { card } = cards[1];
  const [a, b, , d] = quad; // parallélogramme
  for (let v = 0; v < 1; v += 1 / 500) for (let u = 0; u < 1; u += 1 / 400) {
    const x = Math.round(a[0] + (b[0] - a[0]) * u + (d[0] - a[0]) * v), y = Math.round(a[1] + (b[1] - a[1]) * u + (d[1] - a[1]) * v);
    const from = (Math.floor(v * card.height) * card.width + Math.floor(u * card.width)) * 4;
    for (let k = 0; k < 3; k++) rgba[(y * width + x) * 4 + k] = card.rgba[from + k];
  }
  return { rgba, width, height };
}
const QUAD = [[90, 80], [215, 100], [187, 275], [62, 255]];
test('carte de travers : retrouvée même avec un coin mal placé', () => {
  const { rgba, width, height } = scene(QUAD);
  const wrong = [[72, 78], QUAD[1], QUAD[2], QUAD[3]]; // le doigt pris pour le bord
  const { cards: near } = matchQuad(index, rgba, width, height, wrong);
  assert.equal(near[0].id, 2);
  assert.ok(near[0].distance < 40, `distance ${near[0].distance}`);
});
test('image : les plus grandes cartes d’abord, les petites et les doublons écartés', async () => {
  const { rgba, width, height } = scene(QUAD);
  const move = (q, dx, dy = 0, k = 1) => q.map(([x, y]) => [x * k + dx, y * k + dy]);
  const detector = { find: async () => [{ score: 0.3, quad: move(QUAD, 250, 300, 0.05) }, { score: 0.9, quad: move(QUAD, 3) }, { score: 0.8, quad: QUAD }] };
  const looks = await lookLive({ index, detector }, rgba, width, height);
  assert.equal(looks.length, 1);
  assert.equal(looks[0].cards[0].id, 2);
});
test('image : identique ou changée', () => {
  const img = (v) => new Uint8ClampedArray(64 * 88 * 4).fill(v);
  const s = sketch(img(100), 64, 88);
  assert.ok(sameImage(s, sketch(img(101), 64, 88)));
  assert.ok(!sameImage(s, sketch(img(110), 64, 88)));
});
test('cartes vues : la dernière en tête, sans doublon', () => {
  assert.deepEqual(addSeen([{ id: 1 }, { id: 2 }], { id: 2 }).map((e) => e.id), [2, 1]);
});
test('suivre un live : images absentes ignorées, image inchangée analysée une fois par passage', async () => {
  const img = (v) => ({ rgba: new Uint8ClampedArray(64 * 88 * 4).fill(v), width: 64, height: 88 });
  const frames = [null, img(100), img(100), img(100), img(100), img(200)];
  const looked = [], hits = [];
  await followLive({
    pauseMs: 0, tracker: createLiveTracker(nameOf), current: () => frames.length > 0, grab: () => frames.shift(), onHit: (h) => hits.push(h.id),
    look: async (part, side) => { looked.push([part.rgba[0], side]); return [look([1, 55], [2, 75])]; },
  });
  assert.deepEqual(looked, LIVE_SIDES.map((side) => [100, side])); // la dernière image : `current` est déjà faux
  assert.deepEqual(hits, [1]);
});
test('suivre un live : le passage rapide seul tant qu’il reconnaît la carte, les deux dès qu’il ne la voit plus', async () => {
  const frames = [100, 110, 120, 130, 140, 150].map((v) => ({ rgba: new Uint8ClampedArray(64 * 88 * 4).fill(v), width: 64, height: 88 }));
  const sides = [];
  await followLive({
    pauseMs: 0, tracker: createLiveTracker(nameOf), current: () => frames.length > 0, grab: () => frames.shift(), onHit: () => {},
    look: async (part, side) => { sides.push(side); return part.rgba[0] < 120 ? [look([1, 55], [2, 75])] : []; },
  });
  const [fast, fine] = LIVE_SIDES;
  assert.deepEqual(sides, [fast, fast, fast, fine, fast]);
});
test('conclusion : le modèle seul, quand il est sûr, l’emporte sur une empreinte douteuse', () => {
  const doubt = look([2, 83], [3, 91]);
  assert.deepEqual(judge({ ...doubt, deep: [{ id: 1, sim: 0.97 }, { id: 11, sim: 0.95 }, { id: 3, sim: 0.8 }] }, nameOf), { id: 1, distance: 70, others: [11], level: 2 });
  assert.equal(judge({ ...doubt, deep: [{ id: 1, sim: 0.7 }, { id: 3, sim: 0.5 }] }, nameOf), null);
  assert.equal(judge({ ...doubt, deep: [{ id: 1, sim: 0.9 }, { id: 3, sim: 0.88 }] }, nameOf), null);
  assert.equal(judge({ ...look([2, 50], [3, 80]), deep: [{ id: 1, sim: 0.97 }] }, nameOf).id, 2);
});
test('image : le modèle n’est consulté que si l’empreinte ne tranche pas', async () => {
  const { rgba, width, height } = scene(QUAD);
  let asked = 0;
  const deep = { embed: async (list) => { asked += 1; return list; }, index: { nearest: () => [{ id: 3, sim: 0.9 }] } };
  const detector = { find: async () => [{ score: 0.9, quad: QUAD }] };
  assert.deepEqual((await lookLive({ index, detector, deep }, rgba, width, height))[0].deep, []);
  assert.equal(asked, 0);
  const far = encodeIndex(cards.map(({ id, card }) => ({ id, hash: scanHash(card.rgba, card.width, card.height).map((v) => v ^ 255) })));
  assert.deepEqual((await lookLive({ index: far, detector, deep }, rgba, width, height))[0].deep, [{ id: 3, sim: 0.9 }]);
  assert.equal(asked, 1);
});
test('suivre un live : la carte annoncée est signalée quand elle quitte l’écran, puis quand elle revient', async () => {
  const seen = [1, 1, 0, 0, 0, 0, 1, 1], states = [];
  let v = 0;
  await followLive({
    pauseMs: 0, lostMs: 15, tracker: createLiveTracker(nameOf), current: () => seen.length > 0, onHit: () => {}, onFresh: (f) => states.push(f),
    grab: async () => { await new Promise((resolve) => setTimeout(resolve, 10)); v += 30; return { rgba: new Uint8ClampedArray(64 * 88 * 4).fill(v), width: 64, height: 88 }; },
    look: async () => (seen.shift() ? [look([1, 55], [2, 75])] : []),
  });
  assert.deepEqual(states, [false, true]);
});
