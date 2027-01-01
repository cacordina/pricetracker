import test from 'node:test';
import assert from 'node:assert/strict';
import { lotSummary, lotOffer, needsReview } from '../site/lib/lot.js';

const pile = [{ id: 1, qty: 2 }, { id: 2, qty: 3 }];
test('lot : distinguer les doublons internes et ceux déjà possédés', () => {
  const price = (id) => id * 100;
  const guest = lotSummary(pile, price);
  assert.equal(guest.distinct, 2);
  assert.equal(guest.duplicates.count, 3);
  const known = lotSummary(pile, price, new Map([[2, 1]]));
  assert.equal(known.distinct, 1);
  assert.deepEqual(known.duplicates, { count: 4, cents: 700, unpriced: 0 });
  assert.deepEqual(lotOffer(known.total, '6,40'), { cost: 640, gap: 160, pct: 25 });
  assert.equal(lotOffer(known.total, '10').gap, -200);
  assert.equal(lotOffer(known.total, '0').pct, null);
  for (const invalid of ['', '-1', '1.001', '1e2']) assert.equal(lotOffer(known.total, invalid), null);
});

test('lot incomplet : aucune promesse de gain', () => {
  const { total } = lotSummary(pile, (id) => id === 1 ? 500 : null);
  assert.equal(total.unpriced, 3);
  assert.equal(lotOffer(total, '5').gap, null);
});

test('révision : le numéro ou un choix manuel valide la ligne', () => {
  for (const check of ['unread', 'checking', null]) assert.ok(needsReview({ check }));
  for (const check of ['corrected', 'confirmed']) assert.ok(!needsReview({ check }));
  assert.ok(!needsReview({ picked: true }));
});
