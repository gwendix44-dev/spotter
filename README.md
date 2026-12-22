# Spotter

Application web installable pour suivre les avions qu'on vise : radar, mouvements sur 20 aéroports européens, immatriculations enregistrées.

**Démo** : ajouter `?demo` à l'adresse du site (données fictives).

![Écrans sur téléphone](docs/ecrans-mobile.png)
![Écran sur ordinateur](docs/ecran-ordinateur.png)

## Ce qu'elle fait
- **Aéroports** : « Hier », la journée complète reconstituée chaque nuit depuis l'archive ADS-B d'adsb.lol (tous les avions captés, privés et militaires compris) ; « Aujourd'hui », les décollages, atterrissages et avions vus au sol relevés en cours de journée, pour tous les aéroports d'Europe de l'Ouest captés par les récepteurs. Filtres par compagnie, modèle, provenance ou destination, catégorie (militaires, LADD, vols privés, nouveaux venus) et avions enregistrés, plus une recherche libre.
- **Radar** Planespotters intégré : militaires et LADD, tous les avions, ou seulement les avions enregistrés.
- **Mes avions** : favoris et avions surveillés, avec photo, dernier passage et alertes par e-mail.

## Comment ça marche
Site statique, sans serveur. Chaque nuit, `archive.py` lit l'archive quotidienne d'adsb.lol (environ 3,5 Go, lue au fil du téléchargement) et en tire tous les décollages et atterrissages de la veille. En journée, une tâche GitHub Actions qui se relance elle-même relève environ toutes les 10 minutes les positions de 10 zones de 250 milles nautiques (adsb.lol). D'un relevé à l'autre, l'état de chaque avion (au sol, en montée, en descente, disparu) date ses mouvements. Les trajets viennent des données VRS, les aéroports et pistes d'OurAirports. Les immatriculations enregistrées restent dans le navigateur.

## Limites
- « Aujourd'hui » est incomplet (relevés espacés) ; « Hier » est complet pour les avions captés.
- Mouvements observés seulement : pas de vols programmés à venir (liens vers FlightRadar24 et FlightAware pour ça).
- Un avion sans transpondeur actif ou hors couverture est invisible ; un mouvement bref entre deux relevés peut manquer.
- L'aéroport d'un mouvement est déduit de la trajectoire et peut être faux entre deux aéroports proches.
- Sans clé, adsb.lol accepte 500 requêtes par jour et par adresse : un secret facultatif `ADSB_LOL_KEY` augmente cette limite.

## Alertes par e-mail
Un robot vérifie environ toutes les 10 minutes les avions de `liste.txt` (dépôt privé `alertes`) et ouvre une issue quand l'un d'eux est en vol ou approche un aéroport suivi. GitHub envoie l'e-mail.

1. Créer le dépôt **privé** `alertes`, avec un README.
2. Y créer `liste.txt` : une immatriculation par ligne (bouton « Copier ma liste » dans l'appli).
3. Créer un jeton « fine-grained » limité au dépôt `alertes`, avec Contents et Issues en lecture et écriture.
4. Dans le dépôt de l'appli : Settings > Secrets and variables > Actions, secret `ALERTES_TOKEN`.
5. Dans les réglages de notifications GitHub : recevoir par e-mail ses propres activités.
6. Essai : Actions > Alertes > Run workflow, en cochant « alerte d'essai ».

Facultatif : `aeroports.txt` (codes OACI) limite les aéroports d'approche. GitHub suspend les tâches planifiées après 60 jours sans activité sur un dépôt public.

## Sources et crédits
[adsb.lol](https://adsb.lol) (ODbL), [VRS standing data](https://github.com/vradarserver/standing-data), [OurAirports](https://ourairports.com) (domaine public), [adsbdb](https://www.adsbdb.com), [Planespotters.net](https://www.planespotters.net) (radar et photos, crédit affiché), police Barlow (OFL).

## Installation
Settings > Pages > Source : « GitHub Actions », puis lancer le workflow une première fois.
