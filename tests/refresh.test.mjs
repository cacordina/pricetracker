import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot, loadUsSnapshot, newDay } from '../site/lib/data.js';

test('un changement US seul invalide le cache, une panne préserve les prix', async (t) => {
  let price = 100;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (!price) throw new Error('hors connexion');
    return Response.json(url.includes('us/') ? { cards: { 1: price } } : { date: '2027-01-01', usVersion: String(price) });
  });
  const refresh = () => newDay({ everyMs: 0 });
  await loadSnapshot();
  assert.equal((await loadUsSnapshot()).cards[1], 100);
  assert.equal(await refresh(), false);
  price = null;
  assert.equal(await refresh(), false);
  assert.equal((await loadUsSnapshot()).cards[1], 100);
  price = 200;
  assert.equal(await refresh(), true);
  assert.equal((await loadUsSnapshot()).cards[1], 200);
});
