// Lecture et écriture des historiques sur disque, découpés par année (voir site/lib/years.js) :
//   <dossier>/<année>/<ext>.json
// L'ancien format (un seul fichier <dossier>/<ext>.json) est encore lu tant qu'aucun fichier annuel n'existe pour
// l'extension ; il est supprimé à la première écriture.
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { historyFile } from '../../site/lib/model.js';
import { mergeYears, splitByYear } from '../../site/lib/years.js';

const readJson = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } };

/** Années présentes dans le dossier (sous-dossiers à quatre chiffres), triées. */
export async function historyYears(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && /^\d{4}$/.test(e.name)).map((e) => e.name).sort();
  } catch { return []; }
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
