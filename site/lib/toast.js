// Message bref en bas de l'écran, avec « Annuler » quand le geste peut être défait.
const SHOWN_MS = 6000;
let box = null, timer = null;

export function hideToast() {
  clearTimeout(timer);
  box?.remove();
  box = null;
}

/** Affiche `text` quelques secondes, à la place du précédent. `undo` : fonction appelée si « Annuler » est touché. */
export function toast(text, { undo = null, error = false } = {}) {
  hideToast();
  const mine = box = document.createElement('div');
  mine.className = `toast${error ? ' bad' : ''}`;
  mine.setAttribute('role', 'status');
  const words = document.createElement('span');
  words.textContent = text;
  mine.append(words);
  if (undo) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Annuler';
    button.onclick = () => { if (box === mine) hideToast(); undo(); };
    mine.append(button);
  }
  document.body.append(mine);
  timer = setTimeout(() => { if (box === mine) hideToast(); }, SHOWN_MS);
}
