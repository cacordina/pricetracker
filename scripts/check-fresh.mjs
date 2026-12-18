#!/usr/bin/env node
// Échoue (exécution en rouge, donc e-mail de GitHub) quand les prix Cardmarket ont plus d'un jour de retard.
// Usage : node scripts/check-fresh.mjs --data data
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkFresh } from './lib/guards.mjs';

const { values } = parseArgs({ options: { data: { type: 'string', default: 'data' } } });
const snapshot = JSON.parse(await readFile(join(values.data, 'snapshot.json'), 'utf8').catch(() => 'null'));
const problem = checkFresh({ date: snapshot?.date ?? null, today: new Date().toISOString().slice(0, 10) });
if (problem) {
  console.error(`ÉCHEC : ${problem}`);
  process.exit(1);
}
console.log(`Prix Cardmarket à jour (${snapshot.date}).`);
