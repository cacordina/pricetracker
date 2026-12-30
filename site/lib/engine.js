// Un réseau (ONNX) sur le processeur principal, et sur le processeur graphique (WebGPU) quand l'appareil en a un qui fait mieux.
const FASTER = 0.8; // le processeur graphique doit prendre au plus cette part du temps du processeur principal
const FIRST_MS = 30000; // la première fois, il prépare les calculs : bien plus long
const WAIT_MS = 5000; // ensuite, sans réponse au-delà, il est considéré comme bloqué

const within = (job, ms) => {
  let timer;
  return Promise.race([job, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('sans réponse')), ms); })]).finally(() => clearTimeout(timer));
};

/** Le réseau sur un moteur (`provider` : 'wasm' ou 'webgpu') : `({ x, dims }) => Float32Array`. */
export async function createRunner(ort, bytes, provider = 'wasm') {
  const session = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: [provider], graphOptimizationLevel: 'all' });
  const [input, output] = [session.inputNames[0], session.outputNames[0]];
  return async ({ x, dims }) => (await session.run({ [input]: new ort.Tensor('float32', x.slice(), dims) }))[output].data;
}

/**
 * `run` : le réseau sur le processeur principal. `accelerate(gpu)` propose le même sur le processeur graphique : essayé une fois
 * par taille d'entrée, sur une vraie image et sans la faire attendre, il n'est gardé que si `same(a, b, dims)` accepte son résultat et
 * s'il est plus rapide ; à la première panne, il est abandonné. `state` dit ce qu'il en est : { gpu, gpuMs, cpuMs, error }.
 */
export function createEngine(run, { same, now = () => performance.now(), waitMs = WAIT_MS, firstMs = FIRST_MS } = {}) {
  let gpu = null, state = { gpu: false };
  let turn = Promise.resolve(), gpuTurn = Promise.resolve(); // une session ne sait pas mener deux calculs à la fois
  const sizes = new Map(); // taille → true (processeur graphique) ou false
  const drop = (err) => { gpu = null; state = { gpu: false, error: String(err?.message ?? err) }; };
  const inTurn = (job) => { const done = turn.then(job); turn = done.catch(() => {}); return done; };
  const onGpu = (input, ms = waitMs) => {
    const done = gpuTurn.then(() => { if (!gpu) throw new Error('abandonné'); return within(gpu(input), ms); });
    gpuTurn = done.catch(() => {});
    return done;
  };
  const time = async (job) => { const t0 = now(); await job(); return now() - t0; };

  async function trial(input, key, wanted) {
    const first = await onGpu(input, firstMs); // pas chronométrée ; les images suivantes passent en attendant
    if (!same(first, wanted, input.dims)) throw new Error('résultat différent');
    await inTurn(async () => { // seul, pour des temps justes
      const cpuMs = await time(() => run(input));
      const gpuMs = Math.min(await time(() => onGpu(input)), await time(() => onGpu(input)));
      const better = gpuMs <= cpuMs * FASTER;
      sizes.set(key, better);
      state = { gpu: better, gpuMs, cpuMs };
    });
  }
  return {
    get state() { return run.info ? { ...state, ...run.info() } : state; }, // calculs dans l'application : voir native.js
    accelerate(runner) { gpu = runner; },
    /** Le processeur graphique ne viendra pas : `err` dit pourquoi, pour le diagnostic. */
    refuse: drop,
    run: (input) => inTurn(async () => {
      const key = input.dims.join('x');
      if (gpu && sizes.get(key)) {
        try { return await onGpu(input); } catch (err) { drop(err); }
      }
      const out = await run(input);
      if (gpu && !sizes.has(key)) { sizes.set(key, false); trial(input, key, out).catch(drop); }
      return out;
    }),
  };
}

/** Le moteur utilisé, en une phrase pour le diagnostic. */
export function engineText(state) {
  if (state?.native) return `calculs dans l'application${state.nativeMs ? ` (${Math.round(state.nativeMs)} ms)` : ''}`;
  if (state?.nativeError) return `calculs dans la page (application : ${state.nativeError})`;
  if (/out of memory/i.test(state?.error)) return 'processeur principal (graphique écarté : pas assez de mémoire)';
  if (state?.error) return `processeur principal (graphique écarté : ${state.error})`;
  if (state?.gpuMs == null) return 'processeur principal';
  const [gpu, cpu] = [state.gpuMs, state.cpuMs].map((ms) => `${Math.round(ms)} ms`);
  return state.gpu ? `processeur graphique (${gpu} contre ${cpu})` : `processeur principal (${cpu} contre ${gpu} pour le graphique)`;
}
