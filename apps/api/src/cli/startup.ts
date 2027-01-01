/** Pannes de démarrage courantes, expliquées à la personne qui installe. Ne reprend jamais les adresses ni les mots de passe. */
export function explain(error: unknown): string | undefined {
  const { code, message = '' } = (error ?? {}) as { code?: string; message?: string };
  if (message.startsWith('Configuration invalide')) return `${message}\n\nPour une première installation, lancez « npm run installer ».`;
  switch (code) {
    case 'ECONNREFUSED':
      return 'PostgreSQL ne répond pas. Démarrez-le, puis vérifiez son adresse et son port dans .env (5432 en général).';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return "L'adresse du serveur PostgreSQL indiquée dans .env est introuvable. Sur votre ordinateur, c'est « localhost ».";
    case 'ERR_INVALID_URL':
      return 'Une adresse PostgreSQL de .env est mal écrite. Dans le mot de passe, évitez les caractères @ : / # ? et %.';
    case '28P01':
    case '28000':
      return 'PostgreSQL refuse le nom ou le mot de passe. Dans .env, remplacez les deux CHANGER par vos mots de passe, puis relancez « npm run db:migrate ».';
    case '3D000':
      return "La base de données indiquée dans .env n'existe pas. Créez-la dans PostgreSQL, avec edumanage_owner pour propriétaire.";
    case '42501':
      return "Le compte PostgreSQL de DATABASE_ADMIN_URL n'a pas assez de droits. Il doit posséder la base et pouvoir créer un rôle.";
    case '42P01':
      return 'La base est vide. Lancez « npm run db:migrate ».';
    case 'EADDRINUSE':
      return "Le port est déjà utilisé, sans doute par une autre fenêtre où EduManage tourne. Fermez-la, puis relancez.";
    default:
      return undefined;
  }
}

/** Remplace la trace technique par l'explication quand la panne est connue. Le code de sortie reste 1. */
export function explainCrashes(): void {
  process.on('uncaughtException', (error) => {
    const text = explain(error);
    console.error(text ? `\n${text}\n` : error);
    process.exit(1);
  });
}
