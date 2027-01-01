# EduManage

Plateforme SaaS de gestion scolaire pour les écoles de la RDC. Quatre espaces (direction, enseignant, parent, élève), données isolées par établissement, utilisable sur un Android d'entrée de gamme avec un réseau instable.

**Pas encore prêt pour de vraies données d'élèves** : lire d'abord « Avant la mise en service » dans [docs/FEUILLE_DE_ROUTE.md](docs/FEUILLE_DE_ROUTE.md).

## Démarrer en local

Il faut Node.js 22.18 ou plus et PostgreSQL 16. Dans le dossier du projet, une commande à la fois :

```bash
npm install
```

```bash
npm run installer
```

```bash
npm run dev
```

`npm run installer` demande le mot de passe du compte `postgres`, sans le garder. Il crée la base, un fichier `.env` avec des mots de passe aléatoires et l'école de démonstration. Il ne remplace jamais un `.env` existant. Si PostgreSQL n'est pas sur le port 5432 : `npm run installer -- --port=5433`.

Ouvrir http://localhost:5173, exactement : avec `127.0.0.1`, la connexion est refusée. Le paiement simulé et la double authentification sont activés par l'installation.

Installation à la main, ou PostgreSQL dans Docker : créer un compte `edumanage_owner` (`LOGIN CREATEROLE`) et une base `edumanage` qui lui appartient, copier `.env.example` en `.env`, le compléter, puis lancer `npm run db:migrate` et `npm run db:seed`.

### Mettre à jour une version précédente

Remplacer les fichiers en gardant son `.env`, puis relancer `npm install` et `npm run db:migrate`. Les données sont conservées. Les montants saisis avant l'arrivée des dollars restent en francs. Dans l'export CSV, « Montant FC » devient « Reçu en FC », à côté de « Reçu en $ ».

Pour ajouter un emploi du temps fictif à une démonstration déjà installée : `npm run db:seed`. Il ne modifie rien d'autre.

### Comptes de démonstration

Code école `institut-horizon`, mot de passe `Demo-Ecole-2026`. Toutes les données sont fictives, y compris le taux du dollar, et leur création est refusée en production.

| Espace | Identifiant | Personne |
| --- | --- | --- |
| Direction | 0810000001 | Patrick Kabongo |
| Enseignant (aussi parent) | 0810000002 | Joseph Kalala |
| Parent de deux enfants | 0810000010 | Madame Kabeya |
| Élève | elv-0001 | Sarah Kabeya |

Une seconde école, `cs-lumiere` (0820000001), sert à constater l'isolation.

## Vérifier

| Commande | Contenu |
| --- | --- |
| `npm run lint` et `npm run typecheck` | Qualité du code |
| `npm test` | Tests de l'API sur un vrai PostgreSQL, et de l'interface |
| `npm run build` | Construction |
| `npm run test:e2e` | Parcours dans un navigateur, sur une base jetable, après `npm run build` |

Les tests de l'API utilisent `TEST_DATABASE_ADMIN_URL` (par défaut `postgres://edumanage_owner@localhost:5544/postgres`), un compte autorisé à créer des bases. Les parcours demandent Playwright : `npm install --no-save playwright && npx playwright install chromium`.

## Fonctionnalités

| Écran du prototype | Aujourd'hui |
| --- | --- |
| Vue générale | Mêmes cartes, graphique et actions rapides, calculés sur les vraies données ; guide de mise en route pour une école neuve |
| Élèves : liste, recherche, ajout | Dossier complet, filtres, import CSV, changement de classe, archivage, export et anonymisation |
| Enseignants | Comptes, rôles multiples, matières, congés, liens d'accès, anonymisation |
| Classes | Cycles, options, titulaires, capacité, cours et maxima |
| Emploi du temps (nouveau) | Heures par cycle, semaine de chaque classe, enseignant jamais à deux endroits, brouillon puis publication, impression ; lisible hors connexion par les enseignants et les familles |
| Présences | Appel par classe, motifs, historique, saisie hors connexion et gestion des conflits |
| Notes & bulletins | Évaluations, brouillon puis publication, places et pourcentages, bulletins figés et imprimables |
| Frais scolaires | Frais en francs ou en dollars, factures, remises, caisse, taux de l'école et conversion, reçus numérotés, annulations motivées, export CSV |
| Communication | Annonces ciblées, agenda, messagerie |
| Espace parent | Plusieurs enfants, résultats, présences, frais, reçus, demande de rattachement vérifiée |
| Sélecteur de rôle | Vrais rôles : une personne passe d'un espace à l'autre |
| Aide, « contacter le support » | Page d'aide ; aucun service de support n'est encore branché |

S'ajoutent l'espace élève, l'inscription d'une école, la double authentification, le journal d'audit et les notifications dans l'application.

## Ce qui n'est pas réel

- **Mobile Money** : simulateur uniquement, refusé en production. Aucun opérateur n'est connecté. Voir [docs/MOBILE_MONEY.md](docs/MOBILE_MONEY.md).
- **SMS et WhatsApp** : non connectés. Les liens d'accès sont transmis par l'école.
- **Notifications sur téléphone** : codées et testées côté serveur, jamais vérifiées sur un vrai téléphone.

## Documentation

- [Architecture et décisions](docs/ARCHITECTURE.md)
- [Mise en production, sauvegardes, incidents](docs/EXPLOITATION.md)
- [Brancher Mobile Money](docs/MOBILE_MONEY.md)
- [Avant la mise en service et suite](docs/FEUILLE_DE_ROUTE.md)
- [Prototype d'origine](docs/prototype-original)
