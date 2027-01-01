/**
 * Garde-fous avant d'ajouter un jour à l'historique.
 * { ok: true } | { ok: false, skip, reason } — skip = rien à faire (jour déjà enregistré), pas une erreur.
 */
export const MIN_PRICED_RATIO = 0.8;

export const utcToday = () => new Date().toISOString().slice(0, 10);

export function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

export function checkDay({ date, today = utcToday(), lastDate, pricedCount, lastPricedCount }) {
  const refuse = (reason, skip = false) => ({ ok: false, skip, reason });
  if (!validDate(date)) return refuse('Date du fichier de prix illisible');
  if (date > today) return refuse('Date du fichier de prix dans le futur');
  if (lastDate && date === lastDate) return refuse(`Jour ${date} déjà enregistré`, true);
  if (lastDate && date < lastDate) return refuse(`Fichier de prix daté du ${date}, antérieur au dernier jour connu ${lastDate}`);
  if (!pricedCount) return refuse('Aucune carte japonaise cotée dans le fichier de prix');
  if (lastPricedCount && pricedCount < lastPricedCount * MIN_PRICED_RATIO) {
    return refuse(`Seulement ${pricedCount} cartes cotées contre ${lastPricedCount} la veille (seuil ${MIN_PRICED_RATIO * 100} %)`);
  }
  return { ok: true };
}

/**
 * Fraîcheur des prix : Cardmarket publie son fichier chaque nuit. La veille est normale (le fichier du jour n'est
 * pas encore sorti) ; au-delà, un jour est en train d'être perdu. Renvoie null si tout va bien, sinon le message.
 */
export const MAX_AGE_DAYS = 1;

export function checkFresh({ date, today }) {
  if (!date) return 'Aucun prix enregistré';
  if (!validDate(date) || date > today) return 'Date Cardmarket invalide ou dans le futur';
  const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
  if (age <= MAX_AGE_DAYS) return null;
  return `Derniers prix Cardmarket du ${date}, il y a ${age} jours : Cardmarket n'a pas publié de nouveau fichier depuis. Les jours manquants resteront des trous dans les courbes.`;
}
