import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pack, unpack, nativeCalls, nativeRunner } from '../site/lib/native.js';
import { engineText } from '../site/lib/engine.js';

const base64 = (array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');

test('calculs dans l’application : image envoyée sur 8 bits, chaque plan sur son échelle', () => {
  const x = Float32Array.from([0, 0.5, 1, 0.25, -2, 2, 0, 1]), scale = { low: [0, -2], step: [1 / 255, 4 / 255] };
  const { head, bytes } = pack({ x, dims: [1, 2, 2, 2], scale });
  const [dims, lows, steps] = head.split(' ').map((t) => t.split(',').map(Number));
  assert.deepEqual(dims, [1, 2, 2, 2]);
  bytes.forEach((b, i) => { const p = i >> 2; assert.ok(Math.abs(lows[p] + b * steps[p] - x[i]) <= steps[p] / 2 + 1e-6); });
});

test('calculs dans l’application : seules les cases utiles reviennent, les autres valent 0', () => {
  const record = new DataView(new ArrayBuffer(12));
  record.setInt32(0, 2, true); record.setFloat32(4, 0.5, true); record.setFloat32(8, -1, true);
  assert.deepEqual([...unpack(['sparse', '2', '4'], new Uint8Array(record.buffer))], [0, 0, 0.5, 0, 0, 0, -1, 0]);
});

/** L'application, de l'autre côté du port. */
function app(answer) {
  const { port1, port2 } = new MessageChannel();
  const asked = [];
  port1.onmessage = ({ data: { id, text } }) => { asked.push(text.split(' ', 2).join(' ')); port1.postMessage({ id, text: answer(text) }); };
  return { call: nativeCalls(port2), asked, close: () => port1.close() };
}
const input = { x: new Float32Array(12), dims: [1, 3, 2, 2], scale: { low: [0, 0, 0], step: [1, 1, 1] } };

test('calculs dans l’application : chargement, calcul, diagnostic', async () => {
  const { call, close } = app((text) => (text.startsWith('load') ? 'ok' : `ok 12 dense\n${base64(Float32Array.from([1, 2]))}`));
  const run = await nativeRunner(call, 'detector.onnx', 'http://x', () => assert.fail('page utilisée'));
  assert.deepEqual([...await run(input)], [1, 2]);
  assert.equal(run.info().native, true);
  assert.match(engineText(run.info()), /dans l'application \(\d+ ms\)/);
  close();
});

test('calculs dans l’application : à la première panne, la page prend le relais pour de bon', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    let prepared = 0;
    const page = async () => { prepared += 1; return async () => new Float32Array([7]); };
    const { call, asked, close } = app((text) => (text.startsWith('load') ? 'ok' : 'error plus de mémoire'));
    const run = await nativeRunner(call, 'detector.onnx', 'http://x', page);
    assert.deepEqual([...await run(input)], [7]);
    assert.deepEqual([...await run(input)], [7]);
    assert.equal(prepared, 1);
    assert.deepEqual(asked, ['load detector.onnx', 'run detector.onnx']);
    assert.match(engineText(run.info()), /plus de mémoire/);
    close();
  } finally { console.warn = warn; }
});
