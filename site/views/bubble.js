// Bulle de l'application Android (android/) : la même reconnaissance que l'écran Live, mais l'image de l'écran vient
// de l’application. Elle ouvre cette page dans une petite fenêtre par-dessus Whatnot. Hors de l'application, la page ne
// reçoit rien.
// Échanges, par un port que l'application n'envoie qu'à ce site :
//   → { t: 'frame' }   ← { t: 'frame', jpeg } (base64 ; null : rien à analyser pour l'instant)
//   → { t: 'open', id }               ouvre la fiche dans l'application
import { acquireLiveAnalyzer } from '../lib/live-analyzer.js';
import { loadFingerprints, loadHistory, loadUsHistory, loadUsSnapshot } from '../lib/data.js';
import { DATA_URL } from '../config.js';
import { COL, displayName, priceOf } from '../lib/model.js';
import { formatEuro, formatUsd, delay } from '../lib/format.js';
import { usdToEur } from '../lib/market.js';
import { alignTo } from '../lib/series.js';
import { sparkline } from '../lib/spark.js';
import { cardImg, esc, followMine, loadPrefs, pctSpan, savePrefs } from '../lib/ui.js';
import { SEEN_KEY, nameOfCard, createLiveTracker, followLive, addSeen, createTimes, addDelay, addMissed, missedEntry } from '../lib/live.js';

const PAUSE_MS = 150; // entre deux passages : ménage la batterie
const REPLY_MS = 5000; // sans réponse de l'application depuis ce temps, on redemande
const READY_TITLE = 'carnet-bulle-prete'; // l'application attend ce titre pour envoyer le port

let port = null;
let answer = null; // attend la prochaine image
let stop = () => {}; // arrête la bulle précédente : l'écran est redessiné quand la session change

/** Le port de l'application, qui l'envoie une fois par page. */
const connected = new Promise((resolve) => {
  window.addEventListener('message', function onPort(event) {
    if (event.data !== 'carnet' || !event.ports[0]) return;
    window.removeEventListener('message', onPort);
    [port] = event.ports;
    port.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.t === 'frame') { answer?.(message.jpeg); answer = null; }
    };
    resolve();
  });
});

/** Toujours sombre, comme le cadre dessiné par l'application, et plus lisible par-dessus une vidéo. */
const dark = () => { document.documentElement.dataset.theme = 'dark'; };
const known = (value) => value !== null && value !== undefined;

export async function render(root, { catalog, snapshot, store }) {
  document.body.classList.add('in-bubble');
  dark();
  window.addEventListener('theme-changed', dark);
  root.innerHTML = `<div class="bubble-card" id="card"><div class="txt" id="text">Chargement…</div></div>
    <button type="button" class="bubble-wish" id="wish" hidden></button>`;
  const box = root.querySelector('#card'), star = root.querySelector('#wish');
  const say = (text) => { const el = root.querySelector('#text'); if (el) el.textContent = text; };
  stop();
  let alive = true;
  stop = () => { alive = false; };
  let shown = null; // carte affichée
  window.addEventListener('hashchange', () => { stop(); document.body.classList.remove('in-bubble'); }, { once: true });

  const mine = await followMine(store, () => { drawOwn(); drawStar(); });
  // Étoile : ajoute la carte affichée aux envies, sans prix cible. Un second appui n'annule que cet ajout ; une envie d'avant, qui a
  // peut-être un prix cible, s'ouvre dans l'application.
  const added = new Set();
  let pressed = null; // carte affichée au début de l'appui : une autre peut arriver avant qu'il finisse
  function drawStar() {
    const wished = !!mine.value?.wished.has(shown);
    star.hidden = !mine.value || !shown;
    star.textContent = wished ? '★' : '☆';
    star.setAttribute('aria-label', wished ? 'Dans mes envies' : 'Ajouter à mes envies');
  }
  star.addEventListener('pointerdown', () => { pressed = shown; });
  star.addEventListener('click', async () => {
    const id = pressed ?? shown;
    pressed = null;
    if (mine.value.wished.has(id) && !added.has(id)) { port?.postMessage(JSON.stringify({ t: 'open', id })); return; }
    star.disabled = true;
    try {
      if (added.has(id)) {
        await store.removeWish(id);
        added.delete(id);
        mine.value.wished.delete(id);
        mine.edited();
      } else {
        // ajoutée ailleurs depuis l'ouverture de la bulle : son prix cible est gardé
        if (!(await store.listWishes()).some((w) => w.id_product === id)) {
          await store.setWish(id, null);
          added.add(id);
        }
        mine.value.wished.add(id);
        mine.edited();
        navigator.vibrate?.(40);
      }
    } catch (err) {
      console.warn('Envie :', err);
      if (id === shown) box.querySelector('.own').textContent = 'Envie non enregistrée';
    }
    star.disabled = false;
    drawStar();
  });
  const euPrice = (row) => `<div class="price"><span>Cardmarket ${known(row?.[COL.d7]) ? `<i>7 j </i>${pctSpan(row[COL.d7])}` : ''}</span><b class="live-price">${formatEuro(priceOf(row))}</b></div>`;
  /** Prix TCGplayer et courbes sur 30 jours : chargés à part, pour ne pas retarder l'affichage de la carte. */
  async function drawMarket(card) {
    const [us, history, usHistory] = await Promise.all([loadUsSnapshot(), loadHistory(card.s).catch(() => null), loadUsHistory(card.s)]);
    if (!alive || shown !== card.id) return;
    const usd = us?.cards?.[card.id] ?? null, eur = usdToEur(usd, us?.rate);
    if (us) box.querySelector('#us').innerHTML = `<span>TCGplayer${eur === null ? '' : ` ${formatUsd(usd)}`}</span><b>${usd === null ? '–' : eur === null ? formatUsd(usd) : `≈ ${formatEuro(eur)}`}</b>`;
    const { dates = [], cards = {} } = history ?? {};
    const usValues = usHistory?.cards?.[card.id]?.map((v, i) => usdToEur(v, usHistory.rates?.[i] ?? us?.rate));
    const curve = sparkline(dates, [
      { values: cards[card.id]?.p ?? [], className: 'eu' },
      ...(usValues ? [{ values: alignTo(dates, usHistory.dates, usValues), className: 'us' }] : []),
    ]);
    const d30 = snapshot.cards[card.id]?.[COL.d30];
    box.querySelector('#curve').innerHTML = curve ? `${curve}<span>30 j ${known(d30) ? pctSpan(d30) : ''}</span>` : '';
  }
  /** Possédée ou non : peut changer pendant le live, la carte vient peut-être d'être ajoutée. */
  function drawOwn() {
    const own = box.querySelector('.own'), qty = mine.value?.owned.get(shown) ?? 0;
    if (!own) return;
    own.textContent = !mine.value ? 'Non connecté' : qty ? `✓ Possédée${qty > 1 ? ` ×${qty}` : ''}` : 'Pas possédée';
    own.classList.toggle('yes', qty > 0);
  }
  function show({ id, others, ms, tries }) {
    const card = catalog.byId.get(id);
    if (!card) return;
    if (id !== shown) console.info(`Bulle : ${card.s} ${card.n}, ${id}, ${analyzer?.mode}`); // lu par le test de l'application
    addDelay(ms, analyzer?.mode);
    shown = id;
    box.classList.remove('old');
    const twin = catalog.byId.get(others[0]); // même illustration, autre édition : le prix peut être très différent
    box.innerHTML = `${cardImg(card, catalog.sets)}<div class="txt">
      <div class="head"><b>${esc(displayName(card))}</b><span class="own"></span></div>
      <div class="sub"><span class="was">Carte précédente · </span>${esc(card.s)} ${esc(card.n)}${twin
        ? ` · <b>ou ${esc(twin.s)} ${esc(twin.n)} : ${formatEuro(priceOf(snapshot.cards[twin.id]))}</b>` : ` · ${delay(ms, tries)}`}</div>
      <div class="prices">${euPrice(snapshot.cards[id])}<div class="price us" id="us"></div></div>
      <div class="curve" id="curve"></div></div>`;
    drawOwn();
    drawMarket(card);
    drawStar();
    mine.refresh();
    const seen = addSeen(loadPrefs(SEEN_KEY, { ids: [] }).ids.map((x) => ({ id: x })), { id });
    savePrefs(SEEN_KEY, { ids: seen.map((e) => e.id) }); // retrouvées dans l'écran Live de l'application
  }
  box.addEventListener('click', () => { if (shown) port?.postMessage(JSON.stringify({ t: 'open', id: shown })); });

  let analyzer = null;
  let canvas = null;
  /** L'écran à analyser, demandé à l'application. */
  async function grab() {
    const jpeg = await new Promise((resolve) => {
      answer = resolve;
      setTimeout(() => { if (answer === resolve) { answer = null; resolve(null); } }, REPLY_MS);
      port.postMessage(JSON.stringify({ t: 'frame' }));
    });
    if (!jpeg) return null;
    const bytes = Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    canvas ??= document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    image.close();
    return { rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
  }

  async function start() {
    const index = await loadFingerprints();
    if (!index) throw new Error('empreintes indisponibles');
    const times = createTimes('bulle');
    analyzer = acquireLiveAnalyzer(index, { liveBase: new URL(`${DATA_URL}/cardcorpus`, location.href).href, onTime: times.add });
    say('Chargement de la reconnaissance…');
    if (!await analyzer.whenLive()) throw new Error('modèle indisponible');
    await connected;
    say('J’attends une carte…');
    await followLive({
      fineOnly: () => analyzer.fineOnly, grab, tracker: createLiveTracker(nameOfCard(catalog)), current: () => alive, onHit: show, pauseMs: PAUSE_MS, onGrab: (ms) => times.add('capture', ms),
      onFresh: (fresh) => { if (shown) box.classList.toggle('old', !fresh); },
      look: (part, side, onCrop) => analyzer.live(part.rgba.slice(), part.width, part.height, side, onCrop),
      recognise: (crop) => analyzer.recognise(crop),
      onMiss: (missed) => addMissed(missedEntry(missed, catalog)),
    });
  }
  start().catch((err) => { console.warn('Bulle :', err); say(`Reconnaissance impossible : ${err.message}`); });
  document.title = READY_TITLE;
}
