#!/usr/bin/env node
// Test de l'application dans l'émulateur Android : l'écran montre une vraie carte, la bulle est lancée comme par l'utilisateur
// (bouton, accord de partage d'écran), et doit reconnaître la carte. Le site est celui du dépôt, servi par cette machine.
// Usage : node android/tools/emulator.mjs <app-debug.apk> <site assemblé> <dossier des captures>
// L'APK est construite avec -Psite=http://localhost:8080 ; l'émulateur est déjà démarré.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { imageUrls } from '../../site/lib/links.js';
import { unpackCatalog } from '../../site/lib/catalog-format.js';

const [apk, siteDir, shots] = process.argv.slice(2);
const PKG = 'io.github.cacordina.carnet';
const WANTED = { s: 'SV7', n: '113' };
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 1e8 });
const sh = (command) => adb('shell', command);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, fn, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1000)) {
    const value = await fn();
    if (value) return value;
  }
  throw new Error(`rien après ${ms / 1000} s : ${what}`);
}
async function shot(name) { await writeFile(join(shots, `${name}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1e8 })); }

/** Éléments à l'écran : { text, cls, box: [x1, y1, x2, y2] }. */
function nodes() {
  try {
    sh('uiautomator dump /sdcard/ui.xml');
    return [...sh('cat /sdcard/ui.xml').matchAll(/<node [^>]*>/g)].map(([tag]) => {
      const attr = (name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? '';
      return { text: attr('text') || attr('content-desc'), cls: attr('class'), box: attr('bounds').match(/\d+/g)?.map(Number) };
    });
  } catch { return []; } // écran en mouvement : au prochain essai
}
const tap = (x, y) => sh(`input tap ${Math.round(x)} ${Math.round(y)}`);
const tapNode = ({ box: [a, b, c, d] }) => tap((a + c) / 2, (b + d) / 2);
/** « Ne répond pas » : dit ce qui bloquait (fil principal, charge de la machine), puis choisit « Attendre ». */
async function answerAnr() {
  if (!nodes().some((n) => /^wait$/i.test(n.text))) return;
  console.log('NE RÉPOND PAS\n' + adb('logcat', '-d').split('\n').filter((l) => /ActivityManager: /.test(l)).join('\n').match(/ANR in[\s\S]{0,2500}/)?.[0]);
  const trace = sh('dumpsys activity lastanr-traces').match(/"main" prio=[\s\S]*?\n\n/)?.[0];
  console.log(trace?.split('\n').slice(0, 45).join('\n') ?? 'pas de trace');
  // sur une machine surchargée, le toucher peut se perdre et la fenêtre rester devant la bulle ; si elle ne part pas, c'est une vraie panne
  await until('la fin de « ne répond pas »', () => {
    const again = nodes().find((n) => /^wait$/i.test(n.text));
    if (again) tapNode(again);
    return !again;
  }, 30000);
  await sleep(1000);
}
/** Position de la bulle, comme si l'utilisateur l'y avait laissée (application arrêtée). */
function placeBubble({ x, y }) {
  sh(`am force-stop ${PKG}`);
  const prefs = `<?xml version='1.0' encoding='utf-8' standalone='yes' ?><map><int name="bx" value="${x}" /><int name="by" value="${y}" /></map>`;
  execFileSync('adb', ['shell', `run-as ${PKG} sh -c 'mkdir -p shared_prefs && cat > shared_prefs/bulle.xml'`], { input: prefs });
}
/** Accord de partage d'Android : choisit ce qui est partagé (`what`), puis accepte. */
async function consent(what, name) {
  const SCOPE = /(single|one) app$|entire screen$/i;
  const scope = await until('l’accord de partage', () => {
    const all = nodes();
    const again = all.find((n) => /^lancer la bulle$/i.test(n.text)); // toucher perdu pendant l'ouverture, sur une machine lente
    if (again) tapNode(again);
    return all.find((n) => SCOPE.test(n.text));
  }, 60000);
  await shot(name);
  if (!what.test(scope.text)) {
    tapNode(scope);
    await sleep(1500);
    tapNode(await until(`le choix ${what}`, () => nodes().find((n) => SCOPE.test(n.text) && what.test(n.text)), 20000));
    await sleep(1500);
  }
  tapNode(await until('le bouton d’accord', () => nodes().find((n) => /^(start( now)?|share screen|next)$/i.test(n.text)), 20000));
}
/** Onglet Scanner, jusqu'à l'image de la caméra. Sur une machine lente, un toucher peut se perdre pendant l'ouverture : on recommence tant que l'accueil reste affiché. */
async function openScanner(x, y) {
  tap(x, y);
  let tapped = Date.now();
  await until('l’image de la caméra', () => {
    const all = nodes();
    if (Date.now() - tapped > 8000 && all.some((n) => /^Votre collection$/.test(n.text))) { tap(x, y); tapped = Date.now(); }
    return all.some((n) => /Recherche d’une carte|Reflet sur la carte/.test(n.text));
  }, 90000);
}
const running = () => sh(`dumpsys activity services ${PKG}`).includes('LiveService');

// ---------- Site de test : l'écran principal montre la carte en grand, la bulle est la vraie page ----------
const catalog = unpackCatalog(JSON.parse(await readFile(join(siteDir, 'data/catalog.json'), 'utf8')));
const card = catalog.cards.find((c) => c.s === WANTED.s && c.n === WANTED.n);
let picture = null;
for (const url of imageUrls(card, catalog.sets, 'high')) {
  const res = await fetch(url).catch(() => null);
  if (res?.ok) { picture = Buffer.from(await res.arrayBuffer()); break; }
}
if (!picture) throw new Error('image de la carte introuvable');
const CARD_WIDTH = 0.6; // largeur de la carte, en part de l'écran ; en haut de la page
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
let release = false; // une nouvelle version est annoncée
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/pricetracker\//, '');
  if (path === 'carte-de-test') { res.writeHead(200, { 'content-type': 'image/webp' }).end(picture); return; }
  if (path === '/live') {
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta name="viewport" content="width=device-width"><title>Live de test</title><body style="margin:0;text-align:center"><img src="/pricetracker/carte-de-test" style="width:60vw">');
    return;
  }
  if (path === '/release.json' && release) {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ tag_name: 'android-999999', assets: [{ browser_download_url: 'http://localhost:8080/nouvelle.apk' }] }));
    return;
  }
  if (path === '/nouvelle.apk') { res.writeHead(200, { 'content-type': 'application/vnd.android.package-archive' }).end(await readFile(apk)); return; }
  try {
    let body = await readFile(join(siteDir, path || 'index.html'));
    if (!path) {
      body = body.toString().replace('<body>', `<body><script>if (!['#/bulle', '#/natif'].includes(location.hash)) document.write('<img id="test" src="carte-de-test" style="position:fixed;z-index:99;top:0;left:${50 - CARD_WIDTH * 50}vw;width:${CARD_WIDTH * 100}vw">'); addEventListener('hashchange', () => document.getElementById('test')?.remove())</script>`);
    }
    res.writeHead(200, { 'content-type': TYPES[extname(path || 'index.html')] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(8080, '127.0.0.1', resolve));
await mkdir(shots, { recursive: true });

let step = 'installation';
try {
  adb('reverse', 'tcp:8080', 'tcp:8080');
  adb('install', '-r', apk);
  sh(`appops set ${PKG} SYSTEM_ALERT_WINDOW allow`);
  sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
  const [, H] = sh('wm size').match(/(\d+)x(\d+)/).slice(1).map(Number);
  const dp = Number(sh('wm density').match(/(\d+)\s*$/)[1]) / 160;

  step = 'ouverture';
  sh(`am start -n ${PKG}/.MainActivity`);
  await until('la page du site', () => nodes().find((n) => n.cls === 'android.webkit.WebView' && n.box[3] - n.box[1] > H / 2), 90000);
  // bulle en bas de l'écran, pour ne pas couvrir la carte
  const bubble = { x: Math.round(10 * dp), y: Math.round(H - 220 * dp) };
  placeBubble(bubble);

  step = 'lancement de la bulle';
  adb('logcat', '-c');
  sh(`am start -n ${PKG}/.MainActivity`);
  const button = await until('le bouton « Lancer la bulle »', () => nodes().find((n) => /^lancer la bulle$/i.test(n.text)), 60000);
  const page = await until('la page', () => nodes().find((n) => n.cls === 'android.webkit.WebView'), 20000); // un relevé de l'écran échoue parfois
  const bubbleTop = bubble.y + page.box[1]; // la bulle se place sous la barre d'état, comme la page
  tapNode(button);
  await consent(/entire screen/i, '1-accord');
  await until('le service', running, 20000);
  sh(`am start -n ${PKG}/.MainActivity`); // l'écran montre alors la carte

  step = 'reconnaissance';
  const line = await until('une carte reconnue', () => adb('logcat', '-d').match(/Bulle : (\S+ \S+, \d+)/)?.[1], 240000);
  const log = adb('logcat', '-d');
  if (!log.includes(`${line}, application`)) throw new Error(`calculs faits par la page et non par l'application : ${log.match(/.*Calculs.*/g)?.join(' | ')}`);
  if (!/Calculs : detector\.onnx prêt/.test(log)) throw new Error('détecteur jamais chargé par l’application');
  await sleep(2000);
  await shot('2-reconnue');
  if (line !== `${card.s} ${card.n}, ${card.id}`) throw new Error(`carte attendue ${card.s} ${card.n}, reconnue : ${line}`);
  console.log(`ok   carte reconnue dans la bulle : ${line}`);

  await answerAnr();

  step = 'rotation';
  sh('settings put system accelerometer_rotation 0; settings put system user_rotation 1');
  await sleep(4000);
  await shot('3-paysage');
  if (!running()) throw new Error('la bulle ne survit pas à la rotation');
  sh('settings put system user_rotation 0');
  await sleep(4000);
  console.log('ok   rotation');

  step = 'fermeture';
  await answerAnr();
  tap(bubble.x + 20 * dp, bubbleTop + 93 * dp);
  await until('la fin du service', () => !running(), 15000);
  console.log('ok   bulle fermée par ✕');

  // Une seule application partagée (Chrome, qui montre la carte) : la bulle, posée sur la carte, n'est pas dans l'image et ne doit pas la masquer.
  step = 'une seule application';
  placeBubble({ x: bubble.x, y: Math.round(170 * dp) });
  sh('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS');
  sh('am set-debug-app --persistent com.android.chrome');
  execFileSync('adb', ['shell', 'cat > /data/local/tmp/chrome-command-line'], { input: '_ --disable-fre --no-first-run --no-default-browser-check' });
  sh('am start -n com.android.chrome/com.google.android.apps.chrome.Main -a android.intent.action.VIEW -d http://localhost:8080/live');
  await until('la page dans Chrome', () => {
    const all = nodes();
    const no = all.find((n) => /^no thanks$/i.test(n.text)); // Chrome propose ses notifications
    if (no) tapNode(no);
    return !no && all.some((n) => /^Live de test$|localhost:8080\/live/.test(n.text));
  }, 60000);
  adb('logcat', '-c');
  sh(`am start -n ${PKG}/.MainActivity`);
  tapNode(await until('le bouton « Lancer la bulle »', () => nodes().find((n) => /^lancer la bulle$/i.test(n.text)), 60000));
  await consent(/(single|one) app/i, '1-accord-application');
  await sleep(4000);
  await shot('1-choix-application');
  tapNode(await until('l’application dans la liste', () => nodes().find((n) => /^chrome$/i.test(n.text)), 30000));
  await until('le service', running, 20000);
  const alone = await until('une carte reconnue', () => adb('logcat', '-d').match(/Bulle : (\S+ \S+, \d+)/)?.[1], 240000);
  await shot('3-application');
  if (alone !== line) throw new Error(`carte attendue ${line}, reconnue : ${alone}`);
  console.log('ok   une seule application partagée');
  sh(`am force-stop ${PKG}`);

  step = 'caméra du scanner';
  sh(`am start -n ${PKG}/.MainActivity`);
  const [, , right, bottom] = (await until('la page', () => nodes().find((n) => n.cls === 'android.webkit.WebView'), 20000)).box;
  tap(right / 2, bottom - 40 * dp); // onglet Scanner
  tapNode(await until('la demande d’accès à la caméra', () => nodes().find((n) => /^while using the app$/i.test(n.text)), 30000));
  await until('l’image de la caméra', () => nodes().some((n) => /Recherche d’une carte|Reflet sur la carte/.test(n.text)), 60000);
  await shot('4-camera');
  console.log('ok   caméra du scanner');

  step = 'caméra de l’application';
  const scanner = () => until('l’image de la caméra', () => nodes().some((n) => /Recherche d’une carte|Reflet sur la carte/.test(n.text)), 60000);
  sh(`input swipe ${right / 2} ${bottom * 0.7} ${right / 2} ${bottom * 0.2} 300`);
  await sleep(1500);
  tapNode(await until('« Essayer la caméra de l’application »', () => nodes().find((n) => /^essayer la caméra de l’application/i.test(n.text)), 20000));
  // ce texte n'est écrit qu'après l'analyse d'une première image de la caméra
  const analysed = () => until('une image analysée', () => nodes().some((n) => /^(Présentez une carte|Reflet sur la carte|Carte vue)/.test(n.text)), 90000);
  await analysed();
  tapNode(await until('« Diagnostic »', () => nodes().find((n) => /^diagnostic/i.test(n.text)), 20000));
  console.log(`     ${(await until('les mesures', () => nodes().find((n) => /images par seconde/.test(n.text)), 20000)).text}`);
  sh(`input swipe ${right / 2} ${bottom * 0.9} ${right / 2} ${bottom * 0.65} 300`);
  await sleep(1500);
  await shot('4-camera-application');
  sh('input keyevent KEYCODE_SLEEP'); // écran éteint : Android reprend la caméra
  await sleep(4000);
  sh('input keyevent KEYCODE_WAKEUP');
  sh('wm dismiss-keyguard');
  await sleep(4000);
  await analysed();
  sh('input keyevent KEYCODE_BACK');
  await scanner();
  console.log('ok   caméra de l’application, quittée et reprise, puis rendue au scanner du site');

  step = 'choix d’une photo';
  const file = join(shots, 'carte.webp');
  await writeFile(file, picture);
  // Plusieurs fois, la photo réécrite à chaque fois : la lecture directe dans la galerie échouait de temps en temps.
  for (let turn = 1; turn <= 4; turn++) {
    sh(`am force-stop ${PKG}`);
    adb('push', file, '/sdcard/Pictures/carte.webp');
    sh('content call --uri content://media --method scan_volume --arg external_primary');
    sh(`am start -n ${PKG}/.MainActivity`);
    await until('la page', () => nodes().some((n) => /^scanner$/i.test(n.text)), 60000);
    await openScanner(right / 2, bottom - 40 * dp);
    sh(`input swipe ${right / 2} ${bottom * 0.7} ${right / 2} ${bottom * 0.2} 300`);
    await sleep(1500);
    tapNode(await until('« Choisir une photo »', () => nodes().find((n) => /^choisir une photo$/i.test(n.text)), 20000));
    await sleep(4000);
    await shot('5-choix');
    tapNode(await until('la photo dans la liste', () => nodes().find((n) => /^photo taken|^carte\.webp/i.test(n.text)), 40000));
    await until('la carte de la photo', () => {
      const texts = nodes().map((n) => n.text);
      if (texts.some((t) => /pas pu être lue|Photo non reconnue/.test(t))) throw new Error('photo refusée : ' + texts.join(' | '));
      return texts.some((t) => /Pondralugon|SV7 ?113/.test(t));
    }, 90000);
    await shot('6-photo');
    console.log(`     photo ${turn} reconnue`);
  }
  await rm(file);
  console.log('ok   photo choisie et reconnue');

  step = 'carte suivante';
  // Carte affichée, application quittée puis rouverte (Android coupe alors la caméra) : « Recherche… » n'est écrit que si de nouvelles images arrivent.
  sh('input keyevent KEYCODE_HOME');
  await sleep(8000);
  sh(`am start -n ${PKG}/.MainActivity`);
  tapNode(await until('« Scanner une autre carte »', () => nodes().find((n) => /^scanner une autre carte$/i.test(n.text)), 30000));
  await until('l’image de la caméra', () => nodes().some((n) => /Recherche d’une carte|Reflet sur la carte/.test(n.text)), 60000);
  await shot('6-suivante');
  console.log('ok   carte suivante après un retour dans l’application');

  step = 'mise à jour';
  const updated = () => sh(`dumpsys package ${PKG}`).match(/lastUpdateTime=(.*)/)[1];
  const before = updated();
  release = true;
  sh(`appops set ${PKG} REQUEST_INSTALL_PACKAGES allow`);
  sh(`am force-stop ${PKG}`);
  sh(`am start -n ${PKG}/.MainActivity`);
  await until('la nouvelle version proposée', () => nodes().some((n) => n.text === 'Nouvelle version'), 30000);
  await shot('7-mise-a-jour');
  tapNode(nodes().find((n) => /^installer$/i.test(n.text)));
  tapNode(await until('la confirmation d’Android', () => nodes().find((n) => /^(update|install)$/i.test(n.text)), 60000));
  await until('la nouvelle version installée', () => updated() !== before, 60000);
  console.log('ok   mise à jour depuis l’application');

  // Plantage de l'application ; uiautomator, l'outil qui lit l'écran, plante parfois tout seul.
  const crash = [...adb('logcat', '-d').matchAll(/FATAL EXCEPTION(?:(?!FATAL EXCEPTION)[\s\S]){0,1500}/g)].map(([text]) => text).find((text) => text.split('\n', 3).join('\n').includes(`Process: ${PKG}`));
  if (crash) throw new Error(crash);
} catch (err) {
  console.log(`ÉCHEC (${step}) : ${err.message}`);
  await shot('echec').catch(() => {});
  console.log(nodes().filter((n) => n.text).map((n) => `${n.cls} « ${n.text} » ${n.box}`).join('\n'));
  console.log(adb('logcat', '-d').split('\n').filter((l) => /AndroidRuntime|CONSOLE|carnet|MediaProjection/i.test(l)).slice(-80).join('\n'));
  process.exitCode = 1;
}
server.close();
server.closeAllConnections();
