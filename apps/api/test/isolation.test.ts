import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createWorld } from './world.js';

const world = await createWorld();
const a = await world.school('ecole-a');
const b = await world.school('ecole-b');

describe('Isolation dans PostgreSQL', () => {
  it('protège chaque table qui porte un school_id', async () => {
    const { rows } = await world.owner.query(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind = 'r' AND NOT c.relrowsecurity AND c.relname NOT IN ('schema_migrations', 'login_attempts')`);
    expect(rows).toEqual([]);
  });

  it("ne donne rien au rôle applicatif sans établissement courant", async () => {
    const { rows } = await world.app.database.pool.query('SELECT count(*)::int AS n FROM users');
    expect(rows[0].n).toBe(0);
  });

  it("ne montre et ne modifie que l'établissement courant", async () => {
    await world.app.database.tenant(a.id, async (db) => {
      expect(await db.all('SELECT DISTINCT school_id FROM users')).toEqual([{ school_id: a.id }]);
      expect(await db.run("UPDATE users SET full_name = 'Pirate' WHERE id = $1", [b.admin.userId])).toBe(0);
      expect(await db.run('DELETE FROM sessions WHERE school_id = $1', [b.id])).toBe(0);
    });
  });

  it("refuse d'écrire dans un autre établissement ou de référencer ses lignes", async () => {
    await expect(world.app.database.tenant(a.id, (db) => db.run("INSERT INTO subjects (school_id, name) VALUES ($1, 'Maths')", [b.id]))).rejects.toThrow(/row-level security/);
    // Même le propriétaire de la base, non soumis à la RLS, est arrêté par la clé étrangère composée.
    await expect(world.owner.query("INSERT INTO user_roles (school_id, user_id, role) VALUES ($1, $2, 'teacher')", [a.id, b.admin.userId])).rejects.toThrow(/foreign key/);
    await b.admin.ok('post', '/years', { label: '2026-2027', startsOn: '2026-09-01', endsOn: '2027-07-05' });
    await expect(world.owner.query("INSERT INTO timetable_slots (school_id, academic_year_id, cycle, starts_at, ends_at) SELECT $1, id, 'primaire', '08:00', '09:00' FROM academic_years WHERE school_id = $2", [a.id, b.id])).rejects.toThrow(/foreign key/);
  });

  it("n'autorise pas le rôle applicatif à altérer le journal, les paiements, les taux ou le statut de l'école", async () => {
    for (const sql of ['UPDATE audit_logs SET action = action', 'DELETE FROM audit_logs', 'DELETE FROM payments', "UPDATE schools SET status = 'active'", 'UPDATE messages SET body = body', 'UPDATE exchange_rates SET rate = 2000', 'DELETE FROM exchange_rates']) {
      await expect(world.app.database.tenant(a.id, (db) => db.run(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('ne laisse pas fuir le contexte entre deux transactions de la même connexion', async () => {
    const pool = new pg.Pool({ connectionString: world.app.database.pool.options.connectionString, max: 1 });
    const c = await pool.connect();
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.school_id', $1, true)", [a.id]);
    await c.query('COMMIT');
    expect((await c.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(0);
    c.release();
    await pool.end();
  });
});
