import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// La vraie bibliothèque Supabase, devant une fausse table `holdings` : les requêtes sont celles du site.
const row = { id_product: 1, qty: 1, paid_cents: 1250, bought_on: '2026-12-01' };
const table = new Map();
let down = false;
let silent = false; // le réseau ne répond jamais
let refusal; // réponse du service à une connexion : [corps, code HTTP]
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input.url ?? input);
  if (url.pathname.endsWith('/rest/v1/wishes') && !silent) return new Response('[]', { status: 200, headers: { 'content-type': 'application/json', 'content-range': '*/0' } });
  if (url.pathname.endsWith('/auth/v1/token')) return reply(...refusal);
  if (!url.pathname.endsWith('/rest/v1/holdings')) return reply({});
  if (down) throw new TypeError('hors ligne');
  if (silent) return new Promise(() => {});
  if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify([...table.values()]), { status: 200, headers: { 'content-type': 'application/json', 'content-range': `0-${table.size - 1}/${table.size}` } });
  if (init.method === 'DELETE') {
    const id = Number(url.searchParams.get('id_product').slice(3)); // "eq.1"
    const gone = table.get(id);
    table.delete(id);
    return reply(gone ? [{ paid_cents: gone.paid_cents, bought_on: gone.bought_on }] : []);
  }
  const sent = JSON.parse(init.body);
  if (init.method === 'PATCH') {
    const id = Number(url.searchParams.get('id_product').slice(3)), old = table.get(id);
    if (old) { table.delete(id); table.set(sent.id_product ?? id, { ...old, ...sent }); }
    return reply(null, 200);
  }
  table.set(sent.id_product, { paid_cents: null, bought_on: null, ...table.get(sent.id_product), ...sent });
  return reply(null, 201);
};
const saved = new Map(); // stockage de l'appareil
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => { saved.set(k, v); }, removeItem: (k) => { saved.delete(k); } };
globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
// Fichier fait pour un navigateur : chargé comme dans un worker.
Object.assign(globalThis, { importScripts: () => {}, location: 'http://localhost/' });
const loaded = { exports: {} };
new Function('module', 'exports', readFileSync(new URL('../site/vendor/supabase.min.js', import.meta.url), 'utf8'))(loaded, loaded.exports);
delete globalThis.importScripts;
const lib = loaded.exports;
const connected = async () => ({ data: { session: { access_token: 'x', user: { id: 'test' } } } });
let session = connected;
window.supabase = {
  createClient: (...args) => {
    const client = lib.createClient(...args);
    client.auth.getSession = () => session();
    client.auth.signOut = async () => ({});
    return client;
  },
};
const { setHolding, moveRow, listHoldings, listWishes, lastKnown, getSession, signOut } = await import('../site/lib/store.js');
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

test('collection : changer de référence garde quantité et achat, et ne touche que cette carte', async () => {
  reset();
  table.set(3, { id_product: 3, qty: 4, paid_cents: null, bought_on: null });
  await moveRow('holdings', 1, 2);
  assert.deepEqual([...table.values()].sort((a, b) => a.id_product - b.id_product), [{ ...row, id_product: 2 }, { id_product: 3, qty: 4, paid_cents: null, bought_on: null }]);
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

test('dernière collection connue : rendue sans réseau, pour ce compte seulement', async () => {
  const key = 'sb-nwxocmjgqdaawwhyzgon-auth-token';
  reset();
  saved.set(key, JSON.stringify({ access_token: 'x', user: { id: 'test' } }));
  try {
    const holdings = await listHoldings(), wishes = await listWishes();
    silent = true;
    assert.deepEqual(lastKnown(), { holdings, wishes });
    saved.set(key, JSON.stringify({ access_token: 'x', user: { id: 'autre' } }));
    assert.equal(lastKnown(), null);
  } finally {
    silent = false;
    saved.delete(key);
  }
});

test('collection : sans réponse du réseau, la copie de l’appareil s’affiche, en lecture seule jusqu’à la lecture suivante', async () => {
  const key = 'sb-nwxocmjgqdaawwhyzgon-auth-token';
  reset();
  saved.set(key, JSON.stringify({ access_token: 'x', user: { id: 'test' } }));
  await listHoldings(); // copie gardée
  table.get(1).qty = 3; // modifiée depuis un autre appareil
  mock.timers.enable({ apis: ['setTimeout'] });
  const waited = async (promise) => { let done = false; promise.finally(() => { done = true; }).catch(() => {}); while (!done) { mock.timers.tick(1000); await new Promise((r) => setImmediate(r)); } return promise; };
  try {
    silent = true;
    assert.equal((await waited(listHoldings()))[0].qty, 1);
    silent = false;
    await assert.rejects(setHolding(1, 2), /hors connexion/); // 1 + 1 aurait effacé le 3 de l'autre appareil
    assert.equal(table.get(1).qty, 3);
    // Session expirée, que la bibliothèque n'arrive pas à renouveler : pas de réponse, puis un échec.
    session = () => new Promise(() => {});
    assert.equal((await waited(listHoldings()))[0].qty, 1);
    session = async () => ({ data: { session: null }, error: new Error('réseau') });
    assert.equal((await getSession()).user.id, 'test');
    session = connected;
    assert.equal((await listHoldings())[0].qty, 3);
    await setHolding(1, 4);
    assert.equal(table.get(1).qty, 4);
  } finally {
    mock.timers.reset();
    silent = false;
    session = connected;
    saved.delete(key);
  }
});

test('connexion refusée : la vraie cause est dite', async () => {
  const { signIn } = await import('../site/lib/store.js');
  for (const [answer, message] of [
    [[{ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400], /mot de passe incorrect/],
    [[{ code: 400, error_code: 'email_not_confirmed', msg: 'Email not confirmed' }, 400], /pas encore confirmé/],
    [[{ code: 429, error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' }, 429], /Trop d’essais/],
    [[{ msg: 'panne' }, 500], /Service indisponible/],
  ]) {
    refusal = answer;
    await assert.rejects(signIn('a@example.com', 'motdepasse'), message);
  }
});
