import test from 'node:test';
import assert from 'node:assert/strict';
import { completionBudget, setCards } from '../site/lib/sets.js';

test('budget par rareté : ignorer les doublons possédés et signaler les cartes sans cote', () => {
  const catalog = { cards: [1, 2, 3, 4, 5].map((id) => ({ id, s: 'A', n: String(id), r: id === 5 ? 'SAR' : 'AR' })) };
  const snapshot = { cards: { 1: [200], 2: [300, null, null, 125], 3: [100], 5: [300] } };
  const missing = setCards(catalog, snapshot, [{ id_product: 1, qty: 3 }], 'A', { show: 'missing', rarities: ['AR'] });
  assert.deepEqual(completionBudget(missing), { count: 2, spend: 225, unknown: 1 });
  assert.deepEqual(completionBudget(missing, 224), { count: 1, spend: 100, unknown: 1 });
  assert.equal(completionBudget(missing, 225).count, 2);
  assert.equal(completionBudget(missing, 0).count, 0);
  assert.deepEqual(completionBudget([]), { count: 0, spend: 0, unknown: 0 });
});
