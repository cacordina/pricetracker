// Passage d'une ancienne référence Cardmarket à la nouvelle : rien ne se perd ni ne compte double, même interrompu.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= globalThis; // ui.js pose ses repères sur la page
const { wireStale } = await import('../site/lib/migrate.js');

const ALIASES = { 10: 20 };

/** Sauvegarde en mémoire qui tombe en panne à la requête numéro `failAt` (à partir de 1). */
function fakeStore(rows, failAt = Infinity) {
  const db = new Map(rows.map((r) => [r.id_product, { ...r }]));
  let calls = 0;
  const request = (change) => async (...args) => {
    if (++calls === failAt) throw new Error('coupure');
    change(...args);
  };
  return {
    db,
    rows: () => [...db.values()].map((r) => ({ ...r })),
    moveRow: request((what, from, to) => { const row = db.get(from); if (row) { db.delete(from); db.set(to, { ...row, id_product: to }); } }),
    setHolding: request((id, qty) => { if (qty > 0) db.set(id, { paid_cents: null, bought_on: null, ...db.get(id), id_product: id, qty }); else db.delete(id); }),
    setPurchase: request((id, { paidCents, boughtOn }) => Object.assign(db.get(id), { paid_cents: paidCents, bought_on: boughtOn })),
    setWish: request((id, target) => db.set(id, { id_product: id, target_cents: target })),
    removeWish: request((id) => db.delete(id)),
  };
}

/** Appuie sur « Mettre à jour » avec les lignes relues dans la sauvegarde, comme après une ouverture de l'écran. */
async function press(store, kind) {
  const button = {};
  let refreshed = false;
  wireStale({ querySelector: () => button }, store.rows(), ALIASES, kind, store, () => { refreshed = true; });
  await button.onclick();
  return refreshed;
}

test('carte possédée : quantité et achat suivent la nouvelle référence', async () => {
  const store = fakeStore([{ id_product: 10, qty: 2, paid_cents: 500, bought_on: '2026-12-01' }]);
  assert.equal(await press(store, 'holdings'), true);
  assert.deepEqual(store.rows(), [{ id_product: 20, qty: 2, paid_cents: 500, bought_on: '2026-12-01' }]);
});

test('coupure à n’importe quelle requête puis écran rouvert : la carte n’est pas comptée deux fois', async () => {
  for (const failAt of [1, 2, 3]) {
    const store = fakeStore([{ id_product: 10, qty: 2, paid_cents: 500, bought_on: null }], failAt);
    await press(store, 'holdings');
    await press(store, 'holdings');
    assert.deepEqual(store.rows(), [{ id_product: 20, qty: 2, paid_cents: 500, bought_on: null }], `coupure à la requête ${failAt}`);
  }
});

test('nouvelle référence déjà possédée : les quantités s’ajoutent, l’achat connu est gardé', async () => {
  const store = fakeStore([{ id_product: 10, qty: 2, paid_cents: 500, bought_on: null }, { id_product: 20, qty: 1, paid_cents: null, bought_on: null }]);
  await press(store, 'holdings');
  assert.deepEqual(store.rows(), [{ id_product: 20, qty: 3, paid_cents: 500, bought_on: null }]);
});

test('envie : le prix cible suit ; une envie déjà présente garde le sien', async () => {
  const alone = fakeStore([{ id_product: 10, target_cents: 300 }]);
  await press(alone, 'wishes');
  assert.deepEqual(alone.rows(), [{ id_product: 20, target_cents: 300 }]);
  const both = fakeStore([{ id_product: 10, target_cents: 300 }, { id_product: 20, target_cents: 700 }]);
  await press(both, 'wishes');
  assert.deepEqual(both.rows(), [{ id_product: 20, target_cents: 700 }]);
});
