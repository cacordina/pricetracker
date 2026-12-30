import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { recentSearches, recentCards, rememberSearch, rememberCard, forgetRecent } from '../site/lib/recent.js';

beforeEach(() => {
  const kept = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) } });
});

test('historique : la dernière recherche en tête, la même une seule fois, huit au plus', () => {
  rememberSearch('Pikachu'); rememberSearch('sv8a'); rememberSearch('  pikachu  ');
  assert.deepEqual(recentSearches(), ['pikachu', 'sv8a']);
  rememberSearch(' x '); // trop court pour servir
  assert.equal(recentSearches().length, 2);
  for (let i = 0; i < 12; i++) rememberSearch(`carte ${i}`);
  assert.equal(recentSearches().length, 8);
  assert.equal(recentSearches()[0], 'carte 11');
});

test('historique : cartes ouvertes, sans doublon, effacées à la demande', () => {
  rememberCard(1); rememberCard(2); rememberCard(1);
  assert.deepEqual(recentCards(), [1, 2]);
  rememberSearch('mew'); forgetRecent();
  assert.deepEqual([recentCards(), recentSearches()], [[], []]);
});

test('historique : contenu illisible ou stockage bloqué, rien ne casse', () => {
  localStorage.setItem('carnet:cards', '{"a":1}'); localStorage.setItem('carnet:searches', 'oups');
  assert.deepEqual([recentCards(), recentSearches()], [[], []]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('bloqué'); } });
  rememberCard(3);
  assert.deepEqual(recentCards(), []);
});
