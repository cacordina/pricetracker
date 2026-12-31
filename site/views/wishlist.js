// Écran Envies : cartes convoitées, celles passées sous leur prix cible en tête.
import { COL, priceOf } from '../lib/model.js';
import { formatEuro } from '../lib/format.js';
import { wishStatus, sortWishes } from '../lib/collection.js';
import { cardRow, esc, storeProblem, collectionSoon } from '../lib/ui.js';
import { patchHtml } from '../lib/patch.js';
import { actionButtons, wireActions } from '../lib/actions.js';
import { staleBanner, wireStale } from '../lib/migrate.js';
import { ALERTS_READY } from '../config.js';
import { pushSupport, currentSubscription, enablePush, disablePush } from '../lib/push.js';

export async function render(root, { catalog, snapshot, store, refresh }) {
  let wishes, mine; // `mine` : une envie déjà possédée (autre exemplaire) le dit ; null tant que seule la copie est connue
  const state = await collectionSoon(store, () => draw(), { needed: true });
  wireActions(root, { mine: () => mine, store, cardOf: (id) => catalog.byId.get(id) });
  draw();

  function draw() {
    ({ wishes, mine } = state);
    if (!state.holdings) {
      patchHtml(root, `<h1>Mes envies</h1>${storeProblem(state.error)}`);
      return;
    }
    if (!wishes.length) {
      patchHtml(root, `<h1>Mes envies</h1>
        <p class="state">Aucune envie pour l’instant.<br>Ouvrez une carte depuis le marché ou la recherche, ou touchez l’étoile d’une carte dans une liste.</p>
        <a class="btn" href="#/marche">Voir le marché</a>`);
      return;
    }

    const items = sortWishes(wishes.map((wish) => {
      const card = catalog.byId.get(wish.id_product) ?? null;
      const row = snapshot.cards[wish.id_product];
      return { wish, card, row, status: wishStatus(wish, row) };
    }));
    const under = items.filter((i) => i.status.underTarget).length;

    patchHtml(root, `
      <h1>Mes envies</h1>
      ${state.waiting ? '' : staleBanner(wishes, catalog.aliases, 'vos envies')}
      <div class="muted">${under
        ? `${under} carte${under > 1 ? 's' : ''} sous votre prix cible`
        : 'Aucune carte sous votre prix cible pour l’instant'}</div>
      <div id="alerts" data-keep="alerts"></div>
      ${items.map(line).join('')}`);
    wireStale(root, wishes, catalog.aliases, 'wishes', store, refresh);
    const alerts = root.querySelector('#alerts');
    if (!alerts.childNodes.length) renderAlerts(alerts, store);
  }

  function line({ wish, card, row, status }) {
    if (!card) {
      return `<a class="row" data-key="${wish.id_product}" href="#/carte/${wish.id_product}"><div class="noimg" style="width:44px">?</div>
        <div class="name"><b>Carte inconnue (n° ${wish.id_product})</b><div class="muted">Plus dans le catalogue japonais</div></div></a>`;
    }
    const tags = [
      status.underTarget ? '<span class="tag">Sous la cible</span>' : '',
      status.lowDays ? `<span class="tag">Au plus bas ${status.lowDays} j</span>` : '',
      status.rising && !status.underTarget ? '<span class="tag warn">En hausse</span>' : '',
    ].join(' ');
    const sub = wish.target_cents === null
      ? 'Pas de prix cible'
      : `Cible ${formatEuro(wish.target_cents)}${status.gapCents > 0 ? ` · encore ${formatEuro(status.gapCents)} au-dessus` : ''}`;
    return cardRow(card, catalog.sets, { trend: priceOf(row), change: row?.[COL.d7] ?? null, sub, tagsHtml: tags, acts: actionButtons(card, mine) });
  }
}

const SUPPORT_TEXT = {
  'ios-install': 'Sur iPhone, installez d’abord le site sur l’écran d’accueil (Safari → Partager → Sur l’écran d’accueil), puis ouvrez-le depuis son icône.',
  unsupported: 'Ce navigateur ne gère pas les notifications.',
  denied: 'Les notifications sont bloquées pour ce site : autorisez-les dans les réglages du navigateur, puis revenez ici.',
};

/** Interrupteur des alertes de prix cible pour cet appareil ; n'empêche jamais l'affichage des envies. */
async function renderAlerts(box, store) {
  const support = pushSupport();
  if (support === 'config') return;
  let on = false;
  if (support === 'ok') {
    const subscription = await currentSubscription().catch(() => null);
    on = Boolean(subscription);
    // Garde l'abonnement rattaché au compte connecté (il a pu être retiré, ou appartenir à un autre compte).
    if (subscription) store.savePushSubscription(subscription).catch(() => {});
  }

  function draw(message = '') {
    box.innerHTML = `<div class="box">
      <div class="line"><span>${on && ALERTS_READY ? '🔔 Alertes de prix cible activées' : 'Alertes de prix cible'}</span>
        ${support === 'ok' ? `<button type="button" class="link" id="alerts-toggle">${on ? 'Désactiver' : 'Activer'}</button>` : ''}</div>
      ${ALERTS_READY ? '' : '<p class="error">Aucune notification n’est envoyée pour l’instant : l’envoi reste à régler dans le dépôt du site.</p>'}
      <div class="muted" style="margin-top:4px">${support === 'ok'
        ? (on ? 'Une notification sur cet appareil le matin où une carte passe sous sa cible.'
              : 'Recevez une notification sur cet appareil quand une carte passe sous sa cible.')
        : SUPPORT_TEXT[support]}</div>
      ${message ? `<p class="error">${esc(message)}</p>` : ''}</div>`;
    const button = box.querySelector('#alerts-toggle');
    if (!button) return;
    button.onclick = async () => {
      button.disabled = true;
      try {
        if (on) await disablePush(store);
        else await enablePush(store);
        on = !on;
        draw();
      } catch (err) {
        draw(err.message);
      }
    };
  }
  draw();
}
