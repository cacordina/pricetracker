import test from 'node:test';
import assert from 'node:assert/strict';
import { createScanClock, addScanTime, scanTimeLines, readScanTimes, NATIVE, SITE } from '../site/lib/scan-times.js';

const memory = () => { const kept = new Map(); return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }; };

test('chronomètre : de la première image de la carte à sa reconnaissance', () => {
  let t = 5000;
  const clock = createScanClock({ now: () => t });
  assert.equal(clock.hit(), null); // rien vu avant
  clock.see(true); t += 400; clock.see(false); t += 400; clock.see(true); t += 200;
  assert.equal(clock.hit(), 1000); // un raté d'une image ne remet pas à zéro
  clock.see(true); t += 1500; clock.see(false); t += 3000; clock.see(true); t += 300;
  assert.equal(clock.hit(), 300); // carte partie, puis une autre
});

test('temps gardés par scanner, 200 au plus', () => {
  const store = memory();
  assert.deepEqual(scanTimeLines(store), []);
  addScanTime(NATIVE, null, store);
  addScanTime(NATIVE, 812.4, store);
  for (let i = 0; i < 210; i++) addScanTime(SITE, 1500, store);
  assert.equal(readScanTimes(store)[SITE].length, 200);
  assert.deepEqual(scanTimeLines(store), [
    'Caméra de l’application : 1 carte, 0,8 s en général, 9 sur 10 en 0,8 s au plus',
    'Scanner actuel : 200 cartes, 1,5 s en général, 9 sur 10 en 1,5 s au plus',
  ]);
});
