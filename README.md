# Spotter

Application web installable pour suivre les avions qu'on vise : radar, mouvements sur 20 aéroports européens, immatriculations enregistrées.

**Démo** : ajouter `?demo` à l'adresse du site (données fictives).

![Écrans sur téléphone](docs/ecrans-mobile.png)
![Écran sur ordinateur](docs/ecran-ordinateur.png)

## Ce qu'elle fait
- Radar Planespotters intégré : militaires et LADD, tous, ou seulement les avions enregistrés.
- Arrivées, départs et avions au sol, filtrés par compagnie, type, provenance ou catégorie.
- Favoris et avions surveillés, avec photo et dernier passage.

## Alertes par e-mail
Un robot vérifie environ toutes les 10 minutes les avions de `liste.txt` (dépôt privé `alertes`) et ouvre une issue quand l'un d'eux est en vol ou approche un aéroport suivi. GitHub envoie l'e-mail.

1. Créer le dépôt **privé** `alertes`, avec un README.
2. Y créer `liste.txt` : une immatriculation par ligne (bouton « Copier ma liste » dans l'appli).
3. Créer un jeton « fine-grained » limité au dépôt `alertes`, avec Contents et Issues en lecture et écriture.
4. Dans le dépôt de l'appli : Settings > Secrets and variables > Actions, secret `ALERTES_TOKEN`.
5. Dans les réglages de notifications GitHub : recevoir par e-mail ses propres activités.
6. Essai : Actions > Alertes > Run workflow, en cochant « alerte d'essai ».

Facultatif : `aeroports.txt` (codes OACI) limite les aéroports d'approche. GitHub suspend les tâches planifiées après 60 jours sans activité sur un dépôt public.

## Comment ça marche
Site statique sans serveur ni compte. Une tâche GitHub Actions relève les positions (environ toutes les 10 minutes, souvent davantage), garde 24 h d'historique et republie le site. Les immatriculations enregistrées restent dans le navigateur.

## Limites
Relevés ponctuels : un mouvement bref peut manquer. Un avion qui n'émet pas ou hors couverture est invisible. Trajets et compagnies partiels.

## Sources et crédits
[adsb.lol](https://adsb.lol) (ODbL), [adsbdb](https://www.adsbdb.com), [Planespotters.net](https://www.planespotters.net) (radar et photos, crédit affiché), police Barlow (OFL).

## Installation
Settings > Pages > Source : « GitHub Actions », puis lancer le workflow une première fois.
