# Spotter

Application web installable pour suivre les avions qu'on vise : radar, mouvements sur 20 aéroports européens, immatriculations enregistrées.

**Démo** : ajouter `?demo` à l'adresse du site (données fictives).

![Écrans sur téléphone](docs/ecrans-mobile.png)
![Écran sur ordinateur](docs/ecran-ordinateur.png)

## Ce qu'elle fait
- **Mes avions** : une liste unique, classable par catégorie (Govjet, Militaire, Bizjet, Civil, Cargo, Autre) et dans l'ordre voulu, avec statut « En vol » en vert, photo, dernier vol et liste de leurs vols d'hier (journée complète) et d'aujourd'hui, départ et arrivée.
- **Radar** ADS-B Exchange intégré : militaires et LADD, tous les avions, ou seulement les avions enregistrés.
- **Notifications** quand un avion suivi décolle (partout dans le monde) ou entre au-dessus de la France métropolitaine ou de la Corse, survols compris.

## Notifications
« Activer les notifications » abonne l'appareil (Web Push) ; l'abonnement est envoyé au robot comme un fichier `abonnements/*.json` à valider dans le dépôt privé `alertes`. Les clés VAPID sont créées au premier passage et gardées dans ce dépôt ; seule la clé publique est publiée. Un abonnement expiré est supprimé.

## Comment ça marche
Site statique, sans serveur. Chaque nuit, `archive.py` lit l'archive quotidienne d'adsb.lol (environ 3,5 Go, lue au fil du téléchargement) et en tire tous les décollages et atterrissages de la veille en Europe de l'Ouest. En journée, une tâche GitHub Actions qui se relance elle-même relève les positions environ toutes les 10 minutes (`collect.py`). Les vols sont publiés par avion dans 256 petits fichiers rangés selon le code transpondeur : l'appli ne télécharge que ceux de ses avions, et la liste des avions suivis reste dans le navigateur.

## Limites
- Vols d'aujourd'hui incomplets (relevés espacés) ; ceux d'hier sont complets pour les avions captés.
- Un avion sans transpondeur actif ou hors couverture est invisible ; l'aéroport est déduit de la trajectoire et peut être faux entre deux terrains proches.
- Pas de programme des vols à venir (lien vers la page FlightRadar24 de l'avion).

## Alertes par e-mail
Un robot vérifie toutes les 3 minutes environ les avions de la liste (dépôt privé `alertes`, sources adsb.lol et adsb.fi), envoie une notification web et garde une issue en historique quand l'un d'eux décolle ou entre en France (frontière Natural Earth, `france.json`).

1. Créer le dépôt **privé** `alertes`, avec un README.
2. Dans l'appli, « Envoyer ma liste au robot » ouvre GitHub avec un fichier `listes/AAAAMMJJTHHMM.txt` déjà rempli : il suffit de valider. Le robot lit toujours le plus récent (à défaut, `liste.txt`).
3. Créer un jeton « fine-grained » limité au dépôt `alertes`, avec Contents et Issues en lecture et écriture.
4. Dans le dépôt de l'appli : Settings > Secrets and variables > Actions, secret `ALERTES_TOKEN`.
5. Dans les réglages de notifications GitHub : recevoir par e-mail ses propres activités.
6. Essai : Actions > Alertes > Run workflow, en cochant « alerte d'essai ».

GitHub suspend les tâches planifiées après 60 jours sans activité sur un dépôt public.

## Sources et crédits
[adsb.lol](https://adsb.lol) (ODbL), [VRS standing data](https://github.com/vradarserver/standing-data), [OurAirports](https://ourairports.com) (domaine public), [adsbdb](https://www.adsbdb.com), [Planespotters.net](https://www.planespotters.net) (radar et photos, crédit affiché), police Barlow (OFL).

## Installation
Settings > Pages > Source : « GitHub Actions », puis lancer le workflow une première fois.
