import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHistories, loadHistory, loadSnapshot, loadUsSnapshot, newDay } from '../site/lib/data.js';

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

test('historique : année en panne signalée, rien reçu = erreur, extension jamais cotée = null, puis nouvel essai', async (t) => {
  let down = /./;
  const year = (y) => ({ dates: [`${y}-01-01`], cards: { 1: { p: [Number(y)] } } });
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('snapshot.json')) return Response.json({ date: '2099-01-01', since: '2098-12-31' });
    if (url.includes('JAMAIS')) return new Response('', { status: 404 });
    const y = url.match(/history\/(\d{4})/)[1];
    if (down?.test(y)) throw new Error('hors connexion');
    return Response.json(year(y));
  });
  await newDay({ everyMs: 0 }); // autre relevé : la mémoire du test précédent est oubliée
  await assert.rejects(loadHistory('M1L'));
  assert.deepEqual(await loadHistories(['M1L', 'JAMAIS']), { histories: {}, missing: ['M1L'] });
  down = /2098/;
  const partial = await loadHistory('M1L');
  assert.equal(partial.incomplete, true);
  assert.deepEqual(partial.dates, ['2099-01-01']);
  assert.deepEqual(await loadHistories(['M1L']), { histories: { M1L: partial }, missing: ['M1L'] });
  down = null;
  const whole = await loadHistory('M1L');
  assert.equal(whole.incomplete, undefined);
  assert.deepEqual(whole.dates, ['2098-01-01', '2099-01-01']);
  assert.equal(await loadHistory('JAMAIS'), null);
});
