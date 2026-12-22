#!/usr/bin/env node
// Test de l'application dans l'émulateur Android : l'écran montre une vraie carte, la bulle est lancée comme par l'utilisateur
// (bouton, accord de partage d'écran), et doit reconnaître la carte. Le site est celui du dépôt, servi par cette machine.
// Usage : node android/tools/emulator.mjs <app-debug.apk> <site assemblé> <dossier des captures>
// L'APK est construite avec -Psite=http://localhost:8080 ; l'émulateur est déjà démarré.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { imageUrls } from '../../site/lib/links.js';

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
      return { text: attr('text'), cls: attr('class'), box: attr('bounds').match(/\d+/g)?.map(Number) };
    });
  } catch { return []; } // écran en mouvement : au prochain essai
}
const tap = (x, y) => sh(`input tap ${Math.round(x)} ${Math.round(y)}`);
const tapNode = ({ box: [a, b, c, d] }) => tap((a + c) / 2, (b + d) / 2);
/** « Ne répond pas » : dit ce qui bloquait (fil principal, charge de la machine), puis choisit « Attendre ». */
async function answerAnr() {
  const wait = nodes().find((n) => /^wait$/i.test(n.text));
  if (!wait) return;
  console.log('NE RÉPOND PAS\n' + adb('logcat', '-d').split('\n').filter((l) => /ActivityManager: /.test(l)).join('\n').match(/ANR in[\s\S]{0,2500}/)?.[0]);
  const trace = sh('dumpsys activity lastanr-traces').match(/"main" prio=[\s\S]*?\n\n/)?.[0];
  console.log(trace?.split('\n').slice(0, 45).join('\n') ?? 'pas de trace');
  tapNode(wait);
  await sleep(3000);
}
const running = () => sh(`dumpsys activity services ${PKG}`).includes('LiveService');

// ---------- Site de test : l'écran principal montre la carte en grand, la bulle est la vraie page ----------
const catalog = JSON.parse(await readFile(join(siteDir, 'data/catalog.json'), 'utf8'));
const card = catalog.cards.find((c) => c.s === WANTED.s && c.n === WANTED.n);
let picture = null;
for (const url of imageUrls(card, catalog.sets, 'high')) {
  const res = await fetch(url).catch(() => null);
  if (res?.ok) { picture = Buffer.from(await res.arrayBuffer()); break; }
}
if (!picture) throw new Error('image de la carte introuvable');
const CARD_WIDTH = 0.6; // largeur de la carte, en part de l'écran ; en haut de la page
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/pricetracker\//, '');
  if (path === 'carte-de-test') { res.writeHead(200, { 'content-type': 'image/webp' }).end(picture); return; }
  try {
    let body = await readFile(join(siteDir, path || 'index.html'));
    if (!path) {
      body = body.toString().replace('<body>', `<body><script>if (location.hash !== '#/bulle') document.write('<img src="carte-de-test" style="position:fixed;z-index:99;top:0;left:${50 - CARD_WIDTH * 50}vw;width:${CARD_WIDTH * 100}vw">')</script>`);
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
  const [W, H] = sh('wm size').match(/(\d+)x(\d+)/).slice(1).map(Number);
  const dp = Number(sh('wm density').match(/(\d+)\s*$/)[1]) / 160;

  step = 'ouverture';
  sh(`am start -n ${PKG}/.MainActivity`);
  const page = await until('la page du site', () => nodes().find((n) => n.cls === 'android.webkit.WebView' && n.box[3] - n.box[1] > H / 2), 90000);
  // Cadre posé sur la carte, bulle en bas de l'écran : ce que l'utilisateur aurait réglé.
  const frame = { x: 0.5, y: (page.box[1] + (CARD_WIDTH * W * 88) / 63 / 2) / H, w: CARD_WIDTH };
  const bubble = { x: Math.round(10 * dp), y: Math.round(H - 220 * dp) };
  sh(`am force-stop ${PKG}`);
  const prefs = `<?xml version='1.0' encoding='utf-8' standalone='yes' ?><map>${Object.entries(frame).map(([k, v]) => `<float name="${k}" value="${v}" />`).join('')}<int name="bx" value="${bubble.x}" /><int name="by" value="${bubble.y}" /></map>`;
  execFileSync('adb', ['shell', `run-as ${PKG} sh -c 'mkdir -p shared_prefs && cat > shared_prefs/bulle.xml'`], { input: prefs });

  step = 'lancement de la bulle';
  adb('logcat', '-c');
  sh(`am start -n ${PKG}/.MainActivity`);
  const button = await until('le bouton « Lancer la bulle »', () => nodes().find((n) => /^lancer la bulle$/i.test(n.text)), 60000);
  const bubbleTop = bubble.y + button.box[1]; // la bulle se place sous la barre d'état, comme ce bouton
  tapNode(button);
  await sleep(3000);
  await shot('1-accord');
  tapNode(await until('l’accord de partage', () => {
    const all = nodes();
    const again = all.find((n) => /^lancer la bulle$/i.test(n.text)); // toucher perdu pendant l'ouverture, sur une machine lente
    if (again) tapNode(again);
    return all.find((n) => /^(start( now)?|share screen|next)$/i.test(n.text));
  }, 60000));
  await until('le service', running, 20000);
  sh(`am start -n ${PKG}/.MainActivity`);

  step = 'reconnaissance';
  const line = await until('une carte reconnue', () => adb('logcat', '-d').match(/Bulle : (\S+ \S+, \d+)/)?.[1], 240000);
  await sleep(2000);
  await shot('2-reconnue');
  if (line !== `${card.s} ${card.n}, ${card.id}`) throw new Error(`carte attendue ${card.s} ${card.n}, reconnue : ${line}`);
  console.log(`ok   carte reconnue dans la bulle : ${line}`);

  await answerAnr();

  step = 'réglage du cadre';
  tap(bubble.x + 20 * dp, bubbleTop + 58 * dp);
  await sleep(2000);
  await shot('3-cadre');
  await answerAnr();
  sh(`input swipe ${W / 2} ${Math.round(frame.y * H)} ${W / 2} ${Math.round(frame.y * H + 0.1 * H)} 600`);
  await sleep(1000);
  await shot('4-cadre-glisse');
  tapNode(await until('« Terminé »', () => nodes().find((n) => /^terminé$/i.test(n.text)), 30000).catch(() => ({ box: [W / 2, H - 80 * dp, W / 2, H - 80 * dp] })));
  await sleep(1500);
  const moved = Number(sh(`run-as ${PKG} cat shared_prefs/bulle.xml`).match(/name="y" value="([\d.]+)"/)?.[1]);
  if (!(moved > frame.y + 0.05)) throw new Error(`cadre non déplacé : ${frame.y} puis ${moved}`);
  console.log('ok   cadre déplacé au doigt et gardé');

  step = 'rotation';
  sh('settings put system accelerometer_rotation 0; settings put system user_rotation 1');
  await sleep(4000);
  await shot('5-paysage');
  if (!running()) throw new Error('la bulle ne survit pas à la rotation');
  sh('settings put system user_rotation 0');
  await sleep(4000);
  console.log('ok   rotation');

  step = 'fermeture';
  tap(bubble.x + 20 * dp, bubbleTop + 97 * dp);
  await until('la fin du service', () => !running(), 15000);
  console.log('ok   bulle fermée par ✕');

  const crash = adb('logcat', '-d').match(/FATAL EXCEPTION[\s\S]{0,1500}/)?.[0];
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
