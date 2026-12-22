// Cartes montrées dans un live (Whatnot…) : l'écran partagé, ou une capture d'écran. La carte y est petite, tenue à la main,
// abîmée par la compression : son contour n'est presque jamais trouvé, et chercher partout dans l'image donne de fausses
// cartes. L'utilisateur pose donc un cadre là où le vendeur montre ses cartes ; le modèle de deep.js regarde plusieurs
// découpages autour de ce cadre, qui doivent s'accorder. Fonctions pures, testées avec node --test ; mesure :
// scripts/measure-live.mjs.
import { CARD_RATIO, cropRGBA, tiltRGBA } from './fingerprint.js';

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
export const LIVE_MARGIN = 1.15;
export const LIVE_WIDTH = 420; // largeur de cette partie, une fois réduite

/**
 * Règles d'acceptation, l'une ou l'autre : part des découpages d'accord, similarité et écart avec la 5e du meilleur d'entre
 * eux. Mesure (100 cartes × 4 situations, 240 scènes sans carte) : aucune fausse carte avec chacune. Un live fait des
 * centaines d'essais à l'heure : mieux vaut une carte manquée, reprise à l'essai suivant, qu'un prix faux. Par essai,
 * 44 % des cartes sont reconnues sur une vidéo nette, 11 % sur une vidéo moyenne, presque aucune sur une mauvaise.
 */
export const LIVE_RULES = [{ share: 0.5, minSim: 0.75, minGap: 0.17 }, { share: 0.5, minSim: 0.85, minGap: 0.12 }];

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
 * peut passer devant). Renvoie { id, others, share, sim, gap } ou null.
 */
export function vote(tops) {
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
  return {
    id, share: agree / tops.length, sim: best.top[0].sim, gap: best.top[0].sim - best.top[best.top.length - 1].sim,
    others: best.top.slice(1).filter((r) => best.top[0].sim - r.sim < 0.05).map((r) => r.id),
  };
}

export const acceptVote = (v, rules = LIVE_RULES) => !!v && rules.some((r) => v.share >= r.share && v.sim >= r.minSim && v.gap >= r.minGap);

/**
 * Suivi d'un live, passage après passage : une carte est annoncée quand les deux derniers passages réunis la reconnaissent. Une
 * carte annoncée ne l'est plus tant qu'elle reste à l'écran ; elle peut le redevenir après une autre.
 */
export function createLiveTracker({ rules = LIVE_RULES } = {}) {
  let previous = null;
  let reported = null;
  return {
    push(tops) {
      const both = previous && [...previous, ...tops];
      previous = tops;
      if (!both) return null;
      const v = vote(both);
      if (!acceptVote(v, rules) || v.id === reported || v.others.includes(reported)) return null;
      reported = v.id;
      return v;
    },
    reset() { previous = null; reported = null; },
  };
}

/** Cartes vues pendant le live, la dernière en tête, sans doublon ; `limit` au plus. */
export function addSeen(seen, entry, limit = 50) {
  return [entry, ...seen.filter((e) => e.id !== entry.id)].slice(0, limit);
}
