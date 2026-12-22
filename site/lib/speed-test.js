// Test de vitesse du live sur l'appareil (« Diagnostic » de l'écran Live) : chaque calcul seul, puis les trois en même temps comme
// pendant un live, puis sur le processeur graphique, préparé une seule fois. Ne change aucun réglage.
import { DETECTOR, MATCHER } from './deep.js';

/** Les trois calculs d'un live, aux tailles d'une vidéo de téléphone. */
export const STEPS = [
  { step: 'rapide', name: DETECTOR, dims: [1, 3, 640, 448] },
  { step: 'fin', name: DETECTOR, dims: [1, 3, 960, 448] },
  { step: 'modèle', name: MATCHER, dims: [1, 3, 224, 224] },
];
const WAIT_MS = 90000;

const openWorker = () => new Worker(new URL('./speed-worker.js', import.meta.url), { type: 'module' });
const ask = (worker, message) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('sans réponse')), WAIT_MS);
  const end = (then) => (value) => { clearTimeout(timer); then(value); };
  worker.onmessage = ({ data }) => (data.error ? end(reject)(new Error(data.error)) : end(resolve)(data));
  worker.onerror = () => end(reject)(new Error('worker indisponible'));
  worker.postMessage(message);
});

/** Lance le test : { seul: { rapide: ms… }, ensemble, graphique, préparation, erreur }. `say(texte, résultats)` : où il en est. */
export async function speedTest(base, say = () => {}, { open = openWorker, forMs = 3000 } = {}) {
  const out = { seul: {}, ensemble: {}, graphique: {}, préparation: {} };
  const workers = STEPS.map(open), wanted = {};
  try {
    for (const [i, s] of STEPS.entries()) {
      say(`Processeur principal, ${s.step}…`, out);
      const r = await ask(workers[i], { ...s, base, engine: 'cpu', forMs });
      out.seul[s.step] = r.ms;
      wanted[s.step] = r.out;
    }
    say('Les trois en même temps…', out);
    const all = await Promise.all(STEPS.map((s, i) => ask(workers[i], { ...s, base, engine: 'cpu', forMs: 2 * forMs })));
    STEPS.forEach((s, i) => { out.ensemble[s.step] = all[i].ms; });
  } finally {
    for (const w of workers) w.terminate(); // leur mémoire est rendue avant l'essai du processeur graphique
  }
  const gpu = open();
  try {
    for (const s of STEPS) {
      say(`Processeur graphique, ${s.step} (peut prendre une minute)…`, out);
      const t0 = performance.now(), r = await ask(gpu, { ...s, base, engine: 'gpu', forMs });
      out.préparation[s.step] = performance.now() - t0 - Math.max(forMs, 3 * r.ms);
      const { same } = await ask(gpu, { type: 'same', ...s, a: r.out, b: wanted[s.step] });
      out.graphique[s.step] = same ? r.ms : 'résultat différent';
    }
  } catch (err) {
    out.erreur = err.message;
  } finally {
    gpu.terminate();
  }
  return out;
}

/** Le résultat en quelques lignes. */
export function speedLines(r) {
  const line = (label, times) => {
    const parts = STEPS.filter((s) => times[s.step] != null).map((s) => `${s.step} ${typeof times[s.step] === 'number' ? `${Math.max(0, Math.round(times[s.step]))} ms` : times[s.step]}`);
    return parts.length ? `${label} : ${parts.join(', ')}` : null;
  };
  return [
    line('Principal, seul', r.seul), line('Principal, les trois ensemble', r.ensemble), line('Graphique', r.graphique),
    line('Préparation du graphique', r.préparation), r.erreur && `Graphique arrêté : ${r.erreur}`,
  ].filter(Boolean);
}
