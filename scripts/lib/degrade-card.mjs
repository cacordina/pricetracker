// Images de carte abîmées comme les verrait le téléphone après le contour (flou, reflet, pochette, perspective, photo),
// et tirage de l'échantillon : partagés par les essais de reconnaissance (experiment-embeddings.mjs, dump-degraded.mjs).
export function cardDegradations(sharp) {
  const warm = (img) => img.linear([1.12, 1, 0.85], [0, 0, 0]);
  async function glare(buf) {
    const { width: w, height: h } = await sharp(buf).metadata();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><radialGradient id="g"><stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><ellipse cx="${w * 0.6}" cy="${h * 0.35}" rx="${w * 0.3}" ry="${h * 0.12}" fill="url(#g)"/></svg>`;
    return sharp(buf).composite([{ input: Buffer.from(svg) }]);
  }
  return [
    { key: 'nette', name: 'nette', make: (b) => sharp(b) },
    { key: 'floue2', name: 'floue (σ 2)', make: (b) => sharp(b).blur(2) },
    { key: 'floue4', name: 'très floue (σ 4)', make: (b) => sharp(b).blur(4) },
    { key: 'reflet', name: 'reflet', make: (b) => glare(b) },
    { key: 'pochette', name: 'pochette (voile, teinte)', make: (b) => warm(sharp(b).linear(0.8, 30)) },
    { key: 'biais', name: 'perspective (cisaillement)', make: async (b) => sharp(await sharp(b).affine([[1, 0.12], [0, 0.94]], { background: '#808080' }).toBuffer()).resize(245, 342, { fit: 'fill' }) },
    { key: 'photo', name: 'photo (flou, sombre, chaude, compressée)', make: async (b) => sharp(await warm(sharp(b).blur(1.5).modulate({ brightness: 0.75 })).jpeg({ quality: 50 }).toBuffer()) },
  ];
}

/** Les `n` premiers identifiants d'un mélange fixe (graine 42) : le même échantillon d'une exécution à l'autre. */
export function samplePool(ids, n) {
  let seed = 42;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const pool = [...ids];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, n);
}
