#!/usr/bin/env node
// Le modèle du scanner se charge-t-il avec la version d'ONNX Runtime Web utilisée par le site ? Le moteur Python accepte
// des modèles que celui du navigateur refuse : la mesure de précision ne suffit pas.
//   node scripts/check-model.mjs --version                             version attendue (site/lib/deep.js)
//   node scripts/check-model.mjs <dossier du modèle> <onnxruntime-web>  charge le modèle et calcule un vecteur
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadDeep, ORT_VERSION, IN_W, IN_H } from '../site/lib/deep.js';

const [dir, ortDir] = process.argv.slice(2);
if (dir === '--version') { console.log(ORT_VERSION); process.exit(0); }
if (!dir || !ortDir) { console.error('Usage : node scripts/check-model.mjs <dossier du modèle> <dossier onnxruntime-web>'); process.exit(2); }

try {
  const ort = await import(pathToFileURL(resolve(ortDir, 'dist/ort.wasm.min.mjs')).href);
  ort.env.wasm.numThreads = 1;
  const fetchImpl = async (url) => new Response(await readFile(join(dir, url.split('/').at(-1).split('?')[0])));
  const deep = await loadDeep('modele', { fetchImpl, ortImpl: ort });
  const [vec] = await deep.embed([{ rgba: new Uint8ClampedArray(IN_W * IN_H * 4).fill(128), width: IN_W, height: IN_H }]);
  if (vec.length !== deep.spec.dim || !vec.every(Number.isFinite)) throw new Error('vecteur invalide');
  if (deep.index.nearest(vec).length !== 5) throw new Error('catalogue illisible');
  console.log(`Modèle lisible par le site (onnxruntime-web ${ORT_VERSION}, ${deep.index.size} cartes).`);
  process.exit(0);
} catch (err) {
  console.error(`Modèle illisible par le site (onnxruntime-web ${ORT_VERSION}) : ${err.message}`);
  process.exit(1);
}
