// Service worker : le site s'ouvre sans réseau et démarre plus vite.
// - Code du site : copie complète par version, servie depuis le cache. À la publication, scripts/build-sw.mjs
//   remplace VERSION et PRECACHE ; une nouvelle version s'installe d'un bloc et le site se recharge au
//   changement d'écran suivant (app.js), pour ne jamais mélanger deux versions.
// - Données (prix, historiques) : réseau d'abord, dernière copie reçue si le réseau manque.
// - Catalogue (data/catalog.json, change une fois par semaine) : la copie gardée tout de suite, mise à jour en arrière-plan
//   pour l'ouverture suivante ; le réseau seulement s'il n'y a pas encore de copie.
// - Modèle du scanner (data/cardcorpus/…?v=…, 25 Mo) : laissé au scanner, qui garde sa propre copie (lib/deep.js).
// - Vignettes des cartes (TCGdex, TCGplayer) : la copie gardée tout de suite, aussi hors connexion ; redemandée en arrière-plan
//   après une semaine (une image provisoire finit par être remplacée). Les plus anciennes partent au-delà de THUMBS_MAX.
// - Tout le reste (Supabase, grandes images des cartes, polices, Tesseract) passe sans être touché.
// - Notifications : alertes de prix cible envoyées par la tâche quotidienne (scripts/notify.mjs).
const VERSION = 'dev';
const PRECACHE = [];

const SHELL = `shell-${VERSION}`;
const DATA = 'data';
const DATA_TIMEOUT_MS = 6000;
const CATALOG = 'data/catalog.json';

const THUMBS = 'thumbs';
const THUMBS_MAX = 1500; // environ 25 Mo
const THUMB_FRESH_MS = 7 * 86400000;

const isThumb = (url) => (url.hostname === 'assets.tcgdex.net' && url.pathname.endsWith('/low.webp'))
  || (url.hostname === 'tcgplayer-cdn.tcgplayer.com' && url.pathname.endsWith('_200w.jpg'));
const isModelFile = (url) => url.pathname.includes('/data/cardcorpus/') && url.searchParams.has('v');

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    if (PRECACHE.length) {
      const cache = await caches.open(SHELL);
      await cache.addAll(PRECACHE.map((path) => new Request(path, { cache: 'reload' })));
    }
    // Les données de la première visite ont été chargées avant le service worker : on en garde une copie
    // tout de suite, pour que le site s'ouvre hors connexion dès la visite suivante. Sans réseau, tant pis.
    const data = await caches.open(DATA);
    await Promise.all([CATALOG, 'data/snapshot.json'].map(async (path) => {
      if (await data.match(path)) return;
      const response = await fetch(path, { cache: 'no-cache' }).catch(() => null);
      if (response?.ok) await data.put(path, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('shell-') && key !== SHELL) await caches.delete(key);
    // Copies du modèle du scanner gardées ici par les versions précédentes, en double de celles du scanner.
    const data = await caches.open(DATA);
    for (const request of await data.keys()) if (isModelFile(new URL(request.url))) await data.delete(request);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (isThumb(url)) { event.respondWith(thumb(event, request)); return; }
  if (url.origin !== location.origin || isModelFile(url)) return;
  const path = url.pathname.slice(new URL(self.registration.scope).pathname.length);
  if (path === CATALOG) event.respondWith(cacheThenRefresh(event, request, DATA));
  else if (path.startsWith('data/')) event.respondWith(networkFirst(request, DATA, DATA_TIMEOUT_MS));
  else if (request.mode === 'navigate') event.respondWith(shell(new Request('index.html'), request));
  else event.respondWith(shell(request, request));
});

/** Code du site : la copie de la version installée ; en développement (PRECACHE vide), réseau d'abord. */
async function shell(key, request) {
  if (!PRECACHE.length) return networkFirst(request, SHELL, 0, key);
  const hit = await caches.match(key, { cacheName: SHELL, ignoreSearch: true });
  return hit ?? fetch(request);
}

/** La copie gardée tout de suite, rafraîchie depuis le réseau sans faire attendre ; le réseau s'il n'y a pas de copie. */
async function cacheThenRefresh(event, request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (!hit) return networkFirst(request, cacheName, 0);
  event.waitUntil(fetch(request).then((response) => (response.ok ? cache.put(request, response) : null)).catch(() => {}));
  return hit;
}

/** Vignette : la copie gardée, sinon le réseau. Un stockage refusé ou plein n'empêche jamais l'image de s'afficher. */
async function thumb(event, request) {
  const cache = await caches.open(THUMBS).catch(() => null);
  const hit = await cache?.match(request.url).catch(() => null);
  if (!hit) return fetchThumb(event, request, cache);
  if (Date.now() - Number(hit.headers.get('x-kept')) > THUMB_FRESH_MS) event.waitUntil(fetchThumb(event, request, cache, 'no-cache').catch(() => {}));
  return hit;
}

async function fetchThumb(event, request, cache, mode = 'default') {
  // En CORS : une réponse opaque compterait pour plusieurs Mo dans l'espace accordé au site, et cacherait les erreurs 404.
  const response = await fetch(request.url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: mode }).catch(() => null);
  if (!response) return fetch(request);
  if (response.ok && cache) event.waitUntil(keepThumb(cache, request.url, response.clone()).catch(() => {}));
  return response;
}

let thumbsKept = 0;
async function keepThumb(cache, url, response) {
  const headers = { 'content-type': response.headers.get('content-type') ?? '', 'x-kept': String(Date.now()) };
  await cache.put(url, new Response(await response.blob(), { headers }));
  if (thumbsKept++ % 50) return; // le ménage lit toute la liste : une fois sur 50
  const keys = await cache.keys(); // de la plus ancienne à la plus récente
  await Promise.all(keys.slice(0, Math.max(0, keys.length - THUMBS_MAX)).map((key) => cache.delete(key)));
}

/** Réseau d'abord ; la dernière copie si le réseau échoue ou tarde (au-delà de `timeout` ms, 0 = attendre). */
async function networkFirst(request, cacheName, timeout, key = request) {
  const cache = await caches.open(cacheName);
  const network = fetch(request).then(async (response) => {
    if (response.ok) await cache.put(key, response.clone());
    return response;
  });
  network.catch(() => {}); // un échec est traité plus bas ; évite une erreur « non gérée » quand le cache a répondu
  const fallback = async () => (await cache.match(key, { ignoreSearch: true })) ?? network;
  if (!timeout) return network.catch(fallback);
  const late = new Promise((resolve) => setTimeout(() => resolve('late'), timeout));
  try {
    const first = await Promise.race([network, late]);
    if (first !== 'late') return first;
    return (await cache.match(key, { ignoreSearch: true })) ?? network;
  } catch {
    return fallback();
  }
}

self.addEventListener('push', (event) => {
  let message = {};
  try { message = event.data?.json() ?? {}; } catch { /* message illisible : texte par défaut */ }
  event.waitUntil(self.registration.showNotification(message.title || 'Carnet JP', {
    body: message.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: message.tag || 'carnet',
    lang: 'fr',
    data: { url: message.url || '#/envies' },
  }));
});

// Toucher la notification ouvre la carte (ou les envies) dans le site déjà ouvert, sinon dans une nouvelle fenêtre.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '#/envies', self.registration.scope).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = open.find((c) => c.url.startsWith(self.registration.scope));
    if (client) {
      await client.focus();
      return client.navigate(url).catch(() => client.postMessage({ type: 'open', url }));
    }
    return self.clients.openWindow(url);
  })());
});
