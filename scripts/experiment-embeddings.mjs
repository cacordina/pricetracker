#!/usr/bin/env node
// Prototype : reconnaissance par réseau de neurones (MobileNet) face à l'empreinte actuelle (scanHash).
//   npm install --no-save sharp @tensorflow/tfjs-node @tensorflow-models/mobilenet
//   node scripts/experiment-embeddings.mjs --data data --cache .images --out out [--sample 400]
// Les deux méthodes reçoivent la même image de carte abîmée comme la verrait le téléphone après le contour (flou, reflets,
// pochette, perspective…), et cherchent la carte parmi toutes celles du catalogue. Pour MobileNet : le vecteur complet
// (similarité cosinus), réduit à 128 dimensions (ACP), et réduit à 256 bits (signe des composantes de l'ACP, comparés comme
// les empreintes actuelles : c'est ce qui tiendrait dans un fichier aussi léger que fingerprints.bin). Écrit out/embeddings.md.
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { scanHash, encodeIndex, nearest } from '../site/lib/fingerprint.js';
import { decode } from './build-fingerprints.mjs';
import { cardDegradations, samplePool } from './lib/degrade-card.mjs';

const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' }, cache: { type: 'string', default: '.images' },
  out: { type: 'string', default: 'out' }, sample: { type: 'string', default: '400' },
  version: { type: 'string', default: '2' }, alpha: { type: 'string', default: '1.0' },
} });
const sharp = (await import('sharp')).default;
const tf = await import('@tensorflow/tfjs-node');
const mobilenet = await import('@tensorflow-models/mobilenet');
await mkdir(values.out, { recursive: true });

const t0 = Date.now();
const log = (msg) => console.log(`${msg} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
const model = await mobilenet.load({ version: Number(values.version), alpha: Number(values.alpha) });
log(`MobileNet v${values.version} ${values.alpha} chargé`);

const SIZE = 224;
/** Vecteur MobileNet (avant la classification) d'une image, normalisé (longueur 1). */
async function embed(buf) {
  const { data } = await sharp(buf).removeAlpha().resize(SIZE, SIZE, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  return tf.tidy(() => {
    const img = tf.tensor3d(new Uint8Array(data.buffer, data.byteOffset, data.length), [SIZE, SIZE, 3], 'int32');
    const v = model.infer(img, true).flatten();
    return v.div(v.norm()).dataSync().slice();
  });
}

// ---------- Catalogue ----------
const files = (await readdir(values.cache)).filter((f) => /^\d+-0\.(webp|jpg)$/.test(f));
const ids = [], vecs = [], hashes = [];
for (const f of files) {
  try {
    const buf = await readFile(join(values.cache, f));
    const { rgba, width, height } = await decode(sharp, buf);
    vecs.push(await embed(buf));
    hashes.push({ id: Number(f.split('-')[0]), hash: scanHash(rgba, width, height) });
    ids.push(Number(f.split('-')[0]));
  } catch { /* image illisible */ }
  if (ids.length % 2000 === 0) log(`${ids.length} cartes`);
}
const D = vecs[0].length, N = ids.length;
log(`catalogue : ${N} cartes, vecteurs de ${D} dimensions`);
const hashIndex = encodeIndex(hashes);

// ---------- ACP (itérations de sous-espace sur un échantillon), calculs matriciels avec TensorFlow ----------
const K = 256;
const V = tf.tensor2d(vecs.map((v) => Array.from(v)));       // N × D
const mean = V.mean(0);                                         // D
const Q = tf.tidy(() => {
  const step = Math.max(1, Math.floor(N / 6000));
  const X = tf.gather(V, tf.range(0, N, step, 'int32')).sub(mean);
  const C = tf.matMul(X, X, true, false).div(X.shape[0]);       // D × D
  let q = tf.randomNormal([D, K], 0, 1, 'float32', 7);
  for (let it = 0; it < 30; it++) q = tf.linalg.qr(tf.matMul(C, q))[0];
  return q;                                                     // D × K
});
const projectT = (M) => tf.tidy(() => tf.matMul(M.sub(mean), Q)); // n × K
const P = projectT(V);
const normRows = (M) => tf.tidy(() => M.div(M.norm('euclidean', 1, true)));
const P128 = normRows(P.slice([0, 0], [N, 128]));
const signs = P.greater(0).cast('float32').mul(2).sub(1);       // ±1 : distance de Hamming = (K − produit) / 2
log('ACP faite');

/** Les 3 meilleurs identifiants pour des scores (plus grand = plus proche). */
const top3 = (scores) => tf.tidy(() => Array.from(tf.topk(scores, 3).indices.dataSync(), (i) => ids[i]));
const rankFull = (v) => top3(tf.tidy(() => tf.matMul(V, tf.tensor2d([Array.from(v)]), false, true).flatten()));
const rankPca = (v) => top3(tf.tidy(() => {
  const p = projectT(tf.tensor2d([Array.from(v)])).slice([0, 0], [1, 128]);
  return tf.matMul(P128, normRows(p), false, true).flatten();
}));
const rankBits = (v) => top3(tf.tidy(() => {
  const sgn = projectT(tf.tensor2d([Array.from(v)])).greater(0).cast('float32').mul(2).sub(1);
  return tf.matMul(signs, sgn, false, true).flatten();
}));

// ---------- Images abîmées (la carte telle que le contour la redresse) : voir lib/degrade-card.mjs ----------
const DEGRADE = cardDegradations(sharp);

const sample = samplePool(ids, Number(values.sample));
const fileOf = new Map(files.map((f) => [Number(f.split('-')[0]), f]));

const rows = [];
const timing = [];
for (const deg of DEGRADE) {
  const score = { hash: [0, 0], full: [0, 0], pca: [0, 0], bits: [0, 0] };
  for (const id of sample) {
    const img = await (await deg.make(await readFile(join(values.cache, fileOf.get(id))))).png().toBuffer();
    const { rgba, width, height } = await decode(sharp, img);
    const hashTop = nearest(hashIndex, scanHash(rgba, width, height), { limit: 3 }).map((r) => r.id);
    const t = performance.now();
    const v = await embed(img);
    timing.push(performance.now() - t);
    const tops = { hash: hashTop, full: rankFull(v), pca: rankPca(v), bits: rankBits(v) };
    for (const [k, top] of Object.entries(tops)) { score[k][0] += top[0] === id; score[k][1] += top.includes(id); }
  }
  rows.push({ name: deg.name, score });
  log(deg.name);
}
const pct = (x) => `${((x / sample.length) * 100).toFixed(1)} %`;
const md = [
  `# MobileNet v${values.version} ${values.alpha} face à l'empreinte actuelle`, '',
  `${N} cartes au catalogue, ${sample.length} cartes abîmées par situation. Carte trouvée en tête / parmi les 3 premières.`,
  `Calcul d'un vecteur MobileNet : ${(timing.reduce((a, b) => a + b, 0) / timing.length).toFixed(1)} ms (serveur, tfjs-node).`, '',
  '| image | empreinte actuelle | MobileNet complet | MobileNet ACP 128 | MobileNet 256 bits |', '|---|---:|---:|---:|---:|',
  ...rows.map((r) => `| ${r.name} | ${['hash', 'full', 'pca', 'bits'].map((k) => `${pct(r.score[k][0])} / ${pct(r.score[k][1])}`).join(' | ')} |`), '',
];
await writeFile(join(values.out, 'embeddings.md'), md.join('\n'));
console.log(md.join('\n'));
