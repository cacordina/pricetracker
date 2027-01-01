#!/usr/bin/env node
// Assemble le site publié : le code (site/), les données utiles au site (catalogue allégé, instantané, historiques
// découpés par année, prix TCGplayer, empreintes et modèle du scanner) et le service worker prêt pour le hors connexion.
// Usage : node scripts/assemble-site.mjs <dossier des données> <dossier de sortie>
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSw } from './build-sw.mjs';
import { historyYears, readHistory, writeHistory } from './lib/history-store.mjs';
import { packCatalog } from '../site/lib/catalog-format.js';

const exists = (path) => stat(path).then(() => true, () => false);

// Champs du catalogue qui ne servent qu'à le construire (identifiant TCGdex, raretés d'origine) : le site s'en passe.
export const BUILD_ONLY = ['t', 'q', 'q2'];

// Attaques ajoutées au nom anglais par TCGdex pour distinguer deux cartes (« Koffing [Tackle | Double-edge] ») : le site
// ne les affiche jamais (englishName, model.js) ; elles pesaient environ un quart du catalogue publié.
const ATTACKS = /\s*\[.*\]\s*$/;

/** Catalogue publié : sans les champs de construction ni les attaques du nom anglais. */
export const slimCatalog = (catalog) => ({
  ...catalog,
  cards: catalog.cards.map((card) => {
    const slim = Object.fromEntries(Object.entries(card).filter(([key]) => !BUILD_ONLY.includes(key)));
    if (slim.en) slim.en = slim.en.replace(ATTACKS, '').trim();
    return slim;
  }),
});

/**
 * Empreinte de chaque fichier du modèle du scanner, ajoutée à spec.json : le téléphone ne retélécharge que ce qui a
 * changé (le plus souvent les vecteurs du catalogue, 2 Mo, et pas le modèle, 22 Mo).
 */
async function stampModel(dir) {
  const spec = JSON.parse(await readFile(join(dir, 'spec.json'), 'utf8'));
  spec.files = {};
  for (const name of (await readdir(dir)).sort()) {
    if (name === 'spec.json' || name.endsWith('.md')) continue;
    spec.files[name] = createHash('sha256').update(await readFile(join(dir, name))).digest('hex').slice(0, 12);
  }
  await writeFile(join(dir, 'spec.json'), JSON.stringify(spec));
}

/** Recopie les historiques au format annuel, quel que soit le format de la source. */
async function copyHistories(src, dst, setIds) {
  const years = await historyYears(src);
  for (const setId of setIds) {
    const history = await readHistory(src, setId, years);
    if (history) await writeHistory(dst, setId, history);
  }
}

const READY_LINE = 'export const ALERTS_READY = true;';

/** `alertsReady` : l'envoi des notifications est réglé (voir ALERTS_READY, site/config.js). */
export async function assembleSite(dataDir, outDir, { alertsReady = true } = {}) {
  const site = fileURLToPath(new URL('../site', import.meta.url));
  await rm(outDir, { recursive: true, force: true });
  await cp(site, outDir, { recursive: true, filter: (src) => !src.startsWith(join(site, 'data')) }); // site/data : lien local éventuel
  if (!alertsReady) {
    const file = join(outDir, 'config.js'), config = await readFile(file, 'utf8');
    if (!config.includes(READY_LINE)) throw new Error('ALERTS_READY introuvable dans site/config.js');
    await writeFile(file, config.replace(READY_LINE, READY_LINE.replace('true', 'false')));
  }
  await mkdir(join(outDir, 'data'), { recursive: true });
  const catalog = JSON.parse(await readFile(join(dataDir, 'catalog.json'), 'utf8'));
  await writeFile(join(outDir, 'data', 'catalog.json'), JSON.stringify(packCatalog(slimCatalog(catalog))));
  const snapshot = JSON.parse(await readFile(join(dataDir, 'snapshot.json'), 'utf8'));
  const setIds = [...new Set(catalog.cards.map((c) => c.s))];
  await copyHistories(join(dataDir, 'history'), join(outDir, 'data', 'history'), setIds);
  if (await exists(join(dataDir, 'us', 'snapshot.json'))) {
    const us = await readFile(join(dataDir, 'us', 'snapshot.json'));
    snapshot.usVersion = createHash('sha256').update(us).digest('hex').slice(0, 16);
    await mkdir(join(outDir, 'data', 'us'), { recursive: true });
    await writeFile(join(outDir, 'data', 'us', 'snapshot.json'), us);
    await copyHistories(join(dataDir, 'us', 'history'), join(outDir, 'data', 'us', 'history'), setIds);
  }
  await writeFile(join(outDir, 'data', 'snapshot.json'), JSON.stringify(snapshot));
  if (await exists(join(dataDir, 'fingerprints.bin'))) await cp(join(dataDir, 'fingerprints.bin'), join(outDir, 'data', 'fingerprints.bin'));
  // Second recours du scanner (site/lib/deep.js) : modèle de reconnaissance et vecteurs du catalogue, avec leurs licences.
  if (await exists(join(dataDir, 'cardcorpus', 'spec.json'))) {
    await cp(join(dataDir, 'cardcorpus'), join(outDir, 'data', 'cardcorpus'), { recursive: true });
    // détecteur de cartes du live : dans le dépôt (il ne dépend pas du catalogue), publié à côté du modèle
    await cp(fileURLToPath(new URL('../models/detector.onnx', import.meta.url)), join(outDir, 'data', 'cardcorpus', 'detector.onnx'));
    await stampModel(join(outDir, 'data', 'cardcorpus'));
  }
  return buildSw(outDir);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dataDir, outDir] = process.argv.slice(2);
  if (!dataDir || !outDir) { console.error('Usage : node scripts/assemble-site.mjs <données> <sortie>'); process.exit(1); }
  const { version, files } = await assembleSite(dataDir, outDir, { alertsReady: process.env.ALERTS_READY !== 'false' });
  console.log(`Site assemblé dans ${outDir} : version ${version}, ${files.length} fichiers gardés hors connexion`);
}
