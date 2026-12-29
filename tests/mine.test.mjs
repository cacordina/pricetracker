import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= {};
const { followMine } = await import('../site/lib/ui.js');

function setup() {
  const s = { holdings: [{ id_product: 1, qty: 1 }], wishes: [], reads: 0, changes: 0, time: 0, down: false };
  s.store = {
    listHoldings: async () => { s.reads += 1; if (s.down) throw new Error('hors ligne'); return s.holdings; },
    listWishes: async () => s.wishes,
  };
  s.follow = () => followMine(s.store, () => { s.changes += 1; }, { maxAgeMs: 1000, now: () => s.time });
  return s;
}

test('collection suivie : une carte ajoutée pendant le live est vue, sans relire à chaque carte', async () => {
  const s = setup(), mine = await s.follow();
  s.holdings = [{ id_product: 1, qty: 2 }];
  s.time = 500;
  await mine.refresh();
  assert.deepEqual([mine.value.owned.get(1), s.reads, s.changes], [1, 1, 0]);
  s.time = 1500;
  await Promise.all([mine.refresh(), mine.refresh()]);
  assert.deepEqual([mine.value.owned.get(1), s.reads, s.changes], [2, 2, 1]);
  s.time = 3000;
  await mine.refresh();
  assert.equal(s.changes, 1); // rien de nouveau : rien à redessiner
});
test('collection suivie : une panne garde ce qui était connu, une ouverture sans réseau se rattrape', async () => {
  const s = setup(), mine = await s.follow();
  s.down = true;
  s.time = 1500;
  await mine.refresh();
  assert.equal(mine.value.owned.get(1), 1);
  const late = setup();
  late.down = true;
  const mine2 = await late.follow();
  assert.equal(mine2.value, null);
  late.down = false;
  late.time = 1500;
  await mine2.refresh();
  assert.deepEqual([mine2.value.owned.get(1), late.changes], [1, 1]);
});
test('collection suivie : une envie ajoutée pendant une lecture n’est pas effacée par elle', async () => {
  const s = setup(), mine = await s.follow();
  s.time = 1500;
  const reading = mine.refresh();
  mine.value.wished.add(7);
  mine.edited();
  await reading;
  assert.ok(mine.value.wished.has(7));
});
