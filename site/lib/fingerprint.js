// Empreintes d'image des cartes, pour les reconnaître à leur image (scanner). Le même code tourne sur GitHub
// (empreintes du catalogue, à partir des images des cartes) et sur le téléphone (photo cadrée de la carte) :
// les empreintes sont donc comparables.
//
// Méthode reprise du scanner de pokemonpocket-v2 (src/features/scan/services/imageHashService.ts), éprouvée :
// hachage perceptuel couleur — l'image réduite à 24×24 par moyenne de blocs (déterministe, indépendante du
// navigateur), transformée en fréquences (DCT) sur chaque canal R, V, B ; les 35 basses fréquences de chaque
// canal (6×6 sans la composante continue) comparées à leur moyenne donnent 105 bits. Deux images proches ont
// peu de bits différents (distance de Hamming). Seule différence : on ne calcule que les 36 coefficients utiles
// (mêmes opérations, dans le même ordre : résultat identique), ce qui va environ 15 fois plus vite.

export const HASH_SIZE = 24;
export const FREQ_SIZE = 6;
export const HASH_BITS = (FREQ_SIZE * FREQ_SIZE - 1) * 3; // 105
export const HASH_BYTES = Math.ceil(HASH_BITS / 8); // 14

// Seuil de pokemonpocket-v2 (en % de ressemblance) pour son empreinte de 105 bits.
export const RECOGNITION_THRESHOLD = 78;

/**
 * Réduction déterministe (moyenne par blocs) d'une image RGBA vers size×sizeY (carré par défaut), par canal.
 * Identique à boxDownscale de pokemonpocket-v2 pour une sortie carrée.
 */
export function boxDownscale(data, w, h, size, sizeY = size) {
  const r = new Array(size * sizeY);
  const g = new Array(size * sizeY);
  const b = new Array(size * sizeY);
  for (let ty = 0; ty < sizeY; ty++) {
    const y0 = Math.floor((ty * h) / sizeY);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * h) / sizeY));
    for (let tx = 0; tx < size; tx++) {
      const x0 = Math.floor((tx * w) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * w) / size));
      let sr = 0, sg = 0, sb = 0, n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; n++;
        }
      }
      const idx = ty * size + tx;
      r[idx] = sr / n; g[idx] = sg / n; b[idx] = sb / n;
    }
  }
  return { r, g, b };
}

/**
 * DCT de pokemonpocket-v2 (computeDCT), limitée aux fréquences u, v < keep : les autres valent 0.
 * Pour les coefficients calculés, mêmes opérations dans le même ordre, donc mêmes valeurs.
 */
export function computeDCT(pixels, n, keep = n) {
  const cos = cosTable(n, keep);
  const result = new Array(n * n).fill(0);
  for (let u = 0; u < keep; u++) {
    for (let v = 0; v < keep; v++) {
      let sum = 0;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          sum += pixels[y * n + x] * cos[u * n + x] * cos[v * n + y];
        }
      }
      const cu = u === 0 ? 1 / Math.sqrt(2) : 1;
      const cv = v === 0 ? 1 / Math.sqrt(2) : 1;
      result[u * n + v] = ((2 * cu * cv) / n) * sum;
    }
  }
  return result;
}

/**
 * Mêmes coefficients que computeDCT(pixels, n, keep), lignes puis colonnes : environ 15 fois moins de calculs. Les arrondis
 * diffèrent à la 13e décimale : l'empreinte est la même (comparée à l'autre calcul dans les tests).
 */
export function lowDCT(pixels, n, keep) {
  const cos = cosTable(n, keep), rows = new Float64Array(n * keep), result = new Float64Array(n * n);
  for (let y = 0; y < n; y++) for (let u = 0; u < keep; u++) {
    let sum = 0;
    for (let x = 0; x < n; x++) sum += pixels[y * n + x] * cos[u * n + x];
    rows[y * keep + u] = sum;
  }
  for (let u = 0; u < keep; u++) for (let v = 0; v < keep; v++) {
    let sum = 0;
    for (let y = 0; y < n; y++) sum += rows[y * keep + u] * cos[v * n + y];
    result[u * n + v] = ((2 * (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2)) / n) * sum;
  }
  return result;
}

// cos(((2i + 1) · f · π) / 2n), calculé une fois par taille : les mêmes valeurs que dans la formule, en bien plus rapide.
const COS = new Map();
function cosTable(n, keep) {
  const k = `${n}/${keep}`;
  if (!COS.has(k)) {
    const t = new Float64Array(keep * n);
    for (let f = 0; f < keep; f++) for (let i = 0; i < n; i++) t[f * n + i] = Math.cos(((2 * i + 1) * f * Math.PI) / (2 * n));
    COS.set(k, t);
  }
  return COS.get(k);
}

/**
 * Empreinte couleur d'une image RGBA, dans l'ordre des bits de pokemonpocket-v2 : 105 bits (14 octets) par défaut,
 * (freq² − 1) × 3 bits avec l'option `freq`.
 */
export function colorHash(rgba, width, height, { size = HASH_SIZE, freq = FREQ_SIZE } = {}) {
  const { r, g, b } = boxDownscale(rgba, width, height, size);
  const dct = [r, g, b].map((channel) => lowDCT(channel, size, freq));
  const avg = dct.map((d) => {
    let sum = 0, count = 0;
    for (let y = 0; y < freq; y++) for (let x = 0; x < freq; x++) {
      if (!(x === 0 && y === 0)) { sum += d[y * size + x]; count++; }
    }
    return sum / count;
  });
  const bytes = new Uint8Array(Math.ceil(((freq * freq - 1) * 3) / 8));
  let bit = 0;
  for (let y = 0; y < freq; y++) {
    for (let x = 0; x < freq; x++) {
      if (x === 0 && y === 0) continue;
      const pos = y * size + x;
      for (let c = 0; c < 3; c++, bit++) if (dct[c][pos] > avg[c]) bytes[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return bytes;
}

/** Empreinte en texte « 0101… » (105 caractères), le format stocké par pokemonpocket-v2. */
export function hashToString(bytes) {
  let s = '';
  for (let bit = 0; bit < HASH_BITS; bit++) s += (bytes[bit >> 3] >> (bit & 7)) & 1 ? '1' : '0';
  return s;
}

const POP = Uint8Array.from({ length: 256 }, (_, i) => { let c = 0; for (let v = i; v; v >>= 1) c += v & 1; return c; });

/** Nombre de bits différents entre deux empreintes (la seconde lue à partir de `offset` dans `b`). */
export function hamming(a, b, offset = 0, bytes = HASH_BYTES) {
  let d = 0;
  for (let i = 0; i < bytes; i++) d += POP[a[i] ^ b[offset + i]];
  return d;
}

/** Partie d'une image RGBA (rectangle en fractions de la largeur et de la hauteur). */
export function cropRGBA(rgba, width, height, { x = 0, y = 0, w = 1, h = 1 }) {
  const x0 = Math.round(x * width), y0 = Math.round(y * height);
  const cw = Math.max(1, Math.min(width - x0, Math.round(w * width)));
  const ch = Math.max(1, Math.min(height - y0, Math.round(h * height)));
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let row = 0; row < ch; row++) out.set(rgba.subarray(((y0 + row) * width + x0) * 4, ((y0 + row) * width + x0 + cw) * 4), row * cw * 4);
  return { rgba: out, width: cw, height: ch };
}

/**
 * Image RGBA tournée de `turns` quarts de tour dans le sens des aiguilles d'une montre (0 à 3) : { rgba, width, height }.
 * Exact (aucun pixel recalculé) : une carte posée à l'envers ou de côté redevient droite.
 */
export function rotateQuarter(rgba, width, height, turns) {
  const t = ((turns % 4) + 4) % 4;
  if (!t) return { rgba, width, height };
  const w = t % 2 ? height : width;
  const out = new Uint8ClampedArray(width * height * 4);
  const src = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
  const dst = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = src[y * width + x];
    if (t === 1) dst[x * w + (height - 1 - y)] = v;
    else if (t === 2) dst[(height - 1 - y) * w + (width - 1 - x)] = v;
    else dst[(width - 1 - x) * w + y] = v;
  }
  return { rgba: out, width: w, height: t % 2 ? width : height };
}

/**
 * Image RGBA tournée de `degrees` (sens des aiguilles d'une montre) autour de son centre, aux mêmes dimensions ; les
 * coins découverts sont transparents (du fond pour trimBorders). Pour redresser une carte posée de travers.
 */
export function tiltRGBA(rgba, width, height, degrees) {
  if (!degrees) return { rgba, width, height };
  const a = (degrees * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const cx = (width - 1) / 2, cy = (height - 1) / 2;
  const out = new Uint8ClampedArray(width * height * 4);
  const src = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
  const dst = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      // pixel source : le point d'arrivée tourné en sens inverse
      const sx = Math.round(cx + dx * cos + dy * sin), sy = Math.round(cy - dx * sin + dy * cos);
      if (sx >= 0 && sy >= 0 && sx < width && sy < height) dst[y * width + x] = src[sy * width + sx];
    }
  }
  return { rgba: out, width, height };
}

/**
 * Contenu de la carte dans une image qui en montre plus ou moins (fond de table, marge blanche, bord de la carte) :
 * rectangle en fractions. Une passe retire les bandes uniformes du pourtour : leur couleur est la moyenne du pourtour,
 * et une ligne (ou colonne) est gardée dès que plus de la moitié de ses pixels s'en écartent nettement. Plusieurs
 * passes, jusqu'à ce que le pourtour ne soit plus uniforme : la photo perd d'abord le fond de table puis le bord jaune ou
 * argenté de la carte, l'image du catalogue directement ce bord ; les deux arrivent au même cadre intérieur. Pixels transparents (coins arrondis) : du fond.
 * Une passe qui donnerait des proportions trop éloignées de celles d'une carte (63 × 88 mm) est ignorée.
 */
export const CARD_RATIO = 63 / 88;
export function trimBorders(rgba, width, height, { passes = 4, tolerance = 48, share = 0.5, max = 0.15, slack = 0.08 } = {}) {
  let rect = { left: 0, top: 0, right: width - 1, bottom: height - 1 };
  for (let pass = 0; pass < passes; pass++) {
    const next = trimPass(rgba, width, rect, { tolerance, share, max });
    if (!next) break;
    const w = next.right - next.left + 1, h = next.bottom - next.top + 1;
    if (Math.abs(w / h - CARD_RATIO) > slack) break;
    rect = next;
  }
  return { x: rect.left / width, y: rect.top / height, w: (rect.right - rect.left + 1) / width, h: (rect.bottom - rect.top + 1) / height };
}

/** Une passe de trimBorders dans le rectangle `r` (bornes incluses) ; null si rien à retirer. */
function trimPass(rgba, width, r, { tolerance, share, max }) {
  let sr = 0, sg = 0, sb = 0, n = 0;
  const add = (x, y) => { const i = (y * width + x) * 4; if (rgba[i + 3] >= 128) { sr += rgba[i]; sg += rgba[i + 1]; sb += rgba[i + 2]; n++; } };
  for (let x = r.left; x <= r.right; x++) { add(x, r.top); add(x, r.bottom); }
  for (let y = r.top; y <= r.bottom; y++) { add(r.left, y); add(r.right, y); }
  if (!n) return null;
  const bg = [sr / n, sg / n, sb / n];
  const fg = (x, y) => {
    const i = (y * width + x) * 4;
    if (rgba[i + 3] < 128) return false;
    return Math.abs(rgba[i] - bg[0]) + Math.abs(rgba[i + 1] - bg[1]) + Math.abs(rgba[i + 2] - bg[2]) > tolerance;
  };
  const w = r.right - r.left + 1, h = r.bottom - r.top + 1;
  const rowIn = (y) => { let c = 0; for (let x = r.left; x <= r.right; x++) c += fg(x, y); return c > share * w; };
  const colIn = (x) => { let c = 0; for (let y = r.top; y <= r.bottom; y++) c += fg(x, y); return c > share * h; };
  const limY = Math.floor(h * max), limX = Math.floor(w * max);
  let top = r.top; while (top - r.top < limY && !rowIn(top)) top++;
  let bottom = r.bottom; while (r.bottom - bottom < limY && !rowIn(bottom)) bottom--;
  let left = r.left; while (left - r.left < limX && !colIn(left)) left++;
  let right = r.right; while (r.right - right < limX && !colIn(right)) right--;
  if (top === r.top && bottom === r.bottom && left === r.left && right === r.right) return null;
  return { left, top, right, bottom };
}

/**
 * Vignette de comparaison fine (second tri des meilleures candidates) : image réduite à w×h en couleur, chaque canal
 * centré et réduit (insensible à la luminosité et au contraste de la photo).
 */
export function thumbnail(rgba, width, height, w = 16, h = 22) {
  const channels = boxDownscale(rgba, width, height, w, h);
  const out = new Float32Array(w * h * 3);
  [channels.r, channels.g, channels.b].forEach((c, k) => {
    const mean = c.reduce((s, v) => s + v, 0) / c.length;
    const sd = Math.sqrt(c.reduce((s, v) => s + (v - mean) ** 2, 0) / c.length) || 1;
    for (let i = 0; i < c.length; i++) out[k * c.length + i] = (c[i] - mean) / sd;
  });
  return out;
}

/** Écart moyen entre deux vignettes (0 = identiques). */
export function thumbnailDistance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2;
  return d / a.length;
}

/** Ressemblance en % (100 = identique), comme pokemonpocket-v2. */
export const confidence = (distance, bits = HASH_BITS) => 100 - (distance / bits) * 100;

// ---------- Empreinte de scan ----------
// Retenue après mesure sur les 18 000 cartes (scripts/experiment-fingerprints.mjs) : la carte est d'abord recadrée sur
// son contenu (trimBorders), puis on prend une empreinte fine de la carte entière (8×8 fréquences, 189 bits) et une
// de la fenêtre de l'illustration (105 bits). Sans numéro lu : bonne carte en tête 84 % du temps sur des photos
// simulées, parmi les 3 premières 96 % ; l'essentiel des erreurs restantes sont des rééditions à l'illustration identique.

export const ART = { x: 0.08, y: 0.1, w: 0.84, h: 0.42 }; // fenêtre de l'illustration d'une carte classique
export const SCAN_BYTES = 24 + 14;
export const SCAN_BITS = 189 + 105;
// Règle d'acceptation du scanner (voir acceptMatch dans scan.js) : distance maximale de la carte reconnue, et écart
// minimal avec la 5e candidate. Réglées avec scripts/measure-fingerprints.mjs (photos simulées et images qui ne sont
// pas des cartes : 88 % des vraies cartes acceptées à chaque image, la bonne parmi les 3 proposées 99 % du temps, aucune
// fausse reconnaissance) ; le scanner exige en plus le même résultat sur 3 des 5 dernières images.
export const SCAN_MAX_DISTANCE = 70;
export const SCAN_MIN_GAP = 12;
// Distance maximale quand le numéro a été lu sur la carte : on ne choisit plus que parmi les quelques cartes qui le portent
// (mesure : la bonne carte en tête 99 % du temps), on peut donc être moins strict.
export const SCAN_MAX_DISTANCE_WITH_NUMBER = 85;
// Carte nette (règle plus stricte) : reconnue dès deux images de suite au lieu de 3 sur 5 (voir createImageTracker).
export const SCAN_FAST = { maxDistance: 55, minGap: 20, wide: { maxDistance: 90, minGap: 32 } };
// Seconde règle d'acceptation (voir acceptMatch) : distance jusqu'à 100 si la carte se détache d'au moins 24 bits. Mesure
// (scènes caméra) : aucune fausse reconnaissance à 100/24 comme à 70/12 ; sur téléphone, une carte brillante sous
// pochette ressortait à 74 avec 31 bits d'écart et était refusée par la seule règle 70/12.
export const SCAN_WIDE = { maxDistance: 100, minGap: 24 };
export const SCAN_RULE = { maxDistance: SCAN_MAX_DISTANCE, minGap: SCAN_MIN_GAP, wide: SCAN_WIDE };

/**
 * Empreinte de scan (38 octets) d'une image RGBA qui montre une carte, avec ou sans un peu de fond autour.
 * `glare` : neutraliser les reflets (voir maskGlare) avant le calcul.
 */
export function scanHash(rgba, width, height, { glare = false } = {}) {
  let card = cropRGBA(rgba, width, height, trimBorders(rgba, width, height));
  if (glare) card = { ...card, rgba: maskGlare(card.rgba, card.width, card.height).rgba };
  const art = cropRGBA(card.rgba, card.width, card.height, ART);
  const out = new Uint8Array(SCAN_BYTES);
  out.set(colorHash(card.rgba, card.width, card.height, { freq: 8 }), 0);
  out.set(colorHash(art.rgba, art.width, art.height), 24);
  return out;
}

/** Index des empreintes de scan : un bloc de 42 octets par carte (identifiant Cardmarket sur 4 octets, puis l'empreinte). */
export const RECORD = 4 + SCAN_BYTES;

export function encodeIndex(entries) {
  const out = new Uint8Array(entries.length * RECORD);
  const view = new DataView(out.buffer);
  entries.forEach(({ id, hash }, i) => {
    view.setUint32(i * RECORD, id, true);
    out.set(hash, i * RECORD + 4);
  });
  return out;
}

// Recherche rapide : l'index est recopié une fois (à la première recherche) en mots de 32 bits, 10 par carte (38 octets
// + 2 octets nuls), et les bits différents sont comptés mot par mot. Une carte est abandonnée dès que les
// premiers mots la classent déjà derrière les `limit` meilleures. Résultat identique au
// calcul octet par octet, au moins 5 fois plus vite (18 000 cartes, plusieurs recherches par image).
const WORDS = Math.ceil(SCAN_BYTES / 4); // 10
const PACKED = new WeakMap();
function packIndex(index) {
  let packed = PACKED.get(index);
  if (packed) return packed;
  const n = Math.floor(index.byteLength / RECORD);
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const ids = new Uint32Array(n), words = new Uint32Array(n * WORDS);
  const bytes = new Uint8Array(words.buffer);
  for (let k = 0; k < n; k++) {
    ids[k] = view.getUint32(k * RECORD, true);
    bytes.set(index.subarray(k * RECORD + 4, k * RECORD + RECORD), k * WORDS * 4);
  }
  packed = { ids, words, n };
  PACKED.set(index, packed);
  return packed;
}
const packHash = (hash) => { const w = new Uint32Array(WORDS); new Uint8Array(w.buffer).set(hash.subarray(0, SCAN_BYTES)); return w; };
const popcount = (v) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };

/**
 * Les cartes les plus proches d'une empreinte de scan, de la plus proche à la moins proche.
 * `only` : identifiants à considérer (par exemple les cartes dont le numéro a été lu), ou null pour toutes.
 * `within` : seulement les cartes à moins de cette distance (recherche plus courte).
 */
export function nearest(index, hash, { limit = 5, only = null, within = Infinity } = {}) {
  const { ids, words, n } = packIndex(index);
  const q = packHash(hash);
  const q0 = q[0], q1 = q[1], q2 = q[2], q3 = q[3], q4 = q[4], q5 = q[5], q6 = q[6], q7 = q[7], q8 = q[8], q9 = q[9];
  const best = [];
  let worst = within; // une carte à cette distance ou plus loin ne sera pas gardée
  for (let k = 0, o = 0; k < n; k++, o += WORDS) {
    const id = ids[k];
    if (only && !only.has(id)) continue;
    let distance = popcount(words[o] ^ q0) + popcount(words[o + 1] ^ q1) + popcount(words[o + 2] ^ q2);
    if (distance >= worst) continue;
    distance += popcount(words[o + 3] ^ q3) + popcount(words[o + 4] ^ q4) + popcount(words[o + 5] ^ q5);
    if (distance >= worst) continue;
    distance += popcount(words[o + 6] ^ q6) + popcount(words[o + 7] ^ q7) + popcount(words[o + 8] ^ q8) + popcount(words[o + 9] ^ q9);
    if (distance >= worst) continue;
    let i = best.length;
    while (i > 0 && best[i - 1].distance > distance) i--;
    best.splice(i, 0, { id, distance });
    if (best.length > limit) best.pop();
    if (best.length === limit) worst = best[limit - 1].distance;
  }
  return best.map((r) => ({ ...r, confidence: confidence(r.distance, SCAN_BITS) }));
}

/** Ancien calcul, octet par octet (référence des tests). */
export function nearestBytes(index, hash, { limit = 5, only = null } = {}) {
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const best = [];
  let worst = Infinity;
  for (let o = 0; o + RECORD <= index.byteLength; o += RECORD) {
    const id = view.getUint32(o, true);
    if (only && !only.has(id)) continue;
    const distance = hamming(hash, index, o + 4, SCAN_BYTES);
    if (best.length === limit && distance >= worst) continue;
    let i = best.length;
    while (i > 0 && best[i - 1].distance > distance) i--;
    best.splice(i, 0, { id, distance });
    if (best.length > limit) best.pop();
    if (best.length === limit) worst = best[limit - 1].distance;
  }
  return best.map((r) => ({ ...r, confidence: confidence(r.distance, SCAN_BITS) }));
}

// ---------- Reflets ----------
// Un reflet (lumière sur une carte brillante ou une pochette) fait une tache presque blanche, qui change beaucoup
// l'empreinte. Ses pixels sont remplacés par la couleur moyenne des pixels sans reflet de la même zone de l'image
// (grille de blocs ; un bloc entièrement couvert prend la couleur de ses voisins).

/** Pixel de reflet : très clair et presque sans couleur. */
const isGlare = (r, g, b) => Math.min(r, g, b) >= 225 && Math.max(r, g, b) - Math.min(r, g, b) <= 40;

/** Part de l'image couverte de reflets (0 à 1). */
export function glareShare(rgba, width, height) {
  let n = 0;
  for (let i = 0; i < width * height * 4; i += 4) n += isGlare(rgba[i], rgba[i + 1], rgba[i + 2]);
  return n / (width * height);
}

/** Copie de l'image avec les reflets bouchés : { rgba, share } (share : part de l'image qui était en reflet). */
export function maskGlare(rgba, width, height, { cols = 12, rows = 16 } = {}) {
  const sum = new Float64Array(cols * rows * 3), count = new Uint32Array(cols * rows);
  const cell = (x, y) => Math.min(rows - 1, Math.floor((y * rows) / height)) * cols + Math.min(cols - 1, Math.floor((x * cols) / width));
  let glare = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (isGlare(rgba[i], rgba[i + 1], rgba[i + 2])) { glare++; continue; }
    const c = cell(x, y);
    sum[c * 3] += rgba[i]; sum[c * 3 + 1] += rgba[i + 1]; sum[c * 3 + 2] += rgba[i + 2]; count[c]++;
  }
  if (!glare) return { rgba, share: 0 };
  // Couleur de chaque bloc ; les blocs sans pixel valable prennent celle de leurs voisins, de proche en proche.
  const color = new Float64Array(cols * rows * 3), known = new Uint8Array(cols * rows);
  for (let c = 0; c < cols * rows; c++) if (count[c]) { for (let k = 0; k < 3; k++) color[c * 3 + k] = sum[c * 3 + k] / count[c]; known[c] = 1; }
  for (let pass = 0; pass < cols + rows && known.includes(0); pass++) {
    const next = known.slice();
    for (let c = 0; c < cols * rows; c++) {
      if (known[c]) continue;
      const cx = c % cols, cy = Math.floor(c / cols), acc = [0, 0, 0];
      let m = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || !known[ny * cols + nx]) continue;
        for (let k = 0; k < 3; k++) acc[k] += color[(ny * cols + nx) * 3 + k];
        m++;
      }
      if (m) { for (let k = 0; k < 3; k++) color[c * 3 + k] = acc[k] / m; next[c] = 1; }
    }
    known.set(next);
  }
  const out = new Uint8ClampedArray(rgba);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (!isGlare(rgba[i], rgba[i + 1], rgba[i + 2])) continue;
    const c = cell(x, y);
    out[i] = color[c * 3]; out[i + 1] = color[c * 3 + 1]; out[i + 2] = color[c * 3 + 2];
  }
  return { rgba: out, share: glare / (width * height) };
}
