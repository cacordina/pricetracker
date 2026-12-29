// Redessiner un écran sans recréer ce qui n'a pas changé. Remplacer tout le HTML recrée aussi les images : elles
// disparaissent un instant, le temps d'être rechargées et décodées.

const keyOf = (node) => node.dataset?.key ?? null;

/**
 * Met le contenu de `root` à l'état décrit par `html`, en gardant en place les éléments existants.
 * `data-key` : repère d'un élément parmi ses frères, pour le retrouver quand d'autres apparaissent ou disparaissent.
 * `data-keep` : élément laissé tel quel tant que cette valeur ne change pas (image, dont l'adresse a pu changer entre-temps).
 */
export function patchHtml(root, html) {
  const next = document.createElement('div');
  next.innerHTML = html;
  patchChildren(root, next);
}

function patchChildren(parent, next) {
  const wanted = [...next.childNodes];
  const keys = new Set(wanted.map(keyOf));
  const known = new Map();
  for (const node of [...parent.childNodes]) {
    const key = keyOf(node);
    if (key === null) continue;
    if (keys.has(key)) known.set(key, node);
    else node.remove(); // retiré d'abord : les suivants restent en place au lieu d'être déplacés
  }
  let at = parent.firstChild;
  for (const node of wanted) {
    const key = keyOf(node);
    let match = null;
    if (key !== null) {
      match = known.get(key) ?? null;
      if (match) while (at && at !== match && keyOf(at) === null) at = drop(at);
    } else if (at && keyOf(at) === null) match = at;
    if (!match || match.nodeName !== node.nodeName) { parent.insertBefore(node, at); continue; }
    if (match === at) at = at.nextSibling;
    else parent.insertBefore(match, at);
    patchNode(match, node);
  }
  while (at) at = drop(at);
}

function drop(node) {
  const after = node.nextSibling;
  node.remove();
  return after;
}

function patchNode(node, next) {
  if (node.nodeType !== Node.ELEMENT_NODE) {
    if (node.data !== next.data) node.data = next.data;
    return;
  }
  if (node.dataset.keep !== undefined && node.dataset.keep === next.dataset.keep) return;
  for (const { name } of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
  for (const { name, value } of next.attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  patchChildren(node, next);
}
