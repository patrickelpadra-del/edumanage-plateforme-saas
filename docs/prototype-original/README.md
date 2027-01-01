# EduManage — prototype MVP

Prototype front-end de gestion scolaire en français, conçu pour être repris et étendu avec Claude Code.

## Prérequis
- Node.js 20 ou plus récent
- npm

## Lancer le projet
```bash
npm install
npm run dev
```
Ouvrir l'adresse locale affichée par Vite (généralement http://localhost:5173).

## Construire la version de production
```bash
npm run build
npm run preview
```

## Fonctionnalités présentes
- Tableau de bord d'administration
- Navigation entre les modules élèves, enseignants, classes, présences, notes, finances et communication
- Recherche locale et ajout d'élève de démonstration
- Mode de démonstration Administration / Parent
- Interface responsive

## Limites importantes
Ce dépôt est un prototype front-end. Les chiffres, élèves, notifications et paiements sont fictifs. Les données d'ajout sont conservées uniquement en mémoire et disparaissent au rechargement. Il n'y a pas encore d'authentification, de serveur, de base de données, de sauvegardes, de contrôle d'accès ni de paiement Mobile Money. Ne pas utiliser avec de vraies données d'élèves avant d'avoir ajouté ces protections.

## Consignes de développement pour Claude Code
Voir `CLAUDE.md` pour le plan d'évolution recommandé.
