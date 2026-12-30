import test from 'node:test';
import assert from 'node:assert/strict';
import { packCatalog, unpackCatalog } from '../site/lib/catalog-format.js';

test('catalogue en colonnes : aller-retour sans perte, champs absents omis', () => {
  const catalog = { builtAt: 'x', sets: { SV8a: { en: 'Terastal Festival ex' } }, aliases: {}, cards: [
    { id: 1, s: 'SV8a', n: '001', ja: 'ドガース', en: 'Koffing', r: 'regular' },
    { id: 2, s: 'SV8a', n: '212', fr: 'Nymphali ex', r: 'SAR', g: 5 },
  ] };
  const packed = packCatalog(catalog);
  assert.equal(packed.cards, undefined);
  assert.deepEqual(packed.cols.g, [null, 5]);
  assert.deepEqual(unpackCatalog(JSON.parse(JSON.stringify(packed))), catalog);
});

test('catalogue : l’ancien format (liste de cartes) est rendu tel quel', () => {
  const old = { sets: {}, cards: [{ id: 1, s: 'SV8a' }] };
  assert.equal(unpackCatalog(old), old);
  assert.deepEqual(unpackCatalog(packCatalog({ sets: {}, cards: [] })).cards, []);
});
