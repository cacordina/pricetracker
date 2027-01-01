// Seuls les instantanés de prix et des empreintes propres à chaque envoi
// transitent par la branche data. Les abonnements et messages restent en mémoire.
import { createHash } from 'node:crypto';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from './history-store.mjs';

export async function drainPending(dir, deliver, warn = console.warn) {
  let files;
  try {
    files = await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  let pending = 0;
  for (const name of files.filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()) {
    const file = join(dir, name);
    const receipts = file + '.sent';
    let snapshot, sent;
    try {
      snapshot = await readJson(file);
      sent = new Set(await readJson(receipts) ?? []);
    } catch (error) {
      warn(`${name} en attente : ${error.message}`);
      pending++;
      continue;
    }
    const initial = sent.size;
    const once = async (kind, sub, send) => {
      const key = createHash('sha256').update(JSON.stringify([snapshot.date, kind, sub.user_id, sub.endpoint])).digest('hex');
      if (sent.has(key)) return null;
      const result = await send();
      if (result.ok) sent.add(key);
      return result;
    };
    try {
      await deliver(snapshot, once);
    } catch (error) {
      warn(`${name} en attente : ${error.message}`);
      pending++;
      if (sent.size !== initial) {
        await writeFile(receipts + '.tmp', JSON.stringify([...sent]));
        await rename(receipts + '.tmp', receipts);
      }
      continue;
    }
    await rm(file);
    await rm(receipts, { force: true });
  }
  return pending;
}
