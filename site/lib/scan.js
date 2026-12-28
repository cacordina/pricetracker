// Interprétation du texte lu au bas d'une carte : « SV8a 212/187 SAR » → cartes candidates du catalogue.
// Fonctions pures (testées avec node --test) ; la lecture de l'image elle-même est dans ocr.js.
import { scanHash, nearest, cropRGBA, rotateQuarter, tiltRGBA, CARD_RATIO } from './fingerprint.js';

const fixDigits = (text) => text.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1');
const key = (n) => (/^\d+$/.test(n) ? String(Number(n)) : String(n).toLowerCase());

/**
 * @returns {{ number: string|null, official: string|null, sets: string[], candidates: object[] }}
 * Une carte est proposée si son numéro correspond ET que la série ou le total officiel concorde.
 * Si une série a été lue, seules ses cartes sont gardées.
 */
export function parseScan(text, catalog) {
  const empty = { number: null, official: null, sets: [], candidates: [] };
  if (!text) return empty;

  const setIds = new Map([...new Set(catalog.cards.map((c) => c.s))].map((id) => [id.toLowerCase(), id]));
  const sets = [];
  for (const token of text.split(/[^A-Za-z0-9-]+/)) {
    const id = setIds.get(token.toLowerCase());
    if (id && !sets.includes(id)) sets.push(id);
  }

  // « numéro / total » ; le total peut être mal lu, ou être un code de série pour les promos.
  let number = null;
  let official = null;
  for (const m of text.matchAll(/([0-9OoIl|]{1,3})\s*\/\s*([0-9A-Za-z|-]{2,5})/g)) {
    const num = fixDigits(m[1]);
    if (!/^\d+$/.test(num)) continue;
    number = String(Number(num));
    const den = fixDigits(m[2]);
    official = /^\d+$/.test(den) ? String(Number(den)) : null;
    break;
  }
  if (number === null) return { ...empty, sets };

  return { number, official, sets, candidates: matchCards(catalog, { number, official, sets }) };
}

/** Cartes dont le numéro correspond ET dont la série ou le total officiel concorde (12 au plus). */
export function matchCards(catalog, { number, official, sets }) {
  if (number === null) return [];
  const scored = [];
  for (const card of catalog.cards) {
    if (key(card.n) !== number) continue;
    const inSet = sets.includes(card.s);
    const sameTotal = official !== null && String(catalog.sets[card.s]?.official ?? '') === official;
    if (!inSet && !sameTotal) continue;
    scored.push({ card, inSet, score: (inSet ? 4 : 0) + (sameTotal ? 3 : 0) });
  }
  const kept = scored.some((s) => s.inSet) ? scored.filter((s) => s.inSet) : scored;
  kept.sort((a, b) => b.score - a.score
    || (catalog.sets[b.card.s]?.date ?? '').localeCompare(catalog.sets[a.card.s]?.date ?? ''));
  return kept.slice(0, 12).map((s) => s.card);
}

/**
 * Cumul des lectures d'images successives d'une même carte : le numéro peut être lu sur une image,
 * la série ou le total sur une autre. Tout est oublié quand le numéro change ou après deux lectures vides.
 */
export function createEvidence(catalog) {
  let number = null;
  let official = null;
  let sets = [];
  let empty = 0;
  const clear = () => { number = null; official = null; sets = []; };
  return {
    add(result) {
      const nothing = result.number === null && !result.sets.length;
      if (nothing) {
        empty += 1;
        if (empty >= 2) clear();
        return result;
      }
      empty = 0;
      if (result.number !== null && number !== null && result.number !== number) clear();
      if (result.number !== null) number = result.number;
      if (result.official !== null) official = result.official;
      for (const id of result.sets) if (!sets.includes(id)) sets.push(id);
      // une série lue avant que le numéro ne soit connu peut venir d'un texte parasite : on ne garde que les concordantes
      const merged = { number, official, sets: [...sets] };
      const candidates = matchCards(catalog, merged);
      return candidates.length ? { ...merged, candidates } : result;
    },
    clear,
  };
}

/**
 * Plusieurs passes de lecture d'une même photo (cadrages et contrastes différents) : on retient le
 * couple numéro/total confirmé par le plus de passes, et parmi elles la lecture la plus précise
 * (celle qui a aussi lu la série, donc le moins de propositions).
 */
export function mergeScans(results) {
  const withCards = results.filter((r) => r.candidates.length);
  if (!withCards.length) {
    return results.find((r) => r.number !== null) ?? { number: null, official: null, sets: [], candidates: [] };
  }
  const votes = new Map();
  for (const r of withCards) {
    const k = `${r.number}/${r.official}`;
    votes.set(k, (votes.get(k) ?? 0) + 1);
  }
  let best = null;
  for (const r of withCards) {
    const k = `${r.number}/${r.official}`;
    if (best === null || votes.get(k) > votes.get(best)) best = k;
  }
  const same = withCards.filter((r) => `${r.number}/${r.official}` === best);
  return same.reduce((a, b) => (b.sets.length > a.sets.length || (b.sets.length === a.sets.length && b.candidates.length < a.candidates.length) ? b : a));
}

/**
 * Suivi des lectures successives en scan automatique. `push(lecture)` renvoie { candidates } quand une
 * carte vient d'être reconnue, sinon null.
 * - Lecture complète (série + total lus) : acceptée tout de suite.
 * - Lecture partielle : acceptée si la lecture suivante donne les mêmes cartes.
 * - Une carte déjà signalée ne l'est plus tant qu'elle reste devant la caméra ; elle le redevient
 *   après `missesToReset` lectures vides (carte retirée) ou dès qu'une autre carte est reconnue.
 */
export function createTracker({ missesToReset = 3 } = {}) {
  let reported = null;
  let pending = null;
  let misses = 0;
  return {
    push(result) {
      if (!result.candidates.length) {
        pending = null;
        misses += 1;
        if (misses >= missesToReset) reported = null;
        return null;
      }
      misses = 0;
      const key = result.candidates.map((c) => c.id).join(',');
      if (key === reported) { pending = null; return null; }
      const confident = result.sets.length > 0 && result.official !== null;
      if (!confident && pending !== key) { pending = key; return null; }
      pending = null;
      reported = key;
      return { candidates: result.candidates };
    },
    reset() { reported = null; pending = null; misses = 0; },
  };
}

/**
 * Reconnaissance par l'image (empreinte de scan), image après image. `push(top)` reçoit les cartes les plus proches
 * de l'image de la caméra ([{ id, distance }], la plus proche d'abord) et renvoie { ids } quand une carte vient d'être
 * reconnue : la même carte en tête, assez proche, sur `need` des `frames` dernières images (3 sur 5 : un reflet qui
 * passe ou un léger flou peuvent faire rater quelques images). `ids` : cette carte, puis
 * les suivantes de la dernière image (les autres possibilités). Sinon null. Une carte signalée ne l'est plus tant
 * qu'elle reste en tête ; reset() pour la carte suivante.
 */
export function createImageTracker({ frames = 5, need = 3, fast = null, ...rule }) {
  let recent = [];
  let lastFast = null; // carte nettement reconnue sur l'image précédente (règle `fast`)
  let reported = null;
  return {
    push(top) {
      const first = acceptMatch(top, rule) ? top[0].id : null;
      const sure = fast && first !== null && acceptMatch(top, fast) ? first : null;
      const twice = sure !== null && sure === lastFast;
      lastFast = sure;
      recent = [...recent, first].slice(-frames);
      if (first === null) { if (recent.every((id) => id === null)) reported = null; return null; }
      if (first === reported) return null;
      // Carte nette (règle `fast`, plus stricte) sur deux images de suite : reconnue sans attendre la troisième.
      if (!twice && recent.filter((id) => id === first).length < need) return null;
      reported = first;
      return { ids: [first, ...top.map((r) => r.id).filter((id) => id !== first)] };
    },
    reset() { recent = []; lastFast = null; reported = null; },
  };
}

/**
 * L'image montre-t-elle la première carte de `top` ? Elle doit être assez proche (maxDistance) et se détacher des
 * autres : au moins `minGap` bits de mieux que la candidate de rang `gapRank` (la 5e par défaut, pas la 2e : deux
 * rééditions de la même illustration sont toujours à égalité). Devant une table ou un objet, toutes les cartes du
 * catalogue sont à peu près aussi loin : rien ne se détache.
 */
export function acceptMatch(top, { maxDistance, minGap = 0, gapRank = 4, wide = null }) {
  if (!top.length) return false;
  const ref = top[Math.min(gapRank, top.length - 1)];
  const gap = top.length === 1 ? Infinity : ref.distance - top[0].distance;
  if (top[0].distance <= maxDistance && gap >= minGap) return true;
  // Seconde règle : plus loin, mais qui se détache encore plus nettement (photo réelle d'une carte brillante ou sous
  // pochette, plus éloignée de l'image du catalogue que les photos simulées).
  return !!wide && top[0].distance <= wide.maxDistance && gap >= wide.minGap;
}

/** Ordre des propositions : celles dont le numéro a été lu (OCR) passent devant, sans changer l'ordre sinon. */
export function preferRead(ids, readCards = []) {
  const read = new Set(readCards.map((c) => c.id));
  return [...ids.filter((id) => read.has(id)), ...ids.filter((id) => !read.has(id))];
}

/**
 * Carte proposée par l'image, vérifiée avec le numéro lu sur la carte (OCR). `shownIds` : les cartes proposées, la
 * première affichée ; `readIds` : les cartes qui portent le numéro lu ; `rankedRead` : ces mêmes cartes classées par
 * ressemblance avec l'image ([{ id, distance }]). Renvoie { ids, status } :
 *   confirmed  la carte affichée porte le numéro lu ;
 *   corrected  une autre carte le porte (une autre réédition proposée, ou à défaut la plus ressemblante de celles qui le
 *              portent, si elle est assez proche : maxDistance) ; elle passe en tête ;
 *   unread     numéro pas lu, ou qui ne correspond à rien de plausible : on garde la proposition de l'image.
 */
export function checkWithNumber(shownIds, readIds, rankedRead = [], { maxDistance }) {
  if (!readIds.length) return { ids: shownIds, status: 'unread' };
  const read = new Set(readIds);
  if (read.has(shownIds[0])) return { ids: shownIds, status: 'confirmed' };
  if (shownIds.some((id) => read.has(id))) return { ids: preferRead(shownIds, readIds.map((id) => ({ id }))), status: 'corrected' };
  const best = rankedRead[0];
  if (best && best.distance <= maxDistance) return { ids: [best.id, ...shownIds.filter((id) => id !== best.id)], status: 'corrected' };
  return { ids: shownIds, status: 'unread' };
}

// ---------- Cadre de visée ----------
// Dans l'aperçu de la caméra (aux proportions d'une carte), le cadre où placer la carte, en fractions de l'aperçu.
export const GUIDE = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
// Personne ne place la carte exactement sur le cadre : plusieurs découpages autour du cadre (un peu plus large, pile,
// un peu et nettement à l'intérieur) sont comparés au catalogue, et le meilleur est retenu. Le fond visible autour de
// la carte (table, main) éloigne beaucoup l'empreinte de celle de la carte : mieux vaut couper un peu dans la carte.
export const CROPS = [0.02, 0, -0.02, -0.04].map((m) => ({ x: GUIDE.x - m, y: GUIDE.y - m, w: GUIDE.w + 2 * m, h: GUIDE.h + 2 * m }));

// ---------- Sens de la carte ----------
// La carte n'est pas toujours posée droite dans le cadre : à l'envers (pile retournée, carte vue depuis l'autre côté de
// la table), de côté (téléphone tenu en paysage) ou un peu de travers. Une « pose » dit comment la remettre droite :
// `turn` quarts de tour dans le sens des aiguilles d'une montre, puis `tilt` degrés. L'empreinte n'est calculée que sur la
// carte redressée : les empreintes du catalogue restent les mêmes.
export const UPRIGHT = { turn: 0, tilt: 0 };
export const POSES = [UPRIGHT, { turn: 2, tilt: 0 }, { turn: 0, tilt: 8 }, { turn: 0, tilt: -8 }, { turn: 1, tilt: 0 }, { turn: 3, tilt: 0 }];
export const poseName = ({ turn, tilt }) => (turn === 2 ? 'à l’envers' : turn % 2 ? 'de côté' : tilt ? `penchée ${tilt > 0 ? '+' : ''}${tilt}°` : 'droite');

/**
 * Carte posée de côté dans l'aperçu (aux proportions d'une carte, en portrait) : elle y occupe la largeur du découpage
 * `rect`, et sa hauteur est celle d'une carte couchée, centrée.
 */
export function sideways(rect) {
  const h = rect.w * CARD_RATIO * CARD_RATIO;
  return { x: rect.x, w: rect.w, y: 0.5 - h / 2, h };
}

/** Empreinte de la partie `rect` (fractions) d'une image, redressée selon `pose` : { hash, top }. */
export function lookRect(index, rgba, width, height, rect, pose = UPRIGHT, { glare = false } = {}) {
  let part = cropRGBA(rgba, width, height, rect);
  if (pose.tilt) part = tiltRGBA(part.rgba, part.width, part.height, pose.tilt);
  if (pose.turn) part = rotateQuarter(part.rgba, part.width, part.height, pose.turn);
  const hash = scanHash(part.rgba, part.width, part.height, { glare });
  return { hash, top: nearest(index, hash, { limit: 8 }) };
}

const closer = (a, b) => a.top[0] && (!b.top[0] || a.top[0].distance < b.top[0].distance);

/**
 * Image de l'aperçu (RGBA) → { hash, top, pose } du découpage dont la carte la plus proche l'est le plus (`top` :
 * [{ id, distance }], la plus proche d'abord). `crops` : découpages à essayer ([{ x, y, w, h }] en fractions, pour une
 * carte droite ; adaptés à une carte de côté) ; `pose` : sens supposé de la carte ; `glare` : neutraliser les reflets
 * (voir maskGlare).
 */
export function lookFrame(index, rgba, width, height, crops = CROPS, { glare = false, pose = UPRIGHT } = {}) {
  let best = null;
  for (const rect of crops) {
    const look = lookRect(index, rgba, width, height, pose.turn % 2 ? sideways(rect) : rect, pose, { glare });
    if (!best || closer(look, best)) best = look;
  }
  return { ...best, pose };
}

// Découpage unique des sondages (un peu à l'intérieur du cadre, le plus sûr d'après la mesure des découpages).
export const PROBE_CROP = CROPS[2];

/**
 * Recherche du sens de la carte, image après image, sans ralentir le cas courant (carte droite). Chaque image est
 * analysée dans le sens retenu (tous les découpages), et `probes` autres sens sont sondés (un seul découpage), à tour de
 * rôle. Un sens sondé nettement meilleur (`margin` bits de mieux) devient le sens retenu, et l'image est réanalysée
 * dedans. Une carte retournée est donc reconnue en une ou deux images de plus ; le sens reste celui de la carte
 * précédente (en rafale, les cartes d'une pile sont dans le même sens).
 */
export function createPoseSearch({ poses = POSES, probes = 2, margin = 10 } = {}) {
  let pose = poses[0];
  let cursor = 0;
  return {
    get pose() { return pose; },
    look(index, rgba, width, height, { glare = false, crops = CROPS } = {}) {
      let best = lookFrame(index, rgba, width, height, crops, { glare, pose });
      const others = poses.filter((p) => p !== pose);
      let found = null;
      for (let k = 0; k < Math.min(probes, others.length); k++) {
        const p = others[(cursor + k) % others.length];
        const look = { ...lookFrame(index, rgba, width, height, [PROBE_CROP], { glare, pose: p }) };
        if (look.top[0] && (!best.top[0] || look.top[0].distance + margin < best.top[0].distance)
          && (!found || closer(look, found))) found = look;
      }
      cursor = (cursor + probes) % Math.max(1, others.length);
      if (found) {
        pose = found.pose;
        cursor = 0;
        const full = lookFrame(index, rgba, width, height, crops, { glare, pose });
        best = closer(found, full) ? found : full;
      }
      return best;
    },
    reset() { pose = poses[0]; cursor = 0; },
  };
}

// ---------- Rafale ----------

/**
 * Ajoute une carte reconnue à la pile : une carte déjà dans la pile y prend un exemplaire de plus et remonte en tête.
 * Renvoie l'entrée concernée.
 */
export function pushToPile(pile, { id, others = [], check = null }) {
  const at = pile.findIndex((e) => e.id === id);
  if (at >= 0) {
    const [entry] = pile.splice(at, 1);
    entry.qty += 1;
    pile.unshift(entry);
    return entry;
  }
  const entry = { id, qty: 1, others, check };
  pile.unshift(entry);
  return entry;
}

/** Nombre de cartes, valeur (centimes) et nombre de cartes sans prix d'une pile. */
export function pileTotal(pile, priceOfId) {
  let count = 0, cents = 0, unpriced = 0;
  for (const { id, qty } of pile) {
    count += qty;
    const price = priceOfId(id);
    if (price === null || price === undefined) unpriced += qty;
    else cents += price * qty;
  }
  return { count, cents, unpriced };
}

/** Quantités enregistrées en ce moment : la collection a pu changer depuis l'ouverture du scanner (ajout rapide, autre appareil). */
export const ownedNow = async (store) => new Map((await store.listHoldings()).map((h) => [h.id_product, h.qty]));

/**
 * Ajoute à la collection les cartes présentes dans la pile à l'appel, dans l'ordre où elles ont été prises. La caméra tourne
 * pendant ce temps : une carte prise entre-temps reste dans la pile. En cas d'échec, ce qui n'est pas enregistré y reste aussi.
 * `onSaved(id, quantité possédée)` suit chaque enregistrement. Renvoie { saved: [{ id, qty }], error }.
 */
export async function savePileTo(pile, store, onSaved = () => {}) {
  const saved = [];
  let entry = null;
  try {
    const entries = [...pile].reverse();
    const owned = await ownedNow(store);
    for (entry of entries) {
      const at = pile.indexOf(entry);
      if (at < 0) continue; // retirée de la pile entre-temps
      pile.splice(at, 1); // sortie avant l'envoi : la même carte reprise pendant ce temps forme une nouvelle entrée
      const { id, qty } = entry, next = (owned.get(id) ?? 0) + qty;
      await store.setHolding(id, next);
      owned.set(id, next);
      saved.push({ id, qty });
      onSaved(id, next);
    }
    return { saved, error: null };
  } catch (error) {
    if (entry && !pile.includes(entry)) {
      const twin = pile.find((e) => e.id === entry.id);
      if (twin) twin.qty += entry.qty; else pile.push(entry);
    }
    return { saved, error };
  }
}
