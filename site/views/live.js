// Live : pendant une vente en direct (Whatnot…), reconnaît la carte montrée à l'écran et donne son prix et le nombre
// d'exemplaires possédés. L'image vient du partage d'écran quand le navigateur le propose (iPadOS 27, ordinateur), sinon d'une
// capture d'écran. Rien n'est envoyé : l'analyse se fait sur l'appareil. Voir lib/live.js.
import { releaseAnalyzer } from '../lib/analyzer.js';
import { acquireLiveAnalyzer, gpuWanted, wantGpu } from '../lib/live-analyzer.js';
import { loadFingerprints } from '../lib/data.js';
import { DATA_URL } from '../config.js';
import { displayName, priceOf } from '../lib/model.js';
import { formatEuro, delay } from '../lib/format.js';
import { cardImg, cardRow, esc, followMine, loadPrefs, savePrefs, mineTags, rarityTag } from '../lib/ui.js';
import { engineText } from '../lib/engine.js';
import { speedTest, speedLines } from '../lib/speed-test.js';
import { LIVE_SIDES, LIVE_WIDTH, fitZone, modelLook, createLiveTracker, nameOfCard, SEEN_KEY, addSeen, followLive, createTimes, readTimes, addDelay, delayLines, addMissed, clearMissed, missedEntry, readMissed } from '../lib/live.js';

const canShare = () => !!navigator.mediaDevices?.getDisplayMedia;

export async function render(root, { catalog, snapshot, store }) {
  const prefs = loadPrefs('live', { zone: null });
  root.innerHTML = `
    <h1>Live</h1>
    <div class="live-now" id="now" aria-live="polite"></div>
    <div class="live-stage" id="stage" hidden>
      <video id="video" playsinline muted></video><canvas id="still" hidden></canvas>
      <div class="live-guide" id="guide"><span class="live-grip start" data-grip="start"></span><span class="live-grip end" data-grip="end"></span></div>
    </div>
    <p class="muted" id="status" style="text-align:center"></p>
    ${canShare() ? '<button type="button" class="btn" id="share">Partager l’écran</button>' : ''}
    <label class="btn sec" style="cursor:pointer">Choisir une capture d’écran<input type="file" id="file" accept="image/*" hidden></label>
    <div id="seen"></div>
    <p class="muted" style="text-align:center;font-size:12px">Prix Cardmarket des cartes japonaises. Une carte chinoise, française ou anglaise est reconnue par son image, mais son prix peut être très différent. Reconnaissance : <a href="https://github.com/cardcorpus/pokemon-card-scanner" target="_blank" rel="noopener">CardCorpus</a> (Apache 2.0, poids sous licence DINOv3). Built with DINOv3.</p>
    <details class="muted" id="diag" style="text-align:center;font-size:12px;padding-bottom:72px"><summary>Diagnostic</summary><p></p><div id="missed"></div><p><button type="button" class="link" id="gpu" hidden></button></p><p><button type="button" class="link" id="speed">Tester la vitesse (trois à cinq minutes, bulle arrêtée)</button></p><p id="speeds" aria-live="polite"></p></details>`;
  const $ = (id) => root.querySelector(`#${id}`);
  const [now, stage, video, still, guide, status, shareBtn] = ['now', 'stage', 'video', 'still', 'guide', 'status', 'share'].map($);

  let shown = null; // carte affichée
  const mine = await followMine(store, () => { drawOwn(); drawSeen(); });
  const tracker = createLiveTracker(nameOfCard(catalog));
  let seen = loadPrefs(SEEN_KEY, { ids: [] }).ids.filter((id) => catalog.byId.has(id)).map((id) => ({ id }));
  let zone = prefs.zone; // partie de l'image où chercher, en fractions de l'image
  let source = null; // video ou still
  let stream = null;
  let analyzer = null;
  let alive = true;
  let run = 0; // augmente à chaque changement (zone, image, partage) : un résultat d'avant est ignoré

  const size = () => ({ w: source.videoWidth || source.width, h: source.videoHeight || source.height });
  const say = (text) => { status.textContent = text; };
  const IDLE = canShare()
    ? 'Ouvrez le live à côté du site, partagez l’écran, puis posez le cadre sur la vidéo du live. La carte y est trouvée toute seule.'
    : 'Ce navigateur ne permet pas de partager l’écran : faites une capture du live, puis choisissez-la ici.';
  say(IDLE);

  const row = (id) => cardRow(catalog.byId.get(id), catalog.sets, { trend: priceOf(snapshot.cards[id]), change: null, mine: mine.value });
  function drawSeen() {
    $('seen').innerHTML = seen.length ? `<h2>Cartes vues</h2>${seen.map((e) => row(e.id)).join('')}<button type="button" class="link" id="clear">Effacer la liste</button>` : '';
    const clear = $('clear');
    if (clear) clear.onclick = () => { seen = []; savePrefs(SEEN_KEY, { ids: [] }); drawSeen(); };
  }
  /** Possédée ou non : peut changer pendant le live, la carte vient peut-être d'être ajoutée. */
  function drawOwn() {
    if (!shown) return;
    const qty = mine.value?.owned.get(shown) ?? 0;
    $('tags').innerHTML = mineTags(shown, mine.value);
    $('own').innerHTML = !mine.value ? '<span class="muted">Connectez-vous pour savoir si vous l’avez</span>'
      : qty ? `<b class="up">Vous l’avez${qty > 1 ? ` ×${qty}` : ''}</b>` : '<b>Vous ne l’avez pas</b>';
  }
  function show({ id, others, ms, tries }) {
    const card = catalog.byId.get(id);
    if (!card) return;
    shown = id;
    const alike = others.filter((o) => catalog.byId.has(o));
    now.innerHTML = `<a class="live-card" href="#/carte/${id}" target="_blank" rel="noopener">${cardImg(card, catalog.sets)}
      <div><b>${esc(displayName(card))}</b><div class="muted">${esc(card.s)} ${esc(card.n)}${rarityTag(card)} <span id="tags"></span>${ms ? ` · ${delay(ms, tries)}` : ''}</div>
      <div class="live-price">${formatEuro(priceOf(snapshot.cards[id]))}</div><div id="own"></div></div></a>
      ${alike.length ? `<details open><summary class="muted">Même illustration, autre édition : ${alike.length} autre${alike.length > 1 ? 's' : ''}</summary>${alike.map(row).join('')}</details>` : ''}`;
    drawOwn();
    now.classList.remove('old');
    if (ms) addDelay(ms, analyzer?.fineOnly);
    seen = addSeen(seen, { id });
    savePrefs(SEEN_KEY, { ids: seen.map((e) => e.id) });
    drawSeen();
    mine.refresh();
    navigator.vibrate?.(60);
  }
  drawSeen();

  const liveBase = new URL(`${DATA_URL}/cardcorpus`, location.href).href;
  const times = createTimes('écran Live');
  /** Temps mesurés sur cet appareil (écran Live ou bulle), pour savoir quoi accélérer. */
  $('diag').addEventListener('toggle', async () => {
    const seenTimes = readTimes();
    const gpu = await Promise.resolve(navigator.gpu?.requestAdapter()).catch(() => null);
    $('diag').querySelector('p').textContent = [
      ...delayLines(),
      seenTimes ? `${seenTimes.where}, ${new Date(seenTimes.at).toLocaleString('fr-FR')} : ${Object.entries(seenTimes.steps).map(([k, v]) => `${k} ${v} ms`).join(', ')}` : 'Pas encore de mesure : suivez un live, puis revenez ici.',
      ...['rapide', 'fin'].filter((k) => seenTimes?.engines?.[k]).map((k) => `${k} : ${engineText(seenTimes.engines[k])}`),
      `${navigator.hardwareConcurrency ?? '?'} cœurs`, `processeur graphique ${gpu ? 'utilisable' : 'non utilisable'}`].join(' · ');
    drawMissed();
    const button = $('gpu');
    const label = () => { button.textContent = gpuWanted() ? 'Ne plus utiliser le processeur graphique' : 'Essayer le processeur graphique (au prochain lancement)'; };
    button.hidden = !gpu;
    button.onclick = () => { wantGpu(!gpuWanted()); label(); };
    label();
  });
  /** Les dernières cartes restées sans réponse, gardées sur l'appareil. */
  function drawMissed() {
    const missed = readMissed();
    $('missed').innerHTML = missed.length ? `<p>Cartes vues mais non reconnues, gardées sur cet appareil :</p><div class="live-missed">${missed.map((m) =>
      `<figure><img src="${esc(m.image)}" alt=""><figcaption>${new Date(m.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}<br>${esc(m.near)}</figcaption></figure>`).join('')}</div><p><button type="button" class="link">Effacer ces images</button></p>` : '';
    const clear = $('missed').querySelector('button');
    if (clear) clear.onclick = () => { clearMissed(); drawMissed(); };
  }
  $('speed').onclick = async () => {
    const button = $('speed'), say = (lines) => { $('speeds').innerHTML = lines.map(esc).join('<br>'); };
    button.disabled = true;
    try {
      say(speedLines(await speedTest(liveBase, (text, part) => say([...speedLines(part), text]))));
    } catch (err) {
      say([`Test arrêté : ${err.message}`]);
    }
    button.disabled = false;
  };

  // ---------- Zone ----------
  function placeGuide() {
    if (!source) return;
    const { w, h } = size();
    if (!w) return;
    stage.style.setProperty('--ratio', w / h);
    // premier usage : tout l'écran d'un téléphone ; sinon la moitié gauche, le site étant ouvert à côté du live
    zone ??= w > h && source === video ? { x: 0, y: 0, w: 0.5, h: 1 } : { x: 0, y: 0, w: 1, h: 1 };
    zone = fitZone(zone);
    Object.assign(guide.style, { left: `${zone.x * 100}%`, top: `${zone.y * 100}%`, width: `${zone.w * 100}%`, height: `${zone.h * 100}%` });
  }
  const at = (event) => {
    const r = stage.getBoundingClientRect();
    return { x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
  };
  let drag = null; // { from, zone, grip }
  stage.addEventListener('pointerdown', (event) => {
    if (!source) return;
    event.preventDefault();
    drag = { from: at(event), zone, grip: event.target.closest('.live-grip')?.dataset.grip ?? null };
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const p = at(event), dx = p.x - drag.from.x, dy = p.y - drag.from.y, z = drag.zone;
    if (drag.grip === 'end') zone = fitZone({ ...z, w: Math.min(z.w + dx, 1 - z.x), h: Math.min(z.h + dy, 1 - z.y) });
    else if (drag.grip === 'start') {
      // le coin opposé reste en place
      const x = Math.max(0, Math.min(z.x + z.w - 0.1, z.x + dx)), y = Math.max(0, Math.min(z.y + z.h - 0.1, z.y + dy));
      zone = fitZone({ x, y, w: z.x + z.w - x, h: z.y + z.h - y });
    } else zone = fitZone({ ...z, x: z.x + dx, y: z.y + dy });
    placeGuide();
  });
  for (const type of ['pointerup', 'pointercancel']) stage.addEventListener(type, () => {
    if (!drag) return;
    const moved = zone !== drag.zone;
    drag = null;
    if (!moved) return;
    savePrefs('live', { zone });
    changed();
  });

  // ---------- Analyse ----------
  let canvas = null;
  /** La zone choisie, réduite (RGBA). */
  function grab() {
    const { w, h } = size();
    const z = fitZone(zone), sw = z.w * w, sh = z.h * h, k = Math.min(1, LIVE_WIDTH / Math.max(sw, sh));
    canvas ??= document.createElement('canvas');
    canvas.width = Math.round(sw * k);
    canvas.height = Math.round(sh * k);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, z.x * w, z.y * h, sw, sh, 0, 0, canvas.width, canvas.height);
    return { rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
  }
  const look = (part, side, onCrop) => analyzer.live(part.rgba.slice(), part.width, part.height, side, onCrop);
  const recognise = (crop) => analyzer.recognise(crop);

  async function ready() {
    if (!analyzer) {
      const index = await loadFingerprints();
      if (!alive || !index) return false;
      analyzer ??= acquireLiveAnalyzer(index, { liveBase, onTime: times.add });
    }
    return analyzer.whenLive();
  }

  /** Cadre déplacé ou source changée : la capture est réanalysée, le live reprend de zéro. */
  async function changed() {
    const mineRun = ++run;
    tracker.reset();
    const current = () => alive && mineRun === run && source;
    try {
      if (!analyzer?.liveReady) say('Chargement de la reconnaissance (environ 10 Mo la première fois)…');
      if (!await ready()) { if (current()) say('Reconnaissance indisponible sur cet appareil.'); return; }
      if (!current()) return;
      if (source === still) {
        say('Analyse…');
        const part = grab();
        let hit = null;
        const search = async () => {
          for (const side of LIVE_SIDES) {
            if (hit || !current()) return;
            let crop = null;
            hit = tracker.push(await look(part, side, (c) => { crop = c; }));
            if (!hit && crop) hit = tracker.push([modelLook(await recognise(crop))], { model: true });
          }
        };
        const complete = analyzer.deepReady; // le modèle, plus long à charger, reconnaît les cartes sous un reflet
        await search();
        if (!hit && !complete && current()) {
          say('Carte difficile : chargement du modèle…');
          if (await analyzer.whenDeep()) await search();
        }
        if (!current()) return;
        if (hit) { show(hit); say('Carte reconnue.'); } else say('Carte non reconnue : entourez-la avec le cadre, ou prenez une capture plus nette.');
        return;
      }
      say('Le live est suivi : le cadre doit entourer la vidéo, sans ce site.');
      await followLive({ grab: () => (video.readyState >= 2 && !drag && !document.hidden ? grab() : null), fineOnly: () => analyzer.fineOnly, look, recognise, tracker, current, onHit: show, onMiss: (missed) => addMissed(missedEntry(missed, catalog)), onGrab: (ms) => times.add('capture', ms), onFresh: (fresh) => now.classList.toggle('old', !fresh) });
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
