import test from 'node:test';
import assert from 'node:assert/strict';
import { lowSignals, dealOf, dealList } from '../site/lib/deals.js';

// Ligne du relevé : [trend, low, avg1, avg7, avg30, d7, d30, lowDays, lowGap, lowStreak, prevLow, medLow, sales, salesN]
const row = ({ low, avg7 = 10000, streak = 0, medLow = null, sales = null, salesN = null }) =>
  [avg7, low, null, avg7, avg7, null, null, null, null, streak, null, medLow, sales, salesN];

test('lowSignals : prix inchangé à 2 % près, plus bas des 7 précédents, médiane, ventes', () => {
  const s = lowSignals([900, 1000, 990, 1010, 1000], [5, 5, 6, 6, 7]);
  assert.equal(s.streak, 3); // 990, 1010 et 1000 à 2 % de 1000 ; 900 non
  assert.equal(s.prevLow, 900);
  assert.equal(s.medLow, 1000);
  assert.deepEqual([s.sales, s.salesN], [2, 4]);
});
test('lowSignals : un trou interrompt la série, moins de 5 relevés : pas de médiane', () => {
  const s = lowSignals([1000, null, 1000], [null, null, null]);
  assert.equal(s.streak, 0);
  assert.equal(s.medLow, null);
  assert.deepEqual([s.sales, s.salesN], [0, 0]);
});

test('sous la valeur Poor : affaire quel que soit l’état ; sous Good : si bon état ; au-dessus : rien', () => {
  assert.equal(dealOf(row({ low: 4000 })).kind, 'any');
  assert.equal(dealOf(row({ low: 7500 })).kind, 'good');
  assert.equal(dealOf(row({ low: 7600 })), null);
  assert.equal(dealOf(row({ low: 4000 })).gapPct, -60);
});
test('annonce sous 1 € ou sans valeur : ignorée', () => {
  assert.equal(dealOf(row({ low: 99, avg7: 1000 })), null);
  assert.equal(dealOf([null, 500, null, null, null]), null);
});
test('déjà au même prix : douteuse, plus « fraîche »', () => {
  const d = dealOf(row({ low: 4000, streak: 2 }));
  assert.equal(d.fresh, false);
  assert.match(d.reasons[0], /depuis 3 relevés/);
});
test('rarement vendue : douteuse ; vendue souvent : simple note', () => {
  assert.match(dealOf(row({ low: 4000, sales: 1, salesN: 20 })).reasons[0], /rarement vendue/);
  const d = dealOf(row({ low: 4000, sales: 8, salesN: 20 }));
  assert.deepEqual(d.reasons, []);
  assert.ok(d.notes.some((n) => n.includes('8 jours sur 20')));
});
test('très sous la valeur, et nouvelle sous la moitié de l’habitude : notes', () => {
  const d = dealOf(row({ low: 2000, medLow: 9000 }));
  assert.equal(d.notes.length, 2);
});

test('dealList : filtre l’état, masque les douteuses, trie par écart', () => {
  const catalog = { cards: [1, 2, 3, 4].map((id) => ({ id, r: 'SAR' })) };
  const snapshot = { cards: { 1: row({ low: 3000 }), 2: row({ low: 7000 }), 3: row({ low: 2000, streak: 1 }), 4: row({ low: 3900 }) } };
  assert.deepEqual(dealList(catalog, snapshot).map((x) => x.card.id), [1, 4]);
  assert.deepEqual(dealList(catalog, snapshot, { condition: 'good' }).map((x) => x.card.id), [1, 4, 2]);
  assert.deepEqual(dealList(catalog, snapshot, { showStale: true }).map((x) => x.card.id), [3, 1, 4]);
  assert.deepEqual(dealList(catalog, snapshot, { maxCents: 3500 }).map((x) => x.card.id), [1]);
});
test('annonce basse à son niveau habituel : douteuse (les ventes portent sur de meilleurs états)', () => {
  assert.match(dealOf(row({ low: 4000, medLow: 4200 })).reasons[0], /d’habitude à ce prix \(médiane 42,00 €\)/);
  assert.deepEqual(dealOf(row({ low: 4000, medLow: 5000 })).reasons, []);
});
