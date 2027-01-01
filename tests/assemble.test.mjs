import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleSite, slimCatalog } from '../scripts/assemble-site.mjs';
import { unpackCatalog } from '../site/lib/catalog-format.js';

test('catalogue publié : sans les champs qui ne servent qu’à le construire ni les attaques du nom anglais', () => {
  const catalog = { builtAt: 'x', sets: {}, cards: [
    { id: 1, t: 'SV8a-001', s: 'SV8a', n: '001', q: 'Common', q2: 'Common', r: 'regular', g: 5, en: 'Koffing [Tackle | Double-edge]' },
    { id: 2, s: 'SV8a', n: '002', en: 'Pikachu ex' },
  ] };
  assert.deepEqual(slimCatalog(catalog).cards, [{ id: 1, s: 'SV8a', n: '001', r: 'regular', g: 5, en: 'Koffing' }, { id: 2, s: 'SV8a', n: '002', en: 'Pikachu ex' }]);
  assert.equal(catalog.cards[0].t, 'SV8a-001'); // l'original n'est pas modifié
  assert.equal(catalog.cards[0].en, 'Koffing [Tackle | Double-edge]');
});

test('assemblage : historiques de l’ancien format publiés par année', async () => {
  const data = await mkdtemp(join(tmpdir(), 'data-'));
  const out = join(await mkdtemp(join(tmpdir(), 'out-')), '_site');
  const history = { dates: ['2026-12-31', '2027-01-01'], cards: { 1: { p: [1, 2], t: [1, 2], l: [null, null], a: [null, null] } } };
  const us = { dates: ['2027-01-01'], rates: [0.9], cards: { 1: [100] } };
  await mkdir(join(data, 'history'), { recursive: true });
  await mkdir(join(data, 'us', 'history'), { recursive: true });
  await writeFile(join(data, 'catalog.json'), JSON.stringify({ sets: { SV8a: {} }, cards: [{ id: 1, t: 'SV8a-001', s: 'SV8a', n: '001' }] }));
  await writeFile(join(data, 'snapshot.json'), JSON.stringify({ date: '2027-01-01', since: '2026-12-31', cards: {} }));
  await writeFile(join(data, 'history', 'SV8a.json'), JSON.stringify(history));
  await writeFile(join(data, 'us', 'snapshot.json'), JSON.stringify({ date: '2027-01-01', cards: {} }));
  await writeFile(join(data, 'us', 'history', 'SV8a.json'), JSON.stringify(us));
  await assembleSite(data, out);
  const read = async (...p) => JSON.parse(await readFile(join(out, 'data', ...p), 'utf8'));
  assert.deepEqual((await read('history', '2026', 'SV8a.json')).dates, ['2026-12-31']);
  assert.deepEqual((await read('history', '2027', 'SV8a.json')).dates, ['2027-01-01']);
  assert.deepEqual(await read('us', 'history', '2027', 'SV8a.json'), us);
  const { usVersion } = await read('snapshot.json');
  assert.ok(usVersion);
  await writeFile(join(data, 'us', 'snapshot.json'), JSON.stringify({ date: '2027-01-01', cards: { 1: 100 } }));
  await assembleSite(data, out);
  assert.notEqual((await read('snapshot.json')).usVersion, usVersion);
  const published = await read('catalog.json');
  assert.equal(published.cards, undefined); // publié en colonnes
  assert.deepEqual(unpackCatalog(published).cards, [{ id: 1, s: 'SV8a', n: '001' }]);
  await assert.rejects(stat(join(out, 'data', 'history', 'SV8a.json')));
});

test('assemblage : empreinte de chaque fichier du modèle du scanner, inchangée quand le fichier ne change pas', async () => {
  const data = await mkdtemp(join(tmpdir(), 'data-'));
  const out = join(await mkdtemp(join(tmpdir(), 'out-')), '_site');
  await mkdir(join(data, 'cardcorpus'));
  await writeFile(join(data, 'catalog.json'), JSON.stringify({ sets: {}, cards: [] }));
  await writeFile(join(data, 'snapshot.json'), JSON.stringify({ date: '2027-01-01', cards: {} }));
  const files = async (version, rows) => {
    await writeFile(join(data, 'cardcorpus', 'spec.json'), JSON.stringify({ version }));
    await writeFile(join(data, 'cardcorpus', 'matcher-int8.onnx'), 'modèle');
    await writeFile(join(data, 'cardcorpus', 'catalog-pca128.i8'), rows);
    await assembleSite(data, out);
    return JSON.parse(await readFile(join(out, 'data', 'cardcorpus', 'spec.json'), 'utf8')).files;
  };
  const a = await files('v1', 'un'), b = await files('v2', 'deux');
  assert.equal(a['matcher-int8.onnx'], b['matcher-int8.onnx']);
  assert.notEqual(a['catalog-pca128.i8'], b['catalog-pca128.i8']);
});

test('assemblage : le site publié sait si l’envoi des alertes est réglé', async () => {
  const data = await mkdtemp(join(tmpdir(), 'data-'));
  const out = join(await mkdtemp(join(tmpdir(), 'out-')), '_site');
  await writeFile(join(data, 'catalog.json'), JSON.stringify({ sets: {}, cards: [] }));
  await writeFile(join(data, 'snapshot.json'), JSON.stringify({ date: '2027-01-01', cards: {} }));
  const ready = async (options) => {
    await assembleSite(data, out, options);
    return /ALERTS_READY = (\w+);/.exec(await readFile(join(out, 'config.js'), 'utf8'))[1];
  };
  assert.equal(await ready(), 'true');
  assert.equal(await ready({ alertsReady: false }), 'false');
});
