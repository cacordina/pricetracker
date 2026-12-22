// Live : pendant une vente en direct (Whatnot…), reconnaît la carte montrée à l'écran et donne son prix et le nombre
// d'exemplaires possédés. L'image vient du partage d'écran quand le navigateur le propose (iPadOS 27, ordinateur), sinon d'une
// capture d'écran. Rien n'est envoyé : l'analyse se fait sur l'appareil. Voir lib/live.js.
import { acquireAnalyzer, releaseAnalyzer } from '../lib/analyzer.js';
import { loadFingerprints } from '../lib/data.js';
import { CARD_RATIO } from '../lib/fingerprint.js';
import { DATA_URL } from '../config.js';
import { displayName, priceOf } from '../lib/model.js';
import { formatEuro } from '../lib/format.js';
import { cardImg, cardRow, esc, loadMine, loadPrefs, savePrefs, mineTags, rarityTag } from '../lib/ui.js';
import { LIVE_PASSES, LIVE_GRID, LIVE_MARGIN, LIVE_WIDTH, fitFrame, createLiveTracker, addSeen, sketch, sameImage } from '../lib/live.js';

const PAUSE_MS = 150; // entre deux passages
const SEEN_KEY = 'carnet:live'; // cartes vues, gardées sur l'appareil
const canShare = () => !!navigator.mediaDevices?.getDisplayMedia;

export async function render(root, { catalog, snapshot, store }) {
  const prefs = loadPrefs('live', { frame: null });
  root.innerHTML = `
    <h1>Live</h1>
    <div class="live-now" id="now" aria-live="polite"></div>
    <div class="live-stage" id="stage" hidden>
      <video id="video" playsinline muted></video><canvas id="still" hidden></canvas>
      <div class="live-guide" id="guide"><span class="live-grip" id="grip"></span></div>
    </div>
    <p class="muted" id="status" style="text-align:center"></p>
    ${canShare() ? '<button type="button" class="btn" id="share">Partager l’écran</button>' : ''}
    <label class="btn sec" style="cursor:pointer">Choisir une capture d’écran<input type="file" id="file" accept="image/*" hidden></label>
    <div id="seen"></div>
    <p class="muted" style="text-align:center;font-size:12px">Prix Cardmarket des cartes japonaises : une carte française ou anglaise est comparée à sa version japonaise. Reconnaissance : <a href="https://github.com/cardcorpus/pokemon-card-scanner" target="_blank" rel="noopener">CardCorpus</a> (Apache 2.0, poids sous licence DINOv3). Built with DINOv3.</p>`;
  const $ = (id) => root.querySelector(`#${id}`);
  const [now, stage, video, still, guide, status, shareBtn] = ['now', 'stage', 'video', 'still', 'guide', 'status', 'share'].map($);

  const mine = await loadMine(store);
  const tracker = createLiveTracker();
  let seen = loadPrefs(SEEN_KEY, { ids: [] }).ids.filter((id) => catalog.byId.has(id)).map((id) => ({ id }));
  let frame = prefs.frame; // centre et largeur, en fractions de l'image
  let source = null; // video ou still
  let stream = null;
  let analyzer = null;
  let alive = true;
  let run = 0; // augmente à chaque changement (cadre, image, partage) : un résultat d'avant est ignoré

  const size = () => ({ w: source.videoWidth || source.width, h: source.videoHeight || source.height });
  const say = (text) => { status.textContent = text; };
  const IDLE = canShare()
    ? 'Ouvrez le live à côté du site, partagez l’écran, puis posez le cadre sur l’endroit où le vendeur montre ses cartes.'
    : 'Ce navigateur ne permet pas de partager l’écran : faites une capture du live, choisissez-la ici, puis touchez la carte.';
  say(IDLE);

  const row = (id) => cardRow(catalog.byId.get(id), catalog.sets, { trend: priceOf(snapshot.cards[id]), change: null, mine });
  function drawSeen() {
    $('seen').innerHTML = seen.length ? `<h2>Cartes vues</h2>${seen.map((e) => row(e.id)).join('')}<button type="button" class="link" id="clear">Effacer la liste</button>` : '';
    const clear = $('clear');
    if (clear) clear.onclick = () => { seen = []; savePrefs(SEEN_KEY, { ids: [] }); drawSeen(); };
  }
  function show({ id, others }) {
    const card = catalog.byId.get(id);
    if (!card) return;
    const qty = mine?.owned.get(id) ?? 0;
    const own = !mine ? '<span class="muted">Connectez-vous pour savoir si vous l’avez</span>'
      : qty ? `<b class="up">Vous l’avez${qty > 1 ? ` ×${qty}` : ''}</b>` : '<b>Vous ne l’avez pas</b>';
    const alike = others.filter((o) => catalog.byId.has(o));
    now.innerHTML = `<a class="live-card" href="#/carte/${id}" target="_blank" rel="noopener">${cardImg(card, catalog.sets)}
      <div><b>${esc(displayName(card))}</b><div class="muted">${esc(card.s)} ${esc(card.n)}${rarityTag(card)} ${mineTags(id, mine)}</div>
      <div class="live-price">${formatEuro(priceOf(snapshot.cards[id]))}</div><div>${own}</div></div></a>
      ${alike.length ? `<details><summary class="muted">Illustration presque identique : ${alike.length} autre${alike.length > 1 ? 's' : ''}</summary>${alike.map(row).join('')}</details>` : ''}`;
    seen = addSeen(seen, { id });
    savePrefs(SEEN_KEY, { ids: seen.map((e) => e.id) });
    drawSeen();
    navigator.vibrate?.(60);
  }
  drawSeen();

  // ---------- Cadre ----------
  function placeGuide() {
    if (!source) return;
    const { w, h } = size();
    if (!w) return;
    stage.style.setProperty('--ratio', w / h);
    // premier usage : presque toute la largeur d'un téléphone (live en plein écran), sinon un tiers de la hauteur
    frame ??= w / h < 0.7 ? { x: 0.55, y: 0.48, w: 0.8 } : { x: 0.5, y: 0.45, w: (0.35 * h * CARD_RATIO) / w };
    const f = fitFrame(frame, w, h);
    Object.assign(guide.style, { left: `${(f.x - f.w / 2) * 100}%`, top: `${(f.y - f.h / 2) * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%` });
  }
  const at = (event) => {
    const r = stage.getBoundingClientRect();
    return { x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
  };
  let drag = null; // { resize, dx, dy }
  stage.addEventListener('pointerdown', (event) => {
    if (!source) return;
    event.preventDefault();
    const p = at(event);
    const { w, h } = size();
    const f = fitFrame(frame, w, h);
    const onGuide = event.target.closest('.live-guide');
    // hors du cadre : il vient se centrer sous le doigt
    drag = { resize: !!event.target.closest('.live-grip'), dx: onGuide ? f.x - p.x : 0, dy: onGuide ? f.y - p.y : 0, left: f.x - f.w / 2, top: f.y - f.h / 2 };
    stage.setPointerCapture(event.pointerId);
    move(event);
  });
  function move(event) {
    if (!drag) return;
    const p = at(event);
    const { w, h } = size();
    if (drag.resize) {
      const f = fitFrame({ x: 0.5, y: 0.5, w: p.x - drag.left }, w, h); // le coin haut-gauche reste en place
      frame = { x: drag.left + f.w / 2, y: drag.top + f.h / 2, w: f.w };
    } else {
      const f = fitFrame({ x: p.x + drag.dx, y: p.y + drag.dy, w: frame.w }, w, h);
      frame = { x: f.x, y: f.y, w: f.w };
    }
    placeGuide();
  }
  stage.addEventListener('pointermove', move);
  for (const type of ['pointerup', 'pointercancel']) stage.addEventListener(type, () => {
    if (!drag) return;
    drag = null;
    savePrefs('live', { frame });
    changed();
  });

  // ---------- Analyse ----------
  let canvas = null;
  /** Le cadre et ses alentours, réduits (RGBA) ; ce qui dépasse de l'image reste noir. */
  function grab() {
    const { w, h } = size();
    const f = fitFrame(frame, w, h);
    const sw = f.w * w * LIVE_MARGIN, sh = f.h * h * LIVE_MARGIN;
    canvas ??= document.createElement('canvas');
    canvas.width = LIVE_WIDTH;
    canvas.height = Math.round((LIVE_WIDTH * sh) / sw);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, f.x * w - sw / 2, f.y * h - sh / 2, sw, sh, 0, 0, canvas.width, canvas.height);
    return { rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
  }
  const look = (part, pass) => analyzer.live(part.rgba.slice(), part.width, part.height, LIVE_PASSES[pass], LIVE_GRID[pass]);

  async function ready() {
    if (!analyzer) {
      const index = await loadFingerprints();
      if (!alive || !index) return false;
      analyzer ??= acquireAnalyzer(index, { deepBase: new URL(`${DATA_URL}/cardcorpus`, location.href).href });
    }
    return analyzer.whenDeep();
  }

  /** Cadre déplacé ou source changée : la capture est réanalysée, le live reprend de zéro. */
  async function changed() {
    const mineRun = ++run;
    tracker.reset();
    const current = () => alive && mineRun === run && source;
    try {
      if (!analyzer?.deepReady) say('Chargement de la reconnaissance (25 Mo la première fois)…');
      if (!await ready()) { if (current()) say('Reconnaissance indisponible sur cet appareil.'); return; }
      if (!current()) return;
      if (source === still) {
        say('Analyse…');
        const part = grab();
        let hit = null;
        for (let pass = 0; pass < LIVE_PASSES.length && !hit; pass++) {
          const result = await look(part, pass);
          if (!current()) return;
          hit = tracker.push(result);
        }
        if (hit) { show(hit); say('Touchez une autre carte, ou ajustez le cadre.'); } else say('Carte non reconnue : ajustez le cadre à ses bords, ou prenez une capture plus nette.');
        return;
      }
      say('Le live est suivi : le cadre doit entourer les cartes montrées.');
      let pass = 0;
      let last = null; // image du dernier passage, réduite
      let same = 0; // passages de suite sur une même image : après les deux moitiés, rien de neuf à en tirer
      while (current()) {
        if (video.readyState >= 2 && !drag && !document.hidden) {
          const part = grab();
          const seenNow = sketch(part.rgba, part.width, part.height);
          same = last && sameImage(last, seenNow) ? same + 1 : 0;
          if (same < LIVE_PASSES.length) {
            last = seenNow;
            const result = await look(part, pass);
            if (!current()) return;
            pass = (pass + 1) % LIVE_PASSES.length;
            const hit = tracker.push(result);
            if (hit) show(hit);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
    } catch (err) {
      console.warn('Live :', err);
      if (current()) say(`Analyse impossible : ${err.message}`);
    }
  }

  // ---------- Sources ----------
  function use(next) {
    source = next;
    stage.hidden = !next;
    video.hidden = next !== video;
    still.hidden = next !== still;
    if (next) placeGuide();
  }
  function stopShare() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    if (shareBtn) shareBtn.textContent = 'Partager l’écran';
    if (source === video) { run += 1; use(null); say(IDLE); }
  }
  video.addEventListener('resize', placeGuide); // appareil tourné, fenêtre redimensionnée
  if (shareBtn) shareBtn.onclick = async () => {
    if (stream) { stopShare(); return; }
    try {
      const got = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 10 } }, audio: false });
      if (!alive) { got.getTracks().forEach((t) => t.stop()); return; }
      stream = got;
      stream.getVideoTracks()[0].addEventListener('ended', stopShare);
      video.srcObject = stream;
      await video.play();
      shareBtn.textContent = 'Arrêter le partage';
      use(video);
      changed();
    } catch (err) {
      stopShare();
      say(err.name === 'NotAllowedError' ? 'Partage d’écran refusé.' : `Partage d’écran impossible : ${err.message}`);
    }
  };
  $('file').onchange = async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const image = await createImageBitmap(file);
      if (stream) stopShare();
      still.width = image.width;
      still.height = image.height;
      still.getContext('2d').drawImage(image, 0, 0);
      image.close();
      use(still);
      changed();
    } catch { say('Cette image ne peut pas être lue.'); }
  };

  window.addEventListener('hashchange', () => {
    alive = false;
    stream?.getTracks().forEach((t) => t.stop());
    if (analyzer) releaseAnalyzer(analyzer);
  }, { once: true });
}
