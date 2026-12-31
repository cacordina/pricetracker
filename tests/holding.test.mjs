import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= new EventTarget();
const { renderMine } = await import('../site/lib/holding.js');

/** Conteneur minimal : garde le HTML écrit et ses champs de saisie, et transmet les appuis. */
function fakeBox() {
  let html = '';
  let fields = {};
  let onClick;
  return {
    get innerHTML() { return html; },
    set innerHTML(value) {
      html = value;
      fields = {};
      for (const [tag] of value.matchAll(/<input[^>]*>/g)) {
        const attr = (name) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
        fields[attr('id')] = { value: attr('value'), defaultValue: attr('value') };
      }
    },
    addEventListener(type, handler) { onClick = handler; },
    querySelector: (selector) => fields[selector.slice(1)] ?? null,
    press: (act) => onClick({ target: { closest: () => ({ dataset: { act } }) } }),
  };
}

const later = () => new Promise((resolve) => setTimeout(resolve, 5));
function fakeStore({ holding = null, failOn = null } = {}) {
  const calls = [];
  return {
    calls,
    isConfigured: () => true,
    getSession: async () => ({}),
    listHoldings: async () => (holding ? [{ id_product: 1, paid_cents: null, bought_on: null, ...holding }] : []),
    listWishes: async () => [],
    async setHolding(id, qty) { const n = calls.push(qty); await later(); if (n === failOn) throw new Error('panne'); },
    async setPurchase(id, purchase) { calls.push(purchase); await later(); },
    async setWish(id, target) { calls.push(target); await later(); },
  };
}
const shownQty = (box) => Number(/<b>(\d+)<\/b>/.exec(box.innerHTML)[1]);

test('ma collection : des appuis rapides sur + comptent tous', async () => {
  const box = fakeBox(), store = fakeStore();
  await renderMine(box, 1, store, 100);
  await Promise.all([box.press('plus'), box.press('plus'), box.press('plus')]);
  assert.deepEqual(store.calls, [1, 2, 3]);
  assert.equal(shownQty(box), 3);
});

test('ma collection : un échec au milieu ne compte pas, la suite repart de ce qui est enregistré', async () => {
  const box = fakeBox(), store = fakeStore({ failOn: 2 });
  await renderMine(box, 1, store, 100);
  await Promise.all([box.press('plus'), box.press('plus'), box.press('plus')]);
  assert.deepEqual(store.calls, [1, 2, 2]);
  assert.equal(shownQty(box), 2);
});

test('ma collection : + et − gardent les saisies pas encore enregistrées', async () => {
  const box = fakeBox(), store = fakeStore({ holding: { qty: 1 } });
  await renderMine(box, 1, store, 100);
  box.querySelector('#paid').value = '12.5';
  box.querySelector('#target').value = '9';
  await box.press('plus');
  assert.equal(box.querySelector('#paid').value, '12.5');
  assert.equal(box.querySelector('#target').value, '9');
  await box.press('purchase');
  assert.deepEqual(store.calls.at(-1), { paidCents: 1250, boughtOn: null });
  assert.equal(box.querySelector('#paid').value, '12.50'); // enregistré : la valeur affichée est celle de la base
  assert.equal(box.querySelector('#target').value, '9');
});

test('ma collection : l’achat enregistré est celui saisi au moment de l’appui', async () => {
  const box = fakeBox(), store = fakeStore({ holding: { qty: 1 } });
  await renderMine(box, 1, store, 100);
  box.querySelector('#paid').value = '3';
  await Promise.all([box.press('plus'), box.press('purchase')]);
  assert.deepEqual(store.calls, [2, { paidCents: 300, boughtOn: null }]);
});

test('ma collection : une saisie illisible par le champ (il se dit vide) n’efface ni l’achat, ni la cible', async () => {
  const box = fakeBox(), store = fakeStore({ holding: { qty: 1, paid_cents: 1250, bought_on: '2026-12-01' } });
  await renderMine(box, 1, store, 100);
  const unreadable = (selector) => Object.assign(box.querySelector(selector), { value: '', validity: { badInput: true } });
  unreadable('#paid');
  await box.press('purchase');
  assert.match(box.innerHTML, /montant positif/);
  assert.equal(box.querySelector('#paid').value, '12.50'); // la valeur enregistrée revient
  unreadable('#bought');
  await box.press('purchase');
  assert.match(box.innerHTML, /incomplète/);
  assert.equal(box.querySelector('#bought').value, '2026-12-01');
  unreadable('#target');
  await box.press('wish');
  assert.match(box.innerHTML, /Le prix cible doit/);
  assert.deepEqual(store.calls, []);
});

test('ma collection : une carte retirée puis remise retrouve son achat à l’écran', async () => {
  const box = fakeBox(), store = fakeStore({ holding: { qty: 1, paid_cents: 1250, bought_on: '2026-12-01' } });
  store.setHolding = async (id, qty) => (qty ? { paid_cents: 1250, bought_on: '2026-12-01' } : null);
  await renderMine(box, 1, store, 100);
  await box.press('minus');
  assert.equal(shownQty(box), 0);
  await box.press('plus');
  assert.equal(box.querySelector('#paid').value, '12.50');
  assert.equal(box.querySelector('#bought').value, '2026-12-01');
});

test('ma collection : un achat fait juste après minuit à Paris est accepté, pas celui du lendemain', async () => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Paris';
  mock.timers.enable({ apis: ['Date'], now: new Date('2027-07-14T22:30:00Z') }); // le 15 juillet, 0 h 30 à Paris
  try {
    const box = fakeBox(), store = fakeStore({ holding: { qty: 1 } });
    await renderMine(box, 1, store, 100);
    assert.match(box.innerHTML, /id="bought" max="2027-07-15"/);
    box.querySelector('#bought').value = '2027-07-16';
    await box.press('purchase');
    assert.match(box.innerHTML, /ne peut pas être dans le futur/);
    assert.equal(store.calls.length, 0);
    box.querySelector('#bought').value = '2027-07-15';
    await box.press('purchase');
    assert.deepEqual(store.calls, [{ paidCents: null, boughtOn: '2027-07-15' }]);
  } finally {
    mock.timers.reset();
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});
