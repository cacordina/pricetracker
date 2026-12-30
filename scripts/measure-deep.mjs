#!/usr/bin/env node
// Second recours sans contour (site/lib/deep.js), avec le moteur du site : cartes brillantes posées devant un fond
// chargé, et scènes sans carte (produits scellés, fonds) où rien ne doit être reconnu. Puis le renfort (site/lib/spotter.js) sur des
// cartes tenues à la main, à côté de ce que le scanner reconnaît sans lui. Écrit <out>/deep.md.
//   node scripts/measure-deep.mjs --data data --cache .images --ort .ort/node_modules/onnxruntime-web --out out [--sample 150]
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { cropRGBA, rotateQuarter, CARD_RATIO, SCAN_RULE } from '../site/lib/fingerprint.js';
import { lookAny, warpCard } from '../site/lib/contour.js';
import { createDetector } from '../site/lib/detect.js';
import { createRunner } from '../site/lib/engine.js';
import { lookLive, nameOfCard, withDistances } from '../site/lib/live.js';
import { createSpotter } from '../site/lib/spotter.js';
import { acceptMatch, createPoseSearch, GUIDE } from '../site/lib/scan.js';
import { loadDeep, acceptDeep, agreeing, photoWindows, windowsAround, bestWindow, DEEP_MARGINS, DEEP_FRAME_RULES } from '../site/lib/deep.js';
import { decode } from './build-fingerprints.mjs';
import { samplePool } from './lib/degrade-card.mjs';

const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' }, cache: { type: 'string', default: '.images' }, ort: { type: 'string' },
  out: { type: 'string', default: 'out' }, sample: { type: 'string', default: '150' },
} });
const sharp = (await import('sharp')).default;
const ort = await import(pathToFileURL(resolve(values.ort, 'dist/ort.wasm.min.mjs')).href);
ort.env.wasm.numThreads = 1; // comme sur le site (page non isolée)
const model = join(values.data, 'cardcorpus');
const deep = await loadDeep('modele', { ortImpl: ort, fetchImpl: async (url) => new Response(await readFile(join(model, url.split('/').at(-1).split('?')[0]))) });
const look = async (cards) => (await deep.embed(cards)).map((v) => deep.index.nearest(v, { limit: 5 }));

let seed = 11;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const names = await readdir(values.cache);
const cards = names.filter((f) => /^\d+-0\.(webp|jpg)$/.test(f));
const boxes = names.filter((f) => /^box-\d+\.jpg$/.test(f));
const fileOf = new Map(cards.map((f) => [Number(f.split('-')[0]), f]));
const picks = samplePool([...fileOf.keys()].sort((a, b) => a - b), Number(values.sample));
const image = (f) => readFile(join(values.cache, f));

/** Fond chargé : quatre produits scellés agrandis et flous. */
async function background(w, h) {
  const tiles = await Promise.all([0, 1, 2, 3].map(async (k) => ({
    input: await sharp(await image(boxes[Math.floor(rnd() * boxes.length)])).resize(Math.ceil(w / 2), Math.ceil(h / 2), { fit: 'cover' }).png().toBuffer(),
    left: (k % 2) * Math.floor(w / 2), top: Math.floor(k / 2) * Math.floor(h / 2),
  })));
  const buf = await sharp({ create: { width: w, height: h, channels: 3, background: '#777' } }).composite(tiles).png().toBuffer();
  return sharp(buf).blur(1 + rnd() * 5).png().toBuffer();
}
/** Scène w × h : `file` posé dessus (hauteur `part` de l'image, penché, décalé de `shift`), reflet, flou, compression. */
async function scene(file, w, h, part, shift, held = false) {
  const layers = [];
  if (file) {
    const ch = Math.round(h * part), cw = Math.round(ch * CARD_RATIO);
    let card = await sharp(await image(file)).resize(cw, ch, { fit: 'fill' }).png().toBuffer();
    const glare = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}"><g transform="rotate(${-45 + rnd() * 20} ${cw / 2} ${ch / 2})">${['#f66', '#ff6', '#66f'].map((c, i) => `<rect x="${-cw}" y="${ch * (0.2 + i * 0.12 + rnd() * 0.1)}" width="${cw * 3}" height="${ch * 0.05}" fill="${c}" opacity="0.45"/>`).join('')}</g></svg>`;
    card = await sharp(card).composite([{ input: Buffer.from(glare) }]).png().toBuffer();
    card = await sharp(card).rotate((rnd() - 0.5) * 14, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    if (held) card = await inHand(card);
    const m = await sharp(card).metadata();
    const at = (size, len) => Math.max(0, Math.min(size - len, Math.round((size - len) / 2 + (rnd() - 0.5) * size * shift)));
    if (m.width <= w && m.height <= h) layers.push({ input: card, left: at(w, m.width), top: at(h, m.height) });
  }
  const buf = await sharp(await background(w, h)).composite(layers).png().toBuffer();
  const shot = async (input) => decode(sharp, await sharp(await sharp(input).modulate({ brightness: 0.8 + rnd() * 0.35 }).blur(0.5 + rnd()).jpeg({ quality: 65 }).toBuffer()).png().toBuffer());
  if (!held) return shot(buf);
  // deux images qui se suivent : la main bouge un peu
  const moved = await sharp(buf).extract({ left: 3, top: 4, width: w - 6, height: h - 8 }).resize(w, h, { fit: 'fill' }).png().toBuffer();
  return [await shot(buf), await shot(moved)];
}
/** Pochette (bord clair) et doigts sur les bords de la carte. */
async function inHand(card) {
  const pad = 8, m = await sharp(card).metadata(), w = m.width + 2 * pad, h = m.height + 2 * pad;
  const finger = (x, y, a) => `<rect x="${x - 15}" y="${y - 45}" width="30" height="90" rx="15" fill="#d9a184" stroke="#b57e62" transform="rotate(${a} ${x} ${y})"/>`;
  const hand = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${finger(w * 0.06, h * (0.4 + rnd() * 0.5), 60 + rnd() * 60)}${finger(w * 0.94, h * (0.4 + rnd() * 0.5), 60 + rnd() * 60)}${rnd() < 0.5 ? finger(w * (0.25 + rnd() * 0.5), h * 0.97, rnd() * 40 - 20) : ''}</svg>`;
  return sharp(card).extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 235, g: 240, b: 245, alpha: 0.4 } }).png().toBuffer()
    .then((b) => sharp(b).composite([{ input: Buffer.from(hand) }]).png().toBuffer());
}
async function byFrame({ rgba, width, height }) {
  const [a, b] = await look(DEEP_MARGINS.map((m) => cropRGBA(rgba, width, height, { x: GUIDE.x + m, y: GUIDE.y + m, w: GUIDE.w - 2 * m, h: GUIDE.h - 2 * m })));
  return agreeing(a, b);
}
async function byWindows({ rgba, width, height }) { // comme deepWindows dans scan-worker.js
  const run = async (list) => { const t = []; for (let i = 0; i < list.length; i += 2) t.push(...await look(list.slice(i, i + 2).map((r) => cropRGBA(rgba, width, height, r)))); return t; };
  const list = photoWindows(width, height, CARD_RATIO), tops = await run(list), found = bestWindow(tops);
  if (found.length) return found;
  const at = tops.reduce((best, t, i) => (t[0].sim > tops[best][0].sim ? i : best), 0);
  return bestWindow([tops[at], ...await run(windowsAround(list[at]))]);
}

const t0 = Date.now(), log = (m) => console.log(`${m} : ${((Date.now() - t0) / 1000).toFixed(0)} s`);
const pos = [], neg = [];
for (const id of picks) pos.push({ id, top: await byFrame(await scene(fileOf.get(id), 375, 524, 0.5 + rnd() * 0.3, 0.08)) });
log('cadre, avec carte');
for (const box of boxes) neg.push(await byFrame(await scene(box, 375, 524, 0.5 + rnd() * 0.3, 0.08)));
for (let k = 0; k < 250; k++) neg.push(await byFrame(await scene(null, 375, 524, 0, 0)));
log('cadre, sans carte');
const photoPos = [], photoNeg = [];
for (const id of picks.slice(0, 60)) photoPos.push({ id, top: await byWindows(await scene(fileOf.get(id), 450, 800, 0.3 + rnd() * 0.2, 0.4)) });
for (let k = 0; k < 80; k++) photoNeg.push(await byWindows(await scene(k % 2 ? boxes[k % boxes.length] : null, 450, 800, 0.3 + rnd() * 0.2, 0.4)));
log('photos');

// ---------- Renfort : le détecteur du live au service du scanner ----------
const cv = createRequire(import.meta.url)('@techstark/opencv-js');
if (!cv.Mat) await new Promise((done) => { cv.onRuntimeInitialized = done; });
const index = new Uint8Array(await readFile(join(values.data, 'fingerprints.bin')));
const nameOf = nameOfCard({ byId: new Map(JSON.parse(await readFile(join(values.data, 'catalog.json'), 'utf8')).cards.map((c) => [c.id, c])) });
const detector = createDetector(await createRunner(ort, await readFile(new URL('../models/detector.onnx', import.meta.url))));
/** Le scanner sans renfort, sur une image : empreinte (contour ou cadre), et modèle (contour, dans les deux sens, ou cadre). */
async function without({ rgba, width, height }) {
  const seen = lookAny(cv, index, createPoseSearch(), rgba, width, height, { rule: SCAN_RULE, accept: acceptMatch });
  if (acceptMatch(seen.top, SCAN_RULE)) return { print: seen.top.map((c) => c.id), all: seen.top.map((c) => c.id) };
  if (seen.seen) {
    const card = warpCard(cv, rgba, width, height, seen.seen);
    const [a, b] = await look([card, { ...rotateQuarter(card.rgba, card.width, card.height, 2) }]);
    const top = a[0].sim >= b[0].sim ? a : b;
    if (acceptDeep(top)) return { all: top.map((c) => c.id) };
  }
  const top = await byFrame({ rgba, width, height });
  return { all: acceptDeep(top, DEEP_FRAME_RULES) ? top.map((c) => c.id) : null };
}
/** Le renfort seul, avec ou sans le modèle : carte reconnue au plus tard sur la dernière des images. */
const spotMs = [];
async function reinforced(images, model) {
  const spotter = createSpotter(index, { liveBase: '', nameOf, recognise: model ? async (c) => withDistances(index, c, (await look([c]))[0]) : undefined },
    { create: () => ({ liveReady: true, live: (rgba, w, h, side, onCrop) => lookLive({ index, detector }, rgba, w, h, side, { onCrop }), close() {} }) });
  for (const { rgba, width, height } of images) {
    const r = await spotter.look(rgba, width, height);
    if (!model) spotMs.push(spotter.state.ms);
    if (r) return r.ids;
  }
  return null;
}
const METHODS = ['empreinte seule', 'scanner sans renfort', 'renfort sans modèle', 'renfort', 'scanner avec renfort'];
async function compare(images) {
  const before = [await without(images[0]), await without(images[1])];
  const print = before[0].print ?? before[1].print ?? null, all = before[0].all ?? before[1].all ?? null, fit = await reinforced(images, false), full = await reinforced(images, true);
  return [print, all, fit, full, print ?? full ?? all];
}
const held = [], heldNone = [];
for (const id of picks) held.push({ id, by: await compare(await scene(fileOf.get(id), 375, 524, 0.5 + rnd() * 0.3, 0.08, true)) });
for (let k = 0; k < Math.min(200, 2 * picks.length); k++) heldNone.push(await compare(await scene(k % 2 ? boxes[k % boxes.length] : null, 375, 524, 0.5 + rnd() * 0.3, 0.08, true)));
log('renfort');

const pct = (n, d) => `${(100 * n / d).toFixed(1)} %`;
const right = (q) => q.top.slice(0, 3).some((r) => r.id === q.id);
const row = (rules) => {
  const ok = pos.filter((q) => acceptDeep(q.top, rules));
  return `${pct(ok.filter(right).length, pos.length)} | ${pct(ok.filter((q) => !right(q)).length, pos.length)} | ${pct(neg.filter((t) => acceptDeep(t, rules)).length, neg.length)} |`;
};
const lines = ['# Second recours sans contour', '', `${pos.length} cartes devant un fond chargé, ${neg.length} scènes sans carte ; deux découpages qui s'accordent.`, '',
  '| similarité ≥ | écart avec la 5e ≥ | reconnues | mauvaise carte | fausses (sans carte) |', '|---:|---:|---:|---:|---:|',
  `| règle du site | ${JSON.stringify(DEEP_FRAME_RULES)} | ${row(DEEP_FRAME_RULES)}`,
  ...[0.75, 0.78, 0.8, 0.82, 0.85, 0.88].flatMap((minSim) => [0.06, 0.08, 0.1, 0.12, 0.15].map((minGap) => `| ${minSim} | ${minGap} | ${row([{ minSim, minGap, gapRank: 4 }])}`)), '',
  '## Photos, par fenêtres', '', `${photoPos.length} photos avec une carte n'importe où, ${photoNeg.length} sans.`, '',
  `Reconnues : ${pct(photoPos.filter(right).length, photoPos.length)} ; mauvaise carte : ${pct(photoPos.filter((q) => q.top.length && !right(q)).length, photoPos.length)} ; fausses sans carte : ${pct(photoNeg.filter((t) => t.length).length, photoNeg.length)}.`];
lines.push('', '## Renfort : cartes tenues à la main', '', `${held.length} cartes en pochette, tenues à la main devant un fond chargé, ${heldNone.length} scènes sans carte ; deux images qui se suivent. Renfort : ${Math.round(spotMs.sort((a, b) => a - b)[spotMs.length >> 1])} ms par image, sans le modèle.`, '',
  '| méthode | reconnues | mauvaise carte | fausses (sans carte) |', '|---|---:|---:|---:|', ...METHODS.map((name, m) => {
    const ok = held.filter((q) => q.by[m]), good = ok.filter((q) => q.by[m].slice(0, 3).includes(q.id) || nameOf(q.by[m][0]) === nameOf(q.id));
    return `| ${name} | ${pct(good.length, held.length)} | ${pct(ok.length - good.length, held.length)} | ${pct(heldNone.filter((by) => by[m]).length, heldNone.length)} |`;
  }));
await mkdir(values.out, { recursive: true });
await writeFile(join(values.out, 'deep.md'), lines.join('\n'));
console.log(lines.join('\n'));
process.exit(0);
