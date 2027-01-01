import pg from 'pg';
import { migrate } from '../src/cli/migrations.js';
import { adminUrl, appUrl, TEMPLATE } from './urls.js';

/** Prépare une base modèle migrée ; chaque fichier de test en reçoit une copie. */
export default async function setup(): Promise<() => Promise<void>> {
  const root = new pg.Client({ connectionString: adminUrl('postgres') });
  await root.connect();
  const clean = async () => {
    const { rows } = await root.query("SELECT datname FROM pg_database WHERE datname LIKE 'edumanage_vitest%'");
    for (const { datname } of rows) await root.query(`DROP DATABASE ${datname} WITH (FORCE)`);
  };
  await clean();
  await root.query(`CREATE DATABASE ${TEMPLATE}`);
  await migrate(adminUrl(TEMPLATE), appUrl(TEMPLATE));
  return async () => {
    await clean();
    await root.end();
  };
}
