// Collection et envies, gardées dans Supabase derrière une connexion.
// Les tables sont protégées par des règles d'accès : chacun ne voit que ses propres lignes.
import { SUPABASE_URL, SUPABASE_KEY } from '../config.js';
import { PAGE_SIZE, readAll } from './pages.js';

/** code : "config" (Supabase non configuré) | "auth" (connexion requise) | "network" (service injoignable) */
export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const isConfigured = () => Boolean(SUPABASE_URL && SUPABASE_KEY && window.supabase);

/** Dit précisément ce qui manque, pour ne pas confondre un réglage absent et une page périmée. */
export function configProblem() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return 'La sauvegarde en ligne n’est pas encore configurée. Si elle vient de l’être, rechargez la page.';
  return 'La bibliothèque de sauvegarde ne s’est pas chargée. Rechargez la page.';
}

let client = null;
function sb() {
  if (!isConfigured()) throw new StoreError('config', configProblem());
  client ??= window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  return client;
}

function fail(error) {
  if (error instanceof StoreError) return error;
  const status = error?.status ?? 0;
  const text = String(error?.message ?? error);
  if (status === 401 || status === 403 || error?.code === 'PGRST301' || error?.code === '42501' || /jwt|not authenticated/i.test(text)) {
    return new StoreError('auth', 'Connexion requise.');
  }
  return new StoreError('network', 'Service indisponible, réessayez.');
}

/** Exécute une requête Supabase et normalise les erreurs ; rend la réponse ({ data, count }). */
async function run(build) {
  let result;
  try {
    result = await build(sb());
  } catch (err) {
    throw fail(err);
  }
  if (result.error) throw fail(result.error);
  return result;
}

// Au-delà, on n'attend plus le réseau quand l'appareil a de quoi afficher quelque chose.
const NETWORK_WAIT_MS = 5000;

/** `promise`, ou `fallback()` si elle n'a pas répondu à temps (tout de suite si l'appareil se sait hors connexion). */
function orAfterWait(promise, fallback) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback()), navigator.onLine === false ? 0 : NETWORK_WAIT_MS); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Session gardée sur l'appareil par la bibliothèque, même expirée, ou null. Sert à savoir de qui est la copie locale. */
function storedSession() {
  try {
    const session = JSON.parse(localStorage.getItem(`sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`) ?? 'null');
    return session?.user?.id ? session : null;
  } catch {
    return null;
  }
}

/**
 * Session en cours, ou null. Au bout d'une heure, la bibliothèque doit la renouveler par le réseau : sans réseau, elle insiste
 * longtemps puis n'en rend aucune. On rend alors celle gardée sur l'appareil (elle est effacée si le compte est vraiment déconnecté).
 */
export async function getSession() {
  if (!isConfigured()) return null;
  const asked = (async () => {
    try {
      const { data, error } = await sb().auth.getSession();
      return data.session ?? (error ? storedSession() : null);
    } catch {
      return null;
    }
  })();
  return storedSession() ? orAfterWait(asked, storedSession) : asked;
}

async function requireSession() {
  const session = await getSession();
  if (!session) throw isConfigured() ? new StoreError('auth', 'Connexion requise.') : new StoreError('config', configProblem());
  return session;
}

export async function signIn(email, password) {
  const { error } = await sb().auth.signInWithPassword({ email, password }).catch((e) => ({ error: e }));
  if (!error) return;
  if (error.code === 'email_not_confirmed' || /not confirmed/i.test(error.message ?? '')) throw new StoreError('auth', 'E-mail pas encore confirmé : ouvrez le lien reçu par e-mail, puis reconnectez-vous.');
  if (error.status === 400) throw new StoreError('auth', 'E-mail ou mot de passe incorrect.');
  if (error.status === 429) throw new StoreError('auth', 'Trop d’essais : attendez quelques minutes, puis réessayez.');
  throw new StoreError('network', 'Service indisponible, réessayez.');
}

/** Renvoie true si le compte est utilisable tout de suite, false s'il faut confirmer l'e-mail. */
export async function signUp(email, password) {
  const { data, error } = await sb().auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } }).catch((e) => ({ error: e }));
  if (error) {
    const closed = /signups? not allowed|disabled/i.test(error.message ?? '');
    throw new StoreError(closed ? 'auth' : 'network', closed ? 'Les inscriptions sont fermées.' : (error.message || 'Service indisponible, réessayez.'));
  }
  return Boolean(data.session);
}

export async function signOut() {
  forgetCopies();
  removed.clear();
  // Cet appareil ne doit plus recevoir les alertes du compte qu'on quitte.
  try {
    const subscription = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
    if (subscription) {
      await removePushSubscription(subscription.endpoint).catch(() => {});
      await subscription.unsubscribe();
    }
  } catch { /* pas de service worker ou de notifications : rien à faire */ }
  if (isConfigured()) await sb().auth.signOut().catch(() => {});
}

/** Prévient quand l'utilisateur connecté change (et non à chaque retour sur l'onglet). */
export function onAuthChange(callback) {
  if (!isConfigured()) return;
  let current;
  sb().auth.onAuthStateChange((event, session) => {
    const user = session?.user?.id ?? null;
    if (event === 'INITIAL_SESSION') { current = user; return; }
    if (user === current) return;
    current = user;
    callback(event);
  });
}

// Dernière collection et dernières envies reçues, gardées sur l'appareil pour les consulter hors connexion.
const OFFLINE_PREFIX = 'carnet:offline:';

const copyKey = (what, userId) => `${OFFLINE_PREFIX}${what}:${userId}`;
function readCopy(what) {
  try {
    const copy = JSON.parse(localStorage.getItem(copyKey(what, storedSession()?.user.id)) ?? 'null');
    return Array.isArray(copy) ? copy : null;
  } catch {
    return null; // copie illisible ou stockage bloqué
  }
}

/**
 * Copie de la dernière collection reçue sur cet appareil, tout de suite et sans réseau : { holdings, wishes }, ou null. À afficher
 * en attendant la vraie lecture, jamais à modifier : elle peut dater.
 */
export function lastKnown() {
  const holdings = readCopy('holdings'), wishes = readCopy('wishes');
  return holdings && wishes ? { holdings, wishes } : null;
}

// Listes dont la dernière lecture vient de la copie. Elle peut dater (autre appareil) : la modifier enregistrerait une quantité
// calculée sur un ancien nombre. Lecture seule jusqu'à la prochaine lecture réussie.
const copied = new Set();
function requireFresh(what) {
  if (copied.has(what)) throw new StoreError('network', 'Affichage hors connexion, peut-être ancien : rouvrez cet écran avec du réseau pour modifier.');
}

/**
 * Lit une liste en entier, page par page (voir pages.js) ; `build` doit donner un ordre sans égalité possible.
 * Si le service est injoignable, ou trop lent, rend la dernière copie gardée pour cet utilisateur.
 */
async function readWithCopy(what, build) {
  const fresh = (async () => {
    const session = await requireSession();
    const data = await readAll(async (from) => {
      const { data: rows, count } = await run((db) => build(db).range(from, from + PAGE_SIZE - 1));
      return { rows, count };
    });
    try { localStorage.setItem(copyKey(what, session.user.id), JSON.stringify(data)); } catch { /* stockage plein ou bloqué : tant pis */ }
    return { data };
  })();
  const copy = readCopy(what);
  const answer = !copy ? await fresh : await orAfterWait(fresh.catch((err) => {
    if (err.code === 'network') return null;
    throw err;
  }), () => null);
  if (answer) copied.delete(what); else copied.add(what);
  return answer?.data ?? copy;
}

function forgetCopies() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(OFFLINE_PREFIX)) localStorage.removeItem(key);
  } catch { /* stockage bloqué */ }
}

/** @returns {Promise<Array<{ id_product: number, qty: number, paid_cents: number | null, bought_on: string | null }>>} */
export async function listHoldings() {
  return readWithCopy('holdings', (db) => db.from('holdings').select('id_product, qty, paid_cents, bought_on', { count: 'exact' }).order('id_product'));
}

/** Prix d'achat par exemplaire (centimes) et date d'achat ("AAAA-MM-JJ") d'une carte possédée ; null efface. */
export async function setPurchase(idProduct, { paidCents = null, boughtOn = null }) {
  requireFresh('holdings');
  await requireSession();
  await run((db) => db.from('holdings')
    .update({ paid_cents: paidCents, bought_on: boughtOn, updated_at: new Date().toISOString() })
    .eq('id_product', idProduct));
}

// Achats des cartes retirées à l'instant : idProduct → { paid_cents, bought_on, at }. Un appui de trop sur − supprime la ligne avec
// son prix et sa date d'achat ; remettre la carte peu après les rend. Au-delà, c'est sans doute un autre exemplaire.
const removed = new Map();
const UNDO_MS = 5 * 60000;

/**
 * Fixe la quantité possédée ; 0 retire la carte. Rend l'achat remis avec une carte retirée juste avant,
 * { paid_cents, bought_on }, sinon null.
 */
export async function setHolding(idProduct, qty) {
  requireFresh('holdings');
  await requireSession();
  if (qty <= 0) {
    const { data } = await run((db) => db.from('holdings').delete().eq('id_product', idProduct).select('paid_cents, bought_on'));
    const row = data?.[0];
    if (row && (row.paid_cents !== null || row.bought_on !== null)) removed.set(idProduct, { ...row, at: Date.now() });
    return null;
  }
  const last = removed.get(idProduct);
  const purchase = last && Date.now() - last.at < UNDO_MS ? { paid_cents: last.paid_cents, bought_on: last.bought_on } : null;
  await run((db) => db.from('holdings').upsert(
    { id_product: idProduct, qty, ...purchase, updated_at: new Date().toISOString() },
    { onConflict: 'user_id,id_product' },
  ));
  removed.delete(idProduct); // après l'enregistrement : un échec ne perd rien
  return purchase;
}

/** @returns {Promise<Array<{ id_product: number, target_cents: number | null }>>} */
export async function listWishes() {
  return readWithCopy('wishes', (db) => db.from('wishes').select('id_product, target_cents', { count: 'exact' }).order('created_at').order('id_product'));
}

export async function setWish(idProduct, targetCents) {
  requireFresh('wishes');
  await requireSession();
  await run((db) => db.from('wishes').upsert(
    { id_product: idProduct, target_cents: targetCents ?? null },
    { onConflict: 'user_id,id_product' },
  ));
}

export async function removeWish(idProduct) {
  requireFresh('wishes');
  await requireSession();
  await run((db) => db.from('wishes').delete().eq('id_product', idProduct));
}

/** Change la référence Cardmarket d'une ligne (`what` = "holdings" | "wishes"), d'un seul coup : quantité, achat et prix cible suivent. */
export async function moveRow(what, from, to) {
  requireFresh(what);
  await requireSession();
  await run((db) => db.from(what).update({ id_product: to }).eq('id_product', from));
}

/** Enregistre l'abonnement aux notifications de cet appareil (objet rendu par pushManager.subscribe). */
export async function savePushSubscription(subscription) {
  await requireSession();
  const { endpoint, keys } = subscription.toJSON();
  await run((db) => db.from('push_subscriptions').upsert({ endpoint, p256dh: keys.p256dh, auth: keys.auth }, { onConflict: 'endpoint' }));
}

export async function removePushSubscription(endpoint) {
  await requireSession();
  await run((db) => db.from('push_subscriptions').delete().eq('endpoint', endpoint));
}
