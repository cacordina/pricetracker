#!/usr/bin/env node
// Prépare l'essai d'un autre modèle de reconnaissance (experiment-cardcorpus.py) : écrit les cartes abîmées de
// l'échantillon (mêmes images que experiment-embeddings.mjs) et les résultats de l'empreinte actuelle sur ces images.
//   node scripts/dump-degraded.mjs --data data --cache .images --out out/degraded [--sample 400]
// Écrit <out>/<situation>/<id>.png, <out>/neg/<n>.png (images sans carte : produits scellés, fonds) et <out>/hash.json :
// { situations: [{ key, name, top1, top3, images: { <id>: { accepted, right } } }], neg: { <n>: accepted }, sample, catalog }.
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { scanHash, encodeIndex, nearest, SCAN_RULE } from '../site/lib/fingerprint.js';
import { acceptMatch } from '../site/lib/scan.js';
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
  const images = {};
  for (const id of sample) {
    const img = await (await deg.make(await readFile(join(values.cache, fileOf.get(id))))).png().toBuffer();
    await writeFile(join(values.out, deg.key, `${id}.png`), img);
    const { rgba, width, height } = await decode(sharp, img);
    const found = nearest(index, scanHash(rgba, width, height), { limit: 8 });
    const top = found.slice(0, 3).map((r) => r.id);
    top1 += top[0] === id; top3 += top.includes(id);
    images[id] = { accepted: acceptMatch(found, SCAN_RULE), right: top.includes(id) };
  }
  situations.push({ key: deg.key, name: deg.name, top1: top1 / sample.length, top3: top3 / sample.length, images });
  console.log(`${deg.name} : empreinte ${(top1 / sample.length * 100).toFixed(1)} %`);
}
// Sans carte : les produits scellés du catalogue, et des fonds unis ou bruités, à la taille d'une carte.
const catalog = JSON.parse(await readFile(join(values.data, 'catalog.json'), 'utf8'));
const boxes = [...new Set(Object.values(catalog.sets).map((x) => x.box).filter(Boolean))];
await mkdir(join(values.out, 'neg'), { recursive: true });
const neg = {};
let n = 0;
const negImages = [];
for (const box of boxes) { try { negImages.push(await sharp(await readFile(join(values.cache, `box-${box}.jpg`))).resize(245, 342, { fit: 'cover' }).png().toBuffer()); } catch { /* absente */ } }
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
for (let k = 0; k < 100; k++) {
  const px = Buffer.alloc(245 * 342 * 3), base = [rnd() * 220, rnd() * 220, rnd() * 220], noise = rnd() * 60;
  for (let i = 0; i < px.length; i++) px[i] = Math.max(0, Math.min(255, base[i % 3] + (rnd() - 0.5) * noise));
  negImages.push(await sharp(px, { raw: { width: 245, height: 342, channels: 3 } }).blur(1 + rnd() * 3).png().toBuffer());
}
for (const img of negImages) {
  await writeFile(join(values.out, 'neg', `${n}.png`), img);
  const { rgba, width, height } = await decode(sharp, img);
  neg[n++] = acceptMatch(nearest(index, scanHash(rgba, width, height), { limit: 8 }), SCAN_RULE);
}
console.log(`${n} images sans carte`);
await writeFile(join(values.out, 'hash.json'), JSON.stringify({ situations, neg, sample: sample.length, catalog: ids.length }));
