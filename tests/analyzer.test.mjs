import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireAnalyzer, releaseAnalyzer } from '../site/lib/analyzer.js';

const fake = () => ({ threaded: true, closed: false, resets: 0, reset() { this.resets += 1; }, close() { this.closed = true; } });

test('analyseur gardé entre deux ouvertures, fermé après un temps sans scanner', async () => {
  const index = new Uint8Array(1);
  const first = acquireAnalyzer(index, {}, { create: fake });
  releaseAnalyzer(first, { idleMs: 1000 });
  assert.equal(acquireAnalyzer(index, {}, { create: fake }), first);
  assert.equal(first.resets, 1);
  releaseAnalyzer(first, { idleMs: 5 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(first.closed, true);
  assert.notEqual(acquireAnalyzer(index, {}, { create: fake }), first);
});

test('analyseur remplacé quand il ne convient plus (worker refusé, autres empreintes)', () => {
  const index = new Uint8Array(1);
  const first = acquireAnalyzer(index, {}, { create: fake });
  first.threaded = false;
  const second = acquireAnalyzer(index, {}, { create: fake });
  assert.notEqual(second, first);
  assert.equal(first.closed, true);
  assert.notEqual(acquireAnalyzer(new Uint8Array(1), {}, { create: fake }), second);
});

test('analyseur du scanner et du live : l’un ne sert pas à l’autre', () => {
  const index = new Uint8Array(1);
  const scan = acquireAnalyzer(index, { deepBase: 'x' }, { create: fake });
  const live = acquireAnalyzer(index, { liveBase: 'x' }, { create: fake });
  assert.notEqual(live, scan);
  assert.equal(scan.closed, true);
  assert.equal(acquireAnalyzer(index, { liveBase: 'x' }, { create: fake }), live);
});
