#!/usr/bin/env node
// Notifications après l'enregistrement d'un nouveau jour : alertes de prix cible, et résumé de la collection
// au premier relevé de chaque semaine. Usage : node scripts/notify.mjs --data data --pending
// Sans --pending, envoi manuel du seul instantané courant, sans dédoublonnage.
// Variables : SUPABASE_URL, SUPABASE_SERVICE_KEY (clé secrète, lit les envies de tous les comptes),
// VAPID_PRIVATE_KEY (secret), VAPID_SUBJECT (adresse de contact pour les services push).
// La clé publique VAPID est celle du site (site/config.js).
import { drainPending } from './lib/pending.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { historyYears, readHistory } from './lib/history-store.mjs';
import { wishEvents, messages } from './lib/alerts.mjs';
import { isNewWeek, weeklySummaries } from './lib/weekly.mjs';
import { sendPush } from './lib/webpush.mjs';
import { createRest } from './lib/supabase.mjs';
import { VAPID_PUBLIC_KEY } from '../site/config.js';

const { values } = parseArgs({ options: { pending: { type: 'boolean' }, data: { type: 'string', default: 'data' } } });
const { SUPABASE_URL, SUPABASE_SERVICE_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;

const missing = Object.entries({ SUPABASE_URL, SUPABASE_SERVICE_KEY, VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY })
  .filter(([, v]) => !v).map(([k]) => k);
if (missing.length) {
  console.log(`Notifications non configurées (manque : ${missing.join(', ')}). Rien à envoyer.`);
  process.exit(0);
}

const { restAll, remove } = createRest({ url: SUPABASE_URL, key: SUPABASE_SERVICE_KEY });
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

/** Envoie à chaque appareil de chaque compte son message ; retire les appareils désabonnés. */
async function sendToUsers(label, byUser, vapid, once) {
  if (!byUser.size) return { sent: 0, failed: 0 };
  const subscriptions = await restAll(`push_subscriptions?select=user_id,endpoint,p256dh,auth&user_id=in.(${[...byUser.keys()].join(',')})&order=endpoint`);
  let sent = 0, skipped = 0, failed = 0;
  for (const sub of subscriptions) {
    const result = await once(label, sub, () => sendPush(sub, byUser.get(sub.user_id), vapid)).catch((err) => ({ ok: false, gone: false, status: err.message }));
    if (!result) { skipped++; continue; }
    if (result.ok) sent += 1;
    else if (result.gone) await remove(`push_subscriptions?endpoint=eq.${encodeURIComponent(sub.endpoint)}`);
    else { failed += 1; console.log(`Envoi refusé : ${result.status}`); }
  }
  console.log(`${label} : ${byUser.size} compte(s) concerné(s), ${sent} notification(s) envoyée(s), ${failed} échec(s), ${subscriptions.length - sent - failed - skipped} appareil(s) désabonné(s).`);
  return { sent, failed };
}

async function deliver(snapshot, once) {
  const catalog = await readJson(join(values.data, 'catalog.json'));
  const byId = new Map(catalog.cards.map((c) => [c.id, c]));
  catalog.byId = byId;
  const vapid = { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY.trim(), subject: VAPID_SUBJECT || 'mailto:noreply@example.com' };
  let failed = 0;

  // 1. Alertes sur les envies : passage sous la cible, plus bas depuis 30/90 jours, baisse de 15 % en 7 jours.
  const wishes = await restAll('wishes?select=user_id,id_product,target_cents&order=user_id,id_product'); // avec ou sans cible
  const sets = [...new Set(wishes.map((w) => byId.get(w.id_product)?.s).filter(Boolean))];
  const historyDir = join(values.data, 'history');
  const years = await historyYears(historyDir);
  const histories = {};
  for (const set of sets) histories[set] = await readHistory(historyDir, set, years);
  const alerts = messages(wishEvents({ wishes, byId, histories, date: snapshot.date }));
  if (alerts.size) failed += (await sendToUsers(`${snapshot.date}, alertes`, alerts, vapid, once)).failed;
  else console.log(`${snapshot.date} : aucune alerte sur les envies.`);

  // 2. Résumé hebdomadaire de la collection, au premier relevé d'une nouvelle semaine.
  // Toutes les extensions cotées ont les mêmes dates : celle de la première carte cotée suffit.
  const anySet = byId.get(Number(Object.keys(snapshot.cards)[0]))?.s;
  const dates = anySet ? (await readHistory(historyDir, anySet, years))?.dates ?? [] : [];
  const previous = dates.filter((d) => d < snapshot.date).at(-1) ?? null;
  if (isNewWeek(snapshot.date, previous)) {
    // Seulement les comptes qui ont activé les notifications sur au moins un appareil.
    const users = [...new Set((await restAll('push_subscriptions?select=user_id&order=endpoint')).map((r) => r.user_id))];
    const holdings = users.length ? await restAll(`holdings?select=user_id,id_product,qty&user_id=in.(${users.join(',')})&order=user_id,id_product`) : [];
    failed += (await sendToUsers(`${snapshot.date}, résumé de la semaine`, weeklySummaries({ holdings, catalog, snapshot }), vapid, once)).failed;
  } else {
    console.log(`${snapshot.date} : pas de résumé (même semaine que le relevé du ${previous}).`);
  }
  if (failed) throw new Error(`${failed} envoi(s) à reprendre`);
}

try {
  if (values.pending) {
    if (await drainPending(join(values.data, '.pending'), deliver)) process.exitCode = 1;
  } else {
    await deliver(await readJson(join(values.data, 'snapshot.json')), (_, __, send) => send());
  }
} catch (err) {
  console.error(`ÉCHEC : ${err.message}`);
  process.exit(1);
}
