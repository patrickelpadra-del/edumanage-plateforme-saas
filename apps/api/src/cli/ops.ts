import { parseArgs } from 'node:util';
import pg from 'pg';
import * as webpush from 'web-push';
import { loadConfig } from '../core/config.js';
import { Db } from '../core/db.js';
import { normalizePhone } from '../core/security.js';
import { createAccessLink } from '../modules/auth.js';
import { clearMfa } from '../modules/mfa.js';
import { required } from './env.js';

// Console de l'exploitant EduManage. Utilise l'accès propriétaire : à lancer depuis un poste ou serveur de confiance.
const HELP = `Commandes :
  ecoles                                     liste les établissements
  creer --code c --nom "École" --ville Kinshasa --responsable "Nom" --telephone 081…
  statut --code c --valeur active|suspended|trial
  formule --code c --valeur "standard"
  lien --code c --telephone 081…             nouveau lien d'accès (direction bloquée)
  mfa --code c --telephone 081…              retire la double authentification (téléphone perdu, sans code de secours)
  vapid                                      génère les clés des notifications sur téléphone`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(['code', 'nom', 'ville', 'responsable', 'telephone', 'valeur'].map((k) => [k, { type: 'string' as const }])),
});
const need = (key: string): string => {
  const v = values[key];
  if (typeof v !== 'string' || !v) throw new Error(`Option manquante : --${key}\n\n${HELP}`);
  return v;
};
const phoneOption = () => {
  const phone = normalizePhone(need('telephone'));
  if (!phone) throw new Error('Numéro de téléphone invalide.');
  return phone;
};

async function main(): Promise<void> {
  const command = positionals[0];
  if (command === 'vapid') {
    const k = webpush.generateVAPIDKeys();
    console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}`);
    return;
  }
  if (!command || !['ecoles', 'creer', 'statut', 'formule', 'lien', 'mfa'].includes(command)) return console.log(HELP);
  const config = loadConfig();
  const pool = new pg.Pool({ connectionString: required('DATABASE_ADMIN_URL'), max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const schoolId = async () => {
      const { rows } = await client.query('SELECT id FROM schools WHERE code = $1', [need('code')]);
      if (!rows[0]) throw new Error('Établissement introuvable.');
      return rows[0].id as string;
    };
    const log = (id: string, action: string, details: object) => client.query('INSERT INTO audit_logs (school_id, action, details) VALUES ($1,$2,$3)', [id, `exploitant.${action}`, JSON.stringify(details)]);

    if (command === 'ecoles') {
      const { rows } = await client.query(`SELECT s.code, s.name AS nom, s.city AS ville, s.status AS statut, s.plan AS formule, s.trial_ends_on AS fin_essai,
        (SELECT count(*)::int FROM students WHERE school_id = s.id AND status = 'active') AS eleves FROM schools s ORDER BY s.created_at`);
      console.table(rows);
    } else if (command === 'creer') {
      const { rows } = await client.query('INSERT INTO schools (code, name, city, trial_ends_on) VALUES ($1,$2,$3, current_date + $4::int) RETURNING id', [need('code').toLowerCase(), need('nom'), values.ville ?? 'Kinshasa', config.TRIAL_DAYS]);
      const id = rows[0].id as string;
      const user = await client.query('INSERT INTO users (school_id, full_name, phone) VALUES ($1,$2,$3) RETURNING id', [id, need('responsable'), phoneOption()]);
      await client.query("INSERT INTO user_roles (school_id, user_id, role) VALUES ($1,$2,'admin')", [id, user.rows[0].id]);
      await log(id, 'creation', {});
      console.log(`Établissement créé. Lien d'activation à remettre au responsable :\n${(await createAccessLink({ config }, new Db(client, id), user.rows[0].id, null)).link}`);
    } else if (command === 'lien') {
      const id = await schoolId();
      const user = await client.query('SELECT id FROM users WHERE school_id = $1 AND phone = $2', [id, phoneOption()]);
      if (!user.rows[0]) throw new Error('Compte introuvable.');
      await log(id, 'lien_acces', { compte: user.rows[0].id });
      console.log((await createAccessLink({ config }, new Db(client, id), user.rows[0].id, null)).link);
    } else if (command === 'mfa') {
      const id = await schoolId();
      const user = await client.query('SELECT id FROM users WHERE school_id = $1 AND phone = $2', [id, phoneOption()]);
      if (!user.rows[0]) throw new Error('Compte introuvable.');
      if (!(await clearMfa(new Db(client, id), user.rows[0].id))) throw new Error("La double authentification n'est pas active sur ce compte.");
      await client.query('DELETE FROM sessions WHERE user_id = $1', [user.rows[0].id]);
      await log(id, 'mfa_reinitialisation', { compte: user.rows[0].id });
      console.log('Double authentification retirée. La personne se connecte avec son mot de passe, puis peut la réactiver.');
    } else {
      const id = await schoolId();
      const column = command === 'statut' ? 'status' : 'plan';
      await client.query(`UPDATE schools SET ${column} = $2 WHERE id = $1`, [id, need('valeur')]);
      await log(id, command, { valeur: need('valeur') });
      console.log('Modification enregistrée.');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
