// Temps mis par le scanner pour reconnaître une carte, avec la caméra du site et avec celle de l'application (essai,
// views/natif.js) : mesuré de la même façon dans les deux, pour les comparer sur le téléphone. Gardé sur l'appareil.
import { spread } from './live.js';

const KEY = 'carnet:scan-temps';
const KEPT = 200; // dernières cartes de chaque scanner
const GONE_MS = 1000; // plus rien qui ressemble à une carte depuis ce temps : la mesure repart de zéro

export const SITE = 'site', NATIVE = 'application';

/** Chronomètre d'une carte : de la première image où quelque chose ressemble à une carte jusqu'à sa reconnaissance. */
export function createScanClock({ now = () => performance.now() } = {}) {
  let since = null, last = 0;
  const reset = () => { since = null; };
  return {
    see(seen) {
      const t = now();
      if (seen) { since ??= t; last = t; } else if (t - last > GONE_MS) reset();
    },
    /** Carte reconnue : le temps mis, en ms ; null si aucune image ne l'avait montrée avant (numéro lu d'abord). */
    hit() {
      const ms = since === null ? null : now() - since;
      reset();
      return ms;
    },
    reset,
  };
}

export function readScanTimes(store = globalThis.localStorage) {
  try { return JSON.parse(store.getItem(KEY)) ?? {}; } catch { return {}; }
}

export function addScanTime(mode, ms, store = globalThis.localStorage) {
  if (ms === null) return;
  const all = readScanTimes(store);
  all[mode] = [...(all[mode] ?? []), Math.round(ms)].slice(-KEPT);
  try { store.setItem(KEY, JSON.stringify(all)); } catch { /* stockage plein ou bloqué */ }
}

/** Une ligne par scanner déjà utilisé. */
export function scanTimeLines(store = globalThis.localStorage) {
  const seconds = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
  const all = readScanTimes(store);
  return [[NATIVE, 'Caméra de l’application'], [SITE, 'Scanner actuel']].filter(([mode]) => all[mode]?.length).map(([mode, label]) => {
    const { median, slow } = spread(all[mode]), n = all[mode].length;
    return `${label} : ${n} carte${n > 1 ? 's' : ''}, ${seconds(median)} en général, 9 sur 10 en ${seconds(slow)} au plus`;
  });
}
