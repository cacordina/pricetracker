import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, modelLook, createLiveTracker, matchQuad, lookLive, fitZone, nameOfCard, addSeen, sketch, sameImage, followLive, videoPart, createTimes, readTimes, addDelay, addMissed, clearMissed, readMissed, delayLines, LIVE_SIDES } from '../site/lib/live.js';
import { createLiveAnalyzer, gpuWanted, wantGpu } from '../site/lib/live-analyzer.js';
import { encodeIndex, scanHash } from '../site/lib/fingerprint.js';
import { withFakeTime } from './helpers.mjs';

/** Test de followLive, en temps factice : les repos et délais y sont exacts même sur une machine chargée. */
const testLive = (name, run) => test(name, () => withFakeTime(run));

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
  assert.equal(t.push([look([1, 90]), look([3, 50], [2, 75])]).id, 3); // la deuxième carte de l'image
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
testLive('suivre un live : images absentes ignorées, image inchangée analysée une fois par passage', async () => {
  const img = (v) => ({ rgba: new Uint8ClampedArray(64 * 88 * 4).fill(v), width: 64, height: 88 });
  const frames = [null, img(100), img(100), img(100), img(100), img(200)];
  const looked = [], hits = [];
  await followLive({
    pauseMs: 0, tracker: createLiveTracker(nameOf), current: () => frames.length > 0, grab: () => frames.shift(), onHit: (h) => hits.push(h.id),
    look: async (part, side) => { looked.push([part.rgba[0], side]); return [look([1, 55], [2, 75])]; },
  });
  assert.deepEqual(looked, [...LIVE_SIDES].reverse().map((side) => [100, side])); // la dernière image : `current` est déjà faux
  assert.deepEqual(hits, [1]);
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Vidéo factice de `count` images, toutes différentes. */
const video = (count) => {
  let v = 0;
  return { current: () => v < count, grab: async () => { v += 1; return { rgba: new Uint8ClampedArray(64 * 88 * 4).fill(v * 5), width: 64, height: 88, n: v }; } };
};
testLive('suivre un live : le passage rapide seul tant qu’il reconnaît la carte, le fin en renfort sinon', async () => {
  const sides = [];
  await followLive({
    ...video(8), pauseMs: 0, restMs: 0, tracker: createLiveTracker(nameOf), onHit: () => {},
    look: async (part, side) => { sides.push([part.n, side]); await wait(2); return part.n < 5 ? [look([1, 55], [2, 75])] : [look([3, 90])]; },
  });
  const [fast, fine] = LIVE_SIDES;
  assert.deepEqual(sides.filter(([, side]) => side === fast).map(([n]) => n), [1, 2, 3, 4, 5, 6, 7]);
  const helped = sides.filter(([, side]) => side === fine).map(([n]) => n);
  assert.equal(helped[0], 1); // rien de reconnu encore
  assert.equal(helped[1], 5); // la carte a changé
});
testLive('suivre un live : le modèle n’arrête pas les passages, et ne regarde que la dernière carte', async () => {
  const asked = [], hits = [];
  let fast = 0;
  await followLive({
    ...video(30), pauseMs: 0, restMs: 0, tracker: createLiveTracker(nameOf), onHit: (h) => hits.push([h.id, h.ms >= 20]),
    look: async (part, side, onCrop) => { if (side === LIVE_SIDES[0]) { fast += 1; if (!hits.length) onCrop(part.n); } await wait(2); return []; },
    recognise: async (crop) => { asked.push(crop); await wait(20); return asked.length > 1 ? [{ id: 1, sim: 0.95 }] : []; },
  });
  assert.deepEqual(hits, [[1, true]]);
  assert.equal(asked.length, 2);
  assert.ok(asked[1] > 3 && fast > 10, `${asked} ${fast}`);
});
testLive('suivre un live : le temps est compté depuis que la carte est là, pas depuis la dernière image', async () => {
  const at = (x) => [[x, 0], [x + 50, 0], [x + 50, 70], [x, 70]], hits = [];
  await followLive({
    ...video(14), pauseMs: 0, restMs: 0, tracker: createLiveTracker(nameOf), onHit: (h) => hits.push(h),
    look: async (part, side) => {
      await wait(10);
      if (side !== LIVE_SIDES[0] || part.n < 3) return [];
      // un autre objet d'abord, puis la carte, reconnue à sa quatrième image
      return [{ ...(part.n < 8 ? look([3, 90]) : look([1, 55], [2, 75])), quad: at(part.n < 5 ? 500 : part.n) }];
    },
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].tries, 4);
  assert.ok(hits[0].ms >= 38 && hits[0].ms < 200, String(hits[0].ms));
});
test('passage rapide : le haut et le bas d’une vidéo de téléphone sont sautés, pas ceux d’une image large', () => {
  const rgba = new Uint8ClampedArray(10 * 100 * 4).map((_, i) => Math.floor(i / 40));
  const tall = videoPart({ rgba, width: 10, height: 100 });
  assert.deepEqual([tall.top, tall.height, tall.rgba[0], tall.rgba.length], [8, 67, 8, 67 * 40]);
  assert.equal(videoPart({ rgba, width: 100, height: 10 }).height, 10);
});
test('diagnostic : médiane par étape, gardée sur l’appareil', () => {
  const kept = {}, store = { setItem: (k, v) => { kept[k] = v; }, getItem: (k) => kept[k] ?? null };
  assert.equal(readTimes(store), null);
  createTimes('bulle', store).add('rapide', 120.4);
  assert.deepEqual(readTimes(store).steps, { rapide: 120 });
});
test('diagnostic : temps des cartes vues en live, par réglage, 200 au plus', () => {
  const kept = {}, store = { setItem: (k, v) => { kept[k] = v; }, getItem: (k) => kept[k] ?? null };
  assert.deepEqual(delayLines(store), []);
  for (let k = 0; k < 210; k++) addDelay(9000, 'principal', store);
  for (let k = 1; k <= 200; k++) addDelay(k * 10, 'principal', store);
  addDelay(500, 'graphique', store);
  assert.deepEqual(delayLines(store), [
    '200 cartes vues en live (processeur principal) : 1,0 s en général, 9 sur 10 en 1,8 s au plus',
    '1 carte vue en live (processeur graphique) : 0,5 s en général, 9 sur 10 en 0,5 s au plus',
  ]);
});
testLive('suivre un live : le passage fin seul quand il est sur le processeur graphique', async () => {
  const sides = [];
  await followLive({
    ...video(8), pauseMs: 0, restMs: 0, tracker: createLiveTracker(nameOf), onHit: () => {}, fineOnly: () => true,
    look: async (part, side) => { sides.push([part.n, side]); await wait(2); return []; },
  });
  assert.deepEqual(sides, [1, 2, 3, 4, 5, 6, 7].map((n) => [n, LIVE_SIDES[1]]));
});
test('processeur graphique : le choix du diagnostic, sinon Android seulement', async () => {
  const kept = {}, store = { setItem: (k, v) => { kept[k] = v; }, getItem: (k) => kept[k] ?? null, removeItem: (k) => { delete kept[k]; } };
  const asked = [], create = (_, options) => { asked.push(!!options.gpu); return { whenLive: async () => true }; };
  const open = async (agent = 'iPad') => { createLiveAnalyzer(index, { liveBase: 'x' }, { create, cores: 8, gpu: gpuWanted(store, agent) }); await wait(1); return asked.splice(0); };
  assert.deepEqual(await open(), [false, false, false]);
  wantGpu(true, store);
  assert.deepEqual(await open(), [false, true, false]); // le passage fin seulement
  wantGpu(false, store);
  assert.deepEqual(await open(), [false, false, false]);
  assert.deepEqual(await open('Android'), [false, false, false]); // refusé
  delete kept['carnet:live-gpu'];
  assert.deepEqual(await open('Android'), [false, true, false]);
});
test('modèle hésitant : l’empreinte départage les cartes qu’il propose', () => {
  const deep = (d1, d3, sim = 0.9) => ({ cards: [], deep: [{ id: 1, sim, distance: d1 }, { id: 3, sim: sim - 0.04, distance: d3 }] });
  assert.equal(judge(deep(90, 112), nameOf).id, 1);
  assert.equal(judge(deep(90, 98), nameOf), null); // trop proches
  assert.equal(judge(deep(112, 90), nameOf), null); // pas d'accord
  assert.equal(judge(deep(90, 112, 0.82), nameOf), null);
  assert.equal(judge(deep(undefined, undefined), nameOf), null);
});
testLive('suivre un live : une petite carte du décor attend que la grande soit refusée par le modèle', async () => {
  const small = [[0, 0], [10, 0], [10, 14], [0, 14]], run = async (model) => {
    const hits = [], missed = [];
    await watched(60, (n) => 100 + 4 * (n % 2), null, {
      tracker: createLiveTracker(nameOf), onHit: ({ id }) => hits.push(id), onMiss: (m) => missed.push(m), missMs: 50, recognise: async () => { await wait(5); return model; },
      look: async (part, side, onCrop) => { onCrop(part.n); return [{ ...look([3, 90]), quad: FULL }, { ...look([2, 40], [3, 80]), quad: small }]; },
    });
    return { hits, missed };
  };
  assert.deepEqual((await run([{ id: 1, sim: 0.95 }])).hits, [1]);
  const { hits, missed } = await run([{ id: 1, sim: 0.5 }]);
  assert.deepEqual(hits, [2]);
  assert.ok(missed.length <= 1);
});
test('cartes non reconnues : les neuf dernières sont gardées', () => {
  const kept = {}, store = { setItem: (k, v) => { kept[k] = v; }, getItem: (k) => kept[k] ?? null, removeItem: (k) => { delete kept[k]; } };
  for (let at = 1; at <= 12; at += 1) addMissed({ at }, store);
  assert.deepEqual(readMissed(store).map((m) => m.at), [12, 11, 10, 9, 8, 7, 6, 5, 4]);
  clearMissed(store);
  assert.deepEqual(readMissed(store), []);
});
testLive('suivre un live : une panne de l’analyse est signalée', async () => {
  await assert.rejects(followLive({
    ...video(50), pauseMs: 0, tracker: createLiveTracker(nameOf), onHit: () => {}, look: async (_, side) => { if (side === LIVE_SIDES[1]) throw new Error('moteur'); await wait(1); return []; },
  }), /moteur/);
});
test('conclusion : le modèle seul, quand il est sûr, l’emporte sur une empreinte douteuse', () => {
  const doubt = look([2, 83], [3, 91]);
  assert.deepEqual(judge({ ...doubt, deep: [{ id: 1, sim: 0.97 }, { id: 11, sim: 0.95 }, { id: 3, sim: 0.8 }] }, nameOf), { id: 1, distance: 70, others: [11], level: 2 });
  assert.equal(judge({ ...doubt, deep: [{ id: 1, sim: 0.7 }, { id: 3, sim: 0.5 }] }, nameOf), null);
  assert.equal(judge({ ...doubt, deep: [{ id: 1, sim: 0.9 }, { id: 3, sim: 0.88 }] }, nameOf), null);
  assert.equal(judge({ ...look([2, 50], [3, 80]), deep: [{ id: 1, sim: 0.97 }] }, nameOf).id, 2);
});
test('image : la plus grande carte est donnée au modèle dès qu’elle est repérée', async () => {
  const { rgba, width, height } = scene(QUAD), order = [];
  const look1 = (quads) => lookLive({ index, detector: { find: async () => quads } }, rgba, width, height, 640, { onCrop: (c) => order.push(c.width) });
  assert.equal((await look1([{ score: 0.9, quad: QUAD }])).length, 1);
  await look1([]);
  assert.deepEqual(order, [252]);
});
test('conclusion : réponse du modèle seule', () => {
  assert.equal(judge(modelLook([{ id: 1, sim: 0.9 }, { id: 3, sim: 0.7 }]), nameOf).id, 1);
  assert.equal(judge(modelLook([]), nameOf), null);
});
test('suivi : les analyses qui finissent dans le désordre', () => {
  const t = createLiveTracker(nameOf);
  const mew = [look([1, 55], [2, 75])], abra = [look([2, 55], [3, 75])];
  assert.equal(t.push(mew, { frame: 3 }).id, 1);
  assert.equal(t.push(abra, { frame: 2 }), null); // image plus ancienne : la carte d'avant ne revient pas
  t.push([], { frame: 3 }); // l'autre passage n'a rien vu sur la même image
  assert.equal(t.found, true);
  t.push([], { frame: 4 });
  assert.equal(t.found, false);
  t.push([modelLook([])], { frame: 5, model: true }); // modèle sans avis
  assert.equal(t.push([modelLook([{ id: 3, sim: 0.99 }])], { frame: 3, model: true }), null); // l’empreinte avait tranché
  assert.equal(t.push(abra, { frame: 5 }).id, 2);
});
testLive('suivre un live : la carte annoncée est signalée quand elle quitte l’écran, puis quand elle revient', async () => {
  const seen = [1, 1, 0, 0, 0, 0, 1, 1], states = [];
  let v = 0;
  await followLive({
    pauseMs: 0, lostMs: 15, tracker: createLiveTracker(nameOf), current: () => seen.length > 0, onHit: () => {}, onFresh: (f) => states.push(f),
    grab: async () => { await new Promise((resolve) => setTimeout(resolve, 10)); v += 30; return { rgba: new Uint8ClampedArray(64 * 88 * 4).fill(v), width: 64, height: 88 }; },
    look: async () => (seen.shift() ? [look([1, 55], [2, 75])] : []),
  });
  assert.deepEqual(states, [false, true]);
});
/** Live factice : `scene(n)` donne la valeur de l'image n ; renvoie les images regardées par le passage rapide. */
async function watched(count, scene, answer, options = {}) {
  const fast = [];
  let n = 0;
  await followLive({
    pauseMs: 0, restMs: 60, giveUpMs: 40, tracker: createLiveTracker(nameOf), current: () => n < count, onHit: () => {},
    grab: async () => { await wait(5); n += 1; return { rgba: new Uint8ClampedArray(64 * 88 * 4).fill(scene(n)), width: 64, height: 88, n }; },
    look: async (part, side) => { if (side === LIVE_SIDES[0]) fast.push(part.n); return answer(part.n); }, ...options,
  });
  return fast;
}
const FULL = [[0, 0], [64, 0], [64, 88], [0, 88]];
testLive('suivre un live : une carte reconnue qui bouge peu est rarement regardée, une nouvelle l’est aussitôt', async () => {
  const fast = await watched(40, (n) => (n < 30 ? 100 + 4 * (n % 2) : 200), (n) => [{ ...(n < 30 ? look([1, 55], [2, 75]) : look([2, 55], [3, 75])), quad: FULL }]);
  assert.ok(fast.filter((n) => n < 30).length <= 5, String(fast));
  assert.ok(fast.includes(30), String(fast));
});
testLive('suivre un live : écran sans carte au repos ; carte à reconnaître regardée sans relâche, puis moins si elle résiste', async () => {
  assert.ok((await watched(40, (n) => 100 + 4 * (n % 2), () => [])).length <= 6);
  const hard = () => [{ ...look([3, 90]), quad: FULL }];
  assert.ok((await watched(40, (n) => 100 + 4 * (n % 2), hard, { giveUpMs: 9999 })).length >= 36);
  assert.ok((await watched(40, (n) => 100 + 4 * (n % 2), hard)).length <= 20);
});
testLive('suivre un live : une carte reconnue par le modèle n’est pas redemandée tant qu’elle reste là', async () => {
  let asked = 0, states = [];
  const options = (extra) => ({ trustMs: 9999, lostMs: 30, onFresh: (f) => states.push(f), recognise: async () => { asked += 1; return [{ id: 1, sim: 0.95 }]; }, ...extra });
  const run = (extra) => watched(40, (n) => 100 + 4 * (n % 2), null, options({ look: async (part, side, onCrop) => { onCrop(part.n); return [{ ...look([3, 90]), quad: FULL }]; }, ...extra }));
  await run();
  assert.ok(asked <= 2, String(asked));
  assert.deepEqual(states, []); // toujours là : pas de « Carte précédente »
  asked = 0;
  await run({ trustMs: 20 });
  assert.ok(asked >= 3, String(asked)); // vérifiée de temps en temps
});
const place = (x, y = 0) => [[x, y], [x + 50, y], [x + 50, y + 70], [x, y + 70]];
const at = (quad, ...pairs) => ({ ...look(...pairs), quad });
test('suivi : une carte déjà annoncée restée à l’écran (pile, carte exposée en fond) n’est ni réannoncée ni comptée comme vue', () => {
  const t = createLiveTracker(nameOf, undefined, { awayMs: 1000 });
  assert.equal(t.push([look([1, 50], [2, 80])], { at: 0 }).id, 1);
  assert.equal(t.push([look([2, 50], [3, 80]), look([1, 50], [2, 80])], { at: 100 }).id, 2); // la suivante, la première toujours visible
  for (let k = 2; k < 30; k++) { // la carte montrée n'est pas reconnue ; la première reste en fond : pas de va-et-vient
    assert.equal(t.push([look([3, 90]), look([1, 50], [2, 80])], { at: k * 100 }), null);
    assert.equal(t.found, false);
  }
});
test('suivi : une carte revenue après avoir quitté l’écran, là où le vendeur montre ses cartes (autre exemplaire), est annoncée', () => {
  const t = createLiveTracker(nameOf, undefined, { awayMs: 1000 }), shown = place(0, 300), aside = place(300, 0);
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 0 }).id, 1);
  assert.equal(t.push([at(shown, [2, 50], [3, 80])], { at: 500 }).id, 2); // deux annonces ici : c'est là que les cartes sont montrées
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 900 }), null); // encore là il y a peu
  for (const ms of [1500, 2000, 2500]) assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: ms }), null); // toujours vue entre-temps
  assert.equal(t.push([at(aside, [1, 50], [2, 80])], { at: 4000 }), null); // de retour, mais ailleurs (pile, fond)
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 6000 }).id, 1); // de retour là où les cartes sont montrées
});
test('suivi : la carte affichée n’est jamais écartée, une autre édition du même nom non plus', () => {
  const t = createLiveTracker(nameOf);
  assert.equal(t.push([look([1, 50], [2, 80])]).id, 1);
  assert.equal(t.push([look([1, 50], [2, 80])]), null);
  assert.equal(t.found, true);
  assert.equal(t.push([look([2, 50], [3, 80])]).id, 2);
  assert.equal(t.push([look([11, 50], [2, 80])]).id, 11); // Mew, autre édition, jamais annoncée : pas du décor
});
testLive('suivre un live : la carte de la pile ne remet pas à zéro le temps de la carte montrée', async () => {
  const shown = place(0, 300), pile = place(0, 0), hits = [];
  await followLive({
    ...video(16), pauseMs: 0, restMs: 0, tracker: createLiveTracker(nameOf), onHit: (h) => hits.push(h),
    look: async (part, side) => {
      await wait(10);
      if (side !== LIVE_SIDES[0]) return [];
      if (part.n < 3) return [at(shown, [1, 50], [2, 80])]; // première carte, annoncée puis rangée
      // la suivante attend, la première est sur la pile ; elle est reconnue à sa huitième image
      return [at(shown, ...(part.n < 10 ? [[3, 90]] : [[2, 50], [3, 80]])), at(pile, [1, 50], [2, 80])];
    },
  });
  assert.deepEqual(hits.map((h) => h.id), [1, 2]);
  assert.ok(hits[1].tries >= 7 && hits[1].ms >= 60, `${hits[1].tries} ${hits[1].ms}`);
});
test('suivi : une carte rangée, revue longtemps après sur la pile, n’est pas réannoncée ; un autre exemplaire montré l’est', () => {
  const t = createLiveTracker(nameOf, undefined, { awayMs: 1000 }), shown = place(0, 300), pile = place(0, 0);
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 0 }).id, 1);
  assert.equal(t.push([at(pile, [1, 50], [2, 80])], { at: 500 }), null); // rangée sur la pile
  assert.equal(t.push([at(shown, [2, 50], [3, 80])], { at: 600 }).id, 2);
  assert.equal(t.push([at(pile, [1, 50], [2, 80])], { at: 9000 }), null); // longtemps cachée sur la pile, puis revue au même endroit
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 20000 }).id, 1); // autre exemplaire, là où le vendeur montre ses cartes
});
test('suivi : un autre exemplaire montré là où le premier a été annoncé et vu en dernier est annoncé', () => {
  const t = createLiveTracker(nameOf, undefined, { awayMs: 1000 }), shown = place(0, 300);
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 0 }).id, 1); // vendue, emportée sans être revue
  assert.equal(t.push([at(shown, [2, 50], [3, 80])], { at: 500 }).id, 2);
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 9000 }).id, 1);
});
test('suivi : une carte annoncée ailleurs (pendant qu’on la range) est réannoncée quand un autre exemplaire est montré', () => {
  const t = createLiveTracker(nameOf, undefined, { awayMs: 1000 }), shown = place(0, 300), pile = place(0, 0);
  assert.equal(t.push([at(pile, [1, 50], [2, 80])], { at: 0 }).id, 1); // annoncée sur la pile
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 300 }), null); // déplacée devant (carte affichée)
  assert.equal(t.push([at(shown, [2, 50], [3, 80])], { at: 600 }).id, 2); // la suivante prend sa place
  assert.equal(t.push([at(shown, [3, 50], [2, 80])], { at: 3000 }).id, 3);
  assert.equal(t.push([at(shown, [1, 50], [2, 80])], { at: 9000 }).id, 1);
});
testLive('suivre un live : écran figé avant que le modèle soit chargé, la carte est regardée de nouveau', async () => {
  let ready = false;
  const hits = [];
  setTimeout(() => { ready = true; }, 60);
  await watched(60, () => 100, null, {
    againMs: 50, onHit: ({ id }) => hits.push(id), recognise: async () => (ready ? [{ id: 1, sim: 0.95 }] : []),
    look: async (part, side, onCrop) => { onCrop(part.n); return [{ ...look([3, 90]), quad: FULL }]; },
  });
  assert.deepEqual(hits, [1]);
});
