import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drainPending } from '../scripts/lib/pending.mjs';

test('après une panne, seuls les appareils et types sans confirmation sont repris', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pending-'));
  const date = '2026-11-11';
  const file = join(dir, date + '.json');
  await writeFile(file, JSON.stringify({ date }));
  const attempts = [];
  let down = true;
  const run = () => drainPending(dir, async (snapshot, once) => {
    assert.equal(snapshot.date, date);
    for (const kind of ['alerte', 'résumé']) {
      for (const endpoint of ['mobile', 'bureau']) {
        await once(kind, { user_id: 'compte', endpoint }, async () => {
          attempts.push(kind + endpoint);
          if (down && endpoint === 'bureau') throw new Error('panne');
          return { ok: true };
        });
      }
    }
  }, () => {});
  assert.equal(await run(), 1);
  assert.doesNotMatch(await readFile(file + '.sent', 'utf8'), /compte|mobile/);
  down = false;
  assert.equal(await run(), 0);
  assert.equal(await run(), 0);
  assert.deepEqual(attempts, ['alertemobile', 'alertebureau', 'alertebureau', 'résumémobile', 'résumébureau']);
  assert.deepEqual(await readdir(dir), []);
});

test('une panne de lecture pour un jour ne bloque pas les jours suivants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pending-'));
  const dates = ['2026-11-11', '2026-11-12'];
  for (const date of dates) await writeFile(join(dir, date + '.json'), JSON.stringify({ date }));
  const seen = [];
  const count = await drainPending(dir, async ({ date }) => {
    seen.push(date);
    if (date === dates[0]) throw new Error('Supabase indisponible');
  }, () => {});
  assert.equal(count, 1);
  assert.deepEqual(seen, dates);
  assert.deepEqual(await readdir(dir), ['2026-11-11.json']);
});
