import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// La vraie bibliothèque Supabase, devant une fausse table `holdings` : les requêtes sont celles du site.
const row = { id_product: 1, qty: 1, paid_cents: 1250, bought_on: '2026-12-01' };
const table = new Map();
let down = false;
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input.url ?? input);
  if (!url.pathname.endsWith('/rest/v1/holdings')) return reply({});
  if (down) throw new TypeError('hors ligne');
  if (init.method === 'DELETE') {
    const id = Number(url.searchParams.get('id_product').slice(3)); // "eq.1"
    const gone = table.get(id);
    table.delete(id);
    return reply(gone ? [{ paid_cents: gone.paid_cents, bought_on: gone.bought_on }] : []);
  }
  const sent = JSON.parse(init.body);
  table.set(sent.id_product, { paid_cents: null, bought_on: null, ...table.get(sent.id_product), ...sent });
  return reply(null, 201);
};
globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
// Fichier fait pour un navigateur : chargé comme dans un worker.
Object.assign(globalThis, { importScripts: () => {}, location: 'http://localhost/' });
const loaded = { exports: {} };
new Function('module', 'exports', readFileSync(new URL('../site/vendor/supabase.min.js', import.meta.url), 'utf8'))(loaded, loaded.exports);
delete globalThis.importScripts;
const lib = loaded.exports;
window.supabase = {
  createClient: (...args) => {
    const client = lib.createClient(...args);
    client.auth.getSession = async () => ({ data: { session: { access_token: 'x', user: { id: 'test' } } } });
    client.auth.signOut = async () => ({});
    return client;
  },
};
const { setHolding, signOut } = await import('../site/lib/store.js');
const purchase = () => [table.get(1)?.paid_cents, table.get(1)?.bought_on];
const reset = () => { table.clear(); table.set(1, { ...row }); };

test('collection : une carte retirée puis remise garde son prix et sa date d’achat', async () => {
  reset();
  await setHolding(1, 0);
  assert.equal(table.size, 0);
  down = true;
  await assert.rejects(setHolding(1, 1)); // un échec entre les deux ne perd rien
  down = false;
  assert.deepEqual(await setHolding(1, 1), { paid_cents: 1250, bought_on: '2026-12-01' });
  assert.deepEqual(purchase(), [1250, '2026-12-01']);
  assert.equal(await setHolding(1, 2), null); // ensuite l'achat enregistré n'est plus touché
  assert.deepEqual(purchase(), [1250, '2026-12-01']);
});

test('collection : bien plus tard, ou sur un autre compte, l’ancien achat ne revient pas', async () => {
  reset();
  await setHolding(1, 0);
  const later = Date.now() + 6 * 60000;
  const clock = mock.method(Date, 'now', () => later);
  await setHolding(1, 1);
  clock.mock.restore();
  assert.deepEqual(purchase(), [null, null]);
  reset();
  await setHolding(1, 0);
  await signOut();
  await setHolding(1, 1);
  assert.deepEqual(purchase(), [null, null]);
});
