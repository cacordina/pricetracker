// Scanner de l'application Android, avec sa caméra (ScanActivity, android/) : l'aperçu est dessiné par
// l'application, au-dessus de cette page, qui lui demande les images, reconnaît la carte comme le scanner (scan.js) et
// l'affiche. La caméra ne s'arrête jamais : la carte suivante remplace celle affichée, sans rien toucher.
// Hors de l'application, la page ne reçoit rien.
// Échanges, par un port que l'application n'envoie qu'à ce site :
//   → { t: 'frame', n, w }   ← { t: 'frame', n, jpeg, refused } (base64 ; null : pas d'image ; `refused` : caméra non autorisée)
//   → { t: 'hit', on }       cadre vert et vibration, ou cadre doré
//   → { t: 'open', id }      ouvre la fiche dans l'application
//   → { t: 'page', page }    ouvre une autre page du site dans l'application (scan/photo, live, connexion)
//   → { t: 'settings' }      réglages de l'application
import { createImageTracker, acceptMatch, checkWithNumber, ownedNow, UPRIGHT, GUIDE } from '../lib/scan.js';
import { nearest, hamming, SCAN_BYTES, SCAN_MAX_DISTANCE_WITH_NUMBER, SCAN_FAST, SCAN_MIN_GAP, SCAN_RULE } from '../lib/fingerprint.js';
import { loadFingerprints } from '../lib/data.js';
import { acquireAnalyzer, releaseAnalyzer } from '../lib/analyzer.js';
import { acceptDeep, DEEP_FRAME_RULES } from '../lib/deep.js';
import { createSpotter, spotterText, SPOT_AFTER_MS } from '../lib/spotter.js';
import { nameOfCard } from '../lib/live.js';
import { cardCorners } from '../lib/contour.js';
import { prepare } from '../lib/ocr.js';
import { createScanClock, addScanTime, scanTimeLines, NATIVE } from '../lib/scan-times.js';
import { DATA_URL } from '../config.js';
import { displayName, priceOf } from '../lib/model.js';
import { formatEuro, delay } from '../lib/format.js';
import { cardImg, chips, esc, loadPrefs, onChip, savePrefs } from '../lib/ui.js';
import { createPile } from './pile.js';
import { readNumber } from './scan.js';

const LOOK_WIDTH = 375, READ_WIDTH = 1080; // image analysée, et image où le numéro est lu
const REPLY_MS = 5000; // sans réponse de l'application depuis ce temps, on redemande
const REST_AFTER_MS = 3000, REST_MS = 200, PAUSE_MS = 30; // rien de nouveau depuis ce temps : une pause entre deux images (batterie, chaleur)
const GONE_MS = 1500; // carte affichée : reconnue de nouveau quand elle a quitté le cadre depuis ce temps
const HARD_GONE_MS = 4000; // … ou depuis ce temps si elle a eu besoin d'un second recours, plus lent à la revoir
const UNCLEAR_MS = 1500; // carte non reconnue depuis ce temps : second recours
const DEEP_EVERY_MS = 2500, DEEP_SLOWEST_MS = 20000; // second recours : attente doublée à chaque essai devant la même image
const DEEP_TRIES = [{}, { frame: true }, { frame: true, turn: 2 }]; // la carte du contour, puis le cadre à l'endroit et à l'envers
const SCENE_BITS = 90, GLARE_HINT = 0.04; // voir scan.js
const ALTERNATIVES = 2;
const READY_TITLE = 'carnet-scan-pret'; // l'application attend ce titre pour envoyer le port

let port = null;
let asked = null; // demande d'image en cours : { n, resolve }
let count = 0;
let stop = () => {}; // arrête l'écran précédent : il est redessiné quand la session change

const connected = new Promise((resolve) => {
  window.addEventListener('message', function onPort(event) {
    if (event.data !== 'carnet' || !event.ports[0]) return;
    window.removeEventListener('message', onPort);
    [port] = event.ports;
    port.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.t === 'frame' && message.n === asked?.n) asked.resolve(message);
    };
    resolve();
  });
});
const send = (message) => port?.postMessage(JSON.stringify(message));

/** La prochaine image de la caméra, d'au plus `w` de large : { image: ImageBitmap | null, refused }. Une demande à la fois, dans l'ordre. */
let turn = Promise.resolve();
function grab(w) {
  const done = turn.then(() => ask(w));
  turn = done.catch(() => {});
  return done;
}
async function ask(w) {
  const n = ++count;
  const { jpeg, refused } = await new Promise((resolve) => {
    asked = { n, resolve };
    setTimeout(() => resolve({ jpeg: null, refused: false }), REPLY_MS);
    send({ t: 'frame', n, w });
  });
  if (!jpeg) return { image: null, refused };
  const bytes = Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
  return { image: await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })), refused: false };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Toujours sombre, comme le cadre dessiné par l'application. */
const dark = () => { document.documentElement.dataset.theme = 'dark'; };

export async function render(root, { catalog, snapshot, store }) {
  document.body.classList.add('in-native');
  dark();
  window.addEventListener('theme-changed', dark);
  const prefs = loadPrefs('scan', { mode: 'one' });
  root.innerHTML = `<div class="native-say" id="say" aria-live="polite">Chargement…</div>
    <div class="modes" id="modes">${chips('mode', [{ value: 'one', label: 'Une carte' }, { value: 'burst', label: 'En rafale' }], prefs.mode)}</div>
    <div id="result"></div>
    <p style="text-align:center"><a class="link" href="#/scan/photo">Choisir une photo ›</a> · <a class="link" href="#/live">Carte vue dans un live ›</a></p>
    <details class="filters"><summary>Diagnostic</summary><div class="frow muted" style="font-size:13px">
      <div id="times"></div><div id="now"></div><div id="spot"></div><canvas class="native-last" id="last"></canvas></div></details>`;
  const say = (text) => { const el = root.querySelector('#say'); if (el.textContent !== text) el.textContent = text; };
  const resultBox = root.querySelector('#result'), last = root.querySelector('#last'), details = root.querySelector('details');
  stop();
  let alive = true, analyzer = null, spotter = null;
  stop = () => { alive = false; if (analyzer) releaseAnalyzer(analyzer); spotter?.close(); };
  window.addEventListener('hashchange', () => { stop(); document.body.classList.remove('in-native'); }, { once: true });

  let owned = new Map(), connectedUser = false;
  ownedNow(store).then((now) => { owned = now; connectedUser = true; if (burst()) pile.draw(); else if (shown) draw(); }, () => {});
  const nameOf = nameOfCard(catalog);
  const price = (card) => priceOf(snapshot.cards[card.id]);
  const cardsOf = (ids) => ids.map((id) => catalog.byId.get(id)).filter(Boolean);

  const burst = () => prefs.mode === 'burst';
  const pile = createPile({ box: resultBox, catalog, price, store, owned: () => owned, connected: () => connectedUser, active: () => alive && burst(), onClear: () => { lastTaken = null; } });
  let lastTaken = null; // rafale : dernière carte prise et ses autres possibilités, à ne pas reprendre aussitôt (deuxième exemplaire : + dans la pile)
  if (burst()) pile.draw();
  onChip(root.querySelector('#modes'), (group, value) => {
    if (value === prefs.mode) return;
    prefs.mode = value;
    savePrefs('scan', prefs);
    for (const chip of root.querySelectorAll('#modes .chip')) {
      chip.classList.toggle('on', chip.dataset.value === value);
      chip.setAttribute('aria-pressed', String(chip.dataset.value === value));
    }
    lastTaken = null;
    if (burst()) pile.draw(); else if (shown) draw(); else resultBox.innerHTML = '';
  });
  // Autres pages du site : dans l'écran principal de l'application, celui-ci garde la caméra.
  root.addEventListener('click', (event) => {
    const page = event.target.closest('a[href^="#/"]')?.getAttribute('href').slice(2);
    if (!page) return;
    event.preventDefault();
    send({ t: 'page', page });
  });

  // ---------- Carte affichée ----------
  let shown = null; // { card, others, ms, check, read, group : ids que la même image peut désigner, hash : son image, gone : elle a quitté le cadre, hard : trouvée par un second recours }
  function draw(message = '') {
    const { card, others, ms, check, read } = shown, have = owned.get(card.id) ?? 0;
    const status = { checking: 'Lecture du numéro…', confirmed: `✓ Numéro ${esc(read ?? '')} lu sur la carte`, corrected: `✓ Corrigée grâce au numéro lu (${esc(read ?? '')})` }[check] ?? '';
    resultBox.innerHTML = `
      <a class="row" href="#" data-act="open" data-id="${card.id}" style="border-top:0">${cardImg(card, catalog.sets)}
        <div class="name"><b>${esc(displayName(card))}</b>
          <div class="muted">${esc(card.s)} · ${esc(card.n)}${ms === null ? '' : ` · ${delay(ms)}`}</div>
          <div class="muted">${have ? `Dans ma collection ×${have}` : connectedUser ? 'Pas encore dans ma collection' : ''}</div>
          <div class="${check === 'checking' ? 'muted' : 'up'}">${status}</div></div>
        <div class="price"><span class="big" style="font-size:22px">${formatEuro(price(card))}</span></div></a>
      ${message ? `<div class="banner">${esc(message)}</div>` : ''}
      ${connectedUser ? `<button type="button" class="btn" data-act="add" data-id="${card.id}">${have ? 'Ajouter un exemplaire de plus' : 'Ajouter à ma collection'}</button>` : '<a class="btn" href="#/connexion">Se connecter pour l’ajouter à ma collection</a>'}
      ${others.length ? `<div class="box" style="margin-top:12px"><b>Pas la bonne ?</b>
        <div class="grid" style="margin-top:8px">${others.map((c) => `<button type="button" class="tile choice" data-act="pick" data-id="${c.id}">
          ${cardImg(c, catalog.sets)}<div class="muted"><b>${esc(c.s)} ${esc(c.n)}</b></div><div class="muted">${formatEuro(price(c))}</div></button>`).join('')}</div></div>` : ''}`;
  }

  // La carte affichée peut changer pendant un appui : le geste vaut pour celle qui était là quand il a commencé.
  let pressed = null;
  resultBox.addEventListener('pointerdown', (event) => { pressed = event.target.closest('[data-act]')?.dataset ?? null; });
  resultBox.addEventListener('click', async (event) => {
    if (event.target.closest('a[data-act]')) event.preventDefault();
    const target = pressed ?? event.target.closest('[data-act]')?.dataset;
    pressed = null;
    if (!target || pile.act(target)) return;
    const { act } = target, id = Number(target.id);
    if (act === 'open') send({ t: 'open', id });
    if (act === 'pick' && shown?.others.some((c) => c.id === id)) {
      const card = catalog.byId.get(id);
      shown = { ...shown, card, others: [shown.card, ...shown.others.filter((c) => c !== card)], check: null };
      draw();
    }
    if (act === 'add') {
      const button = event.target.closest('button');
      if (button) button.disabled = true;
      let message;
      try {
        const next = ((await ownedNow(store)).get(id) ?? 0) + 1;
        await store.setHolding(id, next);
        owned.set(id, next);
        message = `✓ ${displayName(catalog.byId.get(id))} ajoutée à votre collection (×${next}).`;
      } catch (err) { message = `Non enregistré : ${err.message}`; }
      if (alive && shown && !burst()) draw(message);
    }
  });

  // ---------- Reconnaissance ----------
  const tracker = createImageTracker({ ...SCAN_RULE, fast: SCAN_FAST });
  const clock = createScanClock();
  let index = null, lastHash = null, busy = performance.now(); // `busy` : dernière image où quelque chose de nouveau ressemblait à une carte
  let seenAt = 0; // dernière image où la carte affichée était encore là
  let missing = null; // depuis quand une image n'est pas reconnue
  let deepBusy = false, deepAt = 0, deepWait = DEEP_EVERY_MS, deepHash = null, deepTry = 0;
  let found = null; // carte trouvée par un second recours : { ids, corners }, prise à l'image suivante

  /** Second recours (modèle), comme dans scan.js : sur la dernière image, sans attendre. */
  function help(seen) {
    const now = performance.now();
    missing ??= now;
    if (deepBusy || !analyzer.deepReady || now - missing < UNCLEAR_MS) return;
    if (!deepHash || hamming(lastHash, deepHash, 0, SCAN_BYTES) > SCENE_BITS) { deepWait = DEEP_EVERY_MS; deepHash = lastHash; }
    if (now - deepAt < deepWait) return;
    if (!seen && deepTry === 0) deepTry = 1;
    deepBusy = true;
    const since = missing;
    analyzer.deep(DEEP_TRIES[deepTry]).then((r) => {
      if (!r.ran || since !== missing) return; // carte reconnue ou changée entre-temps
      if (acceptDeep(r.top, r.contour ? undefined : DEEP_FRAME_RULES)) { found = { ids: r.top.map((x) => x.id), corners: null }; return; }
      deepTry = (deepTry + 1) % DEEP_TRIES.length;
      if (!deepTry) deepWait = Math.min(DEEP_SLOWEST_MS, deepWait * 2);
    }, (err) => console.warn('Second recours :', err)).finally(() => { deepBusy = false; deepAt = performance.now(); });
  }

  /** Renfort (spotter.js) : la carte cherchée par ses coins, sur cette image. */
  function spot(rgba, width, height) {
    const since = missing;
    spotter.look(rgba, width, height).then((r) => { if (r && since === missing) found = r; }, (err) => console.warn('Renfort :', err));
  }
  /** Le modèle, pour une carte redressée par le renfort ; null s'il est occupé. */
  async function recognise({ rgba, width, height }) {
    if (deepBusy || !analyzer.deepReady) return null;
    deepBusy = true;
    try { return await analyzer.recognise(rgba, width, height); } finally { deepBusy = false; deepAt = performance.now(); }
  }

  async function hit(ids, pose, corners, hard) {
    const [card, ...others] = cardsOf(ids);
    if (!card) return;
    const ms = clock.hit();
    addScanTime(NATIVE, ms);
    const mine = shown = { card, others: others.slice(0, ALTERNATIVES), ms, hash: lastHash, gone: false, hard, check: 'checking', read: null, group: [card, ...others.slice(0, ALTERNATIVES)].map((c) => c.id) };
    seenAt = performance.now();
    console.info(`Scanner natif : ${card.s} ${card.n}, ${card.id}`);
    if (!burst()) draw();
    else if (!lastTaken?.includes(card.id)) mine.entry = pile.take(card, mine.others, 'checking');
    if (!burst() || mine.entry) send({ t: 'hit', on: true }); // vibre : la carte est affichée, ou prise
    if (mine.entry) lastTaken = mine.group;
    const hash = lastHash;
    const { image } = await grab(READ_WIDTH);
    checkNumber(mine, image, hash, pose, corners); // sans attendre : la lecture prend 1 à 2 s
  }

  /** Numéro lu sur une image fine : confirme la carte, ou corrige une réédition à la même illustration. */
  async function checkNumber(mine, image, hash, pose, corners) {
    const result = image && await readNumber(image, catalog, { rect: GUIDE, pose, corners }).catch(() => null);
    image?.close();
    if (!alive) return;
    const read = result?.candidates ?? [];
    const ranked = read.length ? nearest(index, hash, { limit: 12, only: new Set(read.map((c) => c.id)) }) : [];
    const out = checkWithNumber([mine.card, ...mine.others].map((c) => c.id), read.map((c) => c.id), ranked, { maxDistance: SCAN_MAX_DISTANCE_WITH_NUMBER });
    if (mine.entry && pile.untouched(mine.entry)) {
      pile.checked(mine.entry, out);
      if (lastTaken === mine.group) lastTaken = [...mine.group, out.ids[0]];
    }
    if (shown !== mine) return; // autre carte entre-temps, ou choix fait à la main
    const [card, ...others] = cardsOf(out.ids);
    shown = { ...mine, card, others: others.slice(0, ALTERNATIVES), check: out.status, read: result?.number ? `${result.number}${result.official ? `/${result.official}` : ''}` : null, group: [...new Set([...mine.group, card.id])] };
    if (!burst()) draw();
  }

  let canvas = null;
  function pixels(image) {
    canvas ??= document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, image.width, image.height).data;
  }

  async function loop() {
    const frames = [];
    let shownAt = 0, grabMs = 0;
    let ahead = null; // image suivante, demandée pendant l'analyse de celle-ci : la recevoir prend plus de temps que l'analyser
    while (alive) {
      if (document.hidden) { await sleep(300); continue; }
      const t0 = performance.now();
      const { image, refused } = await (ahead ?? grab(LOOK_WIDTH));
      ahead = null;
      if (!alive) return;
      if (!image) {
        say(refused ? 'Caméra non autorisée' : 'Démarrage de la caméra…');
        if (refused && !resultBox.querySelector('#settings')) {
          resultBox.insertAdjacentHTML('afterbegin', '<button type="button" class="btn" id="settings">Autoriser la caméra dans les réglages</button>');
          resultBox.querySelector('#settings').onclick = () => send({ t: 'settings' });
        }
        await sleep(200);
        continue;
      }
      resultBox.querySelector('#settings')?.remove();
      const grabbed = performance.now(), { width, height } = image;
      if (details.open) { last.width = width; last.height = height; last.getContext('2d').drawImage(image, 0, 0); }
      if (grabbed - busy <= REST_AFTER_MS) {
        const asked = performance.now();
        ahead = grab(LOOK_WIDTH).then((r) => { grabMs = performance.now() - asked; return r; });
        ahead.catch(() => {}); // l'erreur est levée à l'image suivante
      } else grabMs = grabbed - t0;
      const spare = missing !== null && t0 - missing >= SPOT_AFTER_MS && !found && spotter.due(lastHash) ? pixels(image) : null;
      const look = analyzer.bitmaps ? await analyzer.lookBitmap(image) : await analyzer.look(pixels(image), width, height);
      if (!alive) return;
      if (spare) spot(spare, width, height);
      const now = performance.now(), { hash, top } = look;
      lastHash = hash;
      const accepted = acceptMatch(top, SCAN_RULE);
      const standsOut = top.length > 4 && top[4].distance - top[0].distance >= SCAN_MIN_GAP;
      const something = !!look.seen || accepted || standsOut;
      // Le second recours revoit la carte affichée : elle est toujours là.
      if (found && shown && !shown.gone && nameOf(found.ids[0]) === nameOf(shown.card.id)) { seenAt = now; shown.hash = hash; }
      // La carte affichée, ou une de ses rééditions, encore devant la caméra : rien de nouveau.
      const still = !!shown && !shown.gone && ((accepted && shown.group.includes(top[0].id)) || (!accepted && hamming(shown.hash, hash, 0, SCAN_BYTES) <= SCENE_BITS));
      if (still) { seenAt = now; clock.reset(); missing = null; found = null; spotter.reset(); } else { clock.see(something); if (something) busy = now; }
      if (still && accepted) shown.hash = hash;
      if (shown && !shown.gone && now - seenAt >= (shown.hard ? HARD_GONE_MS : GONE_MS)) { shown.gone = true; tracker.reset(); send({ t: 'hit', on: false }); }

      const pose = look.pose ?? UPRIGHT;
      const corners = look.contour ? cardCorners(look.contour, pose).map((p) => ({ x: p.x / width, y: p.y / height })) : null;
      const tracked = tracker.push(top);
      const ids = still ? null : tracked?.ids ?? found?.ids;
      if (!still) { if (accepted) { missing = null; spotter.reset(); } else if (!found) help(!!look.seen); }
      if (ids) {
        const by = tracked ? null : found;
        found = null; missing = null; deepHash = null; deepTry = 0;
        await hit(ids, by?.corners ? UPRIGHT : pose, by?.corners ?? corners, !!by);
      }
      say(still || ids ? 'Présentez la carte suivante' : look.glare > GLARE_HINT ? 'Reflet sur la carte : inclinez-la un peu'
        : look.seen && missing !== null && now - missing > UNCLEAR_MS ? 'Carte vue : analyse approfondie…' : 'Présentez une carte dans le cadre');

      frames.push(now);
      while (now - frames[0] > 2000) frames.shift();
      if (details.open && now - shownAt > 500) {
        shownAt = now;
        root.querySelector('#times').innerHTML = scanTimeLines().map((line) => `<div>${esc(line)}</div>`).join('') || 'Pas encore de carte reconnue.';
        root.querySelector('#now').textContent = `Image ${width}×${height} reçue en ${Math.round(grabMs)} ms, analysée en ${Math.round(now - grabbed)} ms, ${(frames.length / 2).toFixed(1).replace('.', ',')} images par seconde`;
        root.querySelector('#spot').textContent = spotterText(spotter.state);
      }
      await sleep(now - busy > REST_AFTER_MS ? REST_MS : PAUSE_MS);
    }
  }

  async function start() {
    index = await loadFingerprints();
    if (!index) throw new Error('empreintes indisponibles');
    if (!alive) return;
    analyzer = acquireAnalyzer(index, { deepBase: new URL(`${DATA_URL}/cardcorpus`, location.href).href });
    spotter = createSpotter(index, { liveBase: new URL(`${DATA_URL}/cardcorpus`, location.href).href, nameOf, recognise });
    prepare().catch(() => {}); // lecture du numéro
    await connected;
    say('Démarrage de la caméra…');
    while (alive) {
      try { await loop(); } catch (err) { console.warn('Scanner natif :', err); await sleep(2000); }
    }
  }
  start().catch((err) => { console.warn('Scanner natif :', err); say(`Reconnaissance impossible : ${err.message}`); });
  document.title = READY_TITLE;
}
