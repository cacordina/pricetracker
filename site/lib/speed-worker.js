// Un moteur du test de vitesse (speed-test.js), dans son worker : charge un réseau, puis mesure des calculs sur une image d'exemple.
import { loadCpuRunner, loadGpuRunner, sameVectors, DETECTOR } from './deep.js';
import { sameScores } from './detect.js';

const loaded = {}; // « cpu detector.onnx » → réseau
const sample = (dims) => Float32Array.from({ length: dims.reduce((a, b) => a * b) }, (_, i) => (i * 7919 % 251) / 251);

async function measure({ base, engine, name, dims, forMs }) {
  const input = { x: sample(dims), dims }, key = `${engine} ${name}`;
  loaded[key] ??= await (engine === 'gpu' ? loadGpuRunner : loadCpuRunner)(base, name);
  if (!loaded[key]) throw new Error('indisponible');
  const t0 = performance.now(), out = await loaded[key](input), firstMs = performance.now() - t0; // la première fois est toujours plus lente
  if (!forMs) return { firstMs, out };
  const times = [], start = performance.now();
  while (times.length < 3 || performance.now() - start < forMs) {
    const t = performance.now();
    await loaded[key](input);
    times.push(performance.now() - t);
  }
  return { firstMs, out, ms: times.sort((a, b) => a - b)[times.length >> 1] };
}

self.onmessage = ({ data }) => {
  const job = data.type === 'same'
    ? Promise.resolve({ same: (data.name === DETECTOR ? sameScores : sameVectors)(data.a, data.b, data.dims) })
    : measure(data);
  job.then((r) => self.postMessage(r), (err) => self.postMessage({ error: String(err?.message ?? err) }));
};
