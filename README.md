# Carnet JP — suivi de prix des cartes Pokémon japonaises (Cardmarket)

Site personnel qui suit chaque jour les prix Cardmarket des cartes Pokémon japonaises à l'unité : marché (hausses, baisses, bonnes affaires), fiche carte avec courbe, collection et liste d'envies privées.

## Comment ça marche

```
Chaque jour (GitHub Actions)                 Chaque lundi
  télécharge l'export de prix Cardmarket       reconstruit le catalogue japonais
  ne garde que les cartes japonaises           depuis TCGdex (images, raretés,
  ajoute le jour à l'historique                identifiants Cardmarket)
  publie le site sur GitHub Pages
```

- **Bibliothèques et polices** : uPlot 1.6.31 et supabase-js 2.45.4 sont copiées dans `site/vendor/`, les polices (Barlow Semi Condensed, Zen Kaku Gothic New, licence SIL OFL) dans `site/fonts/` : le site ne dépend d’aucun CDN, sauf Tesseract.js pour le scanner. Seuls les alphabets latins des polices sont hébergés ; les caractères japonais utilisent la police japonaise de l'appareil.
- **Sources** : les exports publics de Cardmarket (`price_guide_6.json`, `products_singles_6.json`) et l'API TCGdex. Aucune page Cardmarket n'est consultée.
- **Cartes que TCGdex ne relie pas à Cardmarket** : elles sont rattachées par recoupement des noms anglais entre le catalogue TCGplayer Japon et l'export Cardmarket (`scripts/lib/fill.mjs`). Quand Cardmarket a plusieurs versions d'une extension (une par langue), elle n'est pas complétée tant que `overrides/expansions.json` ne dit pas laquelle prendre ; la reconstruction du catalogue les liste.
- **Sources de secours** : le catalogue TCGplayer « Pokémon Japan » (via tcgcsv.com) fournit l'image et la rareté quand TCGdex ne les a pas ; les noms français des Pokémon viennent de la table d'espèces PokeAPI (`scripts/data/species-fr.json`). Les cartes Dresseur gardent leur nom anglais.
- **Filtre japonais** : une carte est suivie si TCGdex la connaît en japonais avec un identifiant Cardmarket. Tout le reste de l'export est ignoré.
- **Prix TCGplayer (États-Unis)** : chaque jour, après Cardmarket, le prix de marché TCGplayer (calculé sur les ventes récentes, cartes non gradées) de chaque carte reliée au catalogue TCGplayer Japon, via tcgcsv.com, converti en euros au taux de référence de la BCE (`scripts/ingest-us.mjs`). Fichiers à part dans `data/us/` (prix en centimes de dollar et taux du jour) ; rien n'est retéléchargé tant que tcgcsv n'a pas publié de nouvelle mise à jour ; une panne de cette étape ne touche pas aux prix Cardmarket. La fiche carte affiche le prix, l'écart avec Cardmarket et la courbe en euros ; le Marché a un onglet « Moins cher qu'aux US ».
- **Données** : branche `data` du dépôt — `catalog.json`, `snapshot.json` (prix du jour et variations) et un fichier d'historique par extension et par année (`history/<année>/<extension>.json`, idem `us/history/`), prix en centimes. Seule l'année en cours est réécrite chaque jour ; le site recolle les années. Le site publié reçoit un catalogue allégé des champs qui ne servent qu'à le construire (`t`, `q`, `q2`).
- **Collection et envies** : dans Supabase, derrière une connexion. Rien de personnel n'est dans ce dépôt.

## Gestes

- **Boutons sur chaque carte** (vignettes, marché, recherche, envies) : l'étoile pour les envies, + pour la collection (`site/lib/actions.js`), avec « Annuler » pendant six secondes. Sur une carte déjà possédée, le second bouton ouvre la feuille d'ajout rapide.
- **Recherche** : depuis le haut de l'accueil, par nom japonais, français ou anglais, personnages compris (« Rosemary » trouve Marnie, `site/lib/characters.js`) ; champ vide, elle montre les dernières recherches et les dernières cartes ouvertes, gardées sur l'appareil (`site/lib/recent.js`).
- **Appui long sur une carte** (liste, mosaïque, rangée de l'accueil ; clic droit à la souris) : feuille d'ajout rapide, avec quantité, prix et date d'achat, envie et prix cible, sans ouvrir la fiche.
- **Fiche carte** : glisser à gauche ou à droite (ou les flèches) passe à la carte voisine de la liste d'où l'on vient ; « Retour » ramène à la liste.
- **Scanner en rafale** : chaque carte reconnue rejoint une pile, gardée sur l'appareil ; « Tout ajouter » l'enregistre d'un coup. Sans connexion, la pile sert à estimer un lot.
- Les listes du marché, de la recherche et de l'accueil marquent les cartes possédées (✓, ×quantité) et les envies (★).
- **Filtres** du marché et de la recherche : possédées ou non, prix minimum (marché) et maximum ; la recherche se trie par pertinence, prix ou variation 7 j.

## Au quotidien

Rien à faire. Les prix arrivent chaque matin ; trois autres passages (mi-journée, soir, 23 h 47 UTC) rattrapent une publication tardive. Un passage sans rien de nouveau ne republie pas le site.

**Prix suivi** : partout (fiches, marché, collection, alertes), le site retient la moyenne des ventes Cardmarket sur 7 jours, qui ne compte que les états Excellent ou mieux ; à défaut la moyenne 30 jours, puis la tendance. La tendance Cardmarket reste affichée sur la fiche pour information : sur les cartes peu échangées, elle peut tomber sous toutes les ventes récentes et sous l'annonce la moins chère (exemple : Tiplouf M-P 112, tendance 0,75 € pour des ventes autour de 2 €).

Les variations 7 j et 30 j sont calculées sur l'historique propre du site (moyenne 7 j) ; tant qu'il ne remonte pas assez loin, elles ne sont pas affichées plutôt qu'estimées.

## Si une mise à jour échoue

GitHub envoie un e-mail. Le site reste en ligne avec les dernières données valides. Les prix validés sont enregistrés avant la publication. Si celle-ci échoue, le marqueur `.publish-pending` sur la branche `data` déclenche une nouvelle tentative au prochain passage, même à prix identiques.

- Onglet **Actions** du dépôt → *Mise à jour quotidienne* → ouvrir l'exécution en rouge : la ligne `ÉCHEC : …` dit pourquoi.
- Prix en retard : si les derniers prix Cardmarket ont plus d'un jour, l'étape *Vérifier que les prix Cardmarket sont à jour* passe en rouge (le site et TCGplayer sont tout de même traités). Cardmarket n'a pas publié de nouveau fichier : il n'y a rien à faire, sinon relancer plus tard. Un jour enregistré après un trou laisse aussi un avertissement dans le résumé de l'exécution.
- Causes prévues : fichier Cardmarket pas encore publié ou incomplet (moins de 80 % des cartes cotées par rapport à la veille), date du fichier antérieure au dernier jour enregistré.
- `Fichier illisible` : un historique ou l'instantané de la branche `data` est abîmé. Rien n'est écrit ; reprendre ce fichier d'un commit précédent de la branche, puis relancer.
- Pour relancer : *Run workflow*. Rejouer est sans risque, un jour déjà enregistré est simplement sauté.
- Un jour réellement manqué reste un trou dans les courbes ; aucune valeur n'est inventée.

## Corriger une rareté

Quand ni TCGdex ni la source de secours ne donnent la rareté d'une carte, elle apparaît comme « Secrète » (hors numérotation officielle) et non AR ou SAR. Pour corriger, ajouter l'identifiant Cardmarket de la carte (visible dans l'adresse de sa fiche sur le site, `#/carte/803325`) dans `overrides/rarity.json` :

```json
{ "803325": "SAR", "803303": "AR" }
```

Valeurs acceptées : `AR`, `SAR`, `promo`, `secret`, `regular`. Les promos (rareté « Promo » ou extension de promos comme `M-P`) sont classées à part automatiquement. La correction s'applique à la reconstruction suivante du catalogue (lundi, ou *Run workflow* sur *Catalogue japonais*). En lançant à la main, cocher « Rapide » recalcule raretés, noms anglais des extensions et images en quelques minutes, sans réinterroger TCGdex.

## Travailler en local

```bash
# Comme dans la CI, inclure les essais de reconnaissance des contours
npm install --ignore-scripts --no-save --no-package-lock @techstark/opencv-js@4.10.0-release.1
REQUIRE_OPENCV=1 node --test
```

Sur GitHub, ces tests tournent à chaque pull request et sur `main` (*Tests unitaires*). La mise à jour quotidienne passe d’abord les tests des scripts de données, puis tous les tests avant de publier le site : une erreur d’écran ne fait pas perdre les prix du jour.

```bash
node scripts/build-catalog.mjs --out data --only SV8a,M2
```

```bash
node scripts/ingest.mjs --data data
```

```bash
ln -sfn ../data site/data && python3 -m http.server 8791 --directory site
```

Node 22 ou plus, aucune dépendance à installer.

Test des écrans (chaque écran s'ouvre sans erreur sur les données réelles ; ajout de cartes, bouton retour, retour au même endroit d'une liste). Il demande Playwright, installé seulement pour l'occasion :

```bash
npm install --no-save --no-package-lock playwright@1.48.2 && npx playwright install chromium
node scripts/assemble-site.mjs data _site && node tests/e2e/smoke.mjs _site
```

Sur GitHub, il tourne à chaque modification du code du site (*Test des écrans*).

### Organisation du code

- `scripts/` : la chaîne de données, en fonctions pures testées (`scripts/lib/`) ; `assemble-site.mjs` prépare le site publié.
- `site/lib/years.js` : historiques découpés par année (découpe et recollage, partagés par le site et les scripts ; lecture et écriture sur disque dans `scripts/lib/history-store.mjs`).
- `site/lib/model.js` : ce que le site et les scripts partagent (colonnes de l'instantané, règle du prix retenu, noms de fichiers et noms affichés) ; une seule source pour ces règles.
- `site/lib/` côté site : `format.js` (montants), `links.js` (images, Cardmarket, eBay, Vinted), `series.js` (courbes), `market.js` (recherche, marché, TCGplayer), `collection.js` (collection, envies), `sets.js` (extensions, séries, album) ; `nav.js` (défilement, bouton retour) et `shell.js` (silhouettes, bandeaux, service worker) autour des écrans de `site/views/`.
- Les écrans construisent leur HTML en texte : toute valeur venue des données passe par `esc()` (`site/lib/ui.js`).

## Réglages

- `site/config.js` : adresse des données, adresse et clé publique du projet Supabase.
- Variables du dépôt GitHub `SUPABASE_URL` et `SUPABASE_KEY` (facultatives) : la tâche quotidienne s'en sert pour garder le projet Supabase gratuit actif.
- `supabase/migrations/0001_init.sql` : tables `holdings` et `wishes` et leurs règles d'accès.
- `supabase/migrations/0002_purchase.sql` : prix (`paid_cents`, par exemplaire) et date d'achat (`bought_on`) des cartes possédées, saisis sur la fiche carte ; la collection en tire la somme payée et la plus-value.

## Parcourir les extensions

Onglet **Explorer** de la barre du bas : deux onglets en haut, Marché et Extensions. Écran `#/extensions` : toutes les extensions du catalogue (par défaut la série la plus récente), rangées par grande série (Méga-Évolution, Écarlate et Violet, Épée et Bouclier, Soleil et Lune, XY, Noir & Blanc, HeartGold SoulSilver), des plus récentes aux plus anciennes, filtrables par série, code ou nom. La série vient du code de l'extension (`seriesOf`, `site/lib/sets.js`), à défaut de sa date de sortie ; pour chacune, la valeur de l'extension complète (un exemplaire de chaque carte cotée) et la progression de la collection. Une extension (`#/extension/SV8a`, aussi depuis la fiche carte ou l'album) montre toutes ses cartes avec leur prix, par numéro ou par prix, filtrées par rareté et possédées ou manquantes, avec une liste déroulante pour passer à une autre extension. En tête, un anneau de progression et des compteurs par rareté (AR 3/12…) qui servent aussi de filtre. « Ajouter des cartes » ouvre la dernière extension où une carte a été ajoutée. « Toutes les AR » est la même vue appliquée à toutes les extensions, chaque extension repliée (titre et progression) et dépliée au toucher ; en tri par prix, 60 cartes à la fois. Les noms anglais des extensions et leur image (photo du produit scellé : display, sinon booster ou coffret ; à défaut, la carte la plus chère) viennent du catalogue TCGplayer. Une reconstruction du catalogue republie le site aussitôt. Sur ces écrans, le Marché et la Collection, les filtres sont regroupés derrière un bouton « Filtres » qui résume les choix en cours (`site/lib/cardgrid.js`).

## Application et hors connexion

Le site s'installe comme une application : sur iPhone, Safari → Partager → *Sur l'écran d'accueil* ; sur Android, Chrome propose *Installer l'application*. Il s'ouvre alors en plein écran, avec son icône.

- **Hors connexion**, il s'ouvre avec les derniers prix reçus (un bandeau donne leur date). La collection et les envies affichées sont la dernière copie reçue, gardée sur l'appareil et effacée à la déconnexion ; on ne peut pas les modifier sans réseau. Les vignettes des cartes déjà vues restent visibles (les 1 500 dernières gardées, environ 25 Mo) ; les grandes images, les autres vignettes et le scanner ont besoin du réseau.
- **Le service worker** (`site/sw.js`) garde une copie complète du code du site. À la publication, `scripts/build-sw.mjs` y inscrit la liste des fichiers et une version calculée sur le code : une publication qui ne change que les données ne réinstalle rien. Quand le code change, la nouvelle version s'installe en arrière-plan et le site se recharge au changement d'écran suivant.
- Les données passent toujours par le réseau d'abord ; la copie gardée ne sert que si le réseau manque ou ne répond pas en 6 secondes.

## Alertes de prix cible

Écran Envies → *Alertes de prix cible* → *Activer* : cet appareil reçoit une notification le matin où une carte de vos envies passe sous son prix cible (ou l'atteint), et aussi, avec ou sans cible, quand elle devient la moins chère depuis 30 ou 90 jours ou perd 15 % ou plus en 7 jours (`scripts/lib/alerts.mjs`). Une seule alerte par carte et par jour (cible d'abord), le jour où la situation apparaît et pas tous les jours où elle dure ; plusieurs cartes le même jour font une seule notification. Toucher la notification ouvre la carte, ou les envies.

**Au plus bas depuis 30 / 90 jours** (`lowestSince`, `site/lib/series.js`) : le prix du jour est le plus bas de la période sur l'historique du site, et au moins 5 % sous sa médiane (une carte au prix immobile n'est jamais signalée). Calculé à l'ingestion et enregistré dans l'instantané ; il faut que l'historique remonte assez loin (30 jours, puis 90). Il sert au Marché (*Bonnes affaires*, critère par défaut), à l'accueil, à la fiche carte et aux envies.

- Sur iPhone, il faut iOS 16.4 ou plus et le site installé sur l'écran d'accueil ; l'activation se fait depuis l'icône. Sur Android et sur ordinateur, depuis le navigateur.
- La tâche quotidienne envoie les alertes (`scripts/notify.mjs`) juste après avoir enregistré un nouveau jour. En cas de panne, les passages suivants reprennent les envois sans confirmation. Le dossier `.pending` de la branche `data` contient les relevés à traiter et, après un échec partiel, des empreintes par jour, type de message et appareil. Il n’est pas publié sur Pages. Les messages sont recalculés avec les envies, collections et abonnements actuels. Une interruption entre l’envoi et l’enregistrement des confirmations peut provoquer un doublon.
- Réglages : table `push_subscriptions` (`supabase/migrations/0003_push.sql`) ; secrets du dépôt `SUPABASE_SERVICE_KEY` (clé secrète Supabase, qui lit les envies de tous les comptes) et `VAPID_PRIVATE_KEY` ; variables `SUPABASE_URL` et `VAPID_SUBJECT` (facultative, `mailto:` d'une adresse de contact pour les services push). La clé publique VAPID est dans `site/config.js`. Sans ces secrets, l'étape dit ce qui manque et n'envoie rien, et l'écran Envies prévient qu'aucune notification n'est envoyée (`ALERTS_READY`, réglé à la publication).
- Un appareil désabonné ou désinstallé est retiré de la table au premier envoi refusé. Se déconnecter du site désabonne l'appareil.
- **Résumé de la semaine** : au premier relevé de chaque semaine (le lundi, ou le jour suivant si Cardmarket n'a rien publié), les appareils abonnés reçoivent la valeur de la collection, son évolution sur 7 jours et la plus forte hausse (`scripts/lib/weekly.mjs`). La même évolution, avec les plus fortes hausses et baisses de la collection, est sur l'accueil (« Ma collection sur 7 jours »).

## Scanner de cartes (expérimental)

Écran `#/scan`, accessible depuis la recherche. Dès l'ouverture, sans appui, la caméra cherche la série et le numéro imprimés en bas à gauche de la carte (« sv8a 212/187 ») avec Tesseract.js, chargé depuis jsDelivr au premier usage (environ 6 Mo). Trois passes de lecture par image, cumulées d'une image à l'autre ; une carte est retenue quand son numéro concorde avec la série ou le total officiel. À la première carte reconnue, l'image se fige et le résultat s'affiche (prix, ajout à la collection, fiche) ; « Scanner une autre carte », ou un appui sur l'image, relance : la carte déjà affichée n'est pas reprise tant qu'elle reste devant la caméra, et la caméra est rouverte si le téléphone l'a coupée. Les cartes à fond sombre et chargé sont les plus difficiles à lire.

## Cartes vues dans un live

Écran `#/live` (lien dans le scanner) : pendant une vente en direct (Whatnot…), la carte montrée est reconnue et s'affiche avec son prix et le nombre d'exemplaires possédés ; les cartes vues restent dans une liste. Rien n'est envoyé, l'analyse se fait sur l'appareil, et le site n'agit jamais sur Whatnot : il ne lit que l'image que l'on partage.

- **iPad (iPadOS 27) et ordinateur** : « Partager l'écran », le live ouvert à côté du site. **Android** : Chrome ne permet pas aux sites de lire l'écran ; faire une capture du live et la choisir dans l'écran.
- **Android, en direct** : l'application *Carnet Live* (`android/`), à installer depuis les [Releases](https://github.com/cacordina/pricetracker/releases/latest). Elle lit, après accord, tout l'écran ou (Android 14) la seule application choisie, et affiche une bulle par-dessus Whatnot ; un bouton rond, en bas à droite, la lance et l'arrête, et l'étoile de la bulle ajoute la carte affichée aux envies. La bulle prend la largeur du téléphone et donne le prix Cardmarket, le prix TCGplayer converti en euros et leurs courbes sur 30 jours. Elle ne reconnaît rien elle-même : la bulle est la page `#/bulle` du site, à qui elle donne l'image de l'écran ; la reconnaissance se met donc à jour avec le site, sans réinstaller. Construite, essayée dans un émulateur (`android/tools/emulator.mjs`) et publiée par *Application Android*, seulement quand son code ou ses réglages changent (`android/app`, fichiers Gradle) ; elle propose les nouvelles versions à l'ouverture (`Update.java`) et donne aussi au scanner la caméra et le choix d'une photo. Les versions sont signées par une clé gardée, chiffrée, dans la Release *android-signature* ; son mot de passe est le secret `ANDROID_KEY_PASSWORD` du dépôt. Sans lui, chaque version a sa propre clé et il faut retirer l'ancienne avant d'installer la nouvelle.
- **Scanner de l'application** : dans *Carnet Live* (depuis la version 65), l'onglet Scanner ouvre un écran où l'application pilote elle-même la caméra (`Lens.java`, rouverte seule si elle est coupée ou muette) et montre l'aperçu sur tout l'écran ; la page `#/natif` (`site/views/natif.js`), dans un panneau en bas, lui demande les images et reconnaît la carte comme le scanner du site. Chaque carte montrée rejoint, sans rien toucher, une bande avec son prix, où elle s'ajoute à la collection ou se retire ; la flèche ouvre le récapitulatif (nombre, total, corrections, « Tout ajouter »), qui est la pile de la rafale du site (`site/views/pile.js`). *Choisir une photo* ouvre `#/scan/photo`, sans caméra. Le navigateur et l'iPad gardent le scanner du site. *Diagnostic* donne le temps mis par les 200 dernières cartes (`site/lib/scan-times.js`).
- **Calculs dans l'application** : dans *Carnet Live*, le détecteur de cartes et le modèle tournent dans l'application (`Brain.java`, ONNX Runtime, plusieurs cœurs) pour la bulle, le live et le scanner ; `site/lib/native.js` fait le lien. Le reste de la reconnaissance est celui du site. Si l'application ne peut pas, la page calcule elle-même, et *Diagnostic* dit pourquoi.
- **Renfort du scanner** : quand rien n'est reconnu depuis 0,2 s, le détecteur du live cherche la carte par ses coins (`site/lib/spotter.js`) : utile pour une carte tenue à la main ou en pochette. Mesure : `scripts/measure-deep.mjs`, option `deep` de `fingerprints.yml`.
- La carte est trouvée toute seule, même tenue de travers et en partie cachée (`site/lib/live.js`) : le détecteur de coins de CardCorpus (`models/`, `site/lib/detect.js`) la repère, elle est redressée, puis comparée au catalogue par l'empreinte. Si l'empreinte ne tranche pas (reflet, pochette), le modèle CardCorpus du scanner regarde la plus grande carte ; s'il hésite entre des cartes proches, l'empreinte les départage. Une petite carte du décor n'est annoncée que si la grande n'est pas reconnue. *Diagnostic* montre les dernières cartes restées plus de 3 s sans réponse, gardées sur l'appareil. Le passage rapide, le passage fin et le modèle ont chacun leur worker (`site/lib/live-analyzer.js`), donc leur cœur ; le délai affiché à côté de la carte est le temps passé depuis que la carte est à l'écran, avec le nombre d'images regardées. Sur une vidéo de téléphone, le passage rapide saute le haut et le bas de l'image. *Diagnostic*, en bas de l'écran Live, donne le temps mis par les 200 dernières cartes vues en live et celui de chaque étape ; *Tester la vitesse* y compare les moteurs, seuls et ensemble (`site/lib/speed-test.js`), sans rien changer. Le passage fin peut aller sur le processeur graphique (WebGPU, `site/lib/engine.js`), essayé d'office sur Android, au choix ailleurs dans *Diagnostic* ; il remplace alors le passage rapide. Il n'y va qu'après un essai sur une vraie image : même résultat et plus rapide, sinon il reste sur le processeur principal ; *Diagnostic* dit lequel sert. Une carte reconnue qui reste en place, ou un écran sans carte, n'est regardé que de temps en temps tant que l'image change peu, pour ne pas faire chauffer l'appareil. Une carte qui n'est plus à l'écran est marquée « Carte précédente ». Une carte déjà annoncée qui reste visible (pile des cartes vendues, carte exposée en fond) n'est pas réannoncée : elle ne l'est de nouveau (autre exemplaire) qu'après avoir quitté l'écran une dizaine de secondes et être revenue là où le vendeur montre ses cartes, endroit appris pendant le live ; le temps affiché pour une carte n'est plus remis à zéro par une carte du décor ou une main qui la cache un instant. Sur le site, un cadre limite la recherche à la vidéo du live. Mesure : `scripts/measure-live.mjs`, option `live` de *Empreintes des cartes*.
- Seules les cartes japonaises sont au catalogue : une carte française ou anglaise est comparée à sa version japonaise, et c'est le prix japonais qui s'affiche.

## Limites connues

- eBay et Vinted : la fiche carte ouvre la recherche des ventes conclues sur ebay.fr (nom anglais, numéro, « japanese ») et des annonces en cours sur vinted.fr (nom français, numéro). Vinted n'a ni API publique ni historique des ventes.
- eBay : les prix ne sont pas importés : eBay ne donne accès à l'historique des ventes qu'à des partenaires agréés (API Marketplace Insights), et la lecture automatique de ses pages est interdite par ses conditions.
- Les prix sont globaux par carte, sans distinction de langue du vendeur. Le « plus bas » est l'annonce la moins chère, tous états confondus : il peut s'agir d'un exemplaire abîmé.
- L'historique commence à la mise en service.
- La courbe de la collection ne fait entrer une carte qu'à sa date d'achat quand elle est renseignée ; sans date, la carte compte depuis le début de l'historique. La variation affichée au-dessus ne mesure que l'évolution des prix des cartes possédées aujourd'hui, pas les achats.
- Le prix d'achat est un prix par exemplaire : pour plusieurs exemplaires payés différemment, on saisit la moyenne.
