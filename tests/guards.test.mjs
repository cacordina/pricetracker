import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDay } from '../scripts/lib/guards.mjs';

test('jour normal accepté', () => {
  assert.deepEqual(checkDay({ date: '2026-11-10', lastDate: '2026-11-09', pricedCount: 900, lastPricedCount: 1000 }), { ok: true });
});
test('même date : à sauter, pas une erreur', () => {
  const r = checkDay({ date: '2026-11-09', lastDate: '2026-11-09', pricedCount: 1000, lastPricedCount: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.skip, true);
});
test('date en arrière : refus', () => {
  const r = checkDay({ date: '2026-11-08', lastDate: '2026-11-09', pricedCount: 1000, lastPricedCount: 1000 });
  assert.deepEqual([r.ok, r.skip], [false, false]);
});
test('moins de 80 % de cartes cotées par rapport à la veille : refus', () => {
  const r = checkDay({ date: '2026-11-10', lastDate: '2026-11-09', pricedCount: 799, lastPricedCount: 1000 });
  assert.deepEqual([r.ok, r.skip], [false, false]);
  assert.equal(checkDay({ date: '2026-11-10', lastDate: '2026-11-09', pricedCount: 800, lastPricedCount: 1000 }).ok, true);
});
test('tout premier jour accepté', () => {
  assert.equal(checkDay({ date: '2026-11-10', lastDate: null, pricedCount: 5, lastPricedCount: null }).ok, true);
});
test('aucune carte cotée : refus même le premier jour', () => {
  assert.equal(checkDay({ date: '2026-11-10', lastDate: null, pricedCount: 0, lastPricedCount: null }).ok, false);
});
test('date illisible : refus', () => {
  assert.equal(checkDay({ date: undefined, lastDate: null, pricedCount: 5, lastPricedCount: null }).ok, false);
});

test('fraîcheur : la veille est normale, au-delà c’est un retard signalé', async () => {
  const { checkFresh } = await import('../scripts/lib/guards.mjs');
  assert.equal(checkFresh({ date: '2026-12-18', today: '2026-12-18' }), null);
  assert.equal(checkFresh({ date: '2026-12-17', today: '2026-12-18' }), null);
  assert.match(checkFresh({ date: '2026-12-12', today: '2026-12-14' }), /du 2026-12-12, il y a 2 jours/);
  assert.match(checkFresh({ date: null, today: '2026-12-14' }), /Aucun prix/);
  assert.equal(checkFresh({ date: '2026-12-31', today: '2027-01-01' }), null); // passage d'année
});

test('fraîcheur : une date invalide ou future déclenche une erreur', async () => {
  const { checkFresh } = await import('../scripts/lib/guards.mjs');
  const today = '2027-03-01';
  assert.ok(checkFresh({ today, date: '2027-02-29' }));
  assert.ok(checkFresh({ today, date: '2027-03-02' }));
});
