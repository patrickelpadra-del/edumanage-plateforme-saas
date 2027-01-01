# Architecture technique — EduManage

Ce document décrit l'architecture retenue, les décisions structurantes et leurs raisons.
Il est mis à jour quand une décision change.

## 1. Constat sur le prototype

| Constat (vérifié en l'exécutant) | Conséquence |
| --- | --- |
| Aucune donnée persistée, aucun serveur | API + PostgreSQL |
| Un nom d'élève contenant du HTML exécute du JavaScript (`innerHTML`) | Rendu par composants avec échappement automatique + CSP stricte |
| Sur mobile, 1 entrée de menu visible sur 8 : navigation impossible | Barre d'onglets et tiroir de navigation |
| Le sélecteur de rôle disparaît dès qu'on change de page | Rôles réels, portés par la session |
| Textes de 8 à 10 px | Taille de base 15 px, contrastes relevés |
| Polices chargées depuis Google Fonts | Polices auto-hébergées (débit, confidentialité, hors connexion) |

L'identité visuelle (bleu nuit, bleu primaire, cartes, structure des écrans) est conservée.
Le prototype d'origine reste consultable dans `docs/prototype-original`.

## 2. Vue d'ensemble

```
 Smartphone / PC                          Serveur (un seul conteneur)               PostgreSQL 16
┌──────────────────────┐   HTTPS   ┌──────────────────────────────────┐   ┌───────────────────────────┐
│ PWA Preact           │ ────────► │ Fastify                          │   │ rôle « owner » : migrations│
│  · 4 espaces         │  cookie   │  1. en-têtes, limites, anti-CSRF │   │ rôle « app »   : exécution │
│  · file hors ligne   │ HttpOnly  │  2. session → utilisateur + rôle │   │   soumis à la RLS          │
│    (IndexedDB)       │ ◄──────── │  3. contrôle du rôle par route   │──►│   school_id = app.school_id│
│  · service worker    │           │  4. transaction par requête      │   │   clés étrangères composées│
└──────────────────────┘           │  5. contrôle d'accès à l'élève   │   └───────────────────────────┘
                                   │  6. journal d'audit              │
                                   └───────┬──────────────────▲───────┘
                                           │ interrogation    │ callback signé
                                           ▼ serveur-serveur  │
                                   ┌──────────────────────────────────┐
                                   │ Prestataire Mobile Money         │
                                   │ (interface ; simulateur en dev)  │
                                   └──────────────────────────────────┘
```

Monorepo npm : `apps/api` (API, migrations, outils d'exploitation), `apps/web` (interface).
En production l'API sert aussi l'interface compilée : une seule origine, donc des cookies stricts et pas de CORS.

## 3. Décisions d'architecture

**D1 — Preact + TypeScript + Vite.** Même modèle que React, donc facile à reprendre par une équipe locale, pour environ 5 Ko au lieu de 60. C'est déterminant sur un Android d'entrée de gamme en 3G.

**D2 — Fastify + SQL explicite, sans ORM.** L'isolation repose sur la Row-Level Security et sur `set_config` dans chaque transaction. Un ORM masquerait ce point critique. Les migrations sont des fichiers SQL numérotés, avec somme de contrôle.

**D3 — Isolation multi-établissements en trois couches indépendantes.**
1. *Application* : l'établissement vient toujours de la session, jamais de la requête.
2. *PostgreSQL RLS* : le rôle applicatif ne voit que les lignes de l'établissement courant. Sans contexte, il ne voit rien.
3. *Clés étrangères composées* `(school_id, id)` : une ligne ne peut pas référencer une ligne d'un autre établissement, même en cas de bogue.

**D4 — Comptes propres à chaque établissement.** On se connecte avec code école + téléphone/e-mail/matricule + mot de passe. Un compte global par numéro de téléphone permettrait à l'administrateur d'une école A de créer un compte au numéro d'un parent, puis d'accéder aux données de ce parent dans une école B. Tant que les numéros ne sont pas vérifiés par code SMS, l'isolation prime. Un parent ayant des enfants dans deux écoles a donc deux comptes ; dans une même école, il suit tous ses enfants depuis un seul.

**D5 — Sessions opaques côté serveur, pas de JWT.** Jeton aléatoire de 256 bits en cookie `HttpOnly`, `Secure`, `SameSite=Lax` ; seule son empreinte SHA-256 est stockée. Une session est révocable immédiatement (téléphone perdu, départ d'un agent).

**D6 — Un utilisateur peut cumuler des rôles, un seul est actif à la fois.** Un enseignant est souvent aussi parent. La session porte un rôle actif : c'est la version réelle du sélecteur de rôle du prototype.

**D7 — Activation par lien à usage unique.** Aucun mot de passe n'est choisi ni vu par la direction. Le lien (7 jours) est remis à la personne par le canal de l'école. Le jeton est dans le fragment `#` de l'URL : il n'apparaît ni dans les journaux serveur ni dans l'en-tête `Referer`.

**D8 — Montants entiers (`bigint`), avec leur monnaie.** Francs congolais, ou cents de dollar (voir D17). Jamais de nombres flottants en base. Le solde est toujours calculé (factures − paiements confirmés), jamais stocké.

**D9 — Un paiement ne se modifie ni ne se supprime.** Il change d'état (`en_attente` → `confirme` / `echoue` / `expire`, `confirme` → `annule` avec motif). Une clé d'idempotence empêche les doublons quand le réseau coupe au milieu d'un envoi.

**D10 — Mobile Money : aucune confirmation sans preuve serveur.** Un callback signé déclenche une interrogation du prestataire ; seul le résultat de cette interrogation confirme le paiement, après contrôle du montant et de la devise. Le simulateur est refusé en production et ses paiements sont marqués « simulation ».

**D11 — Bulletins figés à la publication.** Publier enregistre une copie du bulletin et verrouille les notes de la période. Corriger suppose de retirer la publication, opération journalisée.

**D12 — Hors connexion limité et explicite.** Les écrans déjà consultés restent lisibles, avec la date des données. Seul l'appel peut être saisi hors ligne. Chaque feuille d'appel a un numéro de version : si quelqu'un d'autre l'a modifiée entre-temps, l'utilisateur choisit quelle version garder. Rien n'est écrasé en silence. Les paiements ne sont jamais mis en file.

**D13 — Choix de protection des mineurs.**
- Une dette ne bloque jamais l'accès aux notes, présences ou bulletins. Aucun mécanisme de blocage n'existe dans le code.
- L'espace élève n'affiche pas la situation financière de la famille.
- Pas de messagerie privée adulte ↔ élève.
- Un parent ne voit un enfant que si la direction a vérifié le lien de parenté.

**D14 — Console d'exploitation en ligne de commande.** Créer, suspendre ou réactiver un établissement se fait par `npm run ops`, avec l'accès « owner ». Il n'existe aucun « super-administrateur » web capable de lire toutes les écoles.

**D15 — Second facteur par application, pas par SMS.** Codes RFC 6238, gratuits et utilisables sans réseau. Le secret est chiffré (AES-256-GCM) avec `MFA_SECRET_KEY`, gardée hors de la base. Un code ne sert qu'une fois et les échecs comptent avec ceux de la connexion. Un lien d'accès remplace le mot de passe, jamais le second facteur. Si la clé manque, les comptes protégés restent fermés.

**D16 — Anonymiser plutôt que supprimer.** Effacer une ligne casserait la comptabilité et les bulletins. L'identité, les coordonnées, les accès et le nom du payeur sont effacés ; montants, reçus et notes restent. Un test cherche le nom effacé dans toutes les colonnes de toutes les tables.

**D17 — Deux monnaies, jamais additionnées.** Un frais, une facture et un paiement portent leur monnaie ; chaque élève a un solde en francs et un solde en dollars.
- *Taux* : fixé par la direction, daté, historisé, propre à l'école. Il n'est jamais récupéré ailleurs. Un écart de plus de 20 % avec le précédent demande une confirmation.
- *Paiement dans l'autre monnaie* : on garde le montant remis, le montant porté au compte et le taux. Changer le taux ne modifie aucun paiement passé. Une contrainte de la base refait le calcul et refuse tout écart.
- *Écran périmé* : le paiement envoie le taux affiché. S'il a changé, rien n'est enregistré et l'écran se met à jour.
- *Arrondi* : à la caisse seulement, on accepte jusqu'à 500 FC ou 1 $ au-dessus du solde, faute de petite monnaie. L'excédent devient une avance visible sur le reçu.
- *Cloisonnement* : une clé étrangère sur la monnaie empêche un paiement en francs de régler une facture en dollars sans conversion.

**D18 — Un emploi du temps sans conflit, garanti par la base.** Chaque cycle a ses propres heures ; une classe place ses cours dessus, du lundi au samedi.
- *Conflits* : deux contraintes d'exclusion PostgreSQL (extension `btree_gist`) refusent deux cours simultanés pour une classe ou un enseignant, même quand les heures de deux cycles se chevauchent sans coïncider. Le serveur cherche d'abord le conflit pour le nommer ; la base tranche si deux personnes enregistrent au même instant.
- *Cohérence* : l'enseignant et les heures viennent du cours et de la grille. Ils sont recopiés dans `lessons` pour être comparables, et des clés étrangères composées les font suivre à chaque changement.
- *Salle* : texte libre, simple avertissement. Deux classes peuvent partager un terrain de sport.
- *Publication* : un brouillon n'est visible que de la direction. Après publication, un changement est visible aussitôt, mais les familles ne sont prévenues que si la direction l'annonce.

**D19 — La limite de débit protège l'API, pas les fichiers publics.** Avant connexion, on compte par adresse IP, et une école ou un opérateur mobile en partage une seule entre de nombreux téléphones. Une première ouverture demande 34 fichiers et 2 appels d'API : compter les fichiers bloquait l'application dès le neuvième appareil par minute.

## 4. Matrice des droits

| Ressource | Direction | Enseignant | Parent | Élève |
| --- | --- | --- | --- | --- |
| Paramètres, années, classes, matières | gestion | ses classes (lecture) | — | — |
| Comptes et liens de parenté | gestion | — | demander un rattachement | — |
| Dossier élève | tous | élèves de ses classes | ses enfants vérifiés | lui-même |
| Appel | toutes classes | ses classes | lecture (ses enfants) | lecture (soi) |
| Évaluations et notes | toutes | ses cours | notes publiées | notes publiées |
| Bulletins | publier, retirer | consulter ses classes | bulletins publiés | bulletins publiés |
| Frais, paiements, reçus, taux du dollar | gestion | — | ses enfants | — |
| Emploi du temps | gestion | sa semaine et ses classes, si publié | ses enfants, si publié | sa classe, si publié |
| Annonces et agenda | gestion | ses classes | lecture | lecture |
| Messagerie | oui | oui | oui | — |
| Journal d'audit | lecture | — | — | — |

Règle par défaut : une route sans rôle déclaré est refusée au démarrage du serveur.

## 5. Modèle de données

```
School ─┬─ User ── UserRole ── Session / AccessToken / PushSubscription
        │    ├─ Teacher (profil)      └─ Notification
        │    └─ Parent  (profil) ──┐
        ├─ AcademicYear ── GradingPeriod, TimetableSlot (heures par cycle)
        │        └─ Class ── ClassSubject ── Subject
        │              │          └─ Assessment ── Grade
        │              ├─ Lesson (jour, heure, salle) ── ClassSubject, TimetableSlot
        │              ├─ Enrollment ── Student ── StudentGuardian ─┘
        │              ├─ AttendanceSheet ── AttendanceRecord
        │              └─ ReportPublication ── ReportCard (copie figée)
        ├─ Fee ── Invoice ── PaymentAllocation ── Payment ── PaymentEvent
        ├─ ExchangeRate (ajout seul)
        ├─ Announcement, Event, Conversation ── Message
        └─ AuditLog (ajout seul)
```

Adapté au système congolais : secondaire en 2 semestres (2 périodes + examen chacun), primaire en 3 trimestres (2 périodes + examen), maxima par branche, examen comptant double, pourcentage et place.

## 6. Sécurité

| Risque | Mesure |
| --- | --- |
| Vol de mots de passe | Argon2id ; longueur minimale 10 ; refus des mots de passe évidents |
| Force brute | Verrouillage progressif du compte + limite de débit |
| Énumération de comptes | Même message et même durée, que le compte existe ou non |
| XSS | Échappement par composants, CSP sans aucun `unsafe-inline`, injection de HTML interdite par le lint |
| CSRF | `SameSite=Lax` + en-tête obligatoire + contrôle de l'origine |
| Injection SQL | Requêtes paramétrées exclusivement |
| Fuite entre écoles | D3, avec tests dédiés |
| Fuite dans les journaux | Cookies, corps et jetons exclus des journaux |
| Altération de l'audit | Le rôle applicatif n'a ni `UPDATE` ni `DELETE` sur le journal |

## 7. Étapes réalisées

| Étape | Vérifiée par |
| --- | --- |
| 1. Socle : schéma, migrations, isolation | tests `isolation`, `authorization` |
| 2. Authentification, sessions, rôles, activation | tests `auth`, parcours « inscription », « changement d'espace » |
| 3. Années, classes, matières, élèves, familles, enseignants | tests `school`, parcours « élèves et familles », « import » |
| 4. Appel, avec versions | tests `pedagogy`, `outbox`, parcours « appel hors connexion et conflit » |
| 5. Évaluations, notes, bulletins | tests `pedagogy`, parcours « notes et bulletins » |
| 6. Frais, paiements, reçus, Mobile Money simulé | tests `finance`, parcours « caisse », « mobile money simulé » |
| 7. Annonces, agenda, messagerie, notifications | tests `communication`, parcours « messages » |
| 8. Interface des quatre espaces, hors connexion | parcours « petit écran », « consultation hors connexion » |
| 9. Conteneur, HTTPS, sauvegardes | pile Docker démarrée et restauration comparée à l'original (voir `EXPLOITATION.md`) |
| 10. Double authentification, anonymisation des comptes | tests `mfa`, `privacy`, parcours « double authentification et effacement » |
| 11. Frais en dollars, taux de l'école, conversion | tests `currency`, `money`, parcours « frais en dollars » |
| 12. Emploi du temps, conflits, publication | tests `timetable`, `limits`, parcours « emploi du temps » |

Le reste à faire est dans `FEUILLE_DE_ROUTE.md`.
