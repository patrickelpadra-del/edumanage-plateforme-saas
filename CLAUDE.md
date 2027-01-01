# Instructions pour Claude Code — EduManage

Tu travailles sur EduManage, une plateforme SaaS de gestion scolaire destinée d'abord aux écoles de Kinshasa, RDC. L'interface doit rester en français, être simple sur smartphone Android d'entrée de gamme, et fonctionner avec une connectivité instable.

## Avant de coder
1. Inspecte le dépôt et lance le prototype existant.
2. Propose un plan en petites étapes et signale les décisions d'architecture.
3. Ne prétends jamais qu'une intégration de paiement, SMS, WhatsApp ou notification est réelle si elle n'est pas connectée et testée.

## Objectif produit
Quatre rôles distincts : administrateur/direction, enseignant, parent et élève. Un établissement ne doit jamais accéder aux données d'un autre établissement.

## Priorités d'évolution
1. Remplacer les données de démonstration par une API et PostgreSQL.
2. Mettre en place une authentification sécurisée et un contrôle d'accès côté serveur (RBAC), avec isolation stricte par établissement.
3. Créer les modèles : School, User, Student, Parent, Teacher, Class, Enrollment, Attendance, Subject, Assessment, Grade, Invoice, Payment, Message, AuditLog.
4. Ajouter les relations parent-enfant vérifiées et permettre à un parent de suivre plusieurs enfants.
5. Ajouter l'appel, l'encodage des notes, la génération de bulletins et le suivi des frais.
6. Prévoir un mode hors connexion limité et une synchronisation explicite avec gestion des conflits.
7. Ajouter tests unitaires, tests d'intégration et tests d'autorisation multi-écoles.
8. Préparer l'intégration des paiements Mobile Money via des prestataires disposant d'API officielles. Vérifier les transactions côté serveur par callback signé ou interrogation serveur-à-serveur. Ne jamais valider un paiement sur capture d'écran.

## Exigences de sécurité et de confidentialité
- Ne jamais exposer les secrets dans le navigateur ou le dépôt.
- Valider toutes les entrées côté serveur.
- Appliquer le principe du moindre privilège.
- Chiffrer les communications en transit et protéger les sauvegardes.
- Journaliser les opérations sensibles sans enregistrer de mots de passe ni de données excessives.
- Prévoir consentement, gestion des accès parentaux, rétention et suppression des données selon les obligations applicables en RDC.
- Ne pas bloquer automatiquement l'accès pédagogique d'un enfant pour une dette sans validation juridique et politique explicite de l'établissement.

## Qualité
- Garder une interface responsive et accessible.
- Afficher les montants en FC avec formatage cohérent.
- Prévoir les états vide, chargement, erreur et succès.
- Ne pas inventer de données réelles ni de confirmations de paiement.
- Documenter les variables d'environnement dans `.env.example` sans vraies clés.
- Faire tourner lint, tests et build avant de déclarer une tâche terminée.

## Première tâche suggérée
Transforme progressivement ce prototype en application full-stack. Commence par proposer une architecture et un schéma de données PostgreSQL avec migrations, puis implémente l'authentification et l'isolation multi-établissements avant d'ajouter les fonctionnalités métier. Ne supprime pas les écrans existants sans fournir leur équivalent.
