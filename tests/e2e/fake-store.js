// Fausse sauvegarde (à la place de site/lib/store.js) pour les tests des écrans : un utilisateur connecté,
// qui possède les trois premières AR du catalogue et en a une en envie. Tout reste en mémoire.
import { unpackCatalog } from './catalog-format.js'; // servie à la place de lib/store.js

export class StoreError extends Error {}
export const isConfigured = () => true;
export const configProblem = () => '';
// `localStorage.signedOut` : personne n'est connecté, et toute connexion est refusée.
export const getSession = async () => (localStorage.getItem('signedOut') ? null : { user: { id: 'test' } });
export const onAuthChange = () => {};
export const signIn = async () => { if (localStorage.getItem('signedOut')) throw new StoreError('E-mail ou mot de passe incorrect.'); };
export const signUp = async () => true;
export const signOut = async () => {};

const holdings = new Map();
const wishes = new Map();
const ready = fetch('./data/catalog.json').then((r) => r.json()).then(unpackCatalog).then((catalog) => {
  const ar = catalog.cards.filter((c) => c.r === 'AR');
  ar.slice(0, 3).forEach((c, i) => holdings.set(c.id, { id_product: c.id, qty: i + 1, paid_cents: i ? null : 500, bought_on: null }));
  wishes.set(ar[5].id, { id_product: ar[5].id, target_cents: 1 });
});
window.__store = { holdings, wishes };

// `localStorage.slowStore` : le service répond après ce délai (ms).
const answered = async () => { await ready; await new Promise((resolve) => setTimeout(resolve, Number(localStorage.getItem('slowStore') ?? 0))); };
export const listHoldings = async () => { await answered(); return [...holdings.values()].map((h) => ({ ...h })); };
const removed = new Map();
export async function setHolding(id, qty) {
  if (qty <= 0) { removed.set(id, holdings.get(id)); holdings.delete(id); return null; }
  const back = removed.get(id);
  removed.delete(id);
  holdings.set(id, { paid_cents: null, bought_on: null, ...back, ...holdings.get(id), id_product: id, qty });
  return back ? { paid_cents: back.paid_cents, bought_on: back.bought_on } : null;
}
export async function setPurchase(id, { paidCents, boughtOn }) { Object.assign(holdings.get(id), { paid_cents: paidCents, bought_on: boughtOn }); }
export const listWishes = async () => { await answered(); return [...wishes.values()].map((w) => ({ ...w })); };
export async function setWish(id, target) { wishes.set(id, { id_product: id, target_cents: target }); }
export async function removeWish(id) { wishes.delete(id); }
export async function moveRow(what, from, to) {
  const rows = what === 'holdings' ? holdings : wishes;
  if (rows.has(to)) throw new StoreError('Service indisponible, réessayez.'); // clé déjà prise, comme dans la base
  const row = rows.get(from);
  rows.delete(from);
  if (row) rows.set(to, { ...row, id_product: to });
}
export async function savePushSubscription() {}
export async function removePushSubscription() {}
// `localStorage.lastKnown` : une copie de la collection existe sur l'appareil.
export const lastKnown = () => JSON.parse(localStorage.getItem('lastKnown') ?? 'null');
