#!/usr/bin/env node
// Précision de la reconnaissance par empreinte, avant de construire le scanner :
//   node scripts/measure-fingerprints.mjs --data data --cache .images --out out [--sample 1500]
// Prend des cartes au hasard (toujours les mêmes), abîme leur image comme le ferait une photo (flou, lumière,
// teinte, compression, cadrage, rotation), recalcule l'empreinte et cherche la carte dans tout l'index. Mesure aussi
// la seconde image des cartes qui en ont deux (autre source, autre numérisation : le cas le plus réaliste).
// Résultats avec et sans filtre par numéro (le numéro lu sur la carte réduit les candidats). Écrit out/measure.md.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { scanHash, nearest, RECORD, SCAN_BYTES, SCAN_BITS, SCAN_MAX_DISTANCE, SCAN_MIN_GAP, SCAN_RULE } from '../site/lib/fingerprint.js';
import { acceptMatch, lookFrame, lookRect, createPoseSearch, POSES } from '../site/lib/scan.js';
import { decode } from './build-fingerprints.mjs';
import { lookAny, lookPhoto } from '../site/lib/contour.js';
import { createRequire } from 'node:module';
import { degradations } from './lib/degrade.mjs';

const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' }, cache: { type: 'string', default: '.images' },
  out: { type: 'string', default: 'out' }, sample: { type: 'string', default: '1500' },
} });
const sharp = (await import('sharp')).default;
// OpenCV (contour de la carte) : paquet npm installé à côté de sharp ; mesure du contour sautée s'il manque.
let cv = null;
try {
  cv = createRequire(import.meta.url)('@techstark/opencv-js');
  if (!cv.Mat) await new Promise((resolve) => { cv.onRuntimeInitialized = resolve; });
} catch { cv = null; }
const catalog = JSON.parse(await readFile(join(values.data, 'catalog.json'), 'utf8'));
const index = new Uint8Array(await readFile(join(values.out, 'fingerprints.bin')));
const alt = new Uint8Array(await readFile(join(values.out, 'fingerprints-alt.bin')));

const records = (buf) => {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = [];
  for (let o = 0; o + RECORD <= buf.length; o += RECORD) out.push({ id: view.getUint32(o, true), hash: buf.slice(o + 4, o + 4 + SCAN_BYTES) });
  return out;
};

// Candidats quand le numéro est lu : même numéro ; ou même numéro et même total imprimé (« 112/098 »).
const byId = new Map(catalog.cards.map((c) => [c.id, c]));
const printedTotal = (c) => catalog.sets[c.s]?.official ?? null;
const groups = (key) => {
  const m = new Map();
  for (const c of catalog.cards) { const k = key(c); if (!m.has(k)) m.set(k, new Set()); m.get(k).add(c.id); }
  return (c) => m.get(key(c));
};
const FILTERS = [
  { name: 'sans filtre', only: () => null },
  { name: 'numéro', only: groups((c) => c.n) },
  { name: 'numéro/total', only: groups((c) => `${c.n}/${printedTotal(c)}`) },
];

const DEGRADATIONS = degradations(sharp);

// Échantillon fixe (graine constante) parmi les cartes indexées dont l'image est en cache.
const cached = new Set((await readdir(values.cache)).filter((f) => /-0\.\w+$/.test(f)).map((f) => f));
const fileOf = (id) => [`${id}-0.webp`, `${id}-0.jpg`].find((f) => cached.has(f));
let seed = 42;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const pool = records(index).filter((r) => fileOf(r.id));
for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
const sample = pool.slice(0, Number(values.sample));

const threshold = SCAN_MAX_DISTANCE; // distance maximale pour « reconnue »
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const p99 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length * 0.99)] : null; };
const p90 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length * 0.9)] : null; };

/** Résultats d'une série de requêtes { id, hash } pour chaque filtre. */
function score(queries) {
  return FILTERS.map((f) => {
    let top1 = 0, top3 = 0, accepted = 0, acceptedRight = 0, ties = 0;
    const right = [], wrong = [];
    for (const q of queries) {
      const card = byId.get(q.id);
      const found = nearest(index, q.hash, { limit: 50, only: f.only(card) });
      const rank = found.findIndex((r) => r.id === q.id);
      const best = found[0];
      if (rank === 0) top1++;
      if (rank >= 0 && rank < 3) top3++;
      if (rank > 0 && found[rank].distance === best.distance) ties++;
      if (best.distance <= threshold) { accepted++; if (best.id === q.id) acceptedRight++; }
      if (rank >= 0) right.push(found[rank].distance);
      const firstWrong = found.find((r) => r.id !== q.id);
      if (firstWrong) wrong.push(firstWrong.distance);
    }
    const n = queries.length || 1;
    return { filter: f.name, top1: top1 / n, top3: top3 / n, ties: ties / n, accepted: accepted / n, precision: accepted ? acceptedRight / accepted : null,
      right: [median(right), p90(right), p99(right)], wrong: median(wrong) };
  });
}

const rows = [];
const positives = []; // requêtes réalistes, pour régler la règle d'acceptation
const POSITIVE = ['photo', 'dark', 'light', 'rotate', 'small'];
const t0 = Date.now();
for (const d of DEGRADATIONS) {
  const queries = [];
  for (const r of sample) {
    const buf = await readFile(join(values.cache, fileOf(r.id)));
    const img = await d.make(buf);
    const { rgba, width, height } = await decode(sharp, await img.png().toBuffer());
    queries.push({ id: r.id, hash: scanHash(rgba, width, height) });
  }
  if (POSITIVE.includes(d.key)) positives.push(...queries.map((q) => ({ ...q, kind: d.name })));
  rows.push({ name: d.name, count: queries.length, results: score(queries) });
  console.log(`${d.name} : ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
const altQueries = records(alt);
rows.push({ name: 'seconde image (autre source)', count: altQueries.length, results: score(altQueries) });
positives.push(...altQueries.map((q) => ({ ...q, kind: 'seconde image' })));

// ---------- Images qui ne sont pas des cartes : le scanner ne doit rien reconnaître ----------
// Photos des produits scellés (boîtes, boosters : TCGplayer), surfaces (tables, feuille, main), gros plans sur une
// partie de carte (téléphone trop près : il ne faut pas annoncer une autre carte).
const negatives = [];
const boxes = [...new Set(Object.values(catalog.sets).map((x) => x.box).filter(Boolean))];
for (const box of boxes) {
  const file = join(values.cache, `box-${box}.jpg`);
  let buf = null;
  try { buf = await readFile(file); } catch {
    try {
      const res = await fetch(`https://tcgplayer-cdn.tcgplayer.com/product/${box}_200w.jpg`, { headers: { 'user-agent': 'jp-card-price-tracker' } });
      if (res.ok) { buf = Buffer.from(await res.arrayBuffer()); await writeFile(file, buf); }
    } catch { /* image indisponible */ }
  }
  if (!buf) continue;
  for (const d of DEGRADATIONS.filter((x) => ['origin', 'photo'].includes(x.key))) {
    try {
      const { rgba, width, height } = await decode(sharp, await (await d.make(buf)).png().toBuffer());
      negatives.push({ kind: 'produit scellé', hash: scanHash(rgba, width, height) });
    } catch { /* illisible */ }
  }
}
for (let k = 0; k < 120; k++) {
  // Surface : couleur de fond, dégradé, grain, éventuellement un objet sombre ou clair au milieu.
  const w = 240, h = 335, px = Buffer.alloc(w * h * 3);
  const base = [rnd() * 255, rnd() * 255, rnd() * 255], tilt = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5].map((v) => v * 120);
  const blob = rnd() < 0.5 ? { x: rnd() * w, y: rnd() * h, r: 30 + rnd() * 90, c: [rnd() * 255, rnd() * 255, rnd() * 255] } : null;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = y / h, n = (rnd() - 0.5) * 30;
    let c = base.map((b, i) => b + tilt[i] * t + n);
    if (blob && (x - blob.x) ** 2 + (y - blob.y) ** 2 < blob.r ** 2) c = blob.c.map((v) => v + n);
    px.set(c.map((v) => Math.max(0, Math.min(255, Math.round(v)))), (y * w + x) * 3);
  }
  const { rgba, width, height } = await decode(sharp, await sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer());
  negatives.push({ kind: 'surface', hash: scanHash(rgba, width, height) });
}
for (const r of sample.slice(0, 300)) {
  const buf = await readFile(join(values.cache, fileOf(r.id)));
  const { width, height } = await sharp(buf).metadata();
  // Un quart de la carte (illustration ou bas de carte), agrandi.
  const left = Math.round(width * (0.1 + rnd() * 0.4)), top = Math.round(height * (0.1 + rnd() * 0.45));
  const part = sharp(buf).extract({ left, top, width: Math.round(width * 0.45), height: Math.round(height * 0.45) }).resize({ width: 300 });
  const { rgba, width: pw, height: ph } = await decode(sharp, await part.png().toBuffer());
  negatives.push({ kind: 'gros plan', id: r.id, hash: scanHash(rgba, pw, ph) });
}
console.log(`${negatives.length} images qui ne sont pas des cartes : ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// Règle d'acceptation : part des vraies cartes reconnues, part où la bonne carte est alors parmi les 3 proposées,
// part des autres images faussement reconnues. Une image à la fois : le scanner exige en plus 3 images sur 4.
const posTop = positives.map((q) => ({ ...q, top: nearest(index, q.hash, { limit: 8 }) }));
const negTop = negatives.map((q) => ({ ...q, top: nearest(index, q.hash, { limit: 8 }) }));
const grid = [];
for (const maxDistance of [55, 60, 65, 70, 75, 80]) {
  for (const minGap of [0, 6, 10, 12, 14, 18]) {
    const rule = { maxDistance, minGap };
    const acc = posTop.filter((q) => acceptMatch(q.top, rule));
    const shownRight = acc.filter((q) => q.top.slice(0, 3).some((r) => r.id === q.id)).length;
    const falsePos = Object.fromEntries(['produit scellé', 'surface', 'gros plan'].map((kind) => {
      const list = negTop.filter((q) => q.kind === kind);
      return [kind, list.length ? list.filter((q) => acceptMatch(q.top, rule)).length / list.length : null];
    }));
    grid.push({ maxDistance, minGap, accepted: acc.length / posTop.length, right: acc.length ? shownRight / acc.length : null, falsePos });
  }
}

const pct = (x) => (x === null ? '—' : `${(x * 100).toFixed(1)} %`);
const lines = [
  `# Reconnaissance par empreinte de scan (${SCAN_BITS} bits)`,
  '',
  `Index : ${index.length / RECORD} cartes. Échantillon : ${sample.length} cartes. Seuil « reconnue » : distance ≤ ${threshold}.`,
  '',
  'top 1 / top 3 : la bonne carte est la 1re / parmi les 3 premières. ex aequo : une autre carte est à égalité devant (même illustration). ',
  'reconnues : 1re carte sous le seuil ; justes : part des reconnues qui sont la bonne carte. distances : bonne carte (médiane, 90e et 99e centiles) — meilleure mauvaise (médiane).',
  '',
];
for (const f of FILTERS.map((x) => x.name)) {
  lines.push(`## ${f}`, '', '| image | cartes | top 1 | top 3 | ex aequo | reconnues | justes | distances |', '|---|---:|---:|---:|---:|---:|---:|---|');
  for (const row of rows) {
    const r = row.results.find((x) => x.filter === f);
    lines.push(`| ${row.name} | ${row.count} | ${pct(r.top1)} | ${pct(r.top3)} | ${pct(r.ties)} | ${pct(r.accepted)} | ${pct(r.precision)} | ${r.right[0]} / ${r.right[1]} / ${r.right[2]} — ${r.wrong} |`);
  }
  lines.push('');
}
// ---------- Scènes caméra : le pipeline du téléphone ----------
// L'aperçu (aux proportions d'une carte) montre la carte posée dans le cadre de visée, sur un fond texturé (bois,
// tissu, dégradé), à une taille et un angle variables, avec lumière, teinte, flou et compression ; puis lookFrame
// (plusieurs découpages autour du cadre), comme sur le téléphone. Sans carte : fond seul, produit scellé dans le cadre.
const FW = 375, FH = Math.round(FW * 88 / 63);
// `res` : taille de l'aperçu en multiples de FW (2 : image de la caméra avant réduction).
function texture(res = 1) {
  const W = FW * res, H = FH * res;
  const px = Buffer.alloc(W * H * 3);
  const kind = Math.floor(rnd() * 3), base = [rnd() * 200 + 30, rnd() * 200 + 30, rnd() * 200 + 30], f = (4 + rnd() * 12) * res, g = rnd() * 6;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const n = (rnd() - 0.5) * 30;
    const v = kind === 0 ? 30 * Math.sin(x / f + Math.sin(y / (40 * res)) * g) : kind === 1 ? 25 * Math.sign(Math.sin(x / f) * Math.sin(y / f)) : 60 * (y / H - 0.5);
    px.set(base.map((b) => Math.max(0, Math.min(255, Math.round(b + v + n)))), (y * W + x) * 3);
  }
  return sharp(px, { raw: { width: W, height: H, channels: 3 } });
}
/** Reflets : 1 à 3 taches blanches à bord doux sur la carte (5 à 20 % de sa surface). */
function glareSvg(w, h) {
  const spots = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => {
    const rx = w * (0.1 + rnd() * 0.25), ry = h * (0.05 + rnd() * 0.15);
    return `<ellipse cx="${w * (0.2 + rnd() * 0.6)}" cy="${h * (0.15 + rnd() * 0.7)}" rx="${rx}" ry="${ry}" fill="url(#g)" transform="rotate(${(rnd() - 0.5) * 60} ${w / 2} ${h / 2})"/>`;
  }).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><radialGradient id="g"><stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset="0.6" stop-color="#fff" stop-opacity="0.95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>${spots}</svg>`);
}
// `turn` : carte tournée de quarts de tour (2 : à l'envers ; 1 : couchée, alors à la largeur du cadre) ; `angle` : inclinaison
// en degrés (par défaut entre −5 et +5).
async function scene(buf, { glare = false, turn = 0, angle = null, scale = 0.7 + rnd() * 0.16, shift = 0.04, shear = 0, res = 1 } = {}) {
  angle ??= (rnd() - 0.5) * 10;
  const FW_ = FW * res, FH_ = FH * res;
  const cw = Math.round(FW_ * scale * (turn % 2 ? 63 / 88 : 1)), chh = Math.round(cw * 88 / 63);
  let cardImg = sharp(buf).resize(cw, chh, { fit: 'fill' });
  if (glare) cardImg = sharp(await cardImg.png().toBuffer()).composite([{ input: glareSvg(cw, chh) }]);
  if (shear) cardImg = sharp(await cardImg.png().toBuffer()).affine([[1, shear], [0, 1 - Math.abs(shear) / 2]], { background: { r: 0, g: 0, b: 0, alpha: 0 } });
  let card = await sharp(await cardImg.png().toBuffer()).rotate(turn * 90 + angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  let m = await sharp(card).metadata();
  // très penchée, la carte peut déborder de l'aperçu : réduite pour y tenir
  if (m.width > FW_ || m.height > FH_) { card = await sharp(card).resize(FW_, FH_, { fit: 'inside' }).png().toBuffer(); m = await sharp(card).metadata(); }
  const left = Math.round((FW_ - m.width) / 2 + (rnd() - 0.5) * FW_ * shift), top = Math.round((FH_ - m.height) / 2 + (rnd() - 0.5) * FH_ * shift);
  let img = (await texture(res)).composite([{ input: card, left: Math.max(0, left), top: Math.max(0, top) }]);
  img = sharp(await img.png().toBuffer()).modulate({ brightness: 0.75 + rnd() * 0.45 });
  if (rnd() < 0.5) img = img.linear([1 + rnd() * 0.15, 1, 1 - rnd() * 0.15], [0, 0, 0]);
  if (rnd() < 0.5) img = img.blur((0.5 + rnd()) * res);
  return sharp(await img.jpeg({ quality: 60 }).toBuffer());
}
async function look(img, opts = {}) {
  const { rgba, width, height } = await decode(sharp, await img.png().toBuffer());
  return lookFrame(index, rgba, width, height, undefined, opts).top;
}
/** Les deux calculs (reflets neutralisés ou non) sur la même image. */
async function lookBoth(img) {
  const buf = await img.png().toBuffer();
  return { off: await look(sharp(buf)), on: await look(sharp(buf), { glare: true }) };
}
const camPos = [];
for (const r of sample.slice(0, 600)) camPos.push({ id: r.id, top: await look(await scene(await readFile(join(values.cache, fileOf(r.id))))) });
const camNeg = [];
for (let k = 0; k < 150; k++) camNeg.push({ kind: 'table seule', top: await look(await texture()) });
for (const box of boxes) {
  try { camNeg.push({ kind: 'produit scellé', top: await look(await scene(await readFile(join(values.cache, `box-${box}.jpg`)))) }); } catch { /* absente */ }
}
console.log(`scènes caméra : ${camPos.length} cartes, ${camNeg.length} sans carte (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
// Reflets : scènes avec reflets, scènes sans, et scènes sans carte ; empreinte avec et sans neutralisation.
const glarePos = [], plainPos = [], glareNeg = [];
for (const r of sample.slice(0, 400)) {
  const buf = await readFile(join(values.cache, fileOf(r.id)));
  glarePos.push({ id: r.id, ...(await lookBoth(await scene(buf, { glare: true }))) });
  plainPos.push({ id: r.id, ...(await lookBoth(await scene(buf))) });
}
for (let k = 0; k < 100; k++) glareNeg.push({ kind: 'table seule', ...(await lookBoth(await texture())) });
for (const box of boxes) {
  try { glareNeg.push({ kind: 'produit scellé', ...(await lookBoth(await scene(await readFile(join(values.cache, `box-${box}.jpg`)), { glare: rnd() < 0.5 }))) }); } catch { /* absente */ }
}
console.log(`reflets : ${((Date.now() - t0) / 1000).toFixed(0)} s`);
const glareRows = [];
for (const rule of [{ maxDistance: 70, minGap: 12 }, { maxDistance: 75, minGap: 16 }, { maxDistance: 80, minGap: 20 }]) {
  for (const mode of ['off', 'on']) {
    const rate = (list) => list.filter((q) => acceptMatch(q[mode], rule) && q[mode].slice(0, 3).some((r) => r.id === q.id)).length / list.length;
    const fp = (kind) => { const l = glareNeg.filter((q) => q.kind === kind); return l.length ? l.filter((q) => acceptMatch(q[mode], rule)).length / l.length : null; };
    glareRows.push({ rule, mode, glare: rate(glarePos), plain: rate(plainPos), top1: glarePos.filter((q) => q[mode][0]?.id === q.id).length / glarePos.length, table: fp('table seule'), box: fp('produit scellé') });
  }
}

const camGrid = [];
for (const maxDistance of [70, 75, 80, 85, 90, 95, 100]) {
  for (const minGap of [12, 16, 20, 24, 28]) {
    const rule = { maxDistance, minGap };
    const acc = camPos.filter((q) => acceptMatch(q.top, rule));
    const right = acc.filter((q) => q.top.slice(0, 3).some((r) => r.id === q.id)).length;
    const fp = Object.fromEntries(['table seule', 'produit scellé'].map((kind) => {
      const list = camNeg.filter((q) => q.kind === kind);
      return [kind, list.length ? list.filter((q) => acceptMatch(q.top, rule)).length / list.length : null];
    }));
    camGrid.push({ maxDistance, minGap, accepted: acc.length / camPos.length, right: acc.length ? right / acc.length : null, fp });
  }
}
const camTop1 = camPos.filter((q) => q.top[0]?.id === q.id).length / camPos.length;
const camTop3 = camPos.filter((q) => q.top.slice(0, 3).some((r) => r.id === q.id)).length / camPos.length;

lines.push('## Règle d’acceptation du scanner', '',
  `Vraies cartes : ${posTop.length} (photo, sombre, claire, rotation, petite, seconde image). Autres images : ${negTop.length}. Réglage actuel : distance ≤ ${SCAN_MAX_DISTANCE}, écart ≥ ${SCAN_MIN_GAP}.`,
  'reconnues : part des vraies cartes acceptées ; bonne parmi les 3 : quand acceptée, la bonne carte est parmi les 3 proposées ; puis part des autres images faussement acceptées.', '',
  '| distance ≤ | écart ≥ | reconnues | bonne parmi les 3 | produit scellé | surface | gros plan |', '|---:|---:|---:|---:|---:|---:|---:|',
  ...grid.map((g) => `| ${g.maxDistance} | ${g.minGap} | ${pct(g.accepted)} | ${pct(g.right)} | ${pct(g.falsePos['produit scellé'])} | ${pct(g.falsePos.surface)} | ${pct(g.falsePos['gros plan'])} |`), '');
lines.push('## Scènes caméra (pipeline du téléphone)', '',
  `Cartes posées dans le cadre sur fond texturé : ${camPos.length} ; bonne carte en tête ${pct(camTop1)}, parmi les 3 premières ${pct(camTop3)}. Scènes sans carte : ${camNeg.length}.`, '',
  '| distance ≤ | écart ≥ | reconnues | bonne parmi les 3 | table seule | produit scellé |', '|---:|---:|---:|---:|---:|---:|',
  ...camGrid.map((g) => `| ${g.maxDistance} | ${g.minGap} | ${pct(g.accepted)} | ${pct(g.right)} | ${pct(g.fp['table seule'])} | ${pct(g.fp['produit scellé'])} |`), '');
lines.push('## Reflets', '',
  `Scènes caméra avec reflets (${glarePos.length}) et sans (${plainPos.length}) ; scènes sans carte : ${glareNeg.length}. reconnues : acceptée et bonne carte parmi les 3.`, '',
  '| règle | reflets neutralisés | reconnues avec reflets | en tête avec reflets | reconnues sans reflet | table seule | produit scellé |', '|---|---|---:|---:|---:|---:|---:|',
  ...glareRows.map((g) => `| ≤ ${g.rule.maxDistance}, écart ≥ ${g.rule.minGap} | ${g.mode === 'on' ? 'oui' : 'non'} | ${pct(g.glare)} | ${pct(g.top1)} | ${pct(g.plain)} | ${pct(g.table)} | ${pct(g.box)} |`), '');
// ---------- Sens de la carte ----------
// Cartes posées droites (±5°), penchées (8 à 15°), à l'envers ou couchées ; analyse sans recherche du sens (comme avant)
// et avec (createPoseSearch, 4 images successives de la même scène, comme sur le téléphone). Scènes sans carte : fausses
// reconnaissances avec recherche du sens (plus de sens essayés, plus de risques).
const RULE = SCAN_RULE;
const SITUATIONS = [
  { name: 'droite (±5°)', opts: () => ({}) },
  { name: 'penchée (8 à 15°)', opts: () => ({ angle: (rnd() < 0.5 ? -1 : 1) * (8 + rnd() * 7) }) },
  { name: 'à l’envers', opts: () => ({ turn: 2 }) },
  { name: 'couchée', opts: () => ({ turn: rnd() < 0.5 ? 1 : 3 }) },
  { name: 'de biais (perspective)', opts: () => ({ shear: (rnd() < 0.5 ? -1 : 1) * (0.1 + rnd() * 0.12) }) },
  { name: 'petite et décalée', opts: () => ({ scale: 0.45 + rnd() * 0.15, shift: 0.25 }) },
];
const raw = async (img) => decode(sharp, await img.png().toBuffer());
const poseRows = [];
const timing = { plain: [], search: [], any: [] };
for (const sit of SITUATIONS) {
  const res = { plain: [], search: [], any: [] };
  for (const r of sample.slice(0, 300)) {
    const f = await raw(await scene(await readFile(join(values.cache, fileOf(r.id))), sit.opts()));
    let t = performance.now();
    res.plain.push({ id: r.id, top: lookFrame(index, f.rgba, f.width, f.height).top });
    timing.plain.push(performance.now() - t);
    const search = createPoseSearch();
    let top = [];
    for (let k = 0; k < 4; k++) { t = performance.now(); top = search.look(index, f.rgba, f.width, f.height).top; timing.search.push(performance.now() - t); }
    res.search.push({ id: r.id, top });
    if (cv) {
      const s2 = createPoseSearch();
      let top2 = [];
      for (let k = 0; k < 4; k++) { t = performance.now(); top2 = lookAny(cv, index, s2, f.rgba, f.width, f.height, { rule: RULE, accept: acceptMatch }).top; timing.any.push(performance.now() - t); }
      res.any.push({ id: r.id, top: top2 });
    }
  }
  const rate = (list) => ({
    top1: list.filter((q) => q.top[0]?.id === q.id).length / list.length,
    ok: list.filter((q) => acceptMatch(q.top, RULE) && q.top.slice(0, 3).some((x) => x.id === q.id)).length / list.length,
  });
  poseRows.push({ name: sit.name, plain: rate(res.plain), search: rate(res.search), any: res.any.length ? rate(res.any) : null });
}
const poseNeg = [];
for (let k = 0; k < 150; k++) poseNeg.push(await raw(await texture()));
for (const box of boxes) {
  try { poseNeg.push(await raw(await scene(await readFile(join(values.cache, `box-${box}.jpg`)), { turn: Math.floor(rnd() * 4) }))); } catch { /* absente */ }
}
const negRate = (fn) => poseNeg.filter(fn).length / poseNeg.length;
const fpPlain = negRate((f) => acceptMatch(lookFrame(index, f.rgba, f.width, f.height).top, RULE));
const fpSearch = negRate((f) => {
  const search = createPoseSearch();
  return Array.from({ length: 4 }, () => search.look(index, f.rgba, f.width, f.height).top).some((top) => acceptMatch(top, RULE));
});
const fpAny = cv ? negRate((f) => {
  const search = createPoseSearch();
  return Array.from({ length: 4 }, () => lookAny(cv, index, search, f.rgba, f.width, f.height, { rule: RULE, accept: acceptMatch }).top).some((top) => acceptMatch(top, RULE));
}) : null;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
lines.push('## Sens de la carte', '',
  `300 cartes par situation, scènes caméra. reconnues : acceptée (distance ≤ ${SCAN_MAX_DISTANCE} et écart ≥ ${SCAN_MIN_GAP}, ou distance ≤ ${SCAN_RULE.wide.maxDistance} et écart ≥ ${SCAN_RULE.wide.minGap}) et bonne carte parmi les 3. Avec recherche du sens : 4 images successives.`, '',
  `Troisième méthode : contour de la carte (OpenCV) puis, s'il ne suffit pas, recherche du sens${cv ? '' : ' (OpenCV absent : non mesurée)'}.`, '',
  '| situation | en tête sans | reconnues sans | en tête sens | reconnues sens | en tête contour | reconnues contour |', '|---|---:|---:|---:|---:|---:|---:|',
  ...poseRows.map((r) => `| ${r.name} | ${pct(r.plain.top1)} | ${pct(r.plain.ok)} | ${pct(r.search.top1)} | ${pct(r.search.ok)} | ${pct(r.any?.top1 ?? null)} | ${pct(r.any?.ok ?? null)} |`), '',
  `Scènes sans carte (${poseNeg.length}) faussement acceptées : ${pct(fpPlain)} sans recherche du sens, ${pct(fpSearch)} avec, ${pct(fpAny)} avec contour (sur l'une des 4 images).`,
  `Durée d'analyse d'une image (sur le serveur de mesure) : ${mean(timing.plain).toFixed(1)} ms sans, ${mean(timing.search).toFixed(1)} ms avec le sens, ${mean(timing.any).toFixed(1)} ms avec contour.`, '');
console.log(`sens de la carte : ${((Date.now() - t0) / 1000).toFixed(0)} s`);
// ---------- Pleine résolution ----------
// Aperçu à 2 × FW (image de la caméra) : tout réduit à FW comme aujourd'hui, ou contour cherché sur l'image réduite mais
// carte découpée dans la grande. Mêmes scènes pour les deux ; 150 cartes par situation, 4 images par scène.
if (cv) {
  const shrink = async (buf) => raw(sharp(buf).resize(FW, FH, { fit: 'fill' }));
  const scenes = [];
  for (const sit of SITUATIONS) {
    for (const r of sample.slice(300, 450)) {
      const buf = await (await scene(await readFile(join(values.cache, fileOf(r.id))), { ...sit.opts(), res: 2 })).png().toBuffer();
      scenes.push({ sit: sit.name, id: r.id, low: await shrink(buf), full: await raw(sharp(buf)) });
    }
  }
  const negs = [];
  for (let k = 0; k < 150; k++) { const buf = await (await texture(2)).png().toBuffer(); negs.push({ low: await shrink(buf), full: await raw(sharp(buf)) }); }
  const MODES = [{ name: 'aperçu réduit (actuel)', full: false }, { name: 'carte découpée en pleine résolution', full: true }];
  const resRows = [];
  for (const mode of MODES) {
    const run4 = (q) => {
      const search = createPoseSearch();
      const tops = [];
      for (let k = 0; k < 4; k++) tops.push(lookAny(cv, index, search, q.low.rgba, q.low.width, q.low.height, { rule: RULE, accept: acceptMatch, full: mode.full ? q.full : null }).top);
      return tops;
    };
    const t1 = performance.now();
    const bySit = {};
    for (const q of scenes) {
      const top = run4(q).at(-1);
      (bySit[q.sit] ??= []).push(acceptMatch(top, RULE) && top.slice(0, 3).some((x) => x.id === q.id));
    }
    const ms = (performance.now() - t1) / (scenes.length * 4);
    const fp = negs.filter((q) => run4(q).some((top) => acceptMatch(top, RULE))).length / negs.length;
    resRows.push({ name: mode.name, bySit, fp, ms });
  }
  const sitNames = SITUATIONS.map((x) => x.name);
  const mean2 = (xs) => xs.filter(Boolean).length / xs.length;
  lines.push('## Pleine résolution', '', `150 cartes par situation, aperçu de ${FW * 2} px de large ; reconnues (acceptée et bonne parmi les 3), puis fausses reconnaissances sur ${negs.length} scènes sans carte.`, '',
    `| découpe | ${sitNames.join(' | ')} | moyenne | fausses | ms/image |`, `|---|${sitNames.map(() => '---:').join('|')}|---:|---:|---:|`,
    ...resRows.map((r) => `| ${r.name} | ${sitNames.map((n) => pct(mean2(r.bySit[n]))).join(' | ')} | ${pct(mean2(Object.values(r.bySit).flat()))} | ${pct(r.fp)} | ${r.ms.toFixed(1)} |`), '');
  console.log(`pleine résolution : ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
// ---------- Photos choisies ----------
// Photo entière (3 × 4, la carte n'importe où, de 35 à 75 % de la largeur) : supposée cadrée sur la carte, ou contour cherché.
if (cv) {
  const PW = 600, PH = 800;
  const opts = { rule: RULE, accept: acceptMatch, poses: POSES, lookRect };
  const photoOf = async (buf) => {
    const back = await (await texture(2)).resize(PW, PH, { fit: 'cover' }).png().toBuffer();
    const layers = [];
    if (buf) {
      const w = Math.round(PW * (0.35 + rnd() * 0.4));
      const card = await sharp(await sharp(buf).resize(w, Math.round(w * 88 / 63), { fit: 'fill' }).png().toBuffer()).rotate((rnd() - 0.5) * 20, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).resize(PW, PH, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      const m = await sharp(card).metadata();
      layers.push({ input: card, left: Math.floor(rnd() * (PW - m.width + 1)), top: Math.floor(rnd() * (PH - m.height + 1)) });
    }
    return raw(sharp(await sharp(back).composite(layers).blur(0.5 + rnd()).jpeg({ quality: 70 }).toBuffer()));
  };
  const seenBy = { frame: 0, contour: 0 }, falseBy = { frame: 0, contour: 0 };
  const picks = sample.slice(0, 300);
  for (const r of picks) {
    const f = await photoOf(await readFile(join(values.cache, fileOf(r.id))));
    for (const [k, c] of [['frame', null], ['contour', cv]]) {
      const { top } = lookPhoto(c, index, f.rgba, f.width, f.height, opts);
      if (acceptMatch(top, RULE) && top.slice(0, 3).some((x) => x.id === r.id)) seenBy[k]++;
    }
  }
  const empty = 150;
  for (let k = 0; k < empty; k++) {
    const f = await photoOf(null);
    for (const [m, c] of [['frame', null], ['contour', cv]]) if (acceptMatch(lookPhoto(c, index, f.rgba, f.width, f.height, opts).top, RULE)) falseBy[m]++;
  }
  lines.push('## Photos choisies', '', `${picks.length} photos d'une carte placée n'importe où, ${empty} photos sans carte.`, '',
    '| méthode | reconnues | fausses |', '|---|---:|---:|',
    `| photo supposée cadrée (avant) | ${pct(seenBy.frame / picks.length)} | ${pct(falseBy.frame / empty)} |`,
    `| contour | ${pct(seenBy.contour / picks.length)} | ${pct(falseBy.contour / empty)} |`, '');
}
await writeFile(join(values.out, 'measure.md'), lines.join('\n'));
console.log(lines.join('\n'));
