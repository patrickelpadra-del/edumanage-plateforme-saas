# Brancher Mobile Money

**État : aucun prestataire réel n'est connecté.** Seul un simulateur existe, pour le développement. Il est refusé en production et ses reçus portent la mention « SIMULATION ».

## Ce qui est prêt

1. Le parent choisit l'opérateur, le numéro, la monnaie et le montant. Des frais en dollars peuvent être débités en francs au taux de l'école, figé à ce moment-là. Le paiement est créé « en attente ».
2. Le serveur demande le débit au prestataire avec une référence unique.
3. Le prestataire prévient `POST /api/webhooks/payments/<nom>`. La signature est vérifiée.
4. Ce message ne confirme rien : il déclenche une **interrogation de serveur à serveur**. Le paiement n'est confirmé que si elle répond « réussi » avec le bon montant et la bonne devise.
5. Sans message, une tâche interroge régulièrement les paiements en attente, puis les fait expirer.

Un renvoi du formulaire, un message en double ou deux messages simultanés ne créent qu'un seul reçu. Aucun écran ne permet de valider un paiement Mobile Money à la main.

## Ce qu'il faut obtenir

Un contrat marchand avec un opérateur ou un agrégateur agréé en RDC, puis de sa part :

- la documentation de son API et un environnement de test ;
- des identifiants de test et de production distincts ;
- la méthode de signature des messages, ou à défaut ses adresses IP ;
- une API d'interrogation d'une transaction par **notre** référence, sans laquelle rien ne peut être confirmé ;
- la garantie qu'une même référence ne débite jamais deux fois ;
- les monnaies acceptées (francs, dollars) et la façon d'écrire les montants ;
- les frais, plafonds, délais de versement et règles de remboursement.

À décider aussi : l'argent arrive-t-il directement sur le compte de chaque école ? Si EduManage encaisse pour le compte des écoles, l'activité peut relever d'un agrément de la Banque centrale du Congo. À faire vérifier par un juriste avant de signer.

## Ce qu'il faut coder

1. Créer `apps/api/src/payments/<nom>.ts` avec les trois méthodes de `PaymentProvider` : `initiate`, `fetchStatus`, `readWebhook`. Prendre `simulator.ts` pour modèle. EduManage compte les dollars en **cents** : convertir si le prestataire attend des dollars.
2. L'ajouter à `createProvider` et à `PAYMENT_PROVIDER` dans `core/config.ts`, avec ses secrets dans `.env.example` (sans valeur).
3. Si chaque école a son propre compte marchand, ajouter une table de comptes par école, avec les secrets chiffrés.
4. Rejouer les tests de `finance.test.ts` sur l'environnement du prestataire : succès, refus, délai dépassé, montant différent, francs à la place de dollars, message en double, signature fausse.
5. Faire un paiement réel de faible montant avec chaque opérateur, et le rapprocher du relevé du prestataire, avant d'ouvrir aux parents.

Un seul prestataire est actif à la fois pour toute la plateforme.
