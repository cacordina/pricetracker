import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withFakeTime } from './helpers.mjs';

globalThis.window ??= { addEventListener() {} };
const { wireAdding } = await import('../site/lib/cardgrid.js');

/** Grille factice : `tap(id, step)` touche la carte ou son bouton ; `server` garde ce qui est enregistré, `delays` la durée de chaque envoi. */
function grid({ start = [], delays = [], fail = () => false } = {}) {
  const owned = new Map(start), server = new Map(start), messages = [], sent = [];
  let click;
  const store = {
    async setHolding(id, qty) {
      sent.push(qty);
      const n = sent.length;
      await new Promise((resolve) => setTimeout(resolve, delays[n - 1] ?? 1));
      if (fail(n)) throw new Error('hors ligne');
      qty ? server.set(id, qty) : server.delete(id);
    },
  };
  wireAdding({ addEventListener: (type, fn) => { if (type === 'click') click = fn; } }, { owned, store, redraw: (message) => { if (message) messages.push(message); } });
  const tap = (id, step) => click({ target: { closest: (selector) => (selector === '[data-step]' ? (step ? { dataset: { step } } : null) : { dataset: { id } }) } });
  return { owned, server, messages, sent, tap, settle: () => new Promise((resolve) => setTimeout(resolve, 80)) };
}

test('ajout rapide : des appuis rapprochés sont tous enregistrés, même si le premier envoi est lent', () => withFakeTime(async () => {
  const g = grid({ delays: [30, 1, 1] });
  g.tap(7); g.tap(7, '1'); g.tap(7, '1');
  assert.equal(g.owned.get(7), 3); // affiché tout de suite
  await g.settle();
  assert.equal(g.server.get(7), 3);
  assert.deepEqual(g.sent, [1, 3]);
}));
test('ajout rapide : après un échec, la quantité affichée est celle vraiment enregistrée', () => withFakeTime(async () => {
  const g = grid({ start: [[7, 1]], delays: [10, 10], fail: (n) => n === 2 });
  g.tap(7, '1'); g.tap(7, '1');
  await g.settle();
  assert.equal(g.server.get(7), 2);
  assert.equal(g.owned.get(7), 2);
  assert.deepEqual(g.messages, ['Non enregistré : hors ligne']);
}));
test('ajout rapide : deux cartes s’enregistrent sans s’attendre, une carte retirée est supprimée', () => withFakeTime(async () => {
  const g = grid({ start: [[8, 1]], delays: [10, 1] });
  g.tap(7); g.tap(8, '-1');
  assert.deepEqual(g.sent, [1, 0]);
  await g.settle();
  assert.deepEqual([...g.server], [[7, 1]]);
}));
