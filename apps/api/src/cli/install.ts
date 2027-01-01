import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { explainCrashes } from './startup.js';

// Première installation sur un ordinateur, pour essayer EduManage : base, fichier .env, tables et école de démonstration.
// Pour un vrai serveur, suivre docs/EXPLOITATION.md.
explainCrashes();
const ROOT = new URL('../../../../', import.meta.url);
const envFile = fileURLToPath(new URL('.env', ROOT));
// PowerShell retire parfois le « -- » : npm transmet alors l'option par npm_config_port.
const { values } = parseArgs({ options: { port: { type: 'string', default: process.env.npm_config_port || '5432' } } });
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Port invalide.');
const stop = (text: string): never => { console.error(`\n${text}\n`); process.exit(1); };

/** Pose une question. Une réponse secrète n'est ni affichée ni enregistrée. */
function ask(question: string, secret = false): Promise<string> {
  process.stdout.write(question);
  const output = secret ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  return new Promise((resolve) => {
    let answer = '';
    rl.once('line', (line) => { answer = line; rl.close(); });
    rl.once('SIGINT', () => stop('Installation interrompue.'));
    rl.once('close', () => { if (secret) process.stdout.write('\n'); resolve(answer.trim()); });
  });
}

async function connect(): Promise<pg.Client> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const password = await ask("Mot de passe choisi pendant l'installation de PostgreSQL (rien ne s'affiche quand vous tapez) : ", true);
    const client = new pg.Client({ host: 'localhost', port, user: 'postgres', password, database: 'postgres' });
    try {
      await client.connect();
      return client;
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === 'ECONNREFUSED') stop(`PostgreSQL ne répond pas sur le port ${port}.\nVérifiez qu'il est installé et démarré. Sous Windows : touche Windows, « Services », postgresql-x64-16, « Démarrer ».\nS'il utilise un autre port, par exemple 5433 : npm run installer -- --port=5433`);
      if (code !== '28P01' && password) throw error;
      console.log('Mot de passe refusé par PostgreSQL.');
    }
  }
  return stop("Installation arrêtée. Il s'agit du mot de passe demandé par l'installateur de PostgreSQL, pas de celui de Windows.");
}

async function prepare(): Promise<void> {
  const client = await connect();
  try {
    const version = Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
    if (version < 160_000) stop('Il faut PostgreSQL 16 ou plus récent.');
    const owner = randomBytes(18).toString('hex');
    const app = randomBytes(18).toString('hex');
    const exists = async (sql: string) => Boolean((await client.query(sql)).rowCount);
    const role = await exists("SELECT 1 FROM pg_roles WHERE rolname = 'edumanage_owner'");
    if (role && !/^o(ui)?$/i.test(await ask('PostgreSQL contient déjà un compte EduManage. Lui donner un nouveau mot de passe ? Les données sont gardées. (oui/non) '))) stop("Rien n'a été modifié. Reprenez le fichier .env de votre installation précédente.");
    await client.query(`${role ? 'ALTER' : 'CREATE'} ROLE edumanage_owner LOGIN CREATEROLE PASSWORD ${client.escapeLiteral(owner)}`);
    if (!await exists("SELECT 1 FROM pg_database WHERE datname = 'edumanage'")) await client.query("CREATE DATABASE edumanage OWNER edumanage_owner ENCODING 'UTF8' TEMPLATE template0");

    const settings: Record<string, string> = {
      DATABASE_ADMIN_URL: `postgres://edumanage_owner:${owner}@localhost:${port}/edumanage`,
      DATABASE_URL: `postgres://edumanage_app:${app}@localhost:${port}/edumanage`,
      PAYMENT_PROVIDER: 'simulateur',
      PAYMENT_WEBHOOK_SECRET: randomBytes(32).toString('hex'),
      MFA_SECRET_KEY: randomBytes(32).toString('hex'),
    };
    const text = readFileSync(new URL('.env.example', ROOT), 'utf8').replace(/^([A-Z_]+)=.*$/gm, (line, name: string) => (name in settings ? `${name}=${settings[name]}` : line));
    // HOST : l'essai reste sur cet ordinateur, sans ouvrir le pare-feu.
    writeFileSync(envFile, `${text.trimEnd()}\n\nHOST=127.0.0.1\n`, { flag: 'wx', mode: 0o600 });
    console.log('Base de données et fichier .env créés.');
  } finally {
    await client.end();
  }
}

if (existsSync(envFile) && readFileSync(envFile, 'utf8').includes(':CHANGER@')) stop('Le fichier .env a été copié mais pas complété. Supprimez-le, puis relancez « npm run installer » : il sera créé tout seul.');
if (existsSync(envFile)) console.log('Le fichier .env existe déjà : il est gardé tel quel.');
else await prepare();
await import('./migrate.js');
await import('./seed.js');
console.log('\nInstallation terminée. Lancez maintenant : npm run dev\nPuis ouvrez http://localhost:5173');
