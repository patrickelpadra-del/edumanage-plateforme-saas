import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { explainCrashes } from './startup.js';

explainCrashes();

// En développement, charge le fichier .env placé à la racine du dépôt.
const file = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(file)) process.loadEnvFile(file);

export function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Variable d'environnement manquante : ${name}. Pour une première installation, lancez « npm run installer ».`);
    process.exit(1);
  }
  return value;
}
