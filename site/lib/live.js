// Cartes montrées dans un live (Whatnot…) : l'écran partagé, ou une capture d'écran. La carte y est petite, tenue à la main,
// abîmée par la compression : son contour n'est presque jamais trouvé, et chercher partout dans l'image donne de fausses
// cartes. L'utilisateur pose donc un cadre là où le vendeur montre ses cartes ; le modèle de deep.js regarde plusieurs
// découpages autour de ce cadre, qui doivent s'accorder. Fonctions pures, testées avec node --test ; mesure :
// scripts/measure-live.mjs.
import { CARD_RATIO, cropRGBA, tiltRGBA, scanHash, nearest } from './fingerprint.js';

/**
 * Découpages essayés : taille par rapport au cadre et inclinaison (degrés), en deux passages de quatre. Plutôt plus petits que
 * le cadre : le modèle reconnaît une carte dont il ne voit que 65 à 100 %, bien moins une carte entourée de décor, et un cadre
 * trop grand est l'erreur la plus fréquente.
 */
export const LIVE_PASSES = [
  [{ size: 0.6, tilt: 0 }, { size: 0.75, tilt: 5 }, { size: 0.9, tilt: -5 }, { size: 1.05, tilt: 0 }],
  [{ size: 0.5, tilt: 5 }, { size: 0.7, tilt: -5 }, { size: 0.85, tilt: 0 }, { size: 0.95, tilt: 5 }],
];
/** Partie de l'image envoyée à l'analyse : le cadre, élargi d'autant (contient tous les découpages). */
export const LIVE_MARGIN = 1.3;
export const LIVE_WIDTH = 460; // largeur de cette partie, une fois réduite

/**
 * Acceptation : la carte que le modèle met le plus souvent en tête doit aussi être désignée par l'empreinte, sur `prints`
 * découpages au moins, et par une part `share` de ceux du modèle. Deux avis indépendants : sans carte à l'écran, ils ne
 * tombent presque jamais sur la même. Mesure (100 cartes × 4 situations, une image sur deux avec une interface par-dessus,
 * 240 scènes sans carte) : 72 % reconnues sur une vidéo nette, 35 % sur une vidéo moyenne, aucune fausse sans carte ; le modèle
 * seul, réglé pour ne pas se tromper, en reconnaissait 34 % et 9 %.
 * LIVE_FAST : dès un seul passage (68 % et 28 %, aucune fausse sans carte).
 */
export const LIVE_RULE = { share: 0.25, prints: 3 };
export const LIVE_FAST = { share: 0.5, prints: 3 };

/** Découpages d'un passage, en fractions de la partie envoyée (voir LIVE_MARGIN). */
export const liveRects = (pass) => pass.map(({ size, tilt }) => {
  const s = size / LIVE_MARGIN;
  return { x: (1 - s) / 2, y: (1 - s) / 2, w: s, h: s, tilt };
});

/** Les découpages d'une image (la partie envoyée), prêts pour le modèle. */
export function liveCards(rgba, width, height, pass) {
  return liveRects(pass).map(({ tilt, ...rect }) => {
    const c = cropRGBA(rgba, width, height, rect);
    return tilt ? tiltRGBA(c.rgba, c.width, c.height, tilt) : c;
  });
}

/**
 * Découpages pour l'empreinte, en deux passages comme LIVE_PASSES. L'empreinte ne reconnaît la carte que découpée à ses bords,
 * mais ne coûte qu'environ 1 ms : on en essaie beaucoup.
 */
export const LIVE_GRID = [0, 1].map((pass) => {
  const list = [];
  let k = 0;
  for (const size of [0.7, 0.8, 0.9, 1, 1.12, 1.25]) for (const tilt of [0, 4, -4]) for (const dx of [-0.06, 0, 0.06]) for (const dy of [-0.05, 0, 0.05]) if (k++ % 2 === pass) list.push({ size, tilt, dx, dy });
  return list;
});

/** La carte la plus proche d'après l'empreinte, pour chaque découpage : [{ id, distance }]. */
export function livePrints(index, rgba, width, height, grid) {
  const tilted = new Map(); // l'image entière est inclinée une fois par angle
  return grid.map(({ size, tilt, dx, dy }) => {
    if (!tilted.has(tilt)) tilted.set(tilt, tilt ? tiltRGBA(rgba, width, height, tilt) : { rgba, width, height });
    const img = tilted.get(tilt), s = size / LIVE_MARGIN;
    const inside = (v) => Math.max(0, Math.min(1 - s, v));
    const c = cropRGBA(img.rgba, img.width, img.height, { x: inside((1 - s) / 2 + dx), y: inside((1 - s) / 2 + dy), w: s, h: s });
    const [first] = nearest(index, scanHash(c.rgba, c.width, c.height), { limit: 1 });
    return { id: first.id, distance: first.distance };
  });
}

/**
 * Cadre { x, y, w } (centre et largeur, en fractions de l'image) gardé dans une image width × height : { x, y, w, h } avec
 * h en fraction de la hauteur, aux proportions d'une carte.
 */
export function fitFrame({ x, y, w }, width, height) {
  const ratio = width / height / CARD_RATIO; // hauteur (fraction) d'un cadre de largeur 1
  const fw = Math.min(Math.max(w, 0.06), 1, 1 / ratio);
  const fh = fw * ratio;
  const inside = (v, size) => Math.min(1 - size / 2, Math.max(size / 2, v));
  return { x: inside(x, fw), y: inside(y, fh), w: fw, h: fh };
}

/**
 * Vote des découpages : `tops`, les cartes les plus proches de chacun ([{ id, sim }], la plus proche d'abord). La carte le plus
 * souvent en tête, avec la part des découpages qui l'ont parmi leurs trois premières (une réédition de la même illustration
 * peut passer devant). `prints` (facultatif) : ce
 * que l'empreinte met en tête sur sa grille (voir livePrints). Renvoie { id, others, share, sim, gap, prints } ou null, `prints` :
 * nombre de découpages où l'empreinte désigne la même carte.
 */
export function vote(tops, prints = []) {
  const firsts = new Map();
  for (const top of tops) {
    if (!top[0]) continue;
    const f = firsts.get(top[0].id) ?? { count: 0, sim: 0, top };
    f.count += 1;
    f.sim += top[0].sim;
    if (top[0].sim > f.top[0].sim) f.top = top;
    firsts.set(top[0].id, f);
  }
  const [id, best] = [...firsts].sort((a, b) => b[1].count - a[1].count || b[1].sim - a[1].sim)[0] ?? [];
  if (!best) return null;
  const agree = tops.filter((top) => top.slice(0, 3).some((r) => r.id === id)).length;
  const others = best.top.slice(1).filter((r) => best.top[0].sim - r.sim < 0.05).map((r) => r.id);
  return {
    id, prints: prints.filter((p) => p.id === id || others.includes(p.id)).length, share: agree / tops.length, sim: best.top[0].sim, gap: best.top[0].sim - best.top[best.top.length - 1].sim,
    others,
  };
}

export const acceptVote = (v, { share, prints } = LIVE_RULE) => !!v && v.share >= share && v.prints >= prints;

/**
 * Suivi d'un live, passage après passage : une carte est annoncée dès un passage net, sinon quand les deux derniers réunis la
 * reconnaissent. Une carte annoncée ne l'est plus tant qu'elle reste à l'écran ; elle peut le redevenir après une autre.
 */
export function createLiveTracker() {
  let previous = null;
  let reported = null;
  return {
    push({ tops, prints }) {
      const fast = vote(tops, prints);
      const both = previous && vote([...previous.tops, ...tops], [...previous.prints, ...prints]);
      previous = { tops, prints };
      const v = acceptVote(fast, LIVE_FAST) ? fast : acceptVote(both) ? both : null;
      if (!v || v.id === reported || v.others.includes(reported)) return null;
      reported = v.id;
      return v;
    },
    reset() { previous = null; reported = null; },
  };
}

/** Image réduite à quelques cases (moyennes des trois couleurs), pour savoir si elle a changé. */
export function sketch(rgba, width, height, cols = 16, rows = 22) {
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

/**
 * Suit un live jusqu'à ce que `current()` soit faux : `grab()` donne la partie à analyser ({ rgba, width, height }, ou null
 * s'il n'y en a pas pour l'instant), `look(part, pass)` l'analyse ({ tops, prints }), `onHit` reçoit chaque carte reconnue. Une
 * image déjà vue par tous les passages n'est pas réanalysée.
 */
export async function followLive({ grab, look, tracker, current, onHit, pauseMs = 150 }) {
  let pass = 0;
  let last = null; // image du dernier passage, réduite
  let same = 0;
  while (current()) {
    const part = await grab();
    if (!current()) return;
    if (part) {
      const small = sketch(part.rgba, part.width, part.height);
      same = last && sameImage(last, small) ? same + 1 : 0;
      if (same < LIVE_PASSES.length) {
        last = small;
        const result = await look(part, pass);
        if (!current()) return;
        pass = (pass + 1) % LIVE_PASSES.length;
        const hit = tracker.push(result);
        if (hit) onHit(hit);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}

export const SEEN_KEY = 'carnet:live'; // cartes vues, gardées sur l'appareil
/** Cartes vues pendant le live, la dernière en tête, sans doublon ; `limit` au plus. */
export function addSeen(seen, entry, limit = 50) {
  return [entry, ...seen.filter((e) => e.id !== entry.id)].slice(0, limit);
}
