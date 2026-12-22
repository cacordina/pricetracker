#!/usr/bin/env node
// Reconnaissance pendant un live (site/lib/live.js), avec le moteur du site : cartes brillantes tenues devant un fond chargé,
// cadre posé à peu près, image réduite et compressée comme une vidéo ; et scènes sans carte, où rien ne doit être reconnu.
// Écrit <out>/live.md. Travail réparti sur plusieurs processus.
//   node scripts/measure-live.mjs --data data --cache .images --ort .ort/node_modules/onnxruntime-web --out out [--sample 100]
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { fork } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CARD_RATIO } from '../site/lib/fingerprint.js';
import { LIVE_PASSES, LIVE_MARGIN, LIVE_WIDTH, LIVE_RULE, LIVE_FAST, LIVE_GRID, liveCards, livePrints, vote, acceptVote } from '../site/lib/live.js';
import { samplePool } from './lib/degrade-card.mjs';

const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' }, cache: { type: 'string', default: '.images' }, ort: { type: 'string' },
  out: { type: 'string', default: 'out' }, sample: { type: 'string', default: '100' }, shard: { type: 'string' }, shards: { type: 'string' },
} });
// Hauteur de la carte dans la vidéo (pixels réellement transmis) et qualité de compression.
const LEVELS = { bonne: [300, 60], moyenne: [180, 45], mauvaise: [110, 35] };

const names = (await readdir(values.cache)).sort();
const cards = names.filter((f) => /^\d+-0\.(webp|jpg)$/.test(f));
const boxes = names.filter((f) => /^box-\d+\.jpg$/.test(f));
const fileOf = new Map(cards.map((f) => [Number(f.split('-')[0]), f]));
const picks = samplePool([...fileOf.keys()].sort((a, b) => a - b), Number(values.sample));
const jobs = [
  ...Object.keys(LEVELS).flatMap((level) => picks.map((id) => ({ level, id, file: fileOf.get(id) }))),
  // cadre posé beaucoup trop grand autour de la carte
  ...picks.map((id) => ({ level: 'moyenne', id, file: fileOf.get(id), loose: 1.7 })),
  // sans carte : fond seul, ou un produit scellé à la place de la carte
  ...Array.from({ length: 240 }, (_, k) => ({ level: Object.keys(LEVELS)[k % 3], id: null, file: k % 2 ? boxes[k % boxes.length] : null })),
].map((job, i) => ({ ...job, seed: 1000 + i * 7919, overlay: i % 2 === 1 }));

if (values.shard === undefined) await main(); else await work();

async function main() {
  const shards = Math.min(4, availableParallelism());
  const all = await Promise.all(Array.from({ length: shards }, (_, i) => new Promise((done, fail) => {
    const child = fork(fileURLToPath(import.meta.url), [...process.argv.slice(2), '--shard', String(i), '--shards', String(shards)]);
    let rows = null;
    child.on('message', (m) => { rows = m; });
    child.on('exit', (code) => (rows ? done(rows) : fail(new Error(`processus ${i} : code ${code}`))));
  })));
  const rows = all.flat();
  const pct = (list, test) => `${((100 * list.filter(test).length) / (list.length || 1)).toFixed(1)} %`;
  const pos = rows.filter((r) => r.id !== null), neg = rows.filter((r) => r.id === null);
  const cells = (rule, key = 'vote') => {
    const right = (r) => r[key] && (r[key].id === r.id || r[key].others.includes(r.id));
    return [
      ...Object.keys(LEVELS).map((level) => pct(pos.filter((r) => r.level === level && !r.loose), (r) => right(r) && acceptVote(r[key], rule))),
      pct(pos.filter((r) => r.loose), (r) => right(r) && acceptVote(r[key], rule)),
      pct(pos, (r) => !right(r) && acceptVote(r[key], rule)), pct(neg, (r) => acceptVote(r[key], rule)),
    ].join(' | ');
  };
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b)[rows.length >> 1];
  const lines = ['# Live : carte dans le cadre posé par l’utilisateur', '',
    `${picks.length} cartes × 3 qualités de vidéo et un cadre 1,7 fois trop grand, ${neg.length} scènes sans carte. ${Math.round(ms)} ms par découpage (${shards} processus à la fois).`, '',
    '| passages | accord ≥ | empreintes ≥ | bonne | moyenne | mauvaise | cadre trop grand | mauvaise carte | fausses (sans carte) |', '|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    `| **1 (site)** | ${LIVE_FAST.share} | ${LIVE_FAST.prints} | ${cells(LIVE_FAST, 'fast')} |`,
    `| **2 (site)** | ${LIVE_RULE.share} | ${LIVE_RULE.prints} | ${cells(LIVE_RULE)} |`,
    ...[0.25, 0.5, 0.75].flatMap((share) => [0, 1, 2, 3, 5].map((prints) => `| 2 | ${share} | ${prints} | ${cells({ share, prints })} |`))];
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'live-rows.json'), JSON.stringify(rows)); // résultats bruts, pour essayer d'autres règles sans tout refaire
  await writeFile(join(values.out, 'live.md'), lines.join('\n'));
  console.log(lines.join('\n'));
  // Les mêmes résultats bruts dans le journal (gzip, base64), lisibles sans télécharger l'artefact.
  const brief = rows.map(({ vote: _, fast: __, tops, ...r }) => ({ ...r, tops: tops.map((t) => t.map(({ id, sim }) => [id, Math.round(sim * 1000)])), prints: r.prints.map((p) => [p.id, p.distance]) }));
  for (const [i, part] of gzipSync(JSON.stringify(brief)).toString('base64').match(/.{1,4000}/g).entries()) console.log(`BRUT ${i} ${part}`);
}

async function work() {
  const sharp = (await import('sharp')).default;
  sharp.concurrency(1);
  const { loadDeep } = await import('../site/lib/deep.js');
  const { decode } = await import('./build-fingerprints.mjs');
  const ort = await import(pathToFileURL(resolve(values.ort, 'dist/ort.wasm.min.mjs')).href);
  ort.env.wasm.numThreads = 1; // comme sur le site (page non isolée)
  const deep = await loadDeep('modele', { ortImpl: ort, fetchImpl: async (url) => new Response(await readFile(join(values.data, 'cardcorpus', url.split('/').at(-1).split('?')[0]))) });
  const image = (f) => readFile(join(values.cache, f));
  const index = new Uint8Array(await readFile(join(values.data, 'fingerprints.bin')));
  const W = LIVE_WIDTH, H = Math.round(LIVE_WIDTH / CARD_RATIO);

  async function scene({ file, level, seed, loose = 1, overlay = false }) {
    let s = seed % 2147483647;
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    for (let i = 0; i < 5; i++) rnd();
    const tiles = await Promise.all([0, 1, 2, 3].map(async (k) => ({
      input: await sharp(await image(boxes[Math.floor(rnd() * boxes.length)])).resize(Math.ceil(W / 2), Math.ceil(H / 2), { fit: 'cover' }).png().toBuffer(),
      left: (k % 2) * Math.floor(W / 2), top: Math.floor(k / 2) * Math.floor(H / 2),
    })));
    const back = await sharp(await sharp({ create: { width: W, height: H, channels: 3, background: '#777' } }).composite(tiles).png().toBuffer()).blur(1 + rnd() * 5).png().toBuffer();
    const layers = [];
    let ch = Math.round(H * 0.8);
    if (file) {
      ch = Math.round((H / LIVE_MARGIN) * (0.85 + rnd() * 0.25) / loose); // cadre posé à peu près aux bords de la carte
      const cw = Math.round(ch * CARD_RATIO);
      const glare = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}"><g transform="rotate(${-45 + rnd() * 20} ${cw / 2} ${ch / 2})">${['#f66', '#ff6', '#66f'].map((c, i) => `<rect x="${-cw}" y="${ch * (0.2 + i * 0.12 + rnd() * 0.1)}" width="${cw * 3}" height="${ch * 0.05}" fill="${c}" opacity="0.4"/>`).join('')}</g></svg>`;
      const flat = await sharp(await image(file)).resize(cw, ch, { fit: 'fill' }).composite([{ input: Buffer.from(glare) }]).png().toBuffer();
      const card = await sharp(flat).rotate((rnd() - 0.5) * 16, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
      const m = await sharp(card).metadata();
      const w = Math.min(W, m.width), h = Math.min(H, m.height);
      const input = await sharp(card).extract({ left: (m.width - w) >> 1, top: (m.height - h) >> 1, width: w, height: h }).png().toBuffer();
      const at = (size, len) => Math.max(0, Math.min(size - len, Math.round((size - len) / 2 + (rnd() - 0.5) * 0.2 * len))); // décalé de 10 % au plus
      layers.push({ input, left: at(W, w), top: at(H, h) });
    }
    // interface de l'application par-dessus (messages en bas à gauche, boutons à droite), nette, posée après la compression
    const say = (i) => `<circle cx="${W * 0.06}" cy="${H * (0.56 + i * 0.09)}" r="${W * 0.04}" fill="hsl(${rnd() * 360} 60% 50%)"/><rect x="${W * 0.13}" y="${H * (0.535 + i * 0.09)}" width="${W * (0.15 + rnd() * 0.15)}" height="${H * 0.015}" fill="#ccc"/><rect x="${W * 0.13}" y="${H * (0.56 + i * 0.09)}" width="${W * (0.25 + rnd() * 0.35)}" height="${H * 0.02}" fill="#fff"/>`;
    const button = (i) => `<rect x="${W * 0.88}" y="${H * (0.42 + i * 0.1)}" width="${W * 0.06}" height="${W * 0.06}" rx="6" fill="none" stroke="#fff" stroke-width="4"/>`;
    const chat = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${overlay ? [0, 1, 2, 3, 4].map((i) => say(i) + button(i)).join('') : ''}</svg>`);
    const [px, quality] = LEVELS[level];
    const k = Math.min(1, px / ch);
    const full = await sharp(back).composite(layers).png().toBuffer();
    const small = await sharp(full).resize(Math.round(W * k), Math.round(H * k)).modulate({ brightness: 0.8 + rnd() * 0.35 }).blur(0.4 + rnd() * 0.4).jpeg({ quality }).toBuffer();
    return decode(sharp, await sharp(small).resize(W, H, { fit: 'fill' }).composite([{ input: chat }]).png().toBuffer());
  }

  const rows = [];
  for (const [i, job] of jobs.entries()) {
    if (i % Number(values.shards) !== Number(values.shard)) continue;
    const { rgba, width, height } = await scene(job);
    const t0 = performance.now(), tops = [];
    for (const pass of LIVE_PASSES) tops.push(...(await deep.embed(liveCards(rgba, width, height, pass))).map((v) => deep.index.nearest(v, { limit: 5 })));
    const ms = (performance.now() - t0) / tops.length;
    const t1 = performance.now(), prints = LIVE_GRID.flatMap((grid) => livePrints(index, rgba, width, height, grid));
    rows.push({ level: job.level, loose: !!job.loose, overlay: job.overlay, id: job.id, kind: job.file ? 'objet' : 'fond', tops, prints, printMs: performance.now() - t1, vote: vote(tops, prints), fast: vote(tops.slice(0, LIVE_PASSES[0].length), prints.slice(0, LIVE_GRID[0].length)), ms });
  }
  process.send(rows, () => process.exit(0));
}
