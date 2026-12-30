// Vignettes gardées par le service worker (site/sw.js) : sw.js est exécuté avec un réseau et un cache factices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../site/sw.js', import.meta.url), 'utf8');
const URL_OK = 'https://tcgplayer-cdn.tcgplayer.com/product/55_200w.jpg';

function worker() {
  const store = new Map(), handlers = {}, calls = [];
  const sw = { store, calls, now: Date.parse('2026-12-30'), online: true, status: 200, broken: false };
  const cache = {
    match: async (url) => store.get(url)?.clone(),
    put: async (url, response) => { store.delete(url); store.set(url, response); },
    keys: async () => [...store.keys()],
    delete: async (url) => store.delete(url),
  };
  const context = vm.createContext({
    URL, Response, Map, Promise, setTimeout,
    Date: class extends Date { static now() { return sw.now; } },
    location: { origin: 'https://site' },
    self: { addEventListener: (type, fn) => { handlers[type] = fn; }, registration: { scope: 'https://site/' } },
    caches: { open: async () => { if (sw.broken) throw new Error('stockage refusé'); return cache; } },
    fetch: async (target, options) => {
      calls.push(options?.cache ?? 'direct');
      if (!sw.online) throw new TypeError('réseau');
      return new Response(`image ${calls.length}`, { status: sw.status, headers: { 'content-type': 'image/jpeg' } });
    },
  });
  vm.runInContext(source, context);
  sw.get = async (url) => {
    let answer = null;
    const later = [];
    handlers.fetch({ request: { method: 'GET', url }, respondWith: (p) => { answer = p; }, waitUntil: (p) => later.push(p) });
    if (!answer) return null;
    const response = await answer;
    for (let i = 0; i < later.length; i++) await later[i]; // un rafraîchissement ajoute l'enregistrement à la suite
    return { status: response.status, body: await response.text() };
  };
  return sw;
}

test('vignette : gardée au premier affichage, puis rendue sans réseau', async () => {
  const sw = worker();
  assert.equal((await sw.get(URL_OK)).body, 'image 1');
  sw.online = false;
  assert.equal((await sw.get(URL_OK)).body, 'image 1');
  assert.equal(sw.calls.length, 1);
});

test('vignette de plus d’une semaine : rendue tout de suite, remplacée pour la fois suivante', async () => {
  const sw = worker();
  await sw.get(URL_OK);
  sw.now += 8 * 86400000;
  assert.equal((await sw.get(URL_OK)).body, 'image 1');
  assert.equal((await sw.get(URL_OK)).body, 'image 2');
  assert.deepEqual(sw.calls, ['default', 'no-cache']);
});

test('vignette absente du serveur : l’erreur passe (la page essaie l’adresse suivante), rien n’est gardé', async () => {
  const sw = worker();
  sw.status = 404;
  assert.equal((await sw.get(URL_OK)).status, 404);
  assert.equal(sw.store.size, 0);
});

test('stockage refusé : l’image s’affiche quand même', async () => {
  const sw = worker();
  sw.broken = true;
  assert.equal((await sw.get(URL_OK)).body, 'image 1');
});

test('au-delà de la limite, les plus anciennes partent', async () => {
  const sw = worker();
  for (let i = 0; i < 1600; i++) sw.store.set(`vieille ${i}`, new Response('x'));
  await sw.get(URL_OK);
  assert.equal(sw.store.size, 1500);
  assert.ok(sw.store.has(URL_OK) && !sw.store.has('vieille 0'));
});

test('grandes images et autres sites : non touchés', async () => {
  const sw = worker();
  for (const url of ['https://tcgplayer-cdn.tcgplayer.com/product/55_400w.jpg', 'https://assets.tcgdex.net/ja/SV/SV2a/001/high.webp', 'https://exemple.fr/a_200w.jpg']) assert.equal(await sw.get(url), null);
});
