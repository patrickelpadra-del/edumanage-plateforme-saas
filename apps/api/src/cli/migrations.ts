import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));
const APP_ROLE = 'edumanage_app';

/** Applique les migrations manquantes. `appUrl` fournit le mot de passe du rôle applicatif. */
export async function migrate(adminUrl: string, appUrl: string, log: (m: string) => void = () => undefined): Promise<void> {
  const app = new URL(appUrl);
  if (decodeURIComponent(app.username) !== APP_ROLE) throw new Error(`DATABASE_URL doit utiliser le rôle ${APP_ROLE}, soumis à l'isolation.`);
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(724001)'); // une seule migration à la fois
    const role = await client.query('SELECT rolsuper OR rolbypassrls AS unsafe FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
    if (role.rows[0]?.unsafe) throw new Error(`Le rôle ${APP_ROLE} contourne l'isolation : retirez-lui SUPERUSER et BYPASSRLS.`);
    const verb = role.rowCount ? 'ALTER' : 'CREATE';
    const password = client.escapeLiteral(decodeURIComponent(app.password));
    await client.query(`${verb} ROLE ${APP_ROLE} LOGIN PASSWORD ${password}`);

    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Map((await client.query('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name, r.checksum]));
    for (const name of (await readdir(DIR)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = await readFile(DIR + name, 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const known = done.get(name);
      if (known === checksum) continue;
      if (known) throw new Error(`La migration ${name} a été modifiée après son application. Créez une nouvelle migration.`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      log(`Migration appliquée : ${name}`);
    }
  } finally {
    await client.end();
  }
}
