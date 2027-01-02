// Chargement des fichiers de données publiés (catalogue, instantané, historiques).
import { DATA_URL } from '../config.js';
import { historyFile } from './model.js';
import { unpackCatalog } from './catalog-format.js';
import { mergeYears, yearsBetween } from './years.js';

const cache = new Map();

function getJson(path, { optional = false, then = (data) => data } = {}) {
  if (!cache.has(path)) {
    const promise = fetch(`${DATA_URL}/${path}`, { cache: 'no-cache' }).then((res) => {
      if (res.status === 404 && optional) return null;
      if (!res.ok) throw new Error(`Données indisponibles (${path} : HTTP ${res.status})`);
      return res.json().then(then);
    });
    promise.catch(() => cache.delete(path)); // un échec ne doit pas rester en cache
    cache.set(path, promise);
  }
  return cache.get(path);
}

/** Catalogue des cartes japonaises (publié en colonnes, voir catalog-format.js), avec un index `byId`. */
export async function loadCatalog() {
  const catalog = await getJson('catalog.json', { then: unpackCatalog });
  catalog.byId ??= new Map(catalog.cards.map((c) => [c.id, c]));
  return catalog;
}

/**
 * Instantané du jour. Une variation que l'instantané signale comme non disponible (`approx`) n'est jamais affichée :
 * les anciens instantanés y mettaient une estimation trompeuse, les nouveaux y mettent null.
 */
export const loadSnapshot = () => {
  if (!cache.has('snapshot.json#clean')) {
    const promise = getJson('snapshot.json').then((snapshot) => {
      const drop = [snapshot.approx?.d7 && 5, snapshot.approx?.d30 && 6].filter(Boolean); // colonnes d7, d30
      if (drop.length) for (const row of Object.values(snapshot.cards)) for (const i of drop) row[i] = null;
      return snapshot;
    });
    promise.catch(() => cache.delete('snapshot.json#clean')); // un échec ne doit pas rester en cache
    cache.set('snapshot.json#clean', promise);
  }
  return cache.get('snapshot.json#clean');
};

/**
 * Le site peut rester ouvert des jours sans être rechargé (application, écran d'accueil). Demande si un nouveau relevé est publié,
 * au plus une fois par `everyMs` ; si oui, oublie les données gardées en mémoire et rend true. Sans réseau : false, rien ne change.
 */
let askedAt = Date.now();
export async function newDay({ everyMs = 10 * 60000 } = {}) {
  if (!cache.has('snapshot.json') || Date.now() - askedAt < everyMs) return false;
  askedAt = Date.now();
  try {
    const shown = await loadSnapshot();
    const res = await fetch(`${DATA_URL}/snapshot.json`, { cache: 'no-cache' });
    if (!res.ok) return false;
    const next = await res.json();
    if (!(next.date > shown.date || (next.date === shown.date && next.usVersion !== shown.usVersion))) return false;
  } catch {
    return false;
  }
  cache.clear();
  return true;
}

/**
 * Années à charger : de la première date connue (snapshot.since) à l'année en cours. Une année absente pour une
 * extension répond 404 et est simplement omise.
 */
async function historyYears() {
  const snapshot = await loadSnapshot();
  const last = [snapshot.date, new Date().toISOString().slice(0, 10)].filter(Boolean).sort().at(-1);
  return yearsBetween(snapshot.since ?? snapshot.date ?? last, last);
}

/** Historique d'une extension (années recollées), ou null ; `incomplete` si une année n'a pas pu être chargée. Erreur si aucune n'est arrivée. */
async function loadYears(dir, setId) {
  const file = historyFile(setId);
  // Hors connexion, une année jamais reçue manque : on montre les autres plutôt que rien.
  let failure = null;
  const parts = await Promise.all((await historyYears()).map((year) => getJson(`${dir}/${year}/${file}`, { optional: true })
    .catch((err) => { failure = err; return null; })));
  const history = mergeYears(parts);
  if (failure && !history) throw failure;
  return failure ? { ...history, incomplete: true } : history;
}

/** Historique d'une extension, ou null si elle n'a jamais été cotée. */
export const loadHistory = (setId) => loadYears('history', setId);

/**
 * Historiques de plusieurs extensions : { histories: { [setId]: history }, missing } ; `missing` = extensions dont une partie ou la
 * totalité n'a pas pu être chargée. Celles jamais cotées sont simplement omises.
 */
export async function loadHistories(setIds) {
  const unique = [...new Set(setIds)];
  const missing = [];
  const list = await Promise.all(unique.map((id) => loadHistory(id).catch(() => ({ failed: true }))));
  const histories = {};
  unique.forEach((id, i) => {
    if (list[i]?.failed || list[i]?.incomplete) missing.push(id);
    if (list[i] && !list[i].failed) histories[id] = list[i];
  });
  return { histories, missing };
}

/** Prix TCGplayer du jour ({ date, rate, rateDate, cards }), ou null s'ils ne sont pas (encore) publiés. */
export const loadUsSnapshot = () => getJson('us/snapshot.json', { optional: true }).catch(() => null);

/** Historique TCGplayer d'une extension ({ dates, rates, cards }), ou null. */
export const loadUsHistory = (setId) => loadYears('us/history', setId).catch(() => null);

/**
 * Empreintes d'image des cartes, pour le scanner (Uint8Array, voir fingerprint.js), ou null si elles ne sont pas
 * (encore) publiées. Environ 750 Ko, chargées seulement à l'ouverture du scanner, puis gardées.
 */
let fingerprints = null;
export function loadFingerprints() {
  fingerprints ??= fetch(`${DATA_URL}/fingerprints.bin`, { cache: 'no-cache' })
    .then((res) => {
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Empreintes indisponibles (HTTP ${res.status})`);
      return res.arrayBuffer().then((buf) => new Uint8Array(buf));
    });
  fingerprints.catch(() => { fingerprints = null; });
  return fingerprints;
}
