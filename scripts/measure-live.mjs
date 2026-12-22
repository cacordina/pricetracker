#!/usr/bin/env node
// Reconnaissance pendant un live (site/lib/live.js), avec le moteur du site : cartes brillantes montrées n'importe où dans la
// vidéo, de travers, un doigt sur le bord, devant un fond chargé, image réduite et compressée comme une vidéo ; et scènes sans
// carte, où rien ne doit être reconnu.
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
import { LIVE_RULE, LIVE_SIDES, createLiveTracker, lookLive, nameOfCard } from '../site/lib/live.js';
import { createDetector, warpQuad } from '../site/lib/detect.js';
import { createRunner } from '../site/lib/engine.js';
import { samplePool } from './lib/degrade-card.mjs';

const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' }, cache: { type: 'string', default: '.images' }, ort: { type: 'string' },
  out: { type: 'string', default: 'out' }, sample: { type: 'string', default: '100' }, shard: { type: 'string' }, shards: { type: 'string' },
} });
// Hauteur de la carte dans la vidéo (pixels réellement transmis) et qualité de compression.
const LEVELS = { bonne: [480, 60], moyenne: [300, 45], mauvaise: [180, 35] };

const names = (await readdir(values.cache)).sort();
const cards = names.filter((f) => /^\d+-0\.(webp|jpg)$/.test(f));
const boxes = names.filter((f) => /^box-\d+\.jpg$/.test(f));
const fileOf = new Map(cards.map((f) => [Number(f.split('-')[0]), f]));
const picks = samplePool([...fileOf.keys()].sort((a, b) => a - b), Number(values.sample));
const jobs = [
  ...Object.keys(LEVELS).flatMap((level) => picks.map((id) => ({ level, id, file: fileOf.get(id) }))),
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
  const nameOf = nameOfCard({ byId: new Map(JSON.parse(await readFile(join(values.data, 'catalog.json'), 'utf8')).cards.map((c) => [c.id, c])) });
  // Résultat du suivi sur les deux passages, comme sur le site pour une image qui ne change pas.
  const hitOf = (r, rule) => { const t = createLiveTracker(nameOf, rule); return r.looks.reduce((hit, looks) => t.push(looks) ?? hit, null); };
  const exact = (r, hit) => !!hit && hit.id === r.id, right = (r, hit) => !!hit && (hit.id === r.id || hit.others.includes(r.id));
  const cells = (rule) => {
    const all = new Map(rows.map((r) => [r, hitOf(r, rule)]));
    return [
      ...Object.keys(LEVELS).map((level) => pct(pos.filter((r) => r.level === level), (r) => right(r, all.get(r)))),
      pct(pos, (r) => exact(r, all.get(r))),
      pct(pos, (r) => all.get(r) && !right(r, all.get(r))), pct(neg, (r) => !!all.get(r)),
    ].join(' | ');
  };
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b)[rows.length >> 1];
  const found = pct(pos, (r) => r.looks.flat().some((l) => l.cards.some((c) => c.id === r.id)));
  const lines = ['# Live : carte montrée n’importe où dans la vidéo', '',
    `${picks.length} cartes × 3 qualités de vidéo, ${neg.length} scènes sans carte. ${Math.round(ms)} ms par image (${shards} processus à la fois). Bonne carte parmi les proches : ${found}.`, '',
    '| sûre ≤ | écart ≥ | probable ≤ | écart ≥ | modèle ≥ | écart ≥ | bonne | moyenne | mauvaise | édition exacte (toutes) | mauvaise carte | fausses (sans carte) |', '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...[LIVE_RULE, ...[60, 64, 68].flatMap((s) => [66, 70].map((l) => ({ sure: { distance: s, gap: 8 }, likely: { distance: l, gap: 5 }, deep: LIVE_RULE.deep }))), ...[0.8, 0.85, 0.9, 2].flatMap((sim) => [0.05, 0.08, 0.12].map((gap) => ({ ...LIVE_RULE, deep: { sim, gap } })))]
      .map((r, i) => `| ${i ? '' : '**site** '}${r.sure.distance} | ${r.sure.gap} | ${r.likely.distance} | ${r.likely.gap} | ${r.deep.sim} | ${r.deep.gap} | ${cells(r)} |`)];
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'live-rows.json'), JSON.stringify(rows)); // résultats bruts, pour essayer d'autres règles sans tout refaire
  await writeFile(join(values.out, 'live.md'), lines.join('\n'));
  console.log(lines.join('\n'));
  // Les mêmes résultats bruts dans le journal (gzip, base64), lisibles sans télécharger l'artefact.
  for (const [i, part] of gzipSync(JSON.stringify(rows)).toString('base64').match(/.{1,4000}/g).entries()) console.log(`BRUT ${i} ${part}`);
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
  const detector = createDetector(await createRunner(ort, await readFile(new URL('../models/detector.onnx', import.meta.url))));
  const W = 720, H = 1280; // vidéo d'un live, tenue comme un téléphone

  async function scene({ file, level, seed, overlay = false }) {
    let s = seed % 2147483647;
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    for (let i = 0; i < 5; i++) rnd();
    const tiles = await Promise.all([0, 1, 2, 3].map(async (k) => ({
      input: await sharp(await image(boxes[Math.floor(rnd() * boxes.length)])).resize(Math.ceil(W / 2), Math.ceil(H / 2), { fit: 'cover' }).png().toBuffer(),
      left: (k % 2) * Math.floor(W / 2), top: Math.floor(k / 2) * Math.floor(H / 2),
    })));
    const back = await sharp(await sharp({ create: { width: W, height: H, channels: 3, background: '#777' } }).composite(tiles).png().toBuffer()).blur(1 + rnd() * 5).png().toBuffer();
    const layers = [];
    let ch = Math.round(H * 0.5);
    if (file) {
      ch = Math.round(H * (0.28 + rnd() * 0.42)); // d'une carte tenue loin à une carte qui remplit presque l'écran
      const cw = Math.round(ch * CARD_RATIO);
      const glare = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}"><g transform="rotate(${-45 + rnd() * 20} ${cw / 2} ${ch / 2})">${['#f66', '#ff6', '#66f'].map((c, i) => `<rect x="${-cw}" y="${ch * (0.2 + i * 0.12 + rnd() * 0.1)}" width="${cw * 3}" height="${ch * 0.05}" fill="${c}" opacity="0.4"/>`).join('')}</g></svg>`;
      const flat = await sharp(await image(file)).resize(cw, ch, { fit: 'fill' }).composite([{ input: Buffer.from(glare) }]).ensureAlpha().raw().toBuffer();
      // perspective (carte penchée vers l'avant ou sur le côté) : la carte est lue à travers un quadrilatère un peu plus grand
      const j = () => -rnd() * 0.07;
      const seenFrom = [[j() * cw, j() * ch], [cw * (1 - j()), j() * ch], [cw * (1 - j()), ch * (1 - j())], [j() * cw, ch * (1 - j())]];
      const bent = warpQuad(flat, cw, ch, seenFrom, cw, ch, { outside: 0 });
      const card = await sharp(Buffer.from(bent.rgba), { raw: { width: cw, height: ch, channels: 4 } }).rotate((rnd() - 0.5) * 24, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
      const m = await sharp(card).metadata();
      const w = Math.min(W, m.width), h = Math.min(H, m.height);
      const input = await sharp(card).extract({ left: (m.width - w) >> 1, top: (m.height - h) >> 1, width: w, height: h }).png().toBuffer();
      const left = Math.round(rnd() * (W - w)), top = Math.round(rnd() * (H - h));
      layers.push({ input, left, top });
      // doigts sur les bords, un de chaque côté
      const finger = (x, y, a) => `<rect x="${x - ch * 0.05}" y="${y - ch * 0.14}" width="${ch * 0.1}" height="${ch * 0.28}" rx="${ch * 0.05}" fill="#d9a184" stroke="#b57e62" transform="rotate(${a} ${x} ${y})"/>`;
      layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${finger(left, top + h * (0.1 + rnd() * 0.8), 60 + rnd() * 60)}${finger(left + w, top + h * (0.1 + rnd() * 0.8), 60 + rnd() * 60)}</svg>`), left: 0, top: 0 });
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
    const t0 = performance.now(), looks = [];
    for (const side of LIVE_SIDES) {
      let crop = null;
      const seen = await lookLive({ index, detector }, rgba, width, height, side, { onCrop: (c) => { crop = c; } });
      // comme pendant un live, le modèle regarde la plus grande carte quand l'empreinte ne tranche pas
      const second = deep && crop ? deep.index.nearest((await deep.embed([crop]))[0], { limit: 5 }) : [];
      looks.push(seen.map(({ cards: near }, i) => ({ cards: near, deep: i ? [] : second.map(({ id, sim }) => ({ id, sim: Math.round(sim * 1000) / 1000 })) })));
    }
    rows.push({ level: job.level, overlay: job.overlay, id: job.id, kind: job.file ? 'objet' : 'fond', looks, ms: (performance.now() - t0) / LIVE_SIDES.length });
  }
  process.send(rows, () => process.exit(0));
}
