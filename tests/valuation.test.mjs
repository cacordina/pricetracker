import test from 'node:test';
import assert from 'node:assert/strict';
import { extras, compareMarkets } from '../site/lib/valuation.js';

const items = [
  { id_product: 1, qty: 3, row: [80, null, null, 100] },
  { id_product: 2, qty: 1, row: [200] },
  { id_product: 3, qty: 2 },
];
const us = { rate: 0.9, cards: { 1: 151, 3: 50 } };

test('valorisation sur le panier commun, conversion arrondie par exemplaire', () => {
  assert.deepEqual(compareMarkets(items, us), { total: 6, matched: 3, europe: 300, usa: 408, gap: 36 });
  assert.equal(compareMarkets(items, null).matched, 0);
  assert.equal(compareMarkets(items, { ...us, rate: null }).gap, null);
});

test('doublons : conserver une copie sans toucher aux quantités de la collection', () => {
  const extra = extras(items);
  assert.deepEqual(extra.map((i) => i.qty), [2, 1]);
  assert.equal(items[0].qty, 3);
  assert.equal(compareMarkets(extra, us).usa, 272);
});
