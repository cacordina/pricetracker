import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withFakeTime } from './helpers.mjs';

globalThis.window ??= new EventTarget();
const { saver } = await import('../site/lib/actions.js');

/** Boutons d'une grille : `change(id, qty)` ; `server` garde ce qui est enregistré, `delays` la durée de chaque envoi. */
function grid({ start = [], delays = [], fail = () => false } = {}) {
  const owned = new Map(start), server = new Map(start), messages = [], sent = [];
  const put = (map) => (id, qty) => { qty ? map.set(id, qty) : map.delete(id); };
  const change = saver({
    read: (id) => owned.get(id) ?? 0,
    show: put(owned),
    async send(id, qty) {
      sent.push(qty);
      const n = sent.length;
      await new Promise((resolve) => setTimeout(resolve, delays[n - 1] ?? 1));
      if (fail(n)) throw new Error('hors ligne');
      put(server)(id, qty);
    },
    failed: (error) => messages.push(error.message),
  });
  return { owned, server, messages, sent, change, settle: () => new Promise((resolve) => setTimeout(resolve, 80)) };
}

test('boutons des vignettes : « Annuler » pendant un envoi lent est enregistré après lui', () => withFakeTime(async () => {
  const g = grid({ delays: [30, 1] });
  g.change(7, 1); g.change(7, 0);
  assert.equal(g.owned.has(7), false); // affiché tout de suite
  await g.settle();
  assert.deepEqual(g.sent, [1, 0]);
  assert.equal(g.server.has(7), false);
}));
test('boutons des vignettes : des appuis rapprochés donnent la dernière valeur', () => withFakeTime(async () => {
  const g = grid({ delays: [30, 1, 1] });
  g.change(7, 1); g.change(7, 2); g.change(7, 3);
  await g.settle();
  assert.equal(g.server.get(7), 3);
  assert.deepEqual(g.sent, [1, 3]);
}));
test('boutons des vignettes : après un échec, l’état affiché est celui vraiment enregistré', () => withFakeTime(async () => {
  const g = grid({ start: [[7, 1]], delays: [10, 10], fail: (n) => n === 2 });
  g.change(7, 2); g.change(7, 3);
  await g.settle();
  assert.equal(g.server.get(7), 2);
  assert.equal(g.owned.get(7), 2);
  assert.deepEqual(g.messages, ['hors ligne']);
}));
test('boutons des vignettes : deux cartes s’enregistrent sans s’attendre', () => withFakeTime(async () => {
  const g = grid({ start: [[8, 1]], delays: [10, 1] });
  g.change(7, 1); g.change(8, 0);
  assert.deepEqual(g.sent, [1, 0]);
  await g.settle();
  assert.deepEqual([...g.server], [[7, 1]]);
}));
