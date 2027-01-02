#!/usr/bin/env node
// Test des écrans : chaque écran du site s'ouvre sans erreur sur des données réelles, et les parcours sensibles
// (ajout de cartes, bouton retour, retour au même endroit d'une liste) fonctionnent.
// Usage : node tests/e2e/smoke.mjs <dossier du site assemblé, avec data/> [texte : seuls les essais dont le nom le contient]
// Demande Playwright et Chromium ; aucun accès extérieur (Supabase est remplacé par tests/e2e/fake-store.js).
import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unpackCatalog } from '../../site/lib/catalog-format.js';

const siteDir = process.argv[2];
if (!siteDir) { console.error('Usage : node tests/e2e/smoke.mjs <dossier du site>'); process.exit(2); }
const fakeStore = fileURLToPath(new URL('./fake-store.js', import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

// Petit serveur de fichiers statiques. `release` : numéro ajouté à la version du service worker, pour simuler une publication.
let release = '';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  try {
    const file = path.endsWith('/') ? `${path}index.html` : path;
    let body = await readFile(join(siteDir, file));
    if (file.endsWith('sw.js')) body = body.toString().replace(/const VERSION = '(.*)'/, (_, v) => `const VERSION = '${v}${release}'`);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 400, height: 860 }, serviceWorkers: 'block' });
await context.route('**/lib/store.js', (route) => route.fulfill({ path: fakeStore, contentType: 'text/javascript' }));
await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort()); // rien ne sort
const page = await context.newPage();
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));

if (process.argv[3]) await page.goto(base);

const failures = [];
async function check(label, fn) {
  if (process.argv[3] && !label.includes(process.argv[3])) return;
  errors.length = 0;
  try {
    await fn();
    if (errors.length) throw new Error(`erreur JavaScript : ${errors.join(' | ')}`);
    const text = await page.locator('#view').innerText();
    if (/Impossible de charger|undefined|NaN/.test(text)) throw new Error(`texte suspect à l'écran : ${text.match(/.{0,40}(Impossible de charger|undefined|NaN).{0,40}/)[0]}`);
    console.log(`ok   ${label}`);
  } catch (err) {
    failures.push(label);
    console.log(`ÉCHEC ${label} : ${err.message}`);
  }
}
const go = async (hash) => { await page.goto(base + hash); await page.locator('#view > div:not(.skeleton)').first().waitFor({ timeout: 15000 }); await page.waitForTimeout(300); };
const hash = () => new URL(page.url()).hash;
const expect = (cond, message) => { if (!cond) throw new Error(message); };

const catalog = unpackCatalog(JSON.parse(await readFile(join(siteDir, 'data/catalog.json'), 'utf8')));
const someSet = Object.keys(catalog.sets).find((s) => catalog.cards.some((c) => c.s === s && c.r === 'AR'));
const someCard = catalog.cards.find((c) => c.s === someSet && c.r === 'AR');

await check('accueil', async () => {
  await go('#/accueil');
  expect(await page.locator('.quick a').count() === 3, 'tuiles de l’accueil');
  expect(await page.locator('#to-moves').count() === 1, 'section « Ma collection sur 7 jours » absente');
  await page.click('.searchbox'); await page.locator('#q').waitFor();
  expect(await page.evaluate(() => document.activeElement?.id) === 'q', 'champ de recherche non actif');
});
await check('polices hébergées avec le site, chargées', async () => {
  await go('#/accueil');
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return {
      barlow: document.fonts.check('600 16px "Barlow Semi Condensed"'),
      zen: document.fonts.check('700 16px "Zen Kaku Gothic New"'),
      external: [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.href).filter((h) => !h.startsWith(location.origin)),
    };
  });
  expect(!fonts.external.length, `feuille de style externe : ${fonts.external.join(', ')}`);
  expect(fonts.barlow && fonts.zen, `polices non chargées : ${JSON.stringify(fonts)}`);
});
for (const tab of ['up', 'down', 'deals']) {
  await check(`marché, onglet ${tab}`, async () => { await go('#/marche'); await page.click(`[data-group=tab] [data-value=${tab}]`); await page.waitForTimeout(200); });
}
await check('bonnes affaires : critères « au plus bas » et « sous la moyenne 30 j »', async () => {
  await go('#/marche'); await page.click('[data-group=tab] [data-value=deals]'); await page.waitForTimeout(200);
  await page.click('details.filters summary');
  expect(await page.locator('[data-group=dealKind] .chip').count() === 3, 'les trois critères');
  const ready = await page.evaluate(() => fetch('./data/snapshot.json').then((r) => r.json()).then((s) => s.lowReady?.[30]));
  await page.click('[data-group=dealKind] [data-value=low30]'); await page.waitForTimeout(200);
  if (!ready) expect(await page.locator('.banner', { hasText: 'demande 30 jours' }).count() === 1, 'bandeau d’attente absent');
  await page.click('[data-group=dealKind] [data-value=avg]'); await page.waitForTimeout(200);
  expect(await page.locator('[data-group=deal] .chip').count() === 3, 'seuils de « sous la moyenne 30 j »');
});
await check('marché : affiché sans attendre les prix américains ; « Écart US » les attend, et disparaît s’ils manquent', async () => {
  const file = '**/data/us/snapshot.json', usTab = '[data-group=tab] [data-value=us]';
  const open = async () => { await page.goto('about:blank'); await page.goto(`${base}#/marche`); await page.locator('#view .row').first().waitFor({ timeout: 5000 }); };
  const previous = await page.evaluate(() => localStorage.getItem('market'));
  await go('#/marche'); await page.click('[data-group=tab] [data-value=up]');
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(file, async (route) => { await held; await route.continue().catch(() => {}); });
  try {
    await open();
    await page.click(usTab);
    expect(/Chargement des prix américains/.test(await page.innerText('#view')), 'attente non dite');
    release();
    await page.waitForFunction(() => /TCGplayer du/.test(document.querySelector('#view').innerText), null, { timeout: 5000 });
  } finally {
    release();
    await page.unroute(file);
  }
  await page.click('[data-group=tab] [data-value=up]');
  await page.route(file, (route) => route.abort());
  try {
    await open();
    await page.locator(usTab).waitFor({ state: 'detached', timeout: 5000 });
  } finally {
    await page.unroute(file);
  }
  await page.evaluate((v) => (v === null ? localStorage.removeItem('market') : localStorage.setItem('market', v)), previous);
});
await check('recherche', async () => {
  await go('#/recherche'); await page.fill('#q', someSet); await page.waitForTimeout(200);
  expect(await page.locator('#results .row').count() > 0, 'aucun résultat pour une extension existante');
});
await check('marché et recherche : utilisables avant la réponse de la collection, puis cartes possédées signalées', async () => {
  const owned = catalog.cards.find((c) => c.r === 'AR'); // la première carte de tests/e2e/fake-store.js
  await go('#/marche');
  await page.evaluate(() => localStorage.setItem('slowStore', '6000'));
  try {
    for (const hash of ['#/marche', '#/recherche']) {
      await page.goto('about:blank');
      const start = Date.now();
      await page.goto(base + hash);
      await page.locator(hash === '#/marche' ? '#view .row' : '#q').first().waitFor({ timeout: 10000 });
      expect(Date.now() - start < 5500, `${hash} attend la collection`);
    }
    await page.fill('#q', `${owned.s} ${owned.n}`);
    await page.locator('#results .row').first().waitFor();
    await page.locator('#results .act.own.on').first().waitFor({ timeout: 9000 });
    expect(await page.inputValue('#q') === `${owned.s} ${owned.n}`, 'saisie perdue');
  } finally {
    await page.evaluate(() => localStorage.removeItem('slowStore'));
  }
});
await check('accueil : affiché avant la réponse de la collection, avec la dernière connue, puis mis à jour sur place', async () => {
  await go('#/accueil');
  const value = await page.innerText('#hero .big');
  const copy = await page.evaluate(() => JSON.stringify({ holdings: [...window.__store.holdings.values()].slice(0, 1), wishes: [] }));
  await page.evaluate(() => localStorage.setItem('slowStore', '6000'));
  try {
    for (const known of [null, copy]) {
      await page.evaluate((known) => (known ? localStorage.setItem('lastKnown', known) : localStorage.removeItem('lastKnown')), known);
      await page.goto('about:blank');
      const start = Date.now();
      await page.goto(`${base}#/accueil`);
      await page.locator('#hero').waitFor({ timeout: 10000 });
      expect(Date.now() - start < 5500, 'l’accueil attend la collection');
      const text = await page.innerText('#hero');
      expect(known ? /1 carte\b/.test(text) : /Chargement/.test(text), `en attendant : ${text}`);
      expect(await page.locator('.acts').count() === 0, 'boutons proposés sur une collection peut-être ancienne');
      await page.evaluate(() => { document.querySelector('.strip .tile').__same = true; });
      await page.locator('.strip .acts').first().waitFor({ timeout: 9000 });
      expect(await page.innerText('#hero .big') === value, 'valeur non mise à jour');
      expect(await page.evaluate(() => document.querySelector('.strip .tile').__same === true), 'vignettes recréées');
    }
  } finally {
    await page.evaluate(() => { localStorage.removeItem('slowStore'); localStorage.removeItem('lastKnown'); });
  }
});
await check('collection et envies : dernière liste connue affichée avant la réponse, puis mise à jour sur place', async () => {
  await go('#/accueil');
  const { copy, id } = await page.evaluate(() => {
    const { holdings, wishes } = window.__store, [wish] = wishes.values();
    return { copy: JSON.stringify({ holdings: [...holdings.values()].slice(0, 2), wishes: [{ ...wish, target_cents: 777 }] }), id: [...holdings.keys()][0] };
  });
  await page.evaluate((copy) => { localStorage.setItem('slowStore', '6000'); localStorage.setItem('lastKnown', copy); }, copy);
  try {
    for (const [hash, item, early, final] of [['#/collection', `.tile[href="#/carte/${id}"]`, /^3 cartes/m, /^6 cartes/m], ['#/envies', '.row', /Cible 7,77/, /Cible 0,01/]]) {
      await page.goto('about:blank');
      const start = Date.now();
      await page.goto(base + hash);
      await page.locator(`#view ${item}`).first().waitFor({ timeout: 10000 });
      expect(Date.now() - start < 5500, `${hash} attend la réponse`);
      const text = () => page.innerText('#view');
      expect(early.test(await text()) && await page.locator('.acts').count() === 0, `${hash} en attendant : ${(await text()).slice(0, 200)}`);
      if (hash === '#/collection') await page.locator('#chart canvas').waitFor({ timeout: 4000 });
      await page.evaluate((item) => { document.querySelector(`#view ${item}`).__same = true; }, item);
      await page.locator('.acts').first().waitFor({ timeout: 9000 }); await page.waitForTimeout(500);
      expect(final.test(await text()), `${hash} non mis à jour : ${(await text()).slice(0, 200)}`);
      expect(await page.evaluate((item) => document.querySelector(`#view ${item}`).__same === true, item), `${hash} : cartes recréées`);
      if (hash === '#/collection') expect(await page.locator('#chart canvas').count() === 1, 'courbe absente ou en double');
      else expect(await page.locator('#alerts .box').count() === 1, 'réglage des alertes absent ou en double');
    }
  } finally {
    await page.evaluate(() => { localStorage.removeItem('slowStore'); localStorage.removeItem('lastKnown'); });
  }
});
await check('extensions, page d’une extension, album : affichés avant la réponse de la collection, puis complétés sur place', async () => {
  await go('#/accueil');
  const owned = catalog.cards.find((c) => c.r === 'AR'); // la première carte de tests/e2e/fake-store.js
  const copy = await page.evaluate(() => JSON.stringify({ holdings: [...window.__store.holdings.values()].slice(0, 1), wishes: [] }));
  await page.evaluate(() => localStorage.setItem('slowStore', '6000'));
  const screens = [
    [`#/extension/${encodeURIComponent(owned.s)}`, '.grid .tile', () => page.innerText('.set-head')],
    [`#/album/${encodeURIComponent(owned.s)}`, 'details[open] .tile', () => page.innerText('#view h1 + .muted')],
    ['#/extensions', '#list .row', () => page.innerText(`#list .row[data-key="${owned.s}"] .price`)],
  ];
  try {
    await page.evaluate((series) => localStorage.setItem('sets', JSON.stringify({ series })), 'all');
    for (const known of [null, copy]) for (const [hash, item, progress] of screens) {
      await page.evaluate((known) => (known ? localStorage.setItem('lastKnown', known) : localStorage.removeItem('lastKnown')), known);
      await page.goto('about:blank');
      const start = Date.now();
      await page.goto(base + hash);
      await page.locator(item).first().waitFor({ timeout: 10000 });
      expect(Date.now() - start < 5500, `${hash} attend la collection`);
      const early = await progress();
      expect(known ? /\b1(\/| possédées)/.test(early) : !/\d\/\d|possédées|connectez/.test(early), `${hash} en attendant : ${early}`);
      expect(await page.locator('.acts').count() === 0, `${hash} : boutons proposés sur une collection peut-être ancienne`);
      await page.evaluate((item) => { document.querySelector(item).__same = true; }, item);
      const deadline = Date.now() + 10000;
      while (!/\b3(\/| possédées)/.test(await progress()) && Date.now() < deadline) await page.waitForTimeout(100);
      expect(/\b3(\/| possédées)/.test(await progress()), `${hash} non complété : ${await progress()}`);
      expect(await page.evaluate((item) => document.querySelector(item).__same === true, item), `${hash} : éléments recréés`);
    }
    // Filtre « Manquantes » sans copie : la collection est attendue, plutôt que de montrer des cartes possédées.
    await page.evaluate(() => { localStorage.setItem('slowStore', '1500'); localStorage.removeItem('lastKnown'); localStorage.setItem('set', JSON.stringify({ show: 'missing' })); });
    await page.goto('about:blank'); await page.goto(base + screens[0][0]);
    await page.locator('.grid .tile').first().waitFor({ timeout: 9000 });
    expect(await page.locator(`.tile[href="#/carte/${owned.id}"]`).count() === 0, 'carte possédée dans les manquantes');
  } finally {
    await page.evaluate(() => { for (const key of ['slowStore', 'lastKnown', 'set', 'sets']) localStorage.removeItem(key); });
  }
});
await check('liste des extensions (onglet Explorer)', async () => {
  await go('#/extensions');
  expect(await page.locator('#list .row').count() > 5, 'liste trop courte');
  expect(await page.locator('#back').isHidden(), 'bouton retour sur une page d’onglet');
  expect(await page.locator('.tabs a.on').getAttribute('data-tab') === 'explorer', 'onglet Explorer non allumé');
  await page.click('[data-group=series] [data-value=all]'); await page.waitForTimeout(200);
  expect(await page.locator('#list .row').count() > 50, 'toutes les séries : liste trop courte');
});
await check('Explorer : passer du marché aux extensions', async () => {
  await go('#/marche'); await page.click('.seg a[href="#/extensions"]'); await page.waitForTimeout(800);
  expect(hash() === '#/extensions', `onglet du haut vers ${hash()}`);
});
await check('page d’une extension', async () => { await go(`#/extension/${encodeURIComponent(someSet)}`); expect(await page.locator('.grid .tile').count() > 0, 'pas de vignettes'); });
await check('toutes les AR : extensions repliables', async () => {
  await go('#/album');
  const groups = page.locator('details.setgroup');
  expect(await groups.count() > 5, 'pas d’extensions');
  expect(await page.locator('details.setgroup[open]').count() === 0, 'extensions dépliées par défaut');
  expect(await page.locator('details.setgroup .tile').count() === 0, 'vignettes préparées dans des extensions repliées');
  await groups.first().locator('summary').click(); await page.waitForTimeout(200);
  expect(await groups.first().locator('.tile').first().isVisible(), 'cartes invisibles après dépliage');
});
await check('fiche carte', async () => { await go(`#/carte/${someCard.id}`); expect(await page.locator('.card-head .big, .card-head p').count() > 0, 'pas de prix'); });
await check('fiche carte : historique non reçu, la fiche le dit et « Réessayer » ramène la courbe', async () => {
  const years = (await readdir(join(siteDir, 'data/history'))).filter((y) => /^\d{4}$/.test(y)).sort();
  for (const [lost, message] of [['**/data/history/**', /Vérifiez la connexion/], ...(years.length > 1 ? [[`**/data/history/${years[0]}/**`, /Courbe incomplète/]] : [])]) {
    await page.route(lost, (route) => route.abort());
    try {
      await page.goto('about:blank');
      await page.goto(`${base}#/carte/${someCard.id}`);
      await page.locator('#chart-problem').waitFor({ timeout: 5000 });
      expect(message.test(await page.locator('#chart-problem').innerText()), `message : ${await page.locator('#chart-problem').innerText()}`);
    } finally {
      await page.unroute(lost);
    }
    await page.click('#chart-problem button');
    await page.locator('#chart-problem').waitFor({ state: 'hidden', timeout: 5000 });
    await page.locator('#chart canvas').waitFor({ timeout: 5000 });
  }
});
await check('fiche carte : prix affiché sans attendre la courbe ni TCGplayer', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const slow = /\/data\/(us\/|history\/)/;
  const us = JSON.parse(await readFile(join(siteDir, 'data/us/snapshot.json'), 'utf8').catch(() => 'null'));
  const card = catalog.cards.find((c) => c.r === 'AR' && us?.cards[c.id]) ?? someCard;
  await page.route(slow, async (route) => { await held; await route.continue().catch(() => {}); });
  try {
    await page.goto('about:blank');
    await page.goto(`${base}#/carte/${card.id}`);
    await page.locator('.card-head .info').waitFor({ timeout: 5000 });
    await page.locator('#mine .box').first().waitFor({ timeout: 5000 });
    expect(await page.locator('#chart canvas').count() === 0, 'courbe dessinée sans historique');
    const top = async () => (await page.locator('[data-group=range]').boundingBox()).y;
    const before = await top();
    release();
    await page.locator('#chart canvas').waitFor({ timeout: 5000 });
    if (us) expect(/\$/.test(await page.locator('#us b').innerText()), 'prix TCGplayer absent');
    expect(Math.abs(await top() - before) < 40, `la page saute de ${await top() - before} px`);
  } finally {
    release();
    await page.unroute(slow);
  }
});
await check('collection', async () => { await go('#/collection'); expect(await page.locator('.grid .tile').count() === 3, 'les 3 cartes possédées'); });
await check('collection : historique non reçu, l’écran le dit et « Réessayer » ramène la courbe', async () => {
  const lost = '**/data/history/**';
  await page.route(lost, (route) => route.abort());
  try {
    await page.goto('about:blank');
    await page.goto(`${base}#/collection`);
    await page.locator('#chart-problem').waitFor({ timeout: 5000 });
    expect(/Courbe non chargée/.test(await page.innerText('#chart')) && !/dès le 2/.test(await page.innerText('#stats')), 'panne présentée comme un manque de relevés');
  } finally {
    await page.unroute(lost);
  }
  await page.click('#chart-problem button');
  await page.locator('#chart-problem').waitFor({ state: 'hidden', timeout: 5000 });
  await page.locator('#chart canvas').waitFor({ timeout: 5000 });
  expect(/%/.test(await page.innerText('.stats')), 'variation absente après le nouvel essai');
});
await check('collection : les cartes s’affichent sans attendre les historiques, puis la courbe', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/data/history/**', async (route) => { await held; await route.continue().catch(() => {}); });
  await go('#/accueil');
  await page.reload(); // historiques déjà chargés par l'écran d'avant : oubliés
  await page.evaluate(() => { location.hash = '#/collection'; });
  try {
    await page.locator('.grid .tile').nth(2).waitFor({ timeout: 5000 });
    expect(await page.locator('#chart canvas').count() === 0, 'courbe dessinée sans historique');
    const top = async () => (await page.locator('.grid').boundingBox()).y;
    const before = await top();
    release();
    await page.locator('#chart canvas').waitFor({ timeout: 5000 });
    expect(/%/.test(await page.locator('.stats').innerText()), 'variation des prix absente');
    expect(Math.abs(await top() - before) < 40, `les cartes sautent de ${await top() - before} px`);
  } finally {
    release();
    await page.unroute('**/data/history/**');
  }
});
await check('collection : changer de période met à jour la variation et la puce choisie', async () => {
  await go('#/collection');
  for (const [value, label] of [['7', 'sur 7 j'], ['all', 'depuis le début'], ['30', 'sur 30 j']]) {
    await page.click(`[data-group=range] [data-value="${value}"]`);
    expect((await page.innerText('#stats')).toLowerCase().includes(label), `variation : ${await page.innerText('#stats')}`);
    expect(await page.locator('[data-group=range] .chip.on').getAttribute('data-value') === value && await page.locator('[data-group=range] [aria-pressed=true]').count() === 1, 'période choisie non marquée');
  }
});
await check('envies', async () => { await go('#/envies'); expect(await page.locator('#view .row').count() === 1, 'l’envie'); });
await check('envies : dit quand l’envoi des notifications n’est pas réglé', async () => {
  const warning = page.locator('#alerts .error', { hasText: 'Aucune notification n’est envoyée' });
  await go('#/envies');
  await page.locator('#alerts .box').waitFor();
  expect(await warning.count() === 0, 'avertissement alors que l’envoi est réglé');
  const config = await readFile(join(siteDir, 'config.js'), 'utf8');
  await page.route('**/config.js', (route) => route.fulfill({ contentType: 'text/javascript', body: config.replace('ALERTS_READY = true', 'ALERTS_READY = false') }));
  await page.reload();
  await warning.waitFor({ timeout: 8000 });
  await page.unroute('**/config.js');
  await page.reload();
});
await check('live : capture d’écran affichée avec son cadre, réduit par le coin', async () => {
  await go('#/live');
  await page.setInputFiles('#file', join(siteDir, 'icons/icon-512.png'));
  await page.locator('#stage:not([hidden])').waitFor();
  const stage = await page.locator('#stage').boundingBox(), guide = () => page.locator('#guide').boundingBox();
  expect((await guide()).width > stage.width * 0.95, 'le cadre ne couvre pas toute l’image');
  await page.mouse.move(stage.x + stage.width - 4, stage.y + stage.height - 4); await page.mouse.down();
  await page.mouse.move(stage.x + stage.width * 0.6, stage.y + stage.height * 0.5); await page.mouse.up();
  const g = await guide();
  expect(Math.abs(g.width / stage.width - 0.6) < 0.05 && Math.abs(g.height / stage.height - 0.5) < 0.05, `cadre de ${g.width} × ${g.height} dans ${stage.width} × ${stage.height}`);
  expect(await page.locator('.live-card').count() === 0, 'carte reconnue sur une image sans carte');
});
await check('connexion', async () => { await go('#/connexion'); });
await check('connexion refusée : l’e-mail saisi reste, le mot de passe est à refaire', async () => {
  await page.evaluate(() => localStorage.setItem('signedOut', '1'));
  await go('#/accueil'); await go('#/connexion');
  await page.fill('[name=email]', 'ab@example.com'); await page.fill('[name=password]', 'mauvais-mot');
  await page.click('#form [type=submit]'); await page.locator('#form ~ .error').waitFor();
  expect(await page.inputValue('[name=email]') === 'ab@example.com' && await page.inputValue('[name=password]') === '', 'e-mail perdu, ou mot de passe gardé');
  expect(await page.evaluate(() => document.activeElement?.name) === 'password', 'le mot de passe n’est pas prêt à être retapé');
  await page.click('#swap');
  expect(await page.inputValue('[name=email]') === 'ab@example.com', 'e-mail perdu en changeant de formulaire');
  await page.evaluate(() => localStorage.removeItem('signedOut'));
});

await check('ajouter des cartes : dernière extension, ajout en un geste, « Annuler »', async () => {
  await go('#/accueil'); await page.click('.quick a[href="#/ajout"]'); await page.waitForTimeout(1500);
  expect(hash().startsWith('#/extension/'), `redirigé vers ${hash()}`);
  const size = () => page.evaluate(() => window.__store.holdings.size), before = await size(), here = hash();
  const tile = page.locator('.grid .tile.pick:not(.owned)').first();
  const box = await tile.locator('.act.own').boundingBox();
  expect(box.width >= 44 && box.height >= 44, `bouton trop petit : ${box.width} × ${box.height}`);
  await tile.locator('.act.own').click(); await page.waitForTimeout(300);
  expect(await size() === before + 1, 'carte non ajoutée');
  expect(hash() === here, 'le bouton a ouvert la fiche');
  await page.click('.toast button'); await page.waitForTimeout(300);
  expect(await size() === before && await page.locator('.toast').count() === 0, 'ajout non annulé');
});

await check('en-tête d’extension : compteurs par rareté, qui filtrent et suivent les ajouts', async () => {
  const set = Object.keys(catalog.sets).find((s) => ['AR', 'SAR'].every((r) => catalog.cards.some((c) => c.s === s && c.r === r)));
  const total = catalog.cards.filter((c) => c.s === set && c.r === 'SAR').length;
  await go(`#/extension/${encodeURIComponent(set)}`);
  const chip = page.locator('[data-group=rarity] [data-value=SAR]'), counted = async () => Number((await chip.locator('.n').innerText()).split('/')[0]);
  await chip.click(); await page.waitForTimeout(200);
  expect(await page.locator('.grid .tile').count() === total, 'filtre par rareté');
  const before = await counted();
  await page.locator('.grid .tile:not(.owned) .act.own').first().click(); await page.waitForTimeout(200);
  expect(await counted() === before + 1, 'compteur non mis à jour');
  await page.click('.toast button'); await page.waitForTimeout(200);
  expect(await counted() === before, 'compteur après « Annuler »');
  await page.click('[data-group=rarity] [data-value=all]');
});

await check('boutons des vignettes : les images déjà affichées restent en place', async () => {
  // Une image retirée puis remise, ou recréée, disparaît un instant à l'écran : aucune ne doit bouger.
  const watch = () => page.evaluate(() => {
    window.__moved = 0;
    window.__watch?.disconnect();
    window.__watch = new MutationObserver((records) => {
      for (const { removedNodes, addedNodes } of records) {
        // Le chargement différé peut finir pendant le clic. imgFallback remplace
        // alors une image inaccessible par son libellé, sans déplacer la vignette.
        if (removedNodes.length === 1 && addedNodes.length === 1 &&
            removedNodes[0].matches?.('img') && addedNodes[0].matches?.('.noimg')) continue;
        for (const n of [...removedNodes, ...addedNodes]) {
          if (n.nodeType === 1 && (n.matches('img, .noimg') || n.querySelector('img, .noimg'))) window.__moved += 1;
        }
      }
    });
    window.__watch.observe(document.querySelector('#view'), { childList: true, subtree: true });
  });
  const still = async (what) => { await page.waitForTimeout(300); const n = await page.evaluate(() => window.__moved); expect(n === 0, `${what} : ${n} images recréées ou déplacées`); };
  const open = async (hash) => { await go(hash); await page.waitForTimeout(1000); await watch(); }; // images introuvables ici : replis déjà posés
  await open(`#/extension/${encodeURIComponent(someSet)}`);
  const id = await page.locator('.grid .tile.pick:not(.owned) .acts').first().getAttribute('data-of');
  const tile = page.locator('.grid .tile', { has: page.locator(`.acts[data-of="${id}"]`) });
  const qty = () => page.evaluate((id) => window.__store.holdings.get(Number(id))?.qty ?? 0, id);
  await tile.locator('.act.own').click(); await still('ajout');
  expect(await qty() === 1 && await tile.evaluate((t) => t.classList.contains('owned')), 'carte non ajoutée');
  await tile.locator('.act.own').click(); // déjà possédée : la feuille règle la quantité
  await page.click('dialog.sheet [data-act=plus]'); await page.waitForTimeout(200);
  await page.click('dialog.sheet button.btn[data-close]'); await still('quantité dans la feuille');
  expect(await qty() === 2 && await tile.locator('.act.own').innerText() === '×2', 'quantité après la feuille');
  await page.evaluate((id) => window.__store.holdings.delete(Number(id)), id);
  // Filtre « Manquantes » : seule la carte ajoutée quitte la grille.
  await open(`#/extension/${encodeURIComponent(someSet)}`); await page.reload(); await page.waitForTimeout(1500);
  const saved = await page.evaluate(() => localStorage.getItem('set'));
  try {
    await page.click('details.filters summary'); await page.click('[data-group=show] [data-value=missing]');
    await page.locator('.grid .tile.owned').first().waitFor({ state: 'detached' });
    const count = await page.locator('.grid .tile').count();
    await tile.scrollIntoViewIfNeeded();
    await watch(); await tile.locator('.act.own').click(); await tile.waitFor({ state: 'detached' });
    expect(await page.locator('.grid .tile').count() === count - 1 && await tile.count() === 0, 'la carte ajoutée reste dans les manquantes');
    expect(await page.evaluate(() => window.__moved) === 1, 'les autres cartes ont été recréées');
    await page.click('.toast button'); await page.waitForTimeout(300);
    expect(await tile.count() === 1, '« Annuler » ne la ramène pas');
    await page.click('[data-group=show] [data-value=all]');
  } finally {
    await page.evaluate((value) => value === null ? localStorage.removeItem('set') : localStorage.setItem('set', value), saved);
  }
  // Album : même grille.
  await go('#/album');
  if (await page.locator('details.setgroup[open]').count() === 0) await page.locator('details.setgroup summary').first().click();
  await page.waitForTimeout(1000); await watch();
  const other = page.locator('details.setgroup[open] .tile.pick:not(.owned) .acts').first(), otherId = await other.getAttribute('data-of');
  // Les comptes, en tête et de l'extension, suivent chaque geste, et sont ceux d'un écran redessiné.
  const counts = async () => { const group = page.locator('details.setgroup', { has: page.locator(`.acts[data-of="${otherId}"]`) }); return [await page.innerText('#progress'), await group.locator('summary').innerText()].join(' | '); };
  const number = (text) => text.match(/· (\d+) possédées.*?(\d+)\/\d+/s).slice(1).map(Number), start = await counts();
  await other.locator('.act.own').click(); await still('ajout dans l’album');
  expect(await page.locator(`.tile.owned .acts[data-of="${otherId}"]`).count() === 1, 'carte non ajoutée dans l’album');
  const added = await counts();
  expect(number(added).every((n, i) => n === number(start)[i] + 1), `comptes de l’album : ${start} puis ${added}`);
  await go('#/envies'); await go('#/album');
  expect(await counts() === added, `comptes après redessin : ${await counts()} au lieu de ${added}`);
  await page.locator(`.acts[data-of="${otherId}"] .act.own`).click(); await page.click('dialog.sheet [data-act=minus]'); await page.waitForTimeout(200);
  await page.click('dialog.sheet button.btn[data-close]'); await page.waitForTimeout(500);
  expect(await counts() === start, 'comptes après retrait');
  // « Annuler » les remet aussi, et le filtre « Manquantes » retire la carte ajoutée.
  await page.locator(`.acts[data-of="${otherId}"] .act.own`).click(); await page.click('.toast button'); await page.waitForTimeout(200);
  expect(await counts() === start, 'comptes après « Annuler »');
  await page.click('details.filters summary'); await page.click('[data-group=show] [data-value=missing]'); await page.waitForTimeout(300);
  await page.locator(`.acts[data-of="${otherId}"] .act.own`).click(); await page.waitForTimeout(300);
  expect(await page.locator(`.acts[data-of="${otherId}"]`).count() === 0, 'la carte ajoutée reste dans les manquantes de l’album');
  await page.click('.toast button'); await page.waitForTimeout(200);
  await page.click('[data-group=show] [data-value=all]'); await page.waitForTimeout(200);
  await page.evaluate(() => window.__watch.disconnect());
});

await check('envie depuis une liste : retirée puis annulée, le prix cible revient', async () => {
  await go('#/envies');
  const id = await page.evaluate(() => [...window.__store.wishes.keys()][0]);
  const wish = () => page.evaluate((id) => window.__store.wishes.get(id) ?? null, id), before = await wish();
  const star = page.locator(`.acts[data-of="${id}"] .act.wish`);
  await star.click(); await page.waitForTimeout(200);
  expect(await wish() === null && await star.getAttribute('aria-pressed') === 'false', 'envie non retirée');
  await page.click('.toast button'); await page.waitForTimeout(200);
  expect((await wish())?.target_cents === before.target_cents, `prix cible perdu : ${JSON.stringify(await wish())}`);
  // Sans « Annuler » : l'étoile touchée une seconde fois rend aussi le prix cible, et ne le perd pas si on se ravise encore.
  await star.click(); await star.click(); await page.waitForTimeout(200);
  expect((await wish())?.target_cents === before.target_cents, `prix cible perdu en touchant deux fois l'étoile : ${JSON.stringify(await wish())}`);
  expect(/remise dans vos envies, cible/.test(await page.locator('.toast').innerText()), 'le message ne dit pas que la cible est remise');
  await page.click('.toast button'); await page.waitForTimeout(200);
  expect(await wish() === null, 'ajout non annulé');
  await star.click(); await page.waitForTimeout(200);
  expect((await wish())?.target_cents === before.target_cents, `prix cible perdu après « Annuler » : ${JSON.stringify(await wish())}`);
});

await check('recherche : recherches et cartes récentes, effacées à la demande', async () => {
  await go('#/recherche'); await page.fill('#q', `${someCard.s} ${someCard.n}`); await page.waitForTimeout(200);
  await page.locator('#results .row').first().click(); await page.waitForTimeout(800);
  const opened = hash();
  expect(opened.startsWith('#/carte/'), 'fiche non ouverte');
  await page.click('#back'); await page.locator('#q').waitFor(); await page.fill('#q', '');
  expect(await page.locator('.strip .tile').first().getAttribute('href') === opened, 'carte ouverte absente des récentes');
  await page.locator('[data-group=again] .chip').first().click();
  expect(await page.inputValue('#q') === `${someCard.s} ${someCard.n}` && await page.locator('#results .row').count() > 0, 'recherche non relancée');
  await page.fill('#q', ''); await page.click('#forget');
  expect(await page.locator('[data-group=again], .strip').count() === 0, 'historique non effacé');
});

await check('fiche : prix et date d’achat repliés, résumés une fois enregistrés', async () => {
  const id = await page.evaluate(() => [...window.__store.holdings.keys()][1]);
  await go(`#/carte/${id}`);
  const summary = page.locator('#buying summary');
  await summary.waitFor();
  expect(!await page.locator('#paid').isVisible() && (await summary.innerText()).includes('+ Prix, date d’achat'), 'achat non replié');
  await summary.click(); await page.fill('#paid', '3'); await page.click('[data-act=plus]'); await page.waitForTimeout(200);
  expect(await page.inputValue('#paid') === '3' && await page.locator('#paid').isVisible(), 'saisie perdue ou repliée par +');
  await page.click('[data-act=purchase]'); await page.waitForTimeout(200);
  expect(!await page.locator('#paid').isVisible() && /Payé 3,00/.test(await summary.innerText()), `résumé : ${await summary.innerText()}`);
});
await check('fiche : une ancienne référence Cardmarket ouvre la carte qui la remplace ; l’écart à la médiane est dit sans signe', async () => {
  const found = await page.evaluate(async () => {
    const { loadCatalog, loadSnapshot } = await import('./lib/data.js');
    const [catalog, snapshot] = [await loadCatalog(), await loadSnapshot()];
    const [old, now] = Object.entries(catalog.aliases ?? {})[0] ?? [1, catalog.cards[0].id];
    (catalog.aliases ??= {})[old] = now;
    snapshot.cards[now] = [100, 100, 100, 100, 120, null, null, 30, -25.6];
    return { old, number: catalog.byId.get(now).n };
  });
  const back = new URL(page.url()).hash;
  await go(`#/carte/${found.old}`);
  const text = (await page.locator('.card-head').innerText()).replace(/\s/g, ' ');
  expect(text.includes(found.number) && text.includes(' 25,6 % sous la médiane') && !text.includes('−25,6'), `fiche : ${text}`);
  await go(back);
  await page.locator('#buying summary').waitFor();
});
await check('collection et envies : une ancienne référence est remplacée en un toucher', async () => {
  const back = new URL(page.url()).hash;
  const ids = await page.evaluate(async () => {
    const catalog = await (await import('./lib/data.js')).loadCatalog(), { holdings, wishes } = window.__store;
    const now = catalog.cards.find((c) => !holdings.has(c.id) && !wishes.has(c.id)).id;
    (catalog.aliases ??= {})[2] = now;
    holdings.set(2, { id_product: 2, qty: 2, paid_cents: 700, bought_on: null }); wishes.set(2, { id_product: 2, target_cents: 300 });
    return { now };
  });
  for (const [hash, what, expected] of [['#/collection', 'holdings', { qty: 2, paid_cents: 700 }], ['#/envies', 'wishes', { target_cents: 300 }]]) {
    await go(hash);
    await page.click('#stale-fix'); await page.locator('#stale-fix').waitFor({ state: 'detached' });
    const [old, row] = await page.evaluate(([what, now]) => [window.__store[what].has(2), window.__store[what].get(now)], [what, ids.now]);
    expect(!old && Object.entries(expected).every(([k, v]) => row?.[k] === v), `${what} : ${old} ${JSON.stringify(row)}`);
    await page.evaluate(([what, now]) => window.__store[what].delete(now), [what, ids.now]);
  }
  await go(back);
  await page.locator('#buying summary').waitFor();
});
await check('fiche : un montant ou une date illisible est refusé, sans effacer ce qui est enregistré', async () => {
  const bought = page.locator('#bought'), saved = () => page.evaluate(() => JSON.stringify([...window.__store.holdings.values()][1]));
  await page.click('#buying summary');
  const before = await saved();
  await page.locator('#paid').press('End'); await page.keyboard.type('e'); // « 3.00e » : le champ se dit vide
  await page.click('[data-act=purchase]'); await page.waitForTimeout(200);
  expect(await saved() === before && /montant positif/.test(await page.locator('#mine .error').innerText()), `prix illisible enregistré : ${await saved()}`);
  expect(await page.inputValue('#paid') === '3.00' && await page.locator('#paid').isVisible(), 'prix enregistré pas remis');
  await bought.focus(); await page.keyboard.type('12'); // l'année manque
  await page.click('[data-act=purchase]'); await page.waitForTimeout(200);
  expect(await saved() === before && /incomplète/.test(await page.locator('#mine .error').innerText()), `date incomplète enregistrée : ${await saved()}`);
  await page.click('#buying summary');
});

await check('retour arrière au même endroit de la liste, puis bouton retour', async () => {
  await go('#/accueil'); await page.click('.quick a[href="#/extensions"]'); await page.waitForTimeout(800);
  await page.click('#list .row >> nth=0'); await page.waitForTimeout(1200);
  await page.mouse.wheel(0, 1500);
  // Le défilement à la molette est amorti : attendre qu'il soit fini.
  let y = -1;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    const now = await page.evaluate(() => Math.round(scrollY));
    if (now === y) break;
    y = now;
  }
  expect(y > 0, 'la liste n’a pas défilé');
  // Ce que voit l'utilisateur : la carte au milieu de l'écran. Au retour, ce doit être la même.
  // La vignette la plus proche du centre (le centre exact peut tomber dans l'espace entre deux vignettes).
  const middle = () => page.evaluate(() => {
    let best = null, bestDist = Infinity;
    for (const tile of document.querySelectorAll('a.tile')) {
      const r = tile.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) continue;
      const d = Math.hypot(r.left + r.width / 2 - innerWidth / 2, r.top + r.height / 2 - innerHeight / 2);
      if (d < bestDist) { bestDist = d; best = tile.getAttribute('href'); }
    }
    return best;
  });
  const seen = await middle();
  expect(seen, 'aucune vignette au milieu de l’écran');
  // Toucher une vignette visible, sans que le test fasse défiler la page.
  const boxes = await page.locator('.grid a.tile').evaluateAll((tiles) => tiles.map((t) => t.getBoundingClientRect().toJSON()));
  const target = boxes.find((b) => b.top > 120 && b.bottom < 700);
  expect(target, 'aucune vignette visible');
  await page.mouse.click(target.left + target.width / 2, target.top + target.height / 2); await page.waitForTimeout(1000);
  expect(hash().startsWith('#/carte/'), 'fiche non ouverte');
  await page.click('#back'); await page.waitForTimeout(1200);
  expect(hash().startsWith('#/extension/'), `retour vers ${hash()}`);
  const after = await middle();
  expect(after === seen, `pas au même endroit de la liste (avant : ${seen} au milieu de l’écran, au retour : ${after})`);
  await page.click('#back'); await page.waitForTimeout(800);
  expect(hash() === '#/extensions', `second retour vers ${hash()}`);
});

await check('cartes possédées et envies signalées dans le marché et la recherche', async () => {
  const owned = await page.evaluate(() => [...window.__store.holdings.keys()]);
  await go('#/recherche'); await page.fill('#q', someSet); await page.waitForTimeout(200);
  const ids = await page.locator('#results .row').evaluateAll((rows) => rows.map((r) => Number(r.getAttribute('href').split('/').pop())));
  const mine = ids.filter((id) => owned.includes(id));
  if (mine.length) expect(await page.locator(`#results .row[href="#/carte/${mine[0]}"] .act.own.on`).count() === 1, 'carte possédée non signalée');
  const other = ids.find((id) => !owned.includes(id));
  if (other) expect(await page.locator(`#results .row[href="#/carte/${other}"] .act.own.on`).count() === 0, 'carte non possédée signalée');
  await go('#/envies');
  expect(await page.locator('#view .row .act.wish.on').count() === await page.locator('#view .row').count(), 'envie sans son étoile');
});

await check('appui long sur une carte : ajout rapide sans ouvrir la fiche', async () => {
  await go(`#/extension/${encodeURIComponent(someSet)}`);
  const owned = await page.evaluate(() => [...window.__store.holdings.keys()]);
  const tiles = page.locator('.grid .tile');
  let index = 0;
  for (const id of await tiles.evaluateAll((ts) => ts.map((t) => Number((t.dataset.id ?? t.getAttribute('href')).split('/').pop())))) {
    if (!owned.includes(id)) break;
    index += 1;
  }
  const tile = tiles.nth(index);
  await tile.scrollIntoViewIfNeeded();
  const box = await tile.boundingBox();
  const before = hash();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up();
  await page.waitForTimeout(300);
  expect(hash() === before, `la fiche s’est ouverte (${hash()})`);
  expect(await page.locator('dialog.sheet[open]').count() === 1, 'feuille d’ajout rapide absente');
  const size = await page.evaluate(() => window.__store.holdings.size);
  await page.click('dialog.sheet [data-act=plus]'); await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__store.holdings.size) === size + 1, 'exemplaire non ajouté');
  await page.click('dialog.sheet button.btn[data-close]'); await page.waitForTimeout(800);
  expect(await page.locator('dialog.sheet').count() === 0, 'feuille non refermée');
  expect(await page.locator('.grid .tile.owned').count() > 0, 'écran non redessiné');
});

await check('fiche : passer à la carte suivante puis précédente, « Retour » ramène à la liste', async () => {
  await go('#/recherche'); await page.fill('#q', someSet); await page.waitForTimeout(200);
  const hrefs = await page.locator('#results .row').evaluateAll((rows) => rows.slice(0, 3).map((r) => r.getAttribute('href')));
  expect(hrefs.length === 3, 'pas assez de résultats');
  await page.click(`#results .row[href="${hrefs[0]}"]`); await page.waitForTimeout(1000);
  expect(await page.locator('.cardnav').count() === 1, 'barre de navigation absente');
  await page.click('.cardnav [data-nav=next]'); await page.waitForTimeout(1000);
  expect(hash() === hrefs[1], `carte suivante : ${hash()} au lieu de ${hrefs[1]}`);
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(1000);
  expect(hash() === hrefs[2], `flèche du clavier : ${hash()} au lieu de ${hrefs[2]}`);
  await page.click('.cardnav [data-nav=prev]'); await page.waitForTimeout(1000);
  expect(hash() === hrefs[1], `carte précédente : ${hash()}`);
  await page.click('#back'); await page.waitForTimeout(1000);
  expect(hash() === '#/recherche', `retour vers ${hash()}`);
});

await check('scanner en rafale : la pile s’affiche et s’ajoute d’un coup', async () => {
  const ids = catalog.cards.filter((c) => c.s === someSet).slice(-2).map((c) => c.id);
  await page.evaluate((ids) => {
    localStorage.setItem('scan', JSON.stringify({ mode: 'burst' }));
    localStorage.setItem('carnet:scanpile', JSON.stringify([{ id: ids[0], qty: 2, others: [] }, { id: ids[1], qty: 1, others: [] }]));
  }, ids);
  await go('#/scan'); await page.waitForTimeout(500);
  expect((await page.locator('#modes .chip.on').innerText()) === 'En rafale', 'mode rafale non retenu');
  expect(await page.locator('.pile-row').count() === 2, 'pile non affichée');
  expect((await page.locator('.pile-head').innerText()).includes('3 cartes'), 'total de la pile');
  await page.click('.pile-row >> nth=1 >> [data-act=more]');
  expect((await page.locator('.pile-head').innerText()).includes('4 cartes'), '+ dans la pile');
  // Collection modifiée depuis l'ouverture du scanner (ajout rapide, autre appareil) : la pile s'ajoute à la quantité actuelle.
  await page.evaluate((id) => { window.__store.holdings.set(id, { paid_cents: null, bought_on: null, ...window.__store.holdings.get(id), id_product: id, qty: 5 }); }, ids[0]);
  const before = await page.evaluate((ids) => ids.map((id) => window.__store.holdings.get(id)?.qty ?? 0), ids);
  await page.click('[data-act=clear]');
  expect(await page.locator('.pile-row').count() === 0, 'pile non vidée');
  await page.click('.toast button');
  expect(await page.locator('.pile-row').count() === 2, '« Annuler » ne rend pas la pile');
  await page.click('[data-act=addall]'); await page.waitForTimeout(300);
  const after = await page.evaluate((ids) => ids.map((id) => window.__store.holdings.get(id)?.qty ?? 0), ids);
  expect(after[0] === before[0] + 2 && after[1] === before[1] + 2, `quantités : ${before} → ${after}`);
  expect(await page.locator('.pile-row').count() === 0, 'pile non vidée');
  await page.click('#modes [data-value=one]');
});

await check('filtres : possédées, prix maximum, tri de la recherche', async () => {
  const owned = await page.evaluate(() => [...window.__store.holdings.keys()]);
  const rowIds = () => page.locator('#results .row').evaluateAll((rows) => rows.map((r) => Number(r.getAttribute('href').split('/').pop())));
  const prices = () => page.locator('#results .row .price').evaluateAll((els) => els.map((e) => Number(e.firstChild.textContent.replace(/[^\d,]/g, '').replace(',', '.'))));
  await go('#/recherche'); await page.fill('#q', someSet); await page.waitForTimeout(200);
  await page.click('details.filters summary');
  await page.click('[data-group=own] [data-value=owned]'); await page.waitForTimeout(200);
  const mine = await rowIds();
  expect(mine.every((id) => owned.includes(id)), `carte non possédée affichée : ${mine}`);
  await page.click('[data-group=own] [data-value=missing]'); await page.waitForTimeout(200);
  expect((await rowIds()).every((id) => !owned.includes(id)), 'carte possédée affichée dans « Non possédées »');
  await page.click('[data-group=own] [data-value=all]');
  await page.click('[data-group=sort] [data-value=desc]'); await page.waitForTimeout(200);
  const desc = (await prices()).filter((p) => !Number.isNaN(p) && p > 0);
  expect(desc.length > 1 && desc.every((p, i) => !i || p <= desc[i - 1]), `tri par prix décroissant : ${desc.slice(0, 5)}`);
  await page.click('[data-group=max] [data-value="20"]'); await page.waitForTimeout(200);
  expect((await prices()).every((p) => p <= 20), 'prix au-dessus du maximum');
  await page.click('[data-group=max] [data-value="0"]'); await page.click('[data-group=sort] [data-value=relevance]');
  await go('#/marche'); await page.click('details.filters summary');
  await page.click('[data-group=max] [data-value="20"]'); await page.waitForTimeout(200);
  const market = await page.locator('#view .row .price').evaluateAll((els) => els.map((e) => Number(e.firstChild.textContent.replace(/[^\d,]/g, '').replace(',', '.'))));
  expect(market.every((p) => p <= 20), `marché : prix au-dessus du maximum (${market.find((p) => p > 20)})`);
  expect(await page.locator('[data-group=own] .chip').count() === 3, 'filtre « Ma collection » absent du marché');
  await page.click('[data-group=max] [data-value="0"]');
});

await check('apparence : mode jour, gardé au rechargement, puis retour au réglage de l’appareil', async () => {
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  await go('#/connexion');
  await page.click('[data-theme-choice="light"]'); await page.waitForTimeout(300);
  expect(await theme() === 'light', 'le mode jour ne s’applique pas');
  await page.reload(); await page.waitForTimeout(500);
  expect(await theme() === 'light', 'le mode jour est perdu au rechargement');
  expect(await page.locator('[data-theme-choice="light"]').getAttribute('aria-checked') === 'true', 'le choix « Jour » n’est pas coché');
  await page.click('[data-theme-choice="dark"]'); await page.waitForTimeout(300);
  expect(await theme() === 'dark', 'le mode nuit ne s’applique pas');
  await page.click('[data-theme-choice="auto"]'); await page.waitForTimeout(300);
  const device = await page.evaluate(() => (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  expect(await theme() === device, 'le réglage « Auto » ne suit pas l’appareil');
});

await check('live et bulle : une carte ajoutée pendant le live devient « possédée »', async () => {
  const visitor = await browser.newContext({ viewport: { width: 400, height: 860 }, serviceWorkers: 'block' });
  await visitor.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await visitor.route('**/lib/store.js', (route) => route.fulfill({ path: fakeStore, contentType: 'text/javascript' }));
  // La reconnaissance est remplacée : `__show(id)` montre une carte à la bulle, `__card` est celle trouvée dans une capture.
  await visitor.route(/\/lib\/live\.js$/, (route) => route.fulfill({ contentType: 'text/javascript', body: `export * from './live.js?real';
    export const createLiveTracker = () => ({ reset() {}, push: () => ({ id: window.__card, others: [] }) });
    export const followLive = ({ onHit }) => { window.__show = (id) => onHit({ id, others: [], ms: 500, tries: 1 }); return new Promise(() => {}); };` }));
  await visitor.route(/\/lib\/live-analyzer\.js$/, (route) => route.fulfill({ contentType: 'text/javascript', body: `export * from './live-analyzer.js?real';
    export const acquireLiveAnalyzer = () => ({ liveReady: true, deepReady: true, fineOnly: false, whenLive: async () => true, whenDeep: async () => true, live: async () => [], recognise: async () => [] });
    export const releaseLiveAnalyzer = () => {};` }));
  await visitor.addInitScript(() => { const now = performance.now.bind(performance); window.__later = 0; performance.now = () => now() + window.__later; });
  const tab = await visitor.newPage(), problems = [];
  tab.on('pageerror', (err) => problems.push(err.message));
  const [first, second] = catalog.cards.filter((c) => c.r === 'AR').slice(10, 12).map((c) => c.id);
  const add = () => tab.evaluate((id) => { window.__store.holdings.set(id, { id_product: id, qty: 2 }); window.__later += 61000; }, first);

  await tab.goto(`${base}#/bulle`);
  await tab.waitForFunction(() => document.title === 'carnet-bulle-prete');
  await tab.evaluate(() => { const { port1 } = new MessageChannel(); window.postMessage('carnet', '*', [port1]); });
  await tab.waitForFunction(() => window.__show);
  await tab.evaluate((id) => window.__show(id), first);
  expect(await tab.locator('.own').innerText() === 'Pas possédée', 'bulle : carte pas encore ajoutée');
  await add();
  await tab.evaluate((id) => window.__show(id), second);
  await tab.evaluate((id) => window.__show(id), first);
  await tab.locator('.own.yes', { hasText: 'Possédée ×2' }).waitFor({ timeout: 5000 });

  await tab.goto('about:blank');
  await tab.goto(`${base}#/live`);
  await tab.locator('#file').waitFor({ state: 'attached' });
  await tab.evaluate((id) => { window.__card = id; }, first);
  await tab.setInputFiles('#file', join(siteDir, 'icons/icon-512.png'));
  await tab.locator('#own', { hasText: 'Vous ne l’avez pas' }).waitFor({ timeout: 5000 });
  await add();
  await tab.setInputFiles('#file', []); await tab.setInputFiles('#file', join(siteDir, 'icons/icon-512.png'));
  await tab.locator('#own', { hasText: 'Vous l’avez ×2' }).waitFor({ timeout: 5000 });
  expect(await tab.locator('#seen .mine.own').count() === 1, 'live : pastille « possédée » absente de la liste');
  expect(!problems.length, `erreur JavaScript : ${problems.join(' | ')}`);
  await visitor.close();
});

// Caméra factice (une couleur par carte) et reconnaissance remplacée : la carte trouvée est celle de la couleur filmée.
async function scannerPage() {
  const visitor = await browser.newContext({ viewport: { width: 400, height: 860 }, serviceWorkers: 'block' });
  await visitor.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await visitor.route('**/lib/store.js', (route) => route.fulfill({ path: fakeStore, contentType: 'text/javascript' }));
  await visitor.route('**/data/fingerprints.bin', (route) => route.fulfill({ body: Buffer.alloc(42) }));
  await visitor.route(/\/lib\/analyzer\.js$/, (route) => route.fulfill({ contentType: 'text/javascript', body: `
    const look = async (rgba, width, height) => {
      const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
      const k = rgba[at] > 128 ? 0 : rgba[at + 2] > 128 ? 1 : -1; // rouge : 1re carte, bleu : 2e, noir : rien
      const top = k < 0 ? [] : [{ id: window.__ids[k], distance: 20 }, ...window.__ids.slice(2).map((id) => ({ id, distance: 130 }))];
      return { hash: new Uint8Array(38).fill([0, 255, 0x55][k < 0 ? 2 : k]), top, pose: { turn: 0, tilt: 0 }, glare: 0, width, height, contour: null, seen: null };
    };
    // vert : une carte que seul le renfort (détecteur du live) reconnaît
    const live = async (rgba, width, height) => {
      const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4, box = [[60, 90], [310, 90], [310, 440], [60, 440]];
      return rgba[at + 1] > 100 && rgba[at] < 100 && rgba[at + 2] < 100 ? [{ quad: box, cards: [{ id: window.__ids[5], distance: 40 }] }] : [];
    };
    export const createAnalyzer = () => ({ liveReady: true, live, close() {} });
    export const acquireAnalyzer = () => ({ threaded: true, bitmaps: false, deepReady: false, look, photo: look, reset() {} });
    export const releaseAnalyzer = () => {};` }));
  const ids = catalog.cards.filter((c) => c.r === 'AR').slice(20, 28).map((c) => c.id);
  await visitor.addInitScript((ids) => {
    window.__ids = ids;
    window.__scene = 'black';
    window.__cameras = 0;
    window.__busy = 0; // nombre d'ouvertures à refuser (caméra prise par une autre application)
    navigator.mediaDevices.getUserMedia = async () => {
      window.__cameras += 1;
      if (window.__busy-- > 0) throw new DOMException('Could not start video source', 'NotReadableError');
      const canvas = Object.assign(document.createElement('canvas'), { width: 630, height: 880 });
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(30);
      let n = 0;
      const timer = setInterval(() => { ctx.fillStyle = window.__scene; ctx.fillRect(0, 0, 630, 880); ctx.fillStyle = n++ % 2 ? '#111' : '#222'; ctx.fillRect(0, 0, 4, 4); }, 33);
      window.__cut = () => { clearInterval(timer); for (const t of stream.getTracks()) { t.stop(); t.dispatchEvent(new Event('ended')); } }; // caméra reprise par le téléphone
      window.__freeze = () => clearInterval(timer); // plus d'image, sans que la page soit prévenue
      return stream;
    };
    // Lecture du numéro : lente ; `__reading` est la lecture en cours, dont l'essai peut choisir le texte.
    window.Tesseract = { createWorker: async () => ({ setParameters: async () => {}, recognize: async () => { const mine = window.__reading = { text: window.__text ?? '' }; await new Promise((r) => setTimeout(r, 1500)); if (window.__reading === mine) window.__reading = null; return { data: { text: mine.text } }; } }) };
  }, ids);
  const tab = await visitor.newPage(), problems = [];
  tab.on('pageerror', (err) => problems.push(err.message));
  await tab.goto(`${base}#/scan`);
  await tab.locator('#pill', { hasText: 'Recherche d’une carte' }).waitFor({ timeout: 5000 });
  const scene = (color) => tab.evaluate((c) => { window.__scene = c; }, color);
  const shown = (k, timeout = 6000) => tab.locator(`#result a.row[href="#/carte/${ids[k]}"]`).waitFor({ timeout });
  const again = () => tab.click('[data-act=again]');
  const done = async () => { expect(!problems.length, `erreur JavaScript : ${problems.join(' | ')}`); await visitor.close(); };
  return { tab, ids, scene, shown, again, done };
}

await check('scan unitaire : la carte déjà affichée, restée devant la caméra, ne bloque pas la suivante', async () => {
  const { tab, scene, shown, again, done } = await scannerPage();
  await scene('red'); await shown(0);
  await again(); await tab.waitForTimeout(2500);
  expect(await tab.locator('[data-act=again]').count() === 0, 'la même carte est reprise aussitôt');
  await scene('blue'); await shown(1);
  await scene('black'); await tab.click('#frame'); await tab.waitForTimeout(2500); // l'image figée se touche aussi
  await scene('blue'); await shown(1); // carte retirée puis représentée : reconnue de nouveau
  await done();
});

await check('scan unitaire : une lecture commencée sur la carte précédente ne la ramène pas', async () => {
  const { tab, ids, scene, shown, again, done } = await scannerPage();
  const card = catalog.cards.find((c) => c.id === ids[0]);
  await tab.waitForFunction(() => window.__reading);
  await tab.waitForFunction(() => !window.__reading, null, { polling: 20 });
  await tab.waitForFunction(() => window.__reading, null, { polling: 20 }); // une lecture vient de commencer
  await tab.evaluate((text) => { window.__reading.text = text; }, `${card.s} ${card.n}/${catalog.sets[card.s].official}`);
  await scene('red'); await shown(0);
  await scene('black'); await again(); await tab.waitForTimeout(3000);
  expect(await tab.locator('[data-act=again]').count() === 0, 'la carte précédente est revenue');
  await done();
});

for (const [what, how] of [['coupée', '__cut'], ['figée', '__freeze']]) {
  await check(`scan unitaire : caméra ${what} pendant l’affichage d’une carte, relancée pour la suivante`, async () => {
    const { tab, scene, shown, again, done } = await scannerPage();
    await scene('red'); await shown(0);
    await tab.evaluate((how) => window[how](), how);
    await scene('blue'); await again(); await shown(1, 10000);
    expect(await tab.evaluate(() => window.__cameras) === 2, 'caméra non relancée une seule fois');
    await done();
  });
}

await check('scan unitaire : caméra figée pendant la recherche, sans aucun geste', async () => {
  const { tab, scene, shown, done } = await scannerPage();
  await tab.evaluate(() => { window.__freeze(); window.__busy = 1; });
  await tab.locator('#pill', { hasText: 'Caméra occupée' }).waitFor({ timeout: 6000 });
  await scene('red'); await shown(0, 12000);
  await done();
});

await check('scan unitaire : la caméra filme toujours pendant qu’une carte est affichée', async () => {
  const { tab, scene, shown, again, done } = await scannerPage();
  await scene('red'); await shown(0);
  expect(await tab.locator('#still').isVisible(), 'image de la carte non figée');
  expect(!await tab.evaluate(() => document.querySelector('#video').paused), 'caméra en pause');
  await tab.waitForTimeout(3500);
  await scene('blue'); await again(); await shown(1, 1500);
  expect(await tab.evaluate(() => window.__cameras) === 1, 'caméra rouverte sans raison');
  await done();
});

await check('scan unitaire : carte que seul le renfort reconnaît, puis la même encore devant la caméra', async () => {
  const { tab, ids, scene, shown, again, done } = await scannerPage();
  await scene('green');
  await shown(5);
  await again();
  await tab.waitForTimeout(4000); // au-delà du délai où elle semble avoir quitté le cadre
  expect(!await tab.locator(`#result a.row[href="#/carte/${ids[5]}"]`).count(), 'la carte déjà vue est reprise');
  await scene('red');
  await shown(0);
  await done();
});

await check('scan unitaire : photo choisie alors qu’une carte est affichée', async () => {
  const { tab, scene, shown, done } = await scannerPage();
  await scene('red'); await shown(0);
  const photo = (color) => tab.evaluate((color) => { const c = Object.assign(document.createElement('canvas'), { width: 63, height: 88 }); const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 63, 88); return c.toDataURL().split(',')[1]; }, color)
    .then((data) => tab.setInputFiles('#file', { name: 'carte.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }));
  await photo('blue'); await shown(1);
  await scene('black'); await photo('black');
  await tab.locator('.banner', { hasText: 'Photo non reconnue' }).waitFor({ timeout: 8000 });
  await scene('red'); await shown(0); // la caméra a repris
  await done();
});

// Application factice : la page demande les images par son port, comme à ScanActivity ; une couleur par carte.
await check('caméra de l’application : cartes à la suite sans rien toucher, réédition corrigée par le numéro, récapitulatif, ajout', async () => {
  const { tab, ids, done } = await scannerPage();
  await tab.goto(`${base}#/natif`);
  await tab.waitForFunction(() => document.title === 'carnet-scan-pret');
  await tab.evaluate(() => {
    const { port1, port2 } = new MessageChannel();
    window.__sent = [];
    window.__app = port2;
    port2.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      window.__sent.push(m);
      if (m.t !== 'frame') return;
      const c = Object.assign(document.createElement('canvas'), { width: m.w, height: Math.round(m.w * 88 / 63) }), x = c.getContext('2d');
      x.fillStyle = window.__scene; x.fillRect(0, 0, c.width, c.height);
      port2.postMessage(JSON.stringify({ t: 'frame', n: m.n, jpeg: window.__off ? null : c.toDataURL('image/jpeg').split(',')[1], refused: window.__off === 'refused' }));
    };
    window.postMessage('carnet', '*', [port1]);
  });
  const scene = (color) => tab.evaluate((c) => { window.__scene = c; }, color);
  const first = (k, timeout = 5000) => tab.locator(`#strip .native-card:first-child[data-key="${ids[k]}"]`).waitFor({ timeout });
  const count = async () => (await tab.locator('#sum').innerText()).split(' · ')[0];
  await tab.locator('#say', { hasText: 'Présentez une carte' }).waitFor({ timeout: 5000 });
  const panel = await tab.evaluate(() => window.__sent.filter((m) => m.t === 'panel').at(-1));
  expect(panel?.h > 100 && panel.full === false, `hauteur du panneau : ${JSON.stringify(panel)}`);
  await scene('red'); await first(0);
  // numéro d'une autre édition proposée : la carte est corrigée
  const twin = catalog.cards.find((c) => c.id === ids[2]);
  await tab.evaluate((text) => { window.__text = text; }, `${twin.s} ${twin.n}/${catalog.sets[twin.s].official}`);
  await scene('blue'); await first(1); await first(2, 9000);
  await tab.evaluate(() => { window.__text = ''; });
  await tab.waitForTimeout(1200);
  await first(2); // la même image ne ramène pas la première proposition
  await scene('black'); await tab.waitForTimeout(2200);
  await scene('blue'); await tab.waitForTimeout(1500);
  expect(await count() === '2 cartes', `carte représentée comptée deux fois : ${await count()}`);
  await scene('green'); await first(5); // carte que seul le renfort reconnaît
  expect(await tab.evaluate(() => document.querySelector('#low').offsetHeight) === panel.h, 'le panneau change de hauteur avec son contenu');
  // une seule carte ajoutée, puis annulée
  const owned = (k) => tab.evaluate((id) => window.__store.holdings.get(id)?.qty ?? 0, ids[k]);
  await scene('black');
  await tab.click(`[data-act=addone][data-of="${ids[5]}"]`);
  await tab.locator('.toast', { hasText: 'ajoutée à votre collection' }).waitFor({ timeout: 5000 });
  expect(await owned(5) === 1 && await count() === '2 cartes', 'carte seule non ajoutée');
  await tab.click('.toast button'); await tab.locator(`#strip [data-key="${ids[5]}"]`).waitFor({ timeout: 5000 });
  expect(await owned(5) === 0 && await count() === '3 cartes', 'ajout non annulé');
  await tab.click(`[data-act=drop][data-of="${ids[5]}"]`);
  expect(await count() === '2 cartes', 'carte non retirée');
  await tab.click('#strip [data-act=open]');
  await tab.waitForFunction(() => window.__sent.some((m) => m.t === 'open'), null, { timeout: 5000 });
  // récapitulatif : plein écran, replié par la touche Retour ; la caméra n'est plus lue pendant ce temps
  await tab.click('#open');
  await tab.waitForFunction(() => window.__sent.filter((m) => m.t === 'panel').at(-1).full === true, null, { timeout: 5000 }); // annoncé un instant après l'appui
  await tab.waitForTimeout(700);
  const asked = () => tab.evaluate(() => window.__sent.filter((m) => m.t === 'frame').length), before = await asked();
  await tab.waitForTimeout(700);
  expect(await asked() === before, 'images demandées pendant le récapitulatif');
  await tab.evaluate(() => window.__app.postMessage(JSON.stringify({ t: 'back' })));
  await tab.locator('#low').waitFor({ timeout: 5000 });
  await tab.click('#open');
  await tab.locator('#recap .pile-row', { hasText: 'corrigée' }).waitFor({ timeout: 5000 });
  await tab.click('summary');
  await tab.locator('#times', { hasText: 'Caméra de l’application : 3 cartes' }).waitFor({ timeout: 5000 });
  await tab.locator('#recap [data-act=more]').first().click();
  expect(await tab.locator('.pile-head b').innerText() === '3 cartes', 'exemplaire de plus non compté');
  await tab.click('#recap [data-act=addall]');
  await tab.locator('.toast', { hasText: '3 cartes ajoutées' }).waitFor({ timeout: 5000 });
  await tab.click('a[href="#/scan/photo"]');
  await tab.waitForFunction(() => window.__sent.some((m) => m.t === 'page' && m.page === 'scan/photo'), null, { timeout: 5000 });
  await tab.click('#close');
  await tab.evaluate(() => { window.__off = 'refused'; });
  await tab.locator('#settings').waitFor({ timeout: 5000 });
  await done();
});

await check('scanner : l’essai de la caméra de l’application n’est proposé que dans l’application, et rend la caméra', async () => {
  const { tab, scene, shown, done } = await scannerPage();
  expect(await tab.locator('#native').count() === 0, 'proposé hors de l’application');
  await tab.addInitScript(() => { const ua = `${navigator.userAgent} CarnetLive/60`; Object.defineProperty(navigator, 'userAgent', { get: () => ua }); });
  await tab.reload();
  await tab.locator('#pill', { hasText: 'Recherche d’une carte' }).waitFor({ timeout: 5000 });
  await tab.evaluate(() => { const v = document.querySelector('#video'); window.__track = v.srcObject.getTracks()[0]; const a = document.querySelector('#native'); a.addEventListener('click', (e) => e.preventDefault()); a.click(); });
  expect(await tab.evaluate(() => window.__track.readyState) === 'ended', 'caméra gardée par la page');
  await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // retour sur l'écran
  await scene('red'); await shown(0);
  await done();
});

await check('scanner : dans l’application, l’onglet ouvre sa caméra ; une photo se choisit sans ouvrir celle de la page', async () => {
  const { tab, shown, done } = await scannerPage();
  await tab.addInitScript(() => { const ua = `${navigator.userAgent} CarnetLive/65`; Object.defineProperty(navigator, 'userAgent', { get: () => ua }); });
  let load; const held = new Promise((resolve) => { load = resolve; });
  await tab.route('**/app.js', async (route) => { await held; await route.continue(); }); // menu touché avant que le site soit chargé
  await tab.reload({ waitUntil: 'commit' }); await tab.locator('.tabs [data-tab=envies]').waitFor();
  const opened = await tab.evaluate(() => new Promise((resolve) => {
    window.addEventListener('click', (e) => { e.preventDefault(); resolve(e.target.closest('a').getAttribute('href')); }, { once: true });
    document.querySelector('.tabs [data-tab=scan] *').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }));
  expect(opened === 'carnet:scan', `lien suivi : ${opened}`);
  await tab.waitForTimeout(50);
  expect(await tab.getAttribute('.tabs [data-tab=scan]', 'href') === '#/scan', 'lien non rétabli');
  load(); await tab.waitForLoadState();
  await tab.goto(`${base}#/scan/photo`);
  await tab.locator('h1', { hasText: 'Carte sur une photo' }).waitFor({ timeout: 5000 });
  const data = await tab.evaluate(() => { const c = Object.assign(document.createElement('canvas'), { width: 63, height: 88 }), x = c.getContext('2d'); x.fillStyle = 'blue'; x.fillRect(0, 0, 63, 88); return c.toDataURL().split(',')[1]; });
  await tab.setInputFiles('#file', { name: 'carte.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await shown(1);
  expect(!await tab.evaluate(() => window.__cameras), 'caméra de la page ouverte');
  await done();
});

await check('site laissé ouvert : au retour, les prix du nouveau relevé remplacent ceux de la veille, sans interrompre une saisie', async () => {
  const visitor = await browser.newContext({ viewport: { width: 400, height: 860 }, serviceWorkers: 'block' });
  await visitor.route('**/lib/store.js', (route) => route.fulfill({ path: fakeStore, contentType: 'text/javascript' }));
  await visitor.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  let nextDay = false, asked = 0;
  await visitor.route('**/data/snapshot.json', async (route) => {
    asked += 1;
    const response = await route.fetch(), snapshot = await response.json();
    if (nextDay) { snapshot.date = '2099-01-02'; for (const row of Object.values(snapshot.cards)) if (row[3]) row[3] = 123456; }
    await route.fulfill({ response, json: snapshot });
  });
  const tab = await visitor.newPage();
  await tab.clock.install();
  const back = async (minutes) => { await tab.clock.fastForward(minutes * 60000); await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await tab.waitForTimeout(700); };
  const text = () => tab.innerText('#view');
  await tab.goto(`${base}#/carte/${catalog.cards.find((c) => c.r === 'AR').id}`);
  await tab.locator('#target').waitFor();
  const before = asked;
  await back(1);
  expect(asked === before, 'demandé de nouveau après une minute');
  await back(60);
  expect(asked === before + 1 && !(await text()).includes('1 234,56'), 'écran changé sans nouveau relevé');
  nextDay = true;
  await tab.fill('#target', '12');
  await back(60);
  expect(await tab.inputValue('#target') === '12', 'saisie perdue');
  await tab.click('.tabs a[data-tab=accueil]'); await tab.locator('#hero').waitFor();
  expect((await text()).includes('2 janvier 2099'), 'écran suivant avec les anciens prix');
  nextDay = false; await tab.reload(); await tab.locator('#hero').waitFor();
  expect(!(await text()).includes('2099'), 'essai mal préparé');
  nextDay = true; await back(60);
  await tab.locator('#hero').waitFor();
  expect((await text()).includes('2 janvier 2099'), 'accueil resté sur les anciens prix');
  await visitor.close();
});
await check('bulle : une nouvelle version du site la recharge toute seule', async () => {
  const visitor = await browser.newContext(); // avec le service worker
  await visitor.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const first = await visitor.newPage();
  await first.goto(`${base}#/marche`);
  await first.evaluate(() => navigator.serviceWorker.ready);
  await first.close();
  release = '-2';
  const bubble = await visitor.newPage();
  let loads = 0;
  bubble.on('load', () => { loads += 1; });
  await bubble.goto(`${base}#/bulle`);
  for (let i = 0; i < 60 && loads < 2; i++) await bubble.waitForTimeout(250);
  await bubble.waitForTimeout(1500);
  expect(loads === 2, `${loads} chargement(s) au lieu de 2`);
  await visitor.close();
});

await browser.close();
server.close();
console.log(failures.length ? `\n${failures.length} écran(s) en échec : ${failures.join(', ')}` : '\nTous les écrans s’ouvrent sans erreur.');
process.exit(failures.length ? 1 : 0);
