import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitByYear, mergeYears, yearsBetween } from '../site/lib/years.js';
import { readHistory, writeHistory } from '../scripts/lib/history-store.mjs';

const cardmarket = {
  dates: ['2026-12-30', '2026-12-31', '2027-01-01'],
  cards: {
    1: { p: [100, 110, 120], t: [90, 95, 99], l: [null, null, null], a: [1, 2, 3] },
    2: { p: [5, null, null], t: [6, null, null], l: [null, null, null], a: [null, null, null] }, // plus cotée en 2027
    3: { p: [null, null, 7], t: [null, null, 8], l: [null, null, null], a: [null, null, null] }, // nouvelle en 2027
  },
};
const tcgplayer = { dates: ['2026-12-31', '2027-01-01'], rates: [0.92, 0.93], cards: { 1: [500, 510], 2: [null, 80] } };

test('années : découpe puis recollage à l’identique (Cardmarket et TCGplayer)', () => {
  const parts = splitByYear(cardmarket);
  assert.deepEqual(Object.keys(parts), ['2026', '2027']);
  assert.deepEqual(parts['2026'].dates, ['2026-12-30', '2026-12-31']);
  assert.deepEqual(Object.keys(parts['2026'].cards), ['1', '2']);
  assert.deepEqual(Object.keys(parts['2027'].cards), ['1', '3']);
  assert.deepEqual(mergeYears([parts['2026'], parts['2027']]), cardmarket);
  const us = splitByYear(tcgplayer);
  assert.deepEqual(us['2026'], { dates: ['2026-12-31'], rates: [0.92], cards: { 1: [500] } });
  assert.deepEqual(mergeYears([us['2026'], us['2027']]), tcgplayer);
});

test('années : années absentes ignorées, liste des années', () => {
  assert.equal(mergeYears([null, null]), null);
  const only = splitByYear(cardmarket)['2027'];
  assert.equal(mergeYears([null, only]), only);
  assert.deepEqual(yearsBetween('2026-11-09', '2028-01-02'), ['2026', '2027', '2028']);
});

test('stockage : lit l’ancien fichier unique, écrit par année et retire l’ancien', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'years-'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SV8a.json'), JSON.stringify(cardmarket));
  assert.deepEqual(await readHistory(dir, 'SV8a'), cardmarket);
  await writeHistory(dir, 'SV8a', cardmarket);
  assert.deepEqual((await readdir(dir)).sort(), ['2026', '2027']);
  assert.deepEqual(JSON.parse(await readFile(join(dir, '2027', 'SV8a.json'), 'utf8')), splitByYear(cardmarket)['2027']);
  assert.deepEqual(await readHistory(dir, 'SV8a'), cardmarket);
  assert.equal(await readHistory(dir, 'M2'), null);
});
