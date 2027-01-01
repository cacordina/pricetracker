#!/usr/bin/env node
// Prix de marché TCGplayer (États-Unis) : node scripts/ingest-us.mjs --data data
// Complément des prix Cardmarket : fichiers à part (data/us/), une panne ici ne touche pas aux prix Cardmarket.
// Rejouable : un même jour est simplement réécrit ; seuls les groupes en échec sont repris à publication identique.
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { historyYears, readHistory, readJson, writeHistory } from './lib/history-store.mjs';
import { matchGroups } from './lib/tcgcsv.mjs';
import { marketPrices, parseEcbRate, pricesByCard, putDay, checkUsDay } from './lib/tcgplayer.mjs';

const TCGCSV = 'https://tcgcsv.com';
const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const HEADERS = { 'user-agent': 'jp-card-price-tracker' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const writeAtomic = async (file, value) => {
  await writeFile(`${file}.tmp`, JSON.stringify(value));
  await rename(`${file}.tmp`, file);
};

/** Télécharge tout ce qu'il faut, puis écrit. Rien n'est écrit si une vérification échoue. */
export async function ingestUs({ dataDir, catalog, fetchImpl = fetch, delayMs = 150, today = new Date().toISOString().slice(0, 10), log = () => {} }) {
  const get = async (url, as = 'json') => {
    const res = await fetchImpl(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`${url} : HTTP ${res.status}`);
    return as === 'json' ? res.json() : res.text();
  };

  // Date des prix : dernière mise à jour de tcgcsv (une fois par jour), sinon aujourd'hui.
  const stamp = (await get(`${TCGCSV}/last-updated.txt`, 'text').catch(() => '')).trim();
  const date = /^\d{4}-\d{2}-\d{2}/.exec(stamp)?.[0] ?? today;

  // tcgcsv n'a rien publié depuis le dernier relevé : inutile de tout retélécharger.
  const previous = await readJson(join(dataDir, 'us', 'snapshot.json'));
  if (stamp && previous?.updated === stamp && previous.rate && !previous.failedGroups?.length) {
    return { date: previous.date, priced: Object.keys(previous.cards).length, groups: 0, failed: 0, rate: previous.rate, unchanged: true };
  }

  const retry = stamp && previous?.updated === stamp && previous.failedGroups?.length
    ? new Set(previous.failedGroups) : null;
  const setIds = [...new Set(catalog.cards.filter((c) => c.g && (!retry || retry.has(c.s))).map((c) => c.s))];
  const groups = matchGroups((await get(`${TCGCSV}/tcgplayer/85/groups`)).results ?? [], setIds);
  const byProduct = new Map();
  const failedGroups = retry ? setIds.filter((id) => !groups.has(id)) : [];
  for (const [setId, groupId] of groups) {
    try {
      const { results } = await get(`${TCGCSV}/tcgplayer/85/${groupId}/prices`);
      if (!Array.isArray(results)) throw new Error('Réponse de prix incomplète');
      for (const [id, cents] of marketPrices(results)) byProduct.set(id, cents);
    } catch (err) {
      failedGroups.push(setId);
      log(`${setId} : ${err.message}`);
    }
    await sleep(delayMs);
  }
  const prices = pricesByCard(catalog, byProduct);
  const failed = failedGroups.length;
  // Une relance ne doit pas effacer un groupe déjà reçu pour ce même relevé.
  if (retry) {
    for (const { id, s } of catalog.cards) {
      if (!retry.has(s) && previous.cards[id] != null) prices.set(id, previous.cards[id]);
    }
  }

  const problem = checkUsDay({ date, today, lastDate: previous?.date ?? null, count: prices.size, lastCount: previous ? Object.keys(previous.cards).length : null });
  if (problem) throw new Error(problem);

  // Taux BCE ; s'il manque, on garde le précédent (sa date le dit), sinon les prix restent en dollars seulement.
  let fx = null;
  try {
    fx = parseEcbRate(await get(ECB_URL, 'text'));
  } catch (err) {
    log(`Taux BCE indisponible (${err.message})${previous?.rate ? `, taux du ${previous.rateDate} conservé` : ''}`);
    if (previous?.rate) fx = { rate: previous.rate, date: previous.rateDate };
  }

  const bySet = Map.groupBy(catalog.cards.filter((c) => c.g), (c) => c.s);
  const histories = {};
  const historyDir = join(dataDir, 'us', 'history');
  const years = await historyYears(historyDir);
  for (const [setId, cards] of bySet) {
    const current = await readHistory(historyDir, setId, years);
    const next = putDay(current, date, fx?.rate ?? null, prices, cards.map((c) => c.id));
    if (Object.keys(next.cards).length) histories[setId] = next;
  }

  for (const [setId, history] of Object.entries(histories)) await writeHistory(historyDir, setId, history);
  await mkdir(join(dataDir, 'us'), { recursive: true });
  await writeAtomic(join(dataDir, 'us', 'snapshot.json'), {
    date, ...(failed ? { failedGroups } : {}), ...(stamp ? { updated: stamp } : {}), rate: fx?.rate ?? null, rateDate: fx?.date ?? null, cards: Object.fromEntries(prices),
  });
  return { date, priced: prices.size, groups: groups.size, failed, rate: fx?.rate ?? null };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { data: { type: 'string', default: 'data' } } });
  try {
    const catalog = await readJson(join(values.data, 'catalog.json'));
    if (!catalog) throw new Error(`Catalogue introuvable dans ${values.data}/catalog.json`);
    const r = await ingestUs({ dataDir: values.data, catalog, log: (m) => console.log(m) });
    if (r.unchanged) { console.log(`TCGplayer ${r.date} : tcgcsv inchangé depuis le dernier relevé, rien à faire`); process.exit(0); }
    console.log(`TCGplayer ${r.date} : ${r.priced} cartes cotées (${r.groups} extensions, ${r.failed} en erreur), 1 $ = ${r.rate ?? '?'} €`);
  } catch (err) {
    console.error(`ÉCHEC : ${err.message}`);
    process.exit(1);
  }
}
