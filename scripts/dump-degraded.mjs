#!/usr/bin/env node
// Prépare l'essai d'un autre modèle de reconnaissance (experiment-cardcorpus.py) : écrit les cartes abîmées de
// l'échantillon (mêmes images que experiment-embeddings.mjs) et les résultats de l'empreinte actuelle sur ces images.
//   node scripts/dump-degraded.mjs --data data --cache .images --out out/degraded [--sample 400]
// Écrit <out>/<situation>/<id>.png et <out>/hash.json { situations: [{ key, name, top1, top3 }], sample, catalog }.
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { scanHash, encodeIndex, nearest } from '../site/lib/fingerprint.js';
import { decode } from './build-fingerprints.mjs';
import { cardDegradations, samplePool } from './lib/degrade-card.mjs';

const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' }, cache: { type: 'string', default: '.images' },
  out: { type: 'string', default: 'out/degraded' }, sample: { type: 'string', default: '400' },
} });
const sharp = (await import('sharp')).default;
const files = (await readdir(values.cache)).filter((f) => /^\d+-0\.(webp|jpg)$/.test(f));
const ids = [], hashes = [];
for (const f of files) {
  try {
    const { rgba, width, height } = await decode(sharp, await readFile(join(values.cache, f)));
    const id = Number(f.split('-')[0]);
    hashes.push({ id, hash: scanHash(rgba, width, height) });
    ids.push(id);
  } catch { /* image illisible */ }
}
const index = encodeIndex(hashes);
const fileOf = new Map(files.map((f) => [Number(f.split('-')[0]), f]));
const sample = samplePool(ids, Number(values.sample));
const situations = [];
for (const deg of cardDegradations(sharp)) {
  await mkdir(join(values.out, deg.key), { recursive: true });
  let top1 = 0, top3 = 0;
  for (const id of sample) {
    const img = await (await deg.make(await readFile(join(values.cache, fileOf.get(id))))).png().toBuffer();
    await writeFile(join(values.out, deg.key, `${id}.png`), img);
    const { rgba, width, height } = await decode(sharp, img);
    const top = nearest(index, scanHash(rgba, width, height), { limit: 3 }).map((r) => r.id);
    top1 += top[0] === id; top3 += top.includes(id);
  }
  situations.push({ key: deg.key, name: deg.name, top1: top1 / sample.length, top3: top3 / sample.length });
  console.log(`${deg.name} : empreinte ${(top1 / sample.length * 100).toFixed(1)} %`);
}
await writeFile(join(values.out, 'hash.json'), JSON.stringify({ situations, sample: sample.length, catalog: ids.length }));
