// Scanner : dès l'ouverture, la caméra cherche la carte présentée dans le cadre, sans rien taper ni appuyer.
// Deux lectures en parallèle :
//   - l'image : empreinte de la carte comparée à celles du catalogue, plusieurs fois par seconde (méthode principale) ;
//   - le texte : série et numéro imprimés en bas à gauche (OCR, plus lent, pas toujours lisible). Quand il est lu,
//     il départage les rééditions à l'illustration identique, que l'image seule ne distingue pas.
// À la première carte reconnue, la caméra s'arrête et affiche la carte, avec les autres possibilités en dessous.
// En rafale : chaque carte reconnue s'empile sous la caméra, qui repart aussitôt ; on ajoute toute la pile d'un coup
// (ou l'on s'en sert pour estimer un lot sans rien ajouter).
import {
  parseScan, mergeScans, pushToPile, pileTotal, savePileTo, ownedNow, createTracker, createEvidence, createImageTracker, preferRead, acceptMatch, checkWithNumber, sideways, poseName, GUIDE, UPRIGHT,
} from '../lib/scan.js';
import { prepare, readCardPasses, PASSES } from '../lib/ocr.js';
import { nearest, hamming, SCAN_BYTES, SCAN_MAX_DISTANCE, SCAN_MIN_GAP, SCAN_MAX_DISTANCE_WITH_NUMBER, SCAN_FAST, SCAN_RULE } from '../lib/fingerprint.js';
import { loadFingerprints } from '../lib/data.js';
import { acquireAnalyzer, releaseAnalyzer } from '../lib/analyzer.js';
import { acceptDeep, DEEP_FRAME_RULES } from '../lib/deep.js';
import { createSpotter, spotterText, SPOT_AFTER_MS } from '../lib/spotter.js';
import { nameOfCard } from '../lib/live.js';
import { cardCorners } from '../lib/contour.js';
import { DATA_URL } from '../config.js';
import { displayName, priceOf } from '../lib/model.js';
import { formatEuro } from '../lib/format.js';
import { cardImg, esc, chips, onChip, loadPrefs, savePrefs } from '../lib/ui.js';
import { createScanClock, addScanTime, SITE } from '../lib/scan-times.js';

const CARD_RATIO = 63 / 88;

const UNCLEAR_MS = 1500; // carte vue sans être reconnue depuis ce temps : conseil de reculer le téléphone (image floue)
const DEEP_EVERY_MS = 2500; // second recours (modèle de reconnaissance) au plus une fois par tant de temps
const DEEP_SLOWEST_MS = 20000; // … l'attente double à chaque essai sans résultat devant la même image (table vide), jusqu'à ce temps
const SCENE_BITS = 90; // empreintes plus éloignées que cela : l'image a changé (carte présentée ou retirée)
const GLARE_HINT = 0.04; // part du cadre en reflet au-delà de laquelle on conseille d'incliner la carte
const FRAME_WIDTH = 375; // largeur de l'aperçu analysé : la carte y fait environ 300 px (le catalogue : images de 200 à 250 px)
const PHOTO_SIDE = 800; // plus grand côté d'une photo choisie, pour l'analyse
const IDLE_AFTER_MS = 3000; // rien qui ressemble à une carte depuis ce temps : cadence réduite (batterie, chaleur)
const IDLE_WAIT_MS = 200; // … entre deux images
const IDLE_READ_MS = 2000; // … entre deux lectures du numéro
const ALTERNATIVES = 2; // autres possibilités affichées sous la carte reconnue
const FRESH_MS = 2500; // caméra sans nouvelle image depuis ce temps : elle est rouverte (coupée ou bloquée par le téléphone)
const FRESH_SLOWEST_MS = 20000; // … l'attente double à chaque essai, jusqu'à ce temps
const OPEN_MS = 10000; // caméra rouverte qui ne répond pas depuis ce temps : nouvel essai
const SAME_BACK_MS = 6000; // … et une carte difficile, que seul le renfort revoit, l'est encore à ce délai
const SAME_GONE_MS = 1500; // carte affichée à l'instant : reconnue de nouveau quand elle a quitté le cadre depuis ce temps
const BURST_PAUSE_MS = 400; // rafale : image figée un instant après chaque carte, le temps de voir qu'elle est prise
const PILE_KEY = 'carnet:scanpile'; // pile de la rafale, gardée sur l'appareil (aller voir une fiche, app fermée par le téléphone…)
const MODE_CHIPS = [{ value: 'one', label: 'Une carte' }, { value: 'burst', label: 'En rafale' }];

/** Pile de la rafale : [{ id, qty, others: [id], check }], la dernière carte prise en tête. */
function loadPile(catalog) {
  try {
    const pile = JSON.parse(localStorage.getItem(PILE_KEY) ?? '[]');
    return Array.isArray(pile) ? pile.filter((e) => catalog.byId.has(e.id) && e.qty > 0) : [];
  } catch {
    return [];
  }
}
function savePile(pile) {
  try { localStorage.setItem(PILE_KEY, JSON.stringify(pile)); } catch { /* stockage bloqué : la pile vit le temps de l'écran */ }
}

/** Partie centrale de la source aux proportions `ratio` (celle que montre l'aperçu à l'écran), en pixels. */
function cropBox(source, ratio = CARD_RATIO) {
  const sw = source.videoWidth || source.naturalWidth || source.width;
  const sh = source.videoHeight || source.naturalHeight || source.height;
  let w = sw;
  let h = Math.round(sw / ratio);
  if (h > sh) { h = sh; w = Math.round(sh * ratio); }
  return { x: (sw - w) / 2, y: (sh - h) / 2, w, h };
}

/**
 * Image de l'aperçu réduite par le navigateur (createImageBitmap), sans passer par un canvas du fil principal : lue
 * ensuite dans le worker. Plus légère que grabFrame, surtout sur iPhone.
 */
function grabBitmap(video) {
  const { x, y, w, h } = cropBox(video);
  return createImageBitmap(video, Math.round(x), Math.round(y), w, h, {
    resizeWidth: FRAME_WIDTH, resizeHeight: Math.round(FRAME_WIDTH / CARD_RATIO), resizeQuality: 'medium',
  });
}

/**
 * Recadre la source aux proportions d'une carte (comme l'aperçu à l'écran), puis à `rect` (fractions de cet aperçu,
 * par exemple le cadre de visée), et renvoie un canvas, réduit à `width`.
 */
function frameCanvas(source, width = null, rect = null, ratio = CARD_RATIO, reuse = null) {
  let { x, y, w, h } = cropBox(source, ratio);
  if (rect) { x += rect.x * w; y += rect.y * h; w = Math.round(rect.w * w); h = Math.round(rect.h * h); }
  const scale = width && width < w ? width / w : 1;
  const canvas = reuse ?? document.createElement('canvas');
  const cw = Math.round(w * scale), ch = Math.round(h * scale);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, Math.round(x), Math.round(y), w, h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Canvas redressé : `canvas` tourné selon `pose` (quarts de tour puis inclinaison, voir POSES), pour lire le numéro d'une
 * carte posée à l'envers, de côté ou de travers. Le canvas d'origine quand la carte est droite.
 */
function orient(canvas, pose) {
  if (!pose.turn && !pose.tilt) return canvas;
  const out = document.createElement('canvas');
  out.width = pose.turn % 2 ? canvas.height : canvas.width;
  out.height = pose.turn % 2 ? canvas.width : canvas.height;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(((pose.turn * 90 + pose.tilt) * Math.PI) / 180);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/** Image de l'aperçu à analyser (RGBA, FRAME_WIDTH de large) ; un seul canvas pour toutes les images. */
let grabCanvas = null;
function grabFrame(source) {
  grabCanvas = frameCanvas(source, FRAME_WIDTH, null, CARD_RATIO, grabCanvas);
  const { data } = grabCanvas.getContext('2d').getImageData(0, 0, grabCanvas.width, grabCanvas.height);
  return { rgba: data, width: grabCanvas.width, height: grabCanvas.height };
}

/** Photo choisie, entière, réduite à PHOTO_SIDE au plus (RGBA) : la carte y est cherchée par le worker. */
function photoFrame(image) {
  const scale = Math.min(1, PHOTO_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
}

/**
 * La carte seule, redressée, pour lire son numéro : `corners` (coins de la carte dans son sens, en fractions de `box`, partie
 * de la source en pixels). Transformation affine calée sur le bord gauche et le bas de la carte, là où est le numéro.
 */
function cardCanvas(source, box, corners) {
  const [tl, , br, bl] = corners.map((p) => ({ x: box.x + p.x * box.w, y: box.y + p.y * box.h }));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(Math.hypot(br.x - bl.x, br.y - bl.y)));
  out.height = Math.max(1, Math.round(Math.hypot(tl.x - bl.x, tl.y - bl.y)));
  // axes de la carte dans la source ; la matrice inverse amène la carte sur le canvas
  const m = new DOMMatrix([(br.x - bl.x) / out.width, (br.y - bl.y) / out.width, (bl.x - tl.x) / out.height, (bl.y - tl.y) / out.height, tl.x, tl.y]).inverse();
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(m);
  ctx.drawImage(source, 0, 0);
  return out;
}

/** Les cartes `cards` (qui portent le numéro lu) classées par ressemblance avec l'empreinte : [{ id, distance }]. */
const rankByImage = (index, hash, cards) => nearest(index, hash, { limit: 12, only: new Set(cards.map((c) => c.id)) });

/**
 * Série et numéro lus sur la carte montrée par `source` (OCR). `rect` : la carte dans l'image (le cadre de visée pour la
 * caméra) ; `quick` : une seule passe de lecture ; `pose` : sens de la carte (le numéro est lu sur la carte redressée) ;
 * `corners` : ses coins, en fractions de l'aperçu (ou de la photo entière, `whole`) : le numéro est alors lu là où il est
 * vraiment, même si la carte est petite ou décalée.
 */
export async function readNumber(source, catalog, { rect = null, quick = false, pose = UPRIGHT, corners = null, whole = false } = {}) {
  const side = pose.turn % 2;
  const passes = quick ? PASSES.slice(0, 1) : PASSES;
  const parse = async (canvas, list) => mergeScans((await readCardPasses(canvas, { cardTop: 0, passes: list })).map((text) => parseScan(text, catalog)));
  const byFrame = () => orient(frameCanvas(source, null, rect && side ? sideways(rect) : rect, side && !rect ? 1 / CARD_RATIO : CARD_RATIO), pose);
  if (!corners) return parse(byFrame(), passes);
  const box = whole ? { x: 0, y: 0, w: source.naturalWidth, h: source.naturalHeight } : cropBox(source);
  const fallback = quick ? null : byFrame(); // découpé maintenant : la caméra peut repartir pendant la lecture
  const result = await parse(cardCanvas(source, box, corners), passes);
  return result.candidates.length || !fallback ? result : parse(fallback, passes.slice(0, 1));
}

const HINT = '<div class="muted" style="text-align:center">Placez la carte dans le cadre, bord à bord et bien à plat : elle est reconnue toute seule, sans appuyer.</div>';

export async function render(root, { catalog, snapshot, store, param }) {
  const diag = param === 'diag'; // #/scan/diag : distances et cadence affichées en direct, pour régler le scanner
  const prefs = loadPrefs('scan', { mode: 'one' });
  root.innerHTML = `
    <h1>Scanner</h1>
    <div class="modes" id="modes">${chips('mode', MODE_CHIPS, prefs.mode)}</div>
    <div class="scan-frame" id="frame">
      <video id="video" playsinline muted></video>
      <canvas class="scan-still" id="still" aria-hidden="true" hidden></canvas>
      <div class="scan-guide" aria-hidden="true"><i></i><i></i><i></i><i></i><div class="scan-zone"></div></div>
      <svg class="scan-outline" id="outline" aria-hidden="true" preserveAspectRatio="none" hidden><polygon></polygon></svg>
      <div class="scan-pill" id="pill" aria-live="polite">Démarrage de la caméra…</div>
      <button type="button" class="scan-torch" id="torch" hidden aria-pressed="false">Lampe</button>
      <button type="button" class="scan-torch scan-zoom" id="zoom" hidden aria-pressed="false">Zoom ×2</button>
      <div class="scan-toast" id="toast" hidden></div>
    </div>
    ${diag ? '<p class="muted" id="diag" style="font-size:12px"></p>' : ''}
    <div id="result"></div>
    <p style="text-align:center"><a class="link" href="#/live">Carte vue dans un live ›</a></p>
    ${/ CarnetLive\/\d/.test(navigator.userAgent) ? '<p style="text-align:center"><a class="link" id="native" href="carnet:scan">Essayer la caméra de l’application ›</a></p>' : ''}
    <p style="text-align:center"><label class="link" style="cursor:pointer">Choisir une photo<input type="file" id="file" accept="image/*" hidden></label></p>
    <p class="muted" style="text-align:center;font-size:12px">Second recours : modèle de reconnaissance <a href="https://github.com/cardcorpus/pokemon-card-scanner" target="_blank" rel="noopener">CardCorpus</a> (Apache 2.0, poids sous licence DINOv3). Built with DINOv3.</p>`;

  const frame = root.querySelector('#frame');
  const video = root.querySelector('#video');
  const still = root.querySelector('#still'); // image figée d'une carte reconnue, par-dessus la caméra qui continue de filmer
  const pill = root.querySelector('#pill');
  const toast = root.querySelector('#toast');
  const torch = root.querySelector('#torch');
  const zoomBtn = root.querySelector('#zoom');
  const resultBox = root.querySelector('#result');
  const outline = root.querySelector('#outline');

  const tracker = createTracker();
  const evidence = createEvidence(catalog); // cumule ce qui est lu d'une image à l'autre
  const RULE = SCAN_RULE;
  const imageTracker = createImageTracker({ ...RULE, fast: SCAN_FAST });
  let cardSeenSince = null; // depuis quand une carte est vue (contour) sans être reconnue
  let missingSince = null; // depuis quand rien n'est reconnu, carte vue ou non
  let deepWait = DEEP_EVERY_MS;
  let deepHash = null; // empreinte de l'image du dernier essai sans contour
  // Essais à tour de rôle : la carte du contour (qui peut être un autre rectangle), puis le cadre à l'endroit et à l'envers.
  const DEEP_TRIES = [{}, { frame: true }, { frame: true, turn: 2 }];
  let deepTry = 0;
  const unclear = () => cardSeenSince !== null && performance.now() - cardSeenSince > UNCLEAR_MS;
  let deepBusy = false;
  let deepAt = 0; // dernier passage du second recours
  let lastDeep = null; // son dernier résultat (diagnostic)
  /**
   * Second recours : rien de reconnu par l'empreinte depuis UNCLEAR_MS, modèle chargé. Carte vue par le contour ou non : une
   * carte brillante tenue à la main devant un fond chargé n'a souvent pas de contour net. Lancé sur la dernière image, sans
   * attendre (le worker reprend les images ensuite) ; une carte sûre est affichée comme une reconnaissance.
   */
  const sure = (r) => acceptDeep(r.top, r.contour ? undefined : DEEP_FRAME_RULES);
  function maybeDeep() {
    const now = performance.now();
    missingSince ??= now;
    if (deepBusy || same || !analyzer?.deepReady || now - missingSince < UNCLEAR_MS) return;
    const seen = cardSeenSince !== null;
    if (!deepHash || (lastHash && hamming(lastHash, deepHash, 0, SCAN_BYTES) > SCENE_BITS)) { deepWait = DEEP_EVERY_MS; deepHash = lastHash; }
    if (now - deepAt < deepWait) return;
    deepBusy = true;
    if (!seen && deepTry === 0) deepTry = 1; // pas de contour : le cadre directement
    const mine = round;
    analyzer.deep(DEEP_TRIES[deepTry]).then((r) => {
      if (!r.ran || mine !== round) return;
      lastDeep = r;
      if (alive && !paused && sure(r)) { detected(cardsOf(r.top.map((x) => x.id))); confirmNumber(); return; }
      deepTry = (deepTry + 1) % DEEP_TRIES.length;
      if (!deepTry) deepWait = Math.min(DEEP_SLOWEST_MS, deepWait * 2);
    }, (err) => console.warn('Second recours :', err)).finally(() => { deepBusy = false; deepAt = performance.now(); });
  }
  /** Renfort (spotter.js) : la carte cherchée par ses coins, pendant que le scanner continue. */
  function maybeSpot() {
    if (same || !spotter || missingSince === null || performance.now() - missingSince < SPOT_AFTER_MS || !spotter.due(lastHash)) return;
    const mine = round, { rgba, width, height } = grabFrame(video);
    spotter.look(rgba, width, height).then((r) => {
      if (!r || !alive || paused || same || mine !== round) return;
      if (left && nameOf(r.ids[0]) === nameOf(left.id) && performance.now() - left.at < SAME_BACK_MS) { same = { ...left, hash: lastHash, at: performance.now() }; return; }
      pose = UPRIGHT;
      corners = r.corners;
      detected(cardsOf(r.ids));
      confirmNumber();
    }, (err) => console.warn('Renfort :', err));
  }
  /** Le modèle, pour une carte redressée par le renfort ; null s'il est occupé. */
  async function recognise({ rgba, width, height }) {
    if (deepBusy || !analyzer?.deepReady) return null;
    deepBusy = true;
    try { return await analyzer.recognise(rgba, width, height); } finally { deepBusy = false; deepAt = performance.now(); }
  }
  let round = 0; // change à chaque reprise : une analyse commencée avant (carte précédente) est ignorée
  const clock = createScanClock(); // temps mis pour reconnaître chaque carte, comparé à celui du scanner de l'application
  let same = null; // carte unitaire affichée à l'instant : { ids, hash, id, at (dernière fois qu'elle a été vue) }
  let left = null; // la même, quand elle semble avoir quitté le cadre
  let roundAt = 0;
  let frameAt = 0; // dernière image arrivée de la caméra
  let watchFrom = 0; // surveillance de la caméra : début de l'attente (ouverture, essai raté, retour sur l'écran)
  let freshWait = FRESH_MS;
  let opening = null; // ouverture de la caméra en cours (un objet par essai)
  let refused = false; // accès à la caméra refusé : pas de nouvel essai sans un geste
  let useBitmaps = typeof createImageBitmap === 'function'; // capture par ImageBitmap (repli sur un canvas si elle échoue)
  let analyzer = null; // reconnaissance par l'image, dans un worker si possible (voir analyzer.js)
  let spotter = null; // renfort : détecteur du live, dans son propre worker
  let corners = null; // coins de la carte sur la dernière image (dans son sens, en fractions de l'aperçu), si le contour l'a trouvée
  let maybe = null; // carte vue par le contour mais non retenue : { corners, pose }, lue une fois sur deux
  let readMaybe = false;
  let lastSeen = performance.now(); // dernière image où quelque chose ressemblait à une carte
  const idle = () => performance.now() - lastSeen > IDLE_AFTER_MS;
  let pose = UPRIGHT; // sens de la carte dans le cadre trouvé par l'image (droite, à l'envers, de côté, de travers)
  let index = null; // empreintes du catalogue
  let lastRead = []; // dernières cartes trouvées par le texte lu (OCR)
  let lastNumber = null; // dernier numéro lu : { number, official }
  let lastHash = null; // empreinte de la dernière image regardée
  let stream = null;
  let alive = true;
  let paused = false;
  let timer = null;
  let imageTimer = null;
  let owned = new Map();
  let connected = false;
  let saving = false; // rafale : la pile est en cours d'enregistrement
  let currentSeen = null; // { hash, id } : image de la caméra et carte reconnue d'abord (avant correction ou choix) ; null pour une photo
  let current = null; // { card, others } : résultat affiché
  const pile = loadPile(catalog); // rafale
  let fromPhoto = false; // reconnaissance d'une photo choisie (et non de la caméra)
  let lastTaken = null; // rafale : ids de la dernière carte prise (et de ses rééditions), à ne pas reprendre aussitôt
  let openEntry = null; // rafale : entrée de la pile dont on affiche les autres possibilités
  const indexReady = loadFingerprints().then((i) => {
    index = i;
    if (!i || !alive) return;
    const base = new URL(`${DATA_URL}/cardcorpus`, location.href).href;
    analyzer = acquireAnalyzer(i, { deepBase: base });
    spotter = createSpotter(i, { liveBase: base, nameOf, recognise });
  }, () => {});

  store.listHoldings()
    .then((rows) => { owned = new Map(rows.map((r) => [r.id_product, r.qty])); connected = true; if (prefs.mode === 'burst') drawPile(); else if (current) drawResult(); })
    .catch(() => {});

  const nameOf = nameOfCard(catalog);
  const price = (card) => priceOf(snapshot.cards[card.id]);

  // ---------- Caméra ----------
  function stop() {
    alive = false;
    clearTimeout(timer);
    clearTimeout(imageTimer);
    clearInterval(watchTimer);
    document.removeEventListener('visibilitychange', onVisible);
    if (analyzer) releaseAnalyzer(analyzer);
    spotter?.close();
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  window.addEventListener('hashchange', stop, { once: true });

  // La caméra n'est jamais mise en pause : la carte reconnue est une copie de l'image, posée par-dessus. Sur un téléphone, une
  // caméra peut se couper ou ne plus envoyer d'image sans prévenir : elle est surveillée, et rouverte.
  function freezeImage() {
    if (!stream || video.readyState < 2) return;
    frameCanvas(video, null, null, CARD_RATIO, still);
    still.hidden = false;
  }

  /** Reprise après une carte : seules les images arrivées à partir de maintenant comptent. */
  function playCamera() {
    round += 1;
    roundAt = performance.now();
    still.hidden = true;
    if (stream) video.play().catch(() => {}); else if (looping && !opening) reopenCamera();
  }

  function onFrame() {
    if (!stream) return; // dernière image de la caméra qu'on vient de fermer
    frameAt = performance.now();
    if (watchFrom) { watchFrom = 0; freshWait = FRESH_MS; if (!paused && !lastNumber) pill.textContent = 'Recherche d’une carte…'; }
  }
  const followFrames = () => { onFrame(); if (alive) video.requestVideoFrameCallback(followFrames); };
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(followFrames);

  let shownTime = 0;
  function watchCamera() {
    if (!looping || document.hidden) return;
    if (!video.requestVideoFrameCallback && video.currentTime !== shownTime) { shownTime = video.currentTime; onFrame(); }
    const now = performance.now();
    if (opening) { if (now - opening.at > OPEN_MS) reopenCamera(); return; }
    if (refused) return;
    if (now - Math.max(frameAt, watchFrom) > freshWait) {
      freshWait = Math.min(FRESH_SLOWEST_MS, freshWait * 2);
      reopenCamera();
    }
  }
  const watchTimer = setInterval(watchCamera, 500);

  function reopenCamera() {
    if (!alive) return;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    round += 1; // l'analyse en cours porte sur l'ancienne caméra
    if (!paused) pill.textContent = 'Reprise de la caméra…';
    startCamera();
  }

  /** Vrai quand l'image de l'aperçu peut être analysée. */
  const cameraReady = () => !paused && !document.hidden && !!stream && frameAt > roundAt && !watchFrom && video.readyState >= 2;

  // Retour sur l'écran : la caméra a pu être coupée entre-temps.
  function onVisible() {
    if (document.hidden || !looping || opening) return;
    watchFrom = performance.now();
    if (stream?.getVideoTracks()[0]?.readyState === 'live') video.play().catch(() => {}); else reopenCamera();
  }
  document.addEventListener('visibilitychange', onVisible);

  // Essai du scanner de l'application (views/natif.js) : elle ne peut ouvrir la caméra que si cette page la rend. Au retour, onVisible la rouvre.
  root.querySelector('#native')?.addEventListener('click', () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    round += 1;
    watchFrom = performance.now();
  });

  let looping = false;
  async function startCamera() {
    const mine = opening = { at: performance.now() };
    try { await openCamera(mine); } finally { if (opening === mine) opening = null; }
  }
  async function openCamera(mine) {
    if (!navigator.mediaDevices?.getUserMedia) {
      pill.textContent = 'Caméra indisponible : utilisez « Choisir une photo »';
      return;
    }
    try {
      const got = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
      });
      if (!alive || opening !== mine) { got.getTracks().forEach((t) => t.stop()); return; }
      stream = got;
      refused = false;
      const track = stream.getVideoTracks()[0];
      track.addEventListener('ended', () => { if (stream?.getVideoTracks()[0] === track && !document.hidden) reopenCamera(); });
      video.srcObject = stream;
      round += 1;
      watchFrom = roundAt = performance.now();
      video.play().catch(() => {}); // pas attendu : il peut ne jamais répondre ; la surveillance rouvre la caméra si rien n'arrive
      // Mise au point continue quand l'appareil la propose : une carte approchée de près reste nette (image floue :
      // empreinte trop éloignée pour être reconnue).
      if (track.getCapabilities?.().focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      // Zoom ×2 (activé par défaut quand l'appareil le propose) : la carte remplit le cadre avec le téléphone tenu deux
      // fois plus loin, au-delà de la distance minimale de mise au point, là où l'image reste nette. La caméra filme en
      // 1080p et l'analyse se fait sur 375 px : le zoom numérique ne fait rien perdre.
      const zoomCap = track.getCapabilities?.().zoom;
      if (zoomCap && zoomCap.max >= 1.5) {
        const level = Math.min(2, zoomCap.max);
        const setZoom = async (on) => {
          try {
            await track.applyConstraints({ advanced: [{ zoom: on ? level : Math.max(1, zoomCap.min ?? 1) }] });
            zoomBtn.setAttribute('aria-pressed', String(on));
            zoomBtn.classList.toggle('on', on);
            localStorage.setItem('scanZoom', on ? '1' : '0');
          } catch { zoomBtn.hidden = true; }
        };
        zoomBtn.textContent = `Zoom ×${Math.round(level * 10) / 10}`;
        zoomBtn.hidden = false;
        zoomBtn.onclick = () => setZoom(zoomBtn.getAttribute('aria-pressed') !== 'true');
        setZoom(localStorage.getItem('scanZoom') !== '0');
      }
      if (track.getCapabilities?.().torch) {
        torch.hidden = false;
        torch.setAttribute('aria-pressed', 'false'); // caméra rouverte : la lampe est éteinte
        torch.classList.remove('on');
        torch.onclick = async () => {
          const on = torch.getAttribute('aria-pressed') !== 'true';
          try {
            await track.applyConstraints({ advanced: [{ torch: on }] });
            torch.setAttribute('aria-pressed', String(on));
            torch.classList.toggle('on', on);
          } catch { torch.hidden = true; }
        };
      }
      if (looping) return;
      looping = true;
      loop();
      imageLoop();
    } catch (err) {
      if (!alive || opening !== mine) return;
      console.warn('Caméra :', err);
      refused = !looping || err.name === 'NotAllowedError';
      watchFrom = performance.now();
      if (!paused) pill.textContent = refused ? 'Caméra refusée : autorisez-la pour ce site, ou choisissez une photo' : 'Caméra occupée : nouvel essai…';
    }
  }

  // ---------- Lecture en continu ----------
  const read = (source, options) => readNumber(source, catalog, options);

  // Texte (OCR) : lent, en continu tant que la caméra cherche.
  async function loop() {
    if (!alive) return;
    const wait = (ms) => { timer = setTimeout(loop, ms); };
    if (!cameraReady()) return wait(400);
    const mine = round;
    try {
      readMaybe = !readMaybe && !!maybe;
      const seen = await read(video, { rect: GUIDE, quick: true, pose, corners, ...(readMaybe ? maybe : {}) });
      if (!alive || paused || mine !== round) return wait(400);
      const result = evidence.add(seen);
      lastRead = result.candidates;
      if (result.number) lastNumber = { number: result.number, official: result.official };
      const hit = tracker.push(result);
      // Numéro lu avec certitude : les cartes qui le portent, la plus ressemblante à l'image d'abord.
      if (hit) detected(byImage(hit.candidates), 5, 'confirmed');
      else if (result.number) pill.textContent = `Lu ${result.number}${result.official ? `/${result.official}` : ''}… je vérifie`;
    } catch (err) {
      // Moteur de lecture indisponible (hors connexion…) : la reconnaissance par l'image continue seule.
      if (!index) pill.textContent = `Lecture impossible : ${err.message}`;
      return wait(5000);
    }
    wait(idle() ? IDLE_READ_MS : 700); // la lecture du texte laisse la main à la reconnaissance par l'image, plus rapide
  }

  // Image : rapide, plusieurs fois par seconde.
  async function imageLoop() {
    if (!alive) return;
    const wait = (ms) => { imageTimer = setTimeout(imageLoop, ms); };
    await indexReady;
    if (!index) return; // empreintes pas encore publiées : le texte seul
    if (!cameraReady()) return wait(paused ? 300 : 60);
    const mine = round;
    try {
      const t0 = performance.now();
      let look, grabMs;
      if (useBitmaps && analyzer.bitmaps) {
        let bitmap;
        try { bitmap = await grabBitmap(video); } catch { useBitmaps = false; return wait(0); }
        grabMs = performance.now() - t0;
        look = await analyzer.lookBitmap(bitmap);
      } else {
        const frameRgba = grabFrame(video);
        grabMs = performance.now() - t0;
        look = await analyzer.look(frameRgba.rgba, frameRgba.width, frameRgba.height);
      }
      if (!alive) return;
      if (paused || mine !== round) return wait(paused ? 300 : 0);
      const { hash, top, glare } = look;
      lastHash = hash;
      followSame(hash, top);
      pose = look.pose;
      const fractions = (points, turned) => cardCorners(points, turned).map((p) => ({ x: p.x / look.width, y: p.y / look.height }));
      corners = look.contour ? fractions(look.contour, pose) : null;
      maybe = !look.contour && look.seen && look.seenPose ? { corners: fractions(look.seen, look.seenPose), pose: look.seenPose } : null;
      // Carte trouvée (contour) mais pas reconnue depuis un moment : le plus souvent une image floue, téléphone trop près.
      if ((look.seen ?? look.contour) && !acceptMatch(top, RULE)) cardSeenSince ??= performance.now(); else cardSeenSince = null;
      // Contour montré seulement s'il désigne une carte qui se détache (reconnue, ou nettement plus proche que les
      // autres) : un rectangle quelconque trouvé dans l'image n'est pas dessiné.
      const accepted = acceptMatch(top, RULE);
      const standsOut = top.length > 4 && top[4].distance - top[0].distance >= SCAN_MIN_GAP;
      if (look.seen || accepted || standsOut) lastSeen = performance.now();
      if (same) clock.reset(); else clock.see(!!look.seen || accepted || standsOut);
      drawOutline(accepted || standsOut ? look : { ...look, contour: null }, accepted);
      if (diag) showDiag(top, look, grabMs, performance.now() - t0);
      // Grand reflet sur la carte : en l'inclinant un peu, le reflet se déplace et l'image suivante passe.
      if (!paused) {
        pill.textContent = same ? 'Même carte : présentez la suivante' : glare > GLARE_HINT ? 'Reflet sur la carte : inclinez-la un peu'
          : deepBusy && cardSeenSince !== null ? 'Carte vue : analyse approfondie…'
            : unclear() ? 'Carte vue mais floue : éloignez un peu le téléphone'
            : lastNumber ? pill.textContent : 'Recherche d’une carte…';
      }
      // Numéro déjà lu : l'image n'a plus qu'à choisir parmi les cartes qui le portent, avec un seuil plus souple.
      const ranked = lastRead.length ? rankByImage(index, hash, lastRead) : [];
      if (ranked[0] && ranked[0].distance <= SCAN_MAX_DISTANCE_WITH_NUMBER) {
        const ids = [...ranked.map((r) => r.id), ...top.map((r) => r.id)];
        detected(cardsOf([...new Set(ids)]), ALTERNATIVES, 'confirmed');
      } else {
        const hit = imageTracker.push(top);
        if (hit) { detected(cardsOf(hit.ids)); confirmNumber(); } else if (acceptMatch(top, RULE)) { missingSince = null; spotter?.reset(); } else { maybeDeep(); maybeSpot(); }
      }
    } catch (err) {
      console.warn('Reconnaissance par l’image :', err);
      return wait(2000);
    }
    // Dans un worker, l'analyse ne bloque pas l'écran : image suivante presque aussitôt. Sinon, une pause pour l'aperçu
    // et la lecture du numéro.
    wait(idle() ? IDLE_WAIT_MS : analyzer.threaded ? 30 : 150);
  }

  // Mode diagnostic : distance de la carte la plus proche, écart avec la 5e, durée d'analyse et cadence.
  let frames = [];
  /**
   * Contour de la carte trouvée par OpenCV, dessiné sur l'aperçu (vert : carte reconnue sur cette image). Lissé d'une
   * image à l'autre (moyenne avec le précédent s'il est proche) et gardé 3 images quand il manque : il ne saute ni ne
   * clignote quand la main tremble ou qu'une image est floue.
   */
  let shownOutline = null;
  let outlineMisses = 0;
  function drawOutline(look, accepted) {
    if (!look.contour) {
      outlineMisses += 1;
      if (outlineMisses > 3) { outline.hidden = true; shownOutline = null; }
      return;
    }
    outlineMisses = 0;
    const pts = look.contour;
    const near = shownOutline && pts.every((p, i) => Math.hypot(p.x - shownOutline[i].x, p.y - shownOutline[i].y) < look.width * 0.08);
    shownOutline = near ? pts.map((p, i) => ({ x: (p.x + shownOutline[i].x) / 2, y: (p.y + shownOutline[i].y) / 2 })) : pts;
    outline.setAttribute('viewBox', `0 0 ${look.width} ${look.height}`);
    outline.firstElementChild.setAttribute('points', shownOutline.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
    outline.classList.toggle('ok', accepted);
    outline.hidden = false;
  }

  function showDiag(top, look, grabMs, totalMs) {
    const { glare = 0, pose = UPRIGHT } = look;
    const ms = look.ms;
    const how = !analyzer.threaded ? 'sans worker' : `${look.contour ? 'contour' : 'cadre'} · OpenCV ${look.opencv}${look.cvMs ? ` (${(look.cvMs / 1000).toFixed(1)} s)` : ''} · capture ${useBitmaps && analyzer.bitmaps ? 'bitmap' : 'canvas'} ${Math.round(grabMs)} ms · total ${Math.round(totalMs)} ms`;
    const now = performance.now();
    frames = [...frames.filter((t) => now - t < 2000), now];
    const d = top[0]?.distance ?? '—';
    const gap = top.length > 4 ? top[4].distance - top[0].distance : '—';
    const ok = acceptMatch(top, RULE) ? '✓' : '✗';
    const card = top[0] ? catalog.byId.get(top[0].id) : null;
    root.querySelector('#diag').textContent = `${ok} d ${d}/${SCAN_MAX_DISTANCE} (${SCAN_RULE.wide.maxDistance}) · écart ${gap}/${SCAN_MIN_GAP} (${SCAN_RULE.wide.minGap}) · analyse ${Math.round(ms)} ms · ${(frames.length / 2).toFixed(1)} img/s · ${how} · reflet ${Math.round(glare * 100)} % · ${poseName(pose)}${card ? ` · ${card.s} ${card.n}` : ''} · recours ${look.deep ?? '—'}${look.deepMs ? ` (${(look.deepMs / 1000).toFixed(1)} s)` : ''}${lastDeep?.ran ? ` : ${lastDeep.best?.toFixed(2) ?? '—'} en ${Math.round(lastDeep.ms)} ms (${lastDeep.contour ? 'contour' : 'cadre'}${sure(lastDeep) ? ', sûr' : ''})` : ''} · ${spotter ? spotterText(spotter.state) : ''}`;
  }

  const cardsOf = (ids) => ids.map((id) => catalog.byId.get(id)).filter(Boolean);

  /** Cartes classées par ressemblance avec la dernière image (ordre d'origine sans empreintes). */
  function byImage(cards) {
    if (!index || !lastHash) return cards;
    const ranked = rankByImage(index, lastHash, cards).map((r) => r.id);
    return [...cardsOf(ranked), ...cards.filter((c) => !ranked.includes(c.id))];
  }

  /**
   * Après une reconnaissance par l'image : lecture du numéro sur l'image figée, qui confirme la carte ou la corrige
   * (réédition à l'illustration identique). La carte s'affiche tout de suite ; la vérification suit (1 à 2 s).
   */
  async function confirmNumber(source = still) {
    const shown = current;
    if (!shown) return; // rafale : le numéro est lu par burstCheck
    shown.check = 'checking';
    drawResult();
    const result = await read(source, source === still ? { rect: GUIDE, pose, corners } : {}).catch(() => null);
    if (current !== shown || shown.picked) return; // autre carte entre-temps, ou choix fait à la main
    const ids = [shown.card, ...shown.others].map((c) => c.id);
    const readCards = result?.candidates ?? [];
    const ranked = index && lastHash && readCards.length ? rankByImage(index, lastHash, readCards) : [];
    const out = checkWithNumber(ids, readCards.map((c) => c.id), ranked, { maxDistance: SCAN_MAX_DISTANCE_WITH_NUMBER });
    const [card, ...others] = cardsOf(out.ids);
    current = { card, others: others.slice(0, ALTERNATIVES), check: out.status, read: result };
    drawResult();
  }

  /** Oublie la carte affichée à l'instant quand elle a quitté le cadre (ni reconnue, ni même image) depuis SAME_GONE_MS. */
  function followSame(hash, top) {
    if (!same) return;
    const now = performance.now();
    if ((acceptMatch(top, RULE) && isSame(top[0].id)) || sameScene(hash)) same.at = now;
    else if (now - same.at > SAME_GONE_MS) { left = same; same = null; }
  }
  const sameScene = (hash) => !!same?.hash && !!hash && hamming(same.hash, hash, 0, SCAN_BYTES) <= SCENE_BITS;
  /** La carte affichée à l'instant, encore devant la caméra, ou une de ses rééditions sur la même image. */
  const isSame = (id) => id === same.ids[0] || id === same.id;
  const stillThere = (id) => !!same && (isSame(id) || (same.ids.includes(id) && sameScene(lastHash)));

  /** Une carte vient d'être reconnue : on fige l'image et on affiche la carte, avec les autres possibilités. */
  function detected(cards, alternatives = ALTERNATIVES, check = null) {
    if (!cards.length || (paused && !(fromPhoto && prefs.mode === 'one'))) return; // une photo choisie remplace la carte affichée
    if (prefs.mode === 'burst') return burstDetected(cards, alternatives, check);
    if (!fromPhoto && stillThere(cards[0].id)) return;
    if (!fromPhoto) addScanTime(SITE, clock.hit());
    navigator.vibrate?.(60);
    paused = true;
    freezeImage();
    frame.classList.add('hit');
    toast.hidden = true;
    const [card, ...others] = cards;
    current = { card, others: others.slice(0, alternatives), check, read: check ? { ...lastNumber } : null };
    currentSeen = fromPhoto ? null : { hash: lastHash, id: card.id };
    pill.textContent = stream ? 'Carte reconnue · touchez l’image pour la suivante' : 'Carte reconnue';
    drawResult();
    resultBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  /** Relance la recherche pour une autre carte. */
  function resetReading() {
    clock.reset();
    tracker.reset();
    imageTracker.reset();
    evidence.clear();
    lastRead = [];
    lastNumber = null;
    missingSince = null;
    spotter?.reset();
    deepHash = null;
    deepTry = 0;
  }

  function resume() {
    // La carte affichée est souvent encore devant la caméra : elle n'est pas reprise tant qu'elle y reste.
    same = current && currentSeen && index && prefs.mode === 'one' ? { ids: [current.card, ...current.others].map((c) => c.id), ...currentSeen, at: performance.now() } : null;
    left = null;
    current = null;
    outline.hidden = true;
    shownOutline = null;
    resetReading();
    frame.classList.remove('hit');
    paused = false;
    lastSeen = performance.now();
    corners = null;
    maybe = null;
    lastHash = null;
    playCamera();
    pill.textContent = stream ? 'Reprise de la caméra…' : pill.textContent;
    if (prefs.mode === 'burst') drawPile();
    else resultBox.innerHTML = HINT;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- Rafale ----------
  /**
   * Une carte reconnue en rafale : elle rejoint la pile, l'image reste figée le temps de lire son numéro (qui confirme
   * ou corrige la carte), puis la caméra repart pour la suivante. La carte qui vient d'être prise, encore dans le
   * cadre, n'est pas reprise : pour un deuxième exemplaire, + dans la pile.
   */
  async function burstDetected(cards, alternatives, check) {
    const [card, ...others] = cards;
    if (lastTaken?.includes(card.id)) return;
    paused = true;
    freezeImage();
    frame.classList.add('hit');
    navigator.vibrate?.(60);
    const entry = pushToPile(pile, { id: card.id, others: others.slice(0, alternatives).map((c) => c.id), check });
    lastTaken = [entry.id, ...entry.others];
    showToast(`+ ${displayName(card)} · ${formatEuro(price(card))}`);
    pill.textContent = check || fromPhoto ? 'Carte prise' : 'Carte prise · lecture du numéro…';
    savePile(pile);
    drawPile();
    // Numéro lu sur une copie de l'image, en arrière-plan : la caméra repart sans attendre la lecture (1 à 2 s).
    if (!check && !fromPhoto && stream) burstCheck(entry, frameCanvas(video), lastHash, pose, corners);
    await new Promise((resolve) => setTimeout(resolve, BURST_PAUSE_MS));
    if (!alive || prefs.mode !== 'burst') return;
    resetReading();
    frame.classList.remove('hit');
    outline.hidden = true;
    shownOutline = null;
    paused = false;
    playCamera();
    pill.textContent = stream ? 'Carte suivante…' : pill.textContent;
  }

  /** Lecture du numéro sur `snapshot` (l'image de la carte prise) : corrige une réédition prise pour une autre. */
  async function burstCheck(entry, snapshot, hash, cardPose, cardAt) {
    const result = await read(snapshot, { rect: GUIDE, pose: cardPose, corners: cardAt }).catch(() => null);
    if (!alive || !pile.includes(entry) || entry.picked) return; // écran quitté, carte retirée ou choisie à la main
    const readCards = result?.candidates ?? [];
    const ranked = index && hash && readCards.length ? rankByImage(index, hash, readCards) : [];
    const out = checkWithNumber([entry.id, ...entry.others], readCards.map((c) => c.id), ranked, { maxDistance: SCAN_MAX_DISTANCE_WITH_NUMBER });
    const [id, ...others] = out.ids;
    entry.check = out.status;
    if (id !== entry.id) {
      entry.others = [entry.id, ...others.filter((o) => o !== entry.id)].slice(0, ALTERNATIVES);
      entry.id = id;
      mergeDuplicate(entry);
      showToast(`Corrigée : ${displayName(catalog.byId.get(id))}`);
    }
    lastTaken = [...new Set([...(lastTaken ?? []), id])];
    savePile(pile);
    drawPile();
  }

  /** Après un changement de carte, une entrée qui en double une autre s'y ajoute. */
  function mergeDuplicate(entry) {
    const twin = pile.find((e) => e !== entry && e.id === entry.id);
    if (!twin) return;
    twin.qty += entry.qty;
    pile.splice(pile.indexOf(entry), 1);
  }

  let toastTimer = null;
  function showToast(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 1600);
  }

  function drawPile(message = '') {
    const total = pileTotal(pile, (id) => price(catalog.byId.get(id)));
    const hint = '<div class="muted" style="text-align:center">Présentez les cartes l’une après l’autre dans le cadre : chacune rejoint la pile, sans rien toucher. Deux fois la même carte de suite : touchez + dans la pile.</div>';
    if (!pile.length) {
      resultBox.innerHTML = `${message ? `<div class="banner">${esc(message)}</div>` : ''}${hint}`;
      return;
    }
    const rows = pile.map((entry, i) => {
      const card = catalog.byId.get(entry.id);
      const have = owned.get(entry.id) ?? 0;
      const status = entry.check === 'checking' ? '' : entry.check === 'corrected' ? ' · <span class="up">corrigée</span>' : entry.check === 'confirmed' ? ' · <span class="up">✓ n°</span>' : '';
      const alternatives = openEntry === entry && entry.others.length ? `<div class="grid pile-alts">${entry.others.map((id) => {
        const c = catalog.byId.get(id);
        return c ? `<button type="button" class="tile choice" data-act="swap" data-i="${i}" data-id="${id}">
          ${cardImg(c, catalog.sets)}<div class="muted"><b>${esc(c.s)} ${esc(c.n)}</b></div><div class="muted">${formatEuro(price(c))}</div></button>` : '';
      }).join('')}</div>` : '';
      return `<div class="row pile-row">
        ${cardImg(card, catalog.sets)}
        <div class="name"><b>${esc(displayName(card))}</b>
          <div class="muted">${esc(card.s)} ${esc(card.n)}${status}${have ? ` · déjà ×${have}` : ''}</div>
          ${entry.others.length ? `<button type="button" class="link" data-act="alts" data-i="${i}">${openEntry === entry ? 'Masquer' : 'Pas la bonne ?'}</button>` : ''}</div>
        <div class="price">${formatEuro(price(card) === null ? null : price(card) * entry.qty)}
          <span class="stepper"><button type="button" data-act="less" data-i="${i}" aria-label="Un exemplaire de moins">−</button><b>${entry.qty}</b><button type="button" data-act="more" data-i="${i}" aria-label="Un exemplaire de plus">+</button></span></div>
      </div>${alternatives}`;
    }).join('');
    resultBox.innerHTML = `
      <div class="pile-head"><span><b>${total.count} carte${total.count > 1 ? 's' : ''}</b> · ${formatEuro(total.cents)}${total.unpriced ? ` <span class="muted">(${total.unpriced} sans prix)</span>` : ''}</span>
        <button type="button" class="link" data-act="clear">Vider la pile</button></div>
      ${message ? `<div class="banner">${esc(message)}</div>` : ''}
      ${rows}
      ${connected
        ? `<button type="button" class="btn" data-act="addall"${saving ? ' disabled' : ''}>${saving ? 'Enregistrement…' : 'Tout ajouter à ma collection'}</button>`
        : '<a class="btn" href="#/connexion">Se connecter pour ajouter la pile à ma collection</a>'}
      ${hint}`;
  }

  /** Ajoute toute la pile à la collection ; en cas d'échec, ce qui n'est pas enregistré reste dans la pile. */
  async function addPile() {
    if (saving) return;
    saving = true;
    drawPile();
    const { saved, error } = await savePileTo(pile, store, (id, qty) => { owned.set(id, qty); savePile(pile); });
    saving = false;
    savePile(pile);
    if (!alive || prefs.mode !== 'burst') return;
    if (error) {
      drawPile(`Non enregistré : ${error.message}. Les cartes restantes sont toujours dans la pile.`);
      return;
    }
    if (!pile.length) lastTaken = null;
    const done = pileTotal(saved, (id) => price(catalog.byId.get(id)));
    drawPile(`✓ ${done.count} carte${done.count > 1 ? 's' : ''} ajoutée${done.count > 1 ? 's' : ''} à votre collection (${formatEuro(done.cents)}).`);
  }

  onChip(root.querySelector('#modes'), (group, value) => {
    if (group !== 'mode' || value === prefs.mode) return;
    prefs.mode = value;
    savePrefs('scan', prefs);
    for (const chip of root.querySelectorAll('#modes .chip')) {
      chip.classList.toggle('on', chip.dataset.value === value);
      chip.setAttribute('aria-pressed', String(chip.dataset.value === value));
    }
    lastTaken = null;
    resume();
  });

  function drawResult(message = '') {
    const again = '<button type="button" class="btn sec" data-act="again">Scanner une autre carte</button>';
    const { card, others } = current;
    const have = owned.get(card.id) ?? 0;
    const pad = (n) => (/^\d+$/.test(n) ? n.padStart(3, '0') : n); // comme imprimé : 079/096
    const num = current.read?.number ? `${pad(current.read.number)}${current.read.official ? `/${pad(current.read.official)}` : ''}` : '';
    const check = {
      checking: '<div class="muted">Lecture du numéro…</div>',
      confirmed: num ? `<div class="up">✓ Numéro ${esc(num)} lu sur la carte</div>` : '<div class="up">✓ Numéro lu sur la carte</div>',
      corrected: `<div class="up">✓ Corrigée grâce au numéro lu${num ? ` (${esc(num)})` : ''}</div>`,
    }[current.check] ?? '';
    // Les autres possibilités : surtout des rééditions de la même illustration, à départager par le coin bas gauche.
    const alternatives = others.length ? `<div class="box" style="margin-top:12px">
        <b>Pas la bonne ?</b> <span class="muted">Comparez le code et le numéro en bas à gauche de votre carte.</span>
        <div class="grid" style="margin-top:8px">${others.map((c) => `
          <button type="button" class="tile choice" data-act="pick" data-id="${c.id}">
            ${cardImg(c, catalog.sets)}<div class="muted"><b>${esc(c.s)} ${esc(c.n)}</b></div><div class="muted">${formatEuro(price(c))}</div></button>`).join('')}</div>
      </div>` : '';
    resultBox.innerHTML = `
      <a class="row" href="#/carte/${card.id}" style="border-top:0">
        ${cardImg(card, catalog.sets)}
        <div class="name"><b>${esc(displayName(card))}</b>
          <div class="muted">${esc(card.s)} · ${esc(card.n)}${card.r === 'AR' || card.r === 'SAR' ? ` · ${card.r}` : ''}</div>
          <div class="muted">${have ? `Dans ma collection ×${have}` : connected ? 'Pas encore dans ma collection' : ''}</div>${check}</div>
        <div class="price"><span class="big" style="font-size:22px">${formatEuro(price(card))}</span></div>
      </a>
      ${message ? `<div class="banner">${esc(message)}</div>` : ''}
      ${connected
        ? `<button type="button" class="btn" data-act="add">${have ? 'Ajouter un exemplaire de plus' : 'Ajouter à ma collection'}</button>`
        : '<a class="btn" href="#/connexion">Se connecter pour l’ajouter à ma collection</a>'}
      ${again}
      <a class="btn sec" href="#/carte/${card.id}">Voir la fiche et la courbe</a>
      ${alternatives}`;
  }

  // Image figée sur une carte : la toucher relance la recherche, comme « Scanner une autre carte ».
  frame.addEventListener('click', (event) => { if (event.target.closest('button')) return; if (current && stream) resume(); else if (looping && !stream && !opening) reopenCamera(); });

  resultBox.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-act]');
    if (!button) return;
    const act = button.dataset.act;
    if (act === 'again') return resume();
    const entry = pile[Number(button.dataset.i)];
    if (act === 'clear') {
      pile.length = 0;
      lastTaken = null;
      savePile(pile);
      return drawPile();
    }
    if (act === 'addall') return addPile();
    if (entry && (act === 'more' || act === 'less')) {
      entry.qty += act === 'more' ? 1 : -1;
      if (entry.qty <= 0) pile.splice(pile.indexOf(entry), 1);
      savePile(pile);
      return drawPile();
    }
    if (entry && act === 'alts') {
      openEntry = openEntry === entry ? null : entry;
      return drawPile();
    }
    if (entry && act === 'swap') {
      const id = Number(button.dataset.id);
      entry.others = [entry.id, ...entry.others.filter((o) => o !== id)];
      entry.id = id;
      entry.picked = true;
      entry.check = null;
      openEntry = null;
      mergeDuplicate(entry);
      savePile(pile);
      return drawPile();
    }
    if (act === 'pick') {
      // La carte choisie prend la place de la proposition principale, qui passe dans les autres possibilités.
      const card = current.others.find((c) => c.id === Number(button.dataset.id));
      if (card) {
        current = { card, others: [current.card, ...current.others.filter((c) => c !== card)], picked: true };
        drawResult();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }
    if (act === 'add') {
      event.preventDefault();
      button.disabled = true;
      const card = current.card;
      try {
        const next = ((await ownedNow(store)).get(card.id) ?? 0) + 1;
        await store.setHolding(card.id, next);
        owned.set(card.id, next);
        drawResult(`✓ Ajoutée à votre collection (×${next}).`);
      } catch (err) {
        drawResult(`Non enregistré : ${err.message}`);
      }
    }
  });

  // ---------- Photo ----------
  root.querySelector('#file').onchange = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    fromPhoto = true;
    const image = new Image();
    image.src = URL.createObjectURL(file);
    const before = pill.textContent;
    pill.textContent = 'Lecture de la photo…';
    try {
      await image.decode();
      await indexReady;
      let look = { hash: null, top: [], pose: UPRIGHT };
      let deepTop = []; // second recours, si l'empreinte ne reconnaît rien
      if (analyzer) {
        const photo = photoFrame(image);
        look = await analyzer.photo(photo.rgba, photo.width, photo.height);
        if (acceptDeep(look.deepTop ?? [])) deepTop = look.deepTop;
      }
      lastHash = look.hash;
      // Numéro lu sur la carte trouvée par le contour, même quand son empreinte n'a pas été retenue.
      const shape = look.contour ?? look.seen, turned = look.contour ? look.pose : look.seenPose ?? look.pose;
      const at = shape ? cardCorners(shape, turned).map((p) => ({ x: p.x / look.width, y: p.y / look.height })) : null;
      // Image et numéro lus ensemble : le numéro confirme ou corrige ce que l'image propose (lu sur la carte redressée).
      const result = await read(image, { pose: turned, corners: at, whole: true }).catch(() => ({ number: null, candidates: [] }));
      if (result.number) lastNumber = { number: result.number, official: result.official };
      if (acceptMatch(look.top, RULE)) {
        const ranked = look.hash && result.candidates.length ? rankByImage(index, look.hash, result.candidates) : [];
        const out = checkWithNumber(look.top.map((r) => r.id), result.candidates.map((c) => c.id), ranked, { maxDistance: SCAN_MAX_DISTANCE_WITH_NUMBER });
        return detected(cardsOf(out.ids), ALTERNATIVES, out.status === 'unread' ? null : out.status);
      }
      if (result.candidates.length) return detected(byImage(result.candidates), 5, 'confirmed');
      if (deepTop.length) return detected(cardsOf(deepTop.map((r) => r.id)));
      if (current) resume(); else pill.textContent = before;
      resultBox.innerHTML = `<div class="banner">Photo non reconnue${result.number ? ` (lu ${esc(result.number)}${result.official ? `/${esc(result.official)}` : ''})` : ''}. Cadrez la carte entière, à plat et sans reflet.</div>`;
    } catch (err) {
      console.warn(`Photo illisible (${file.type}, ${file.size} octets) : ${err?.name} ${err?.message}`);
      if (current) resume(); else pill.textContent = before;
      resultBox.innerHTML = '<div class="banner">Cette photo n’a pas pu être lue.</div>';
    } finally {
      fromPhoto = false;
      URL.revokeObjectURL(image.src);
    }
  };

  if (prefs.mode === 'burst') drawPile(); else resultBox.innerHTML = HINT;

  root._start = () => { prepare().catch(() => {}); startCamera(); };
}

export function mounted(root) {
  root._start?.();
}
