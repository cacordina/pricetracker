// Thème jour / nuit. « auto » suit le réglage de l'appareil ; le choix est gardé sur cet appareil.
// index.html applique déjà le thème avant le premier affichage (même règle, recopiée en ligne) : pas d'éclair.
const KEY = 'theme';
const COLORS = { light: '#f6f3eb', dark: '#0f1226' }; // barre d'état du téléphone, comme le fond du site
const system = window.matchMedia('(prefers-color-scheme: light)');

/** Choix enregistré : "auto", "light" ou "dark". */
export function themeChoice() {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch {
    return 'auto';
  }
}

/** Thème réellement affiché, d'après le choix et l'appareil. */
export function resolveTheme(choice = themeChoice(), prefersLight = system.matches) {
  return choice === 'auto' ? (prefersLight ? 'light' : 'dark') : choice;
}

/** Pose le thème sur la page ; prévient les écrans (les courbes se redessinent) s'il a changé. */
export function applyTheme() {
  const theme = resolveTheme();
  const root = document.documentElement;
  const changed = root.dataset.theme !== theme;
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', COLORS[theme]);
  if (changed) window.dispatchEvent(new Event('theme-changed'));
}

export function setThemeChoice(choice) {
  try {
    if (choice === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch { /* stockage indisponible : le choix vaut pour cette visite */ }
  applyTheme();
}

system.addEventListener('change', applyTheme);
