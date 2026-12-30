// Cartes montrées dans un live (Whatnot…) : l'écran partagé, ou une capture d'écran. La carte y est tenue à la main, de travers,
// en partie cachée par les doigts ou l'interface, abîmée par la compression, et elle bouge. Le détecteur (detect.js) la trouve
// par ses quatre coins ; redressée de plusieurs façons, elle est comparée au catalogue par l'empreinte, puis chaque carte
// proche essaie de s'ajuster au mieux : la bonne « colle » nettement mieux que les autres. Quand l'empreinte ne tranche pas
// (reflet, pochette), le modèle du scanner (deep.js) regarde la plus grande carte. Mesure : scripts/measure-live.mjs.
import { CARD_RATIO, hamming, nearest, scanHash, RECORD, SCAN_BYTES } from './fingerprint.js';
import { growQuad, quadArea, quadVariants, shrinkAround, uprightQuad, warpQuad } from './detect.js';

/** Grand côté de l'image donnée au détecteur : passage rapide, puis passage fin. Il voit mieux les grandes cartes à 640, les petites à 960. */
export const LIVE_SIDES = [640, 960];
export const LIVE_WIDTH = 1400; // grand côté de l'image envoyée à l'analyse
/**
 * Sur une vidéo de téléphone (image plus haute que 1,6 fois sa largeur), le passage rapide saute le haut et le bas, où l'on trouve les
 * boutons et la discussion : la carte est vue 1,5 fois plus grande. Sur des captures réelles abîmées, il en reconnaît 15 sur 30 au
 * lieu de 8. Le passage fin regarde toute l'image.
 */
const VIDEO_PART = [0.08, 0.75];
export function videoPart(part) {
  const { rgba, width, height } = part;
  const [top, end] = height > 1.6 * width ? VIDEO_PART.map((v) => Math.round(v * height)) : [0, height];
  return { ...part, rgba: rgba.subarray(top * width * 4, end * width * 4), height: end - top, top };
}
const MIN_SIZE = 0.12; // une carte montrée occupe au moins cette part du petit côté de l'image
const LOOK_AT = 2; // cartes examinées par image, les plus grandes d'abord
const WARP_W = 48, WARP_H = 67; // carte redressée pour l'empreinte

/** Distance sous laquelle une carte est sûre sans chercher plus loin. */
const CLEAR = 60;

const OFFSETS = new WeakMap();
/** Position de l'empreinte de chaque carte dans l'index. */
function offsets(index) {
  let map = OFFSETS.get(index);
  if (!map) {
    const view = new DataView(index.buffer, index.byteOffset, index.byteLength);
    map = new Map();
    for (let o = 0; o + RECORD <= index.byteLength; o += RECORD) map.set(view.getUint32(o, true), o + 4);
    OFFSETS.set(index, map);
  }
  return map;
}

/**
 * Carte trouvée (quatre coins, dans l'ordre) → les cartes du catalogue qui lui ressemblent, [{ id, distance }], la plus proche
 * d'abord, et `quad`, les coins ajustés de la première. Environ 200 empreintes calculées au plus.
 */
export function matchQuad(index, source, sourceWidth, sourceHeight, sourceQuad, { keep = 3, card: [w, h] = [WARP_W, WARP_H], shapes = 4 } = {}) {
  // une grande carte est d'abord réduite par moyenne : la redresser en petit sauterait des pixels
  const by = Math.max(1, Math.floor(Math.sqrt(quadArea(sourceQuad) * CARD_RATIO) / w));
  const { rgba, width, height, quad, restore } = shrinkAround(source, sourceWidth, sourceHeight, sourceQuad, by);
  const hash = (q) => { const c = warpQuad(rgba, width, height, q, w, h); return scanHash(c.rgba, w, h); };
  const found = new Map();
  let closest = Infinity;
  /** Compare une façon de redresser la carte ; renvoie la distance de la carte la plus proche. */
  const attempt = (q) => {
    // seules les `keep` premières cartes seront ajustées : inutile de chercher plus loin que la dernière d'entre elles
    const within = found.size < keep ? Infinity : [...found.values()].map((c) => c.distance).sort((a, b) => a - b)[keep - 1] + 1;
    const near = nearest(index, hash(q), { limit: 2, within });
    for (const { id, distance } of near) {
      closest = Math.min(closest, distance);
      if (!(found.get(id)?.distance <= distance)) found.set(id, { id, distance, quad: q });
    }
    return near[0]?.distance ?? Infinity;
  };
  // les coins trouvés, un peu plus serrés ou plus larges ; puis, si la carte n'est pas déjà sans ambiguïté, les coins cachés
  const variants = quadVariants(quad);
  for (const q of variants[0]) attempt(q);
  if (closest > CLEAR) {
    const rest = variants.slice(1).map((grown) => ({ grown, distance: attempt(grown[4]) })); // [4] : taille inchangée
    for (const { grown } of rest.sort((a, b) => a.distance - b.distance).slice(0, shapes)) for (const q of grown) if (q !== grown[4]) attempt(q);
  }
  const at = offsets(index), size = Math.sqrt(quadArea(quad));
  const fitted = [...found.values()].sort((a, b) => a.distance - b.distance).slice(0, closest <= CLEAR ? 2 : keep).map((start) => {
    let { distance, quad: q } = start;
    // chaque coin est déplacé d'un pas, dans les deux sens, tant que la carte s'en rapproche
    for (const step of [0.05, 0.025]) for (let k = 0; k < 4; k++) for (const axis of [0, 1]) for (const sign of [-1, 1]) {
      const moved = q.map((p, i) => (i === k ? p.map((v, j) => (j === axis ? v + sign * step * size : v)) : p));
      const d = hamming(hash(moved), index, at.get(start.id), SCAN_BYTES);
      if (d < distance) { distance = d; q = moved; }
    }
    return { id: start.id, distance, quad: q };
  }).sort((a, b) => a.distance - b.distance);
  // une réédition presque identique peut n'être sortie dans aucune variante : on la cherche sur la carte ajustée
  const best = fitted[0];
  for (const { id, distance } of nearest(index, hash(best.quad), { limit: 5 })) if (!fitted.some((c) => c.id === id)) fitted.push({ id, distance });
  return { quad: restore(best.quad), cards: fitted.map(({ id, distance }) => ({ id, distance })).sort((a, b) => a.distance - b.distance) };
}

/**
 * Les cartes d'une image : [{ quad, cards: [{ id, distance }] }], les plus grandes d'abord. `onCrop` reçoit la plus grande, redressée,
 * dès qu'elle est repérée : le modèle (voir modelLook) peut la regarder pendant que l'empreinte la compare au catalogue.
 */
export async function lookLive({ index, detector }, rgba, width, height, side = LIVE_SIDES[0], { onCrop = () => {}, ...options } = {}) {
  const min = MIN_SIZE * Math.min(width, height);
  const quads = (await detector.find(rgba, width, height, { side }))
    .map(({ quad }) => ({ quad: uprightQuad(quad), size: Math.sqrt(quadArea(quad)) }))
    .filter((c) => c.size >= min).sort((a, b) => b.size - a.size)
    // un même objet encadré deux fois : le premier suffit
    .filter((c, i, all) => !all.slice(0, i).some((o) => Math.hypot(centre(o.quad)[0] - centre(c.quad)[0], centre(o.quad)[1] - centre(c.quad)[1]) < c.size / 3));
  if (quads.length) onCrop(warpQuad(rgba, width, height, quads[0].quad));
  const out = [];
  for (const { quad } of quads.slice(0, LOOK_AT)) {
    const look = matchQuad(index, rgba, width, height, quad, options);
    const [best, , third] = look.cards; // la deuxième est souvent une réédition de la première
    const clear = best.distance <= CLEAR || (best.distance <= LIVE_RULE.sure.distance && !(third?.distance < best.distance + LIVE_RULE.sure.gap));
    out.push(look);
    if (clear) return out; // la carte montrée est trouvée
  }
  return out;
}
/** Deux images de suite montrent-elles la même carte ? Elle bouge, mais ne change ni de place ni de taille d'un coup. */
export function samePlace(a, b) {
  const [p, q] = [a, b].map(centre), [m, n] = [a, b].map((quad) => Math.sqrt(quadArea(quad)));
  return Math.hypot(p[0] - q[0], p[1] - q[1]) < Math.max(m, n) / 2 && Math.max(m, n) < 1.6 * Math.min(m, n);
}
/** Réponse du modèle, avec la distance de l'empreinte à chacune des cartes proposées : [{ id, sim, distance }] (voir LIVE_RULE.both). */
export function withDistances(index, { rgba, width, height }, top) {
  const only = new Set(top.map((c) => c.id)), full = [[0, 0], [width, 0], [width, height], [0, height]], closest = new Map();
  for (const x of [-0.03, 0, 0.03]) for (const y of [-0.03, 0, 0.03]) {
    const c = warpQuad(rgba, width, height, growQuad(full, x, y), WARP_W, WARP_H);
    for (const { id, distance } of nearest(index, scanHash(c.rgba, WARP_W, WARP_H), { limit: only.size, only })) closest.set(id, Math.min(closest.get(id) ?? Infinity, distance));
  }
  return top.map((c) => ({ ...c, distance: closest.get(c.id) }));
}
/** Réponse du modèle ([{ id, sim }]) pour une carte, à conclure comme une carte regardée (voir judge). */
export const modelLook = (deep) => ({ cards: [], deep });
const centre = (quad) => [0, 1].map((k) => quad.reduce((t, p) => t + p[k], 0) / 4);

/**
 * Règle d'acceptation, sur l'empreinte ajustée. `gap` : écart avec la première carte d'un autre nom.
 * - sure : une image suffit ; - likely : deux images qui se suivent ; - deep : réponse du modèle, une image suffit.
 * - both : le modèle hésite entre des cartes d'une même série (promos au même décor), et l'empreinte, comparée à elles seules, donne
 *   la même première, nettement devant. Mesuré en retirant 1 500 cartes du catalogue tour à tour : 5 prises pour une autre, contre 11 pour deep.
 */
export const LIVE_RULE = { sure: { distance: 64, gap: 8 }, likely: { distance: 70, gap: 5 }, deep: { sim: 0.8, gap: 0.1 }, both: { sim: 0.85, distance: 100, gap: 12 } };

/**
 * Ce que l'on conclut d'une carte regardée : { id, distance, others, level } ou null ; `level` 2 (sûre) ou 1 (à confirmer).
 * `others` : cartes de même nom presque aussi proches (rééditions). `nameOf(id)` : nom de la carte.
 */
export function judge({ cards, deep = [] }, nameOf, rule = LIVE_RULE) {
  const best = cards[0] ?? { id: null, distance: Infinity };
  const name = nameOf(best.id);
  const rival = cards.find((c) => nameOf(c.id) !== name);
  const gap = (rival?.distance ?? Infinity) - best.distance;
  const others = cards.slice(1).filter((c) => nameOf(c.id) === name && c.distance - best.distance < 12).map((c) => c.id);
  const out = { id: best.id, distance: best.distance, others };
  if (best.distance <= rule.sure.distance && gap >= rule.sure.gap) return { ...out, level: 2 };
  const [top] = deep;
  if (top?.sim >= rule.deep.sim) {
    const alike = deep.slice(1).filter((c) => nameOf(c.id) === nameOf(top.id));
    const other = deep.find((c) => nameOf(c.id) !== nameOf(top.id));
    const nearestOther = Math.min(...deep.filter((c) => nameOf(c.id) !== nameOf(top.id)).map((c) => c.distance ?? Infinity));
    const both = top.sim >= rule.both.sim && top.distance <= rule.both.distance && nearestOther - top.distance >= rule.both.gap;
    if (both || top.sim - (other?.sim ?? 0) >= rule.deep.gap) {
      // pas de vraie distance : une empreinte sûre pourra corriger l'édition
      return { id: top.id, distance: rule.likely.distance, others: alike.filter((c) => top.sim - c.sim < 0.1).map((c) => c.id), level: 2 };
    }
  }
  if (best.distance <= rule.likely.distance && gap >= rule.likely.gap) return { ...out, level: 1 };
  return null;
}

/**
 * Suivi d'un live, image après image : une carte est annoncée dès qu'elle est sûre, ou probable deux fois de suite. Elle ne
 * l'est plus tant qu'elle reste à l'écran, sauf si une réédition du même nom se révèle plus proche. Les analyses d'une image
 * finissent dans le désordre : `frame` est son numéro (par défaut, la suivante) ; `model` : réponse du modèle, sans avis si rien.
 * Une carte déjà annoncée, autre que celle affichée, fait partie du décor (pile des cartes vendues, carte exposée en fond…) : elle n'est
 * ni réannoncée ni comptée comme vue. Elle ne l'est de nouveau (autre exemplaire, carte remontrée) qu'après avoir quitté l'écran `awayMs`,
 * et revenue là où le vendeur montre ses cartes : endroit appris, où au moins deux annonces ont eu lieu (`quad` de la carte regardée,
 * coins dans l'image). Rien n'est supposé sur la place de la pile ni sur celle où les cartes sont montrées. `at` : moment de l'image.
 * Par édition (identifiant) et non par nom : deux Pikachu ex différents ne se confondent pas.
 */
export function createLiveTracker(nameOf, rule = LIVE_RULE, { awayMs = 10000 } = {}) {
  let maybe = null; // nom de la carte probable de l'image précédente
  let reported = null; // { id, name, distance }
  let found = false, foundAt = 0; // dernière image où une carte est reconnue
  let latest = 0;
  let now = 0;
  const lastSeen = new Map(); // carte déjà annoncée → dernier moment où elle a été reconnue à l'écran
  const shownAt = []; // coins des dernières annonces
  const showPlace = (quad) => shownAt.filter((q) => samePlace(q, quad)).length >= 2;
  /** Carte déjà annoncée (pas celle affichée), sauf revenue après une absence là où le vendeur montre ses cartes : du décor. */
  const decor = (s, quad) => s.id !== reported?.id && lastSeen.has(s.id) && !(now - lastSeen.get(s.id) >= awayMs && !!quad && showPlace(quad));
  return {
    /** La dernière image montrait-elle une carte reconnue (déjà annoncée ou non) ? */
    get found() { return found; },
    /** Ce que vaut une carte regardée : 2 (sûre), 1 (à confirmer) ou 0. */
    level: (look) => judge(look, nameOf, rule)?.level ?? 0,
    /** Une carte regardée est-elle du décor (déjà annoncée, restée à l'écran) ? */
    decor: (look) => { const s = judge(look, nameOf, rule); return !!s && decor(s, look.quad); },
    push(looks, { frame = latest + 1, model = false, at = performance.now() } = {}) {
      latest = Math.max(latest, frame);
      now = Math.max(now, at);
      if (model && frame <= foundAt) return null; // l'empreinte a tranché entre-temps
      const judged = looks.map((look) => { const s = judge(look, nameOf, rule); return s && { ...s, quad: look.quad }; }).filter(Boolean);
      const seen = judged.filter((s) => !decor(s, s.quad));
      for (const { id } of judged) if (lastSeen.has(id)) lastSeen.set(id, Math.max(lastSeen.get(id), at));
      const hit = seen.find((s) => s.level === 2) ?? seen.find((s) => nameOf(s.id) === maybe);
      if (!model) maybe = seen[0] ? nameOf(seen[0].id) : null;
      if (!hit) { if (!model && frame > foundAt) found = false; return null; }
      const { quad } = hit;
      delete hit.quad;
      const name = nameOf(hit.id);
      if (frame < foundAt && reported?.name !== name) return null; // une autre carte a été reconnue depuis
      found = true;
      foundAt = Math.max(foundAt, frame);
      if (reported?.name === name && (hit.id === reported.id || hit.distance >= reported.distance - 2)) return null;
      reported = { id: hit.id, name, distance: hit.distance };
      lastSeen.set(hit.id, at);
      if (quad) { shownAt.unshift(quad); shownAt.length = Math.min(shownAt.length, 30); }
      return hit;
    },
    reset() { maybe = null; reported = null; found = false; foundAt = latest; lastSeen.clear(); shownAt.length = 0; },
  };
}

/** Zone regardée { x, y, w, h }, en fractions de l'image, gardée dans l'image et pas trop petite. */
export function fitZone({ x, y, w, h }) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const width = clamp(w, 0.1, 1), height = clamp(h, 0.1, 1);
  return { x: clamp(x, 0, 1 - width), y: clamp(y, 0, 1 - height), w: width, h: height };
}

/** Image réduite à quelques cases (moyennes des trois couleurs), pour savoir si elle a changé. */
const COLS = 16, ROWS = 22;
export function sketch(rgba, width, height, cols = COLS, rows = ROWS) {
  const sum = new Float32Array(cols * rows * 3), count = new Uint32Array(cols * rows);
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const cell = Math.floor((y * rows) / height) * cols + Math.floor((x * cols) / width), o = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) sum[cell * 3 + k] += rgba[o + k];
      count[cell] += 1;
    }
  }
  return sum.map((v, i) => v / count[Math.floor(i / 3)]);
}
/** Deux images identiques à la compression près (écart moyen de moins de 2 niveaux sur 255). */
export const sameImage = (a, b) => a.reduce((t, v, i) => t + Math.abs(v - b[i]), 0) / a.length < 2;

const MOVED = 24; // écart moyen d'une case (sur 255) au-delà duquel son contenu a changé
/** Part des cases qui ont changé entre deux images réduites, dans `box` ({ x0, y0, x1, y1 } en fractions de l'image). */
export function changedShare(a, b, { x0, y0, x1, y1 } = { x0: 0, y0: 0, x1: 1, y1: 1 }) {
  let changed = 0, all = 0;
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
    const u = (x + 0.5) / COLS, v = (y + 0.5) / ROWS, i = (y * COLS + x) * 3;
    if (u < x0 || u > x1 || v < y0 || v > y1) continue;
    all += 1;
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 3 * MOVED) changed += 1;
  }
  return all ? changed / all : 1;
}

const HIDDEN_MS = 2500; // une carte cachée moins longtemps (main, bandeau) est la même carte, pour le temps compté
/**
 * Suit un live jusqu'à ce que `current()` soit faux. `grab()` donne l'image à analyser ({ rgba, width, height }, ou null s'il n'y en a
 * pas pour l'instant) ; `look(part, side, onCrop)` y cherche les cartes (voir lookLive) ; `recognise(crop)` : réponse du modèle, [{ id, sim }].
 * Le passage rapide regarde les images l'une après l'autre. Tant qu'il ne reconnaît rien, le passage fin et le modèle travaillent
 * en même temps que lui, chacun sur la dernière image quand il est libre ; sans carte en vue, le passage fin se repose `idleMs`.
 * `fineOnly()` : le passage fin va assez vite pour remplacer le rapide. Une image déjà vue n'est pas réanalysée, sauf après `againMs` si sa carte n'est pas reconnue. Pour ménager l'appareil, une carte reconnue qui reste en place, un écran sans carte ou
 * une carte qui résiste depuis `giveUpMs` ne sont regardés qu'après un repos de `restMs` (moins sans carte, ou si elle résiste), sauf si l'image change (voir changedShare).
 * La plus grande carte passe avant une petite du décor : celle-ci n'est annoncée que si le modèle n'a pas reconnu la grande.
 * `onMiss` reçoit une carte restée `missMs` sans être reconnue : { crop, top }, son image et les propositions du modèle.
 * `onHit` reçoit chaque carte reconnue, avec `ms`, le temps passé depuis qu'une carte est à cette place à l'écran, et `tries`, le
 * nombre d'images regardées pour la reconnaître. `onFresh(false)` : la carte annoncée
 * n'est plus reconnue à l'écran depuis `lostMs` ; `onFresh(true)` : elle l'est de nouveau, ou une autre l'a remplacée. `onGrab` reçoit le temps pris par chaque capture.
 */
export async function followLive({ grab, look, recognise = async () => [], tracker, current, onHit, onFresh = () => {}, onGrab = () => {}, pauseMs = 150, lostMs = 2500, idleMs = 400, restMs = 1500, giveUpMs = 8000, trustMs = 6000, fineOnly = () => false, onMiss = () => {}, missMs = 3000, againMs = 4000 }) {
  const [fastSide, fineSide] = LIVE_SIDES;
  let frame = 0;
  let fastSaw = null, fineSaw = null; // dernière image de chaque passage, réduite
  let fineBusy = false, fineEnd = -Infinity, cardInView = false;
  let modelBusy = false, waiting = null; // carte la plus récente à montrer au modèle
  let failed = null;
  let appeared = null; // carte en vue, pas encore reconnue : { at, frame } de sa première image, { quad, last } de la dernière
  let quadInView = null, lookedAt = -Infinity; // carte vue par le dernier passage principal, et la fin de ce passage
  let known = null; // dernière image où une carte a été reconnue : { small, quad, at }
  let refused = null; // dernière carte que le modèle n'a pas reconnue : { small, quad, at }
  let fresh = true, seenAt = performance.now();
  const push = (looks, image, model = false) => {
    if (!current()) return;
    const hit = tracker.push(looks, { frame: image.frame, model, at: image.at });
    if (tracker.found) {
      seenAt = performance.now();
      known = image.quad ? { small: image.small, quad: image.quad, at: seenAt } : null;
    }
    if (hit) onHit({ ...hit, ms: performance.now() - Math.min(image.at, appeared?.at ?? Infinity), tries: image.frame - Math.min(image.frame, appeared?.frame ?? Infinity) + 1 });
    if (tracker.found) appeared = null;
  };
  const askModel = async () => {
    if (modelBusy) return;
    modelBusy = true;
    while (waiting && current()) {
      const { crop, image } = waiting;
      waiting = null;
      if (settled(image)) continue;
      const answer = { ...modelLook(await recognise(crop)), quad: image.quad };
      push([answer], image, true);
      if (tracker.level(answer)) continue;
      refused = { small: image.small, quad: image.quad, at: performance.now() };
      if (answer.deep.length && appeared && !appeared.missed && refused.at - appeared.at > missMs) {
        appeared.missed = true;
        onMiss({ crop, top: answer.deep });
      }
    }
    waiting = null;
    modelBusy = false;
  };
  const pass = async (image, side, main = false) => {
    const part = side === fastSide ? videoPart(image.part) : { ...image.part, top: 0 };
    const ask = (crop) => {
      image.crop = null;
      waiting = { crop, image };
      askModel().catch((err) => { failed = err; });
    };
    let looks = await look(part, side, (crop) => {
      image.crop = crop;
      if (!settled(image)) ask(crop);
    });
    looks = looks.map((l) => (l.quad ? { ...l, quad: l.quad.map(([x, y]) => [x, y + part.top]) } : l)); // coins dans l'image entière
    const quad = looks[0]?.quad;
    // carte en attente : la plus grande qui ne soit pas du décor ; cachée un moment par la main, elle reste la même
    const waitingQuad = looks.find((l) => !tracker.decor(l))?.quad;
    if (appeared && waitingQuad && (!samePlace(appeared.quad, waitingQuad) || image.at - appeared.last > HIDDEN_MS)) appeared = null; // une autre carte
    if (main) quadInView = quad ?? null;
    if (quad) image.quad = quad;
    const unsure = looks.length > 0 && tracker.level(looks[0]) < 2;
    if (unsure && looks.length > 1 && !(refused && image.at - refused.at < 10000 && (!refused.quad || still(refused.small, refused.quad, image)))) looks = looks.slice(0, 1);
    push(looks, image);
    if (unsure && image.crop && !settled(image)) ask(image.crop); // une carte du décor était reconnue, pas celle-ci
    if (waitingQuad && !tracker.found && !settled(image)) appeared = { at: image.at, frame: image.frame, ...appeared, quad: waitingQuad, last: image.at };
    return looks.length > 0;
  };
  const startFine = (image) => {
    if (fineOnly() || fineBusy || (fineSaw && sameImage(fineSaw, image.small)) || (!cardInView && performance.now() - fineEnd < idleMs)) return;
    fineBusy = true;
    fineSaw = image.small;
    pass(image, fineSide).then((any) => { cardInView = any; }, (err) => { failed = err; }).finally(() => { fineBusy = false; fineEnd = performance.now(); });
  };
  /** La carte, à la place `quad`, a-t-elle peu changé entre l'image réduite `before` et cette image ? */
  const still = (before, quad, { part, small }) => {
    const [xs, ys] = [part.width, part.height].map((size, k) => quad.map((p) => p[k] / size));
    return changedShare(before, small, { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }) < 0.35;
  };
  /** Une carte reconnue il y a peu est-elle toujours là ? Le passage rapide peut ne pas la reconnaître, si le modèle a dû s'en charger. */
  const settled = (image) => tracker.found || (!!known && image.at - known.at < trustMs && still(known.small, known.quad, image));
  /** Rien de neuf depuis le dernier passage rapide : inutile de recommencer tout de suite. */
  const calm = (image) => {
    const { small, at } = image;
    if (!fastSaw || at - lookedAt > (!quadInView ? restMs / 2 : settled(image) ? restMs : restMs / 3)) return false; // sans carte, une petite peut arriver sans rien changer d'autre
    if (!settled(image) && quadInView && !(appeared && at - appeared.at > giveUpMs)) return false; // carte à reconnaître
    if (!quadInView) return changedShare(fastSaw, small) < 0.03;
    return still(fastSaw, quadInView, image) && changedShare(fastSaw, small) < 0.15; // une autre carte peut arriver à côté
  };
  while (current()) {
    const at = performance.now();
    let analysed = false, rest = false;
    const part = await grab();
    if (!current()) return;
    if (part) {
      onGrab(performance.now() - at);
      const image = { part, at, small: sketch(part.rgba, part.width, part.height), frame: ++frame };
      rest = calm(image);
      if (!settled(image)) known = null; // la carte n'y est plus, ou il est temps de la vérifier
      else if (!tracker.found) seenAt = performance.now();
      if (!settled(image) && !rest) startFine(image);
      const again = quadInView && !settled(image) && at - lookedAt > againMs; // le modèle n'était peut-être pas encore chargé
      if (!rest && (!fastSaw || again || !sameImage(fastSaw, image.small))) {
        fastSaw = image.small;
        analysed = true;
        if (await pass(image, fineOnly() ? fineSide : fastSide, true)) cardInView = true;
        lookedAt = performance.now();
        if (!current()) return;
        if (!settled(image)) startFine(image);
      }
    }
    if (failed) throw failed;
    const now = performance.now();
    if (tracker.found) seenAt = now;
    if (fresh !== now - seenAt < lostMs) onFresh(fresh = !fresh);
    await new Promise((resolve) => setTimeout(resolve, rest ? pauseMs * 1.5 : tracker.found ? pauseMs : cardInView && analysed ? 0 : pauseMs / 3)); // carte pas encore trouvée : on se presse
  }
}

/** Nom d'une carte, sans ses attaques : le même pour toutes ses rééditions. */
export const nameOfCard = (catalog) => (id) => (catalog.byId.get(id)?.en ?? String(id)).replace(/ \[.*/, '');

export const SEEN_KEY = 'carnet:live'; // cartes vues, gardées sur l'appareil
/** Cartes vues pendant le live, la dernière en tête, sans doublon ; `limit` au plus. */
export function addSeen(seen, entry, limit = 50) {
  return [entry, ...seen.filter((e) => e.id !== entry.id)].slice(0, limit);
}

const TIMES_KEY = 'carnet:live-temps';
/** Temps de chaque étape d'un live sur cet appareil, pour le diagnostic de l'écran Live : médiane des 30 dernières mesures. */
export function createTimes(where, store = globalThis.localStorage) {
  const kept = {}, engines = {};
  let savedAt = 0;
  const median = (list) => Math.round([...list].sort((a, b) => a - b)[list.length >> 1]);
  return {
    /** `engine` : moteur de cette étape (voir engine.js) ; les temps repartent de zéro quand il change. */
    add(step, ms, engine) {
      if (engine) {
        if (engines[step] && (engines[step].gpu !== engine.gpu || engines[step].native !== engine.native)) kept[step] = [];
        engines[step] = engine;
      }
      (kept[step] ??= []).push(ms);
      if (kept[step].length > 30) kept[step].shift();
      if (Date.now() - savedAt < 2000) return;
      savedAt = Date.now();
      try { store.setItem(TIMES_KEY, JSON.stringify({ where, at: savedAt, steps: Object.fromEntries(Object.entries(kept).map(([k, v]) => [k, median(v)])), engines })); } catch { /* stockage plein ou refusé */ }
    },
  };
}
/** Les derniers temps mesurés : { where, at, steps, engines }, ou null. */
export function readTimes(store = globalThis.localStorage) {
  try { return JSON.parse(store.getItem(TIMES_KEY)); } catch { return null; }
}

const DELAYS_KEY = 'carnet:live-delais-3'; // à changer avec la détection : les temps d'avant ne se comparent plus
/**
 * Garde le temps mis par chaque carte à s'afficher dans un vrai live, d'un live à l'autre (200 au plus), à part pour chaque
 * moteur (`mode` : voir createLiveAnalyzer) : de quoi les comparer sur beaucoup de cartes. Une carte jamais reconnue n'y est pas.
 */
export function addDelay(ms, mode = 'principal', store = globalThis.localStorage) {
  try {
    const all = readDelays(store);
    all[mode] = [...(all[mode] ?? []), Math.round(ms)].slice(-200);
    store.setItem(DELAYS_KEY, JSON.stringify(all));
  } catch { /* stockage plein ou refusé */ }
}
const readDelays = (store) => { try { return JSON.parse(store.getItem(DELAYS_KEY)) ?? {}; } catch { return {}; } };
/** Ces temps en une phrase par réglage. */
export function delayLines(store = globalThis.localStorage) {
  const seconds = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
  return Object.entries(readDelays(store)).filter(([, list]) => list.length).map(([mode, list]) => {
    const { median, slow } = spread(list);
    return `${list.length} carte${list.length > 1 ? 's' : ''} vue${list.length > 1 ? 's' : ''} en live (${mode === 'application' ? 'calculs dans l’application' : `processeur ${mode}`}) : ${seconds(median)} en général, 9 sur 10 en ${seconds(slow)} au plus`;
  });
}
/** Valeur du milieu, et celle que 9 mesures sur 10 ne dépassent pas. */
export function spread(list) {
  const sorted = [...list].sort((a, b) => a - b);
  return { median: sorted[sorted.length >> 1], slow: sorted[Math.ceil(sorted.length * 0.9) - 1] };
}

const MISSED_KEY = 'carnet:live-ratees';
/** Garde les dernières cartes restées sans réponse : { image (data:), at, near }, `near` étant la proposition du modèle. */
export function addMissed(entry, store = globalThis.localStorage) {
  try { store.setItem(MISSED_KEY, JSON.stringify([entry, ...readMissed(store)].slice(0, 9))); } catch { /* stockage plein ou refusé */ }
}
export function readMissed(store = globalThis.localStorage) {
  try { return JSON.parse(store.getItem(MISSED_KEY)) ?? []; } catch { return []; }
}
export function clearMissed(store = globalThis.localStorage) {
  try { store.removeItem(MISSED_KEY); } catch { /* stockage refusé */ }
}
/** Carte non reconnue → de quoi l'afficher dans le diagnostic. */
export function missedEntry({ crop, top }, catalog) {
  const canvas = document.createElement('canvas');
  canvas.width = crop.width;
  canvas.height = crop.height;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(crop.rgba), crop.width, crop.height), 0, 0);
  const small = document.createElement('canvas');
  small.width = 126;
  small.height = Math.round((126 * crop.height) / crop.width);
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  const card = catalog.byId.get(top[0]?.id);
  return { image: small.toDataURL('image/jpeg', 0.7), at: Date.now(), near: card ? `${card.s} ${card.n} ? ${Math.round(top[0].sim * 100)} %` : 'aucune proposition' };
}
