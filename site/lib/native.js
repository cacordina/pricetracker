// Calculs faits par l'application Android (android/, Brain.java) au lieu de la page : les deux réseaux de la reconnaissance y
// profitent de plusieurs cœurs. Même forme que les autres moteurs (engine.js) : `({ x, dims }) => Float32Array`. Ailleurs que dans
// l'application, ou si elle ne répond pas, la page calcule elle-même.
const READY_MS = 8000; // l'application envoie son port dès que la page est chargée
const LOAD_MS = 90000; // la première fois, elle télécharge le réseau
const RUN_MS = 8000;

// ---------- Page : relais entre l'application et les workers ----------
/** Version de l'application Android qui affiche cette page ; 0 ailleurs. */
export const appVersion = () => Number((globalThis.navigator?.userAgent ?? '').match(/ CarnetLive\/(\d+)/)?.[1] ?? 0);
export const APP_SCANNER = 65; // depuis cette version, l'onglet Scanner ouvre la caméra de l'application (views/natif.js)
const inApp = appVersion() > 0 && typeof window !== 'undefined';
let app = null; // port de l'application
let count = 0;
const waiting = new Map(); // numéro envoyé à l'application → { port, id } du worker
const connected = inApp && new Promise((resolve) => {
  window.addEventListener('message', (event) => {
    if (event.data !== 'carnet-calculs' || !event.ports[0] || app) return;
    [app] = event.ports;
    app.onmessage = ({ data }) => {
      const at = data.indexOf(' '), n = Number(data.slice(0, at)), job = waiting.get(n);
      waiting.delete(n);
      job?.port.postMessage({ id: job.id, text: data.slice(at + 1) });
    };
    resolve(true);
  });
  setTimeout(() => resolve(!!app), READY_MS + 7000);
});

/** Un port à confier à un worker (voir nativeRunner), ou null hors de l'application. */
export function nativePort() {
  if (!inApp) return null;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = async ({ data: { id, text } }) => {
    if (!app) await connected;
    if (!app) { port1.postMessage({ id, text: 'error application muette' }); return; }
    const n = ++count;
    waiting.set(n, { port: port1, id });
    app.postMessage(`${n} ${text}`);
  };
  return port2;
}

// ---------- Worker ----------
/**
 * Image préparée → ce qu'attend l'application : un octet par valeur. `scale` : { low, step } de chaque couleur, valeurs pour un pixel à 0
 * et écart d'un niveau au suivant ; le modèle, dont l'image vient de pixels entiers, reçoit ainsi exactement la même.
 */
export function pack({ x, dims, scale }) {
  const planes = dims[0] * dims[1], size = dims[2] * dims[3], bytes = new Uint8ClampedArray(x.length), lows = [], steps = [];
  for (let p = 0, o = 0; p < planes; p++) {
    const low = scale.low[p % dims[1]], step = scale.step[p % dims[1]];
    for (const end = o + size; o < end; o++) bytes[o] = (x[o] - low) / step;
    lows.push(low);
    steps.push(step);
  }
  return { bytes: new Uint8Array(bytes.buffer), head: `${dims.join(',')} ${lows.join(',')} ${steps.join(',')}` };
}
/** Réponse de l'application → sortie du réseau ; `sparse` : les cases absentes valent 0. */
export function unpack([kind, channels, cells], bytes) {
  if (kind === 'dense') return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const C = Number(channels), N = Number(cells), out = new Float32Array(C * N), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 0; o < bytes.byteLength; o += 4 * (C + 1)) {
    const cell = view.getInt32(o, true);
    for (let c = 0; c < C; c++) out[c * N + cell] = view.getFloat32(o + 4 + 4 * c, true);
  }
  return out;
}
function toBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  const parts = [];
  for (let i = 0; i < bytes.length; i += 0x7ffe) parts.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x7ffe)))); // multiple de 3
  return parts.join('');
}
const fromBase64 = (text) => (Uint8Array.fromBase64 ? Uint8Array.fromBase64(text) : Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));

/** Demandes numérotées à l'application, par le port de nativePort. */
export function nativeCalls(port) {
  let next = 0;
  const jobs = new Map();
  port.onmessage = ({ data: { id, text } }) => { jobs.get(id)?.(text); jobs.delete(id); };
  return (text, ms) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => { jobs.delete(id); reject(new Error('application sans réponse')); }, ms);
    jobs.set(id, (reply) => { clearTimeout(timer); if (reply.startsWith('ok')) resolve(reply); else reject(new Error(reply.replace(/^error /, ''))); });
    port.postMessage({ id, text });
  });
}

/**
 * Le réseau `name` (fichier à l'adresse `url`) calculé par l'application. `fallback()` prépare le même dans la page : utilisé, pour de
 * bon, si l'application ne peut pas. `info()` : { native, nativeMs } ou { nativeError }, pour le diagnostic et le réglage du live.
 */
export async function nativeRunner(call, name, url, fallback) {
  let spare = null, info = { native: true };
  const giveUp = (err) => {
    console.warn(`Calculs dans l'application (${name}) :`, err);
    info = { nativeError: String(err?.message ?? err) };
    spare ??= fallback();
    return spare;
  };
  try { await call(`load ${name} ${url}`, READY_MS + LOAD_MS); } catch (err) { await giveUp(err); }
  const run = async (input) => {
    if (!spare) {
      try {
        const { head, bytes } = pack(input);
        const t0 = performance.now(), reply = await call(`run ${name} ${head}\n${toBase64(bytes)}`, RUN_MS);
        const end = reply.indexOf('\n'), [, , ...kind] = reply.slice(0, end).split(' ');
        const out = unpack(kind, fromBase64(reply.slice(end + 1)));
        const ms = performance.now() - t0;
        info = { native: true, nativeMs: info.nativeMs ? info.nativeMs * 0.8 + ms * 0.2 : ms };
        return out;
      } catch (err) { giveUp(err); }
    }
    return (await spare)(input);
  };
  run.info = () => info;
  return run;
}
