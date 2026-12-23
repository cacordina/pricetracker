// Lecture et écriture des historiques sur disque, découpés par année (voir site/lib/years.js) :
//   <dossier>/<année>/<ext>.json
// L'ancien format (un seul fichier <dossier>/<ext>.json) est encore lu tant qu'aucun fichier annuel n'existe pour
// l'extension ; il est supprimé à la première écriture.
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { historyFile } from '../../site/lib/model.js';
import { mergeYears, splitByYear } from '../../site/lib/years.js';

/**
 * Contenu d'un fichier JSON, ou null s'il n'existe pas. Un fichier présent mais illisible est une erreur : pris pour un
 * fichier absent, il serait réécrit avec le seul jour en cours.
 */
export async function readJson(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Fichier illisible, à reprendre d’une version précédente de la branche data : ${file} (${err.message})`);
  }
}

/** Années présentes dans le dossier (sous-dossiers à quatre chiffres), triées. */
export async function historyYears(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && /^\d{4}$/.test(e.name)).map((e) => e.name).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/** Historique complet d'une extension, ou null. `years` évite de relister le dossier à chaque extension. */
export async function readHistory(dir, setId, years = null) {
  const file = historyFile(setId);
  const parts = await Promise.all((years ?? await historyYears(dir)).map((y) => readJson(join(dir, y, file))));
  if (parts.some(Boolean)) return mergeYears(parts);
  return readJson(join(dir, file)); // ancien format
}

/** Écrit l'historique d'une extension, une année par fichier (écriture atomique), et retire l'ancien fichier. */
export async function writeHistory(dir, setId, history) {
  const file = historyFile(setId);
  for (const [year, part] of Object.entries(splitByYear(history))) {
    await mkdir(join(dir, year), { recursive: true });
    const target = join(dir, year, file);
    await writeFile(`${target}.tmp`, JSON.stringify(part));
    await rename(`${target}.tmp`, target);
  }
  await rm(join(dir, file), { force: true });
}
