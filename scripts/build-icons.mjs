#!/usr/bin/env node
// Icônes de l'application (PNG) tirées du logo vectoriel site/icons/logo.svg.
// Usage : node scripts/build-icons.mjs  (demande Playwright et Chromium ; à relancer après chaque retouche du logo),
// puis python3 scripts/shrink-icons.py pour les alléger.
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const dir = new URL('../site/icons/', import.meta.url);
const logo = await readFile(new URL('logo.svg', dir), 'utf8');
const inner = logo.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

/** Fond indigo plein, lueur dorée discrète derrière les cartes ; `scale` : part du carré occupée par le logo. */
function icon(scale) {
  const size = 64 * scale;
  const at = (64 - size) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs><radialGradient id="glow" cx=".5" cy=".45" r=".6">
    <stop offset="0" stop-color="#2a2f63"/><stop offset="1" stop-color="#0f1226"/></radialGradient></defs>
  <rect width="64" height="64" fill="url(#glow)"/>
  <g transform="translate(${at} ${at}) scale(${scale})">${inner}</g>
</svg>`;
}

const targets = [
  { file: 'icon-192.png', size: 192, svg: icon(0.8) },
  { file: 'icon-512.png', size: 512, svg: icon(0.8) },
  { file: 'apple-touch-icon.png', size: 180, svg: icon(0.76) },
  // Icône « maskable » : Android peut la découper en cercle, le logo reste dans les 80 % du centre.
  { file: 'maskable-512.png', size: 512, svg: icon(0.62) },
];

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
for (const { file, size, svg } of targets) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<body style="margin:0">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
  await writeFile(new URL(file, dir), await page.screenshot({ omitBackground: true }));
  await page.close();
  console.log(`${file} (${size} px)`);
}
await browser.close();
