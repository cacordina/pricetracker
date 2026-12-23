import test from 'node:test';
import assert from 'node:assert/strict';

const SERVER_MAX = 1000; // limite de lignes par réponse de Supabase
const rows = (n) => Array.from({ length: n }, (_, i) => ({ id_product: i + 1, qty: 1 }));

/** Faux client Supabase : au plus SERVER_MAX lignes par réponse, comme le vrai. */
function fakeClient(tables, requests) {
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) },
    from(table) {
      const query = {
        start: 0, end: Infinity, sort: [],
        select(columns, options) { query.options = options; return query; },
        order(column) { query.sort.push(column); return query; },
        range(from, to) { query.start = from; query.end = to + 1; return query; },
        then(resolve) {
          requests.push({ table, start: query.start, sort: query.sort });
          const all = tables[table];
          resolve({ data: all.slice(query.start, Math.min(query.end, query.start + SERVER_MAX)), count: query.options?.count === 'exact' ? all.length : null, error: null });
        },
      };
      return query;
    },
  };
}

const requests = [];
globalThis.window ??= new EventTarget();
window.supabase = { createClient: () => fakeClient({ holdings: rows(2300), wishes: rows(3) }, requests) };
const { listHoldings, listWishes } = await import('../site/lib/store.js');

test('collection de plus de 1 000 cartes : lue en entier, sans doublon', async () => {
  const list = await listHoldings();
  assert.equal(list.length, 2300);
  assert.equal(new Set(list.map((r) => r.id_product)).size, 2300);
});

test('envies : une seule requête quand tout tient dans une page, ordre sans égalité possible', async () => {
  requests.length = 0;
  assert.equal((await listWishes()).length, 3);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].sort, ['created_at', 'id_product']);
});

test('lecture par pages : suit la limite du serveur, s’arrête sur une page vide', async () => {
  const { readAll } = await import('../site/lib/pages.js');
  const all = rows(1200);
  assert.equal((await readAll(async (from) => ({ rows: all.slice(from, from + 500), count: 1200 }))).length, 1200);
  assert.equal((await readAll(async (from) => ({ rows: all.slice(from, 1000), count: 1200 }))).length, 1000); // lignes retirées entre-temps
  assert.deepEqual(await readAll(async () => ({ rows: [], count: 0 })), []);
});

test('alertes : toutes les lignes de tous les comptes sont lues', async () => {
  const { createRest } = await import('../scripts/lib/supabase.mjs');
  const all = rows(2001);
  let asked = 0;
  const fetchImpl = async (url, { headers }) => {
    asked += 1;
    assert.equal(headers.Prefer, 'count=exact');
    const params = new URL(url).searchParams;
    const from = Number(params.get('offset'));
    const page = all.slice(from, from + Math.min(SERVER_MAX, Number(params.get('limit'))));
    return new Response(JSON.stringify(page), { status: 206, headers: { 'content-range': `${from}-${from + page.length - 1}/${all.length}` } });
  };
  const { restAll } = createRest({ url: 'https://x.test', key: 'sb_secret_x', fetchImpl });
  assert.deepEqual(await restAll('holdings?select=id_product,qty&order=user_id,id_product'), all);
  assert.equal(asked, 3);
});

test('alertes : sans total annoncé, erreur plutôt qu’une liste tronquée', async () => {
  const { createRest } = await import('../scripts/lib/supabase.mjs');
  const { restAll } = createRest({ url: 'https://x.test', key: 'k', fetchImpl: async () => new Response('[]') });
  await assert.rejects(restAll('wishes?select=user_id&order=user_id'), /total/);
});
