// Accès à Supabase avec la clé secrète, pour les alertes (scripts/notify.mjs).
import { PAGE_SIZE, readAll } from '../../site/lib/pages.js';

export function createRest({ url, key, fetchImpl = fetch }) {
  // Les nouvelles clés Supabase (sb_secret_…) passent seules ; les anciennes (JWT) aussi en Authorization.
  const auth = { apikey: key };
  if (!key.startsWith('sb_')) auth.Authorization = `Bearer ${key}`;

  async function request(path, { method = 'GET', headers = {} } = {}) {
    const res = await fetchImpl(`${url}/rest/v1/${path}`, { method, headers: { ...auth, ...headers } });
    if (!res.ok) throw new Error(`Supabase ${path.split('?')[0]} : HTTP ${res.status} ${await res.text()}`);
    return res;
  }

  return {
    remove: async (path) => { await request(path, { method: 'DELETE' }); },
    /** Toutes les lignes, page par page ; `path` doit donner un ordre sans égalité possible (voir readAll). */
    restAll: (path) => readAll(async (from) => {
      const res = await request(`${path}&limit=${PAGE_SIZE}&offset=${from}`, { headers: { Prefer: 'count=exact' } });
      const total = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]; // « 0-999/2300 »
      return { rows: await res.json(), count: total === undefined ? null : Number(total) };
    }),
  };
}
