import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Db } from '../core/db.js';
import { AppError, badRequest, conflict, notFound } from '../core/errors.js';
import { audit, EVERYONE, id, route, text, type App, type Auth } from '../core/http.js';
import { checkPassword, hmac, sha256 } from '../core/security.js';
import { cleanCode, matchStep, newRecoveryCode, newSecret, base32, otpauthUri, seal, unseal } from '../core/totp.js';
import { notifyUsers } from './notify.js';

const RECOVERY_CODES = 8;
const password = z.string().min(1).max(200);
export const codeField = text(6, 20);
export const WRONG_CODE = 'Code incorrect ou déjà utilisé. Attendez le code suivant, puis réessayez.';

/** Sans clé, un compte protégé reste fermé : on ne contourne jamais la seconde étape. */
function masterKey(app: App): string {
  if (!app.config.MFA_SECRET_KEY) throw new AppError(503, 'mfa_indisponible', "La double authentification n'est pas disponible sur ce serveur. Contactez EduManage.");
  return app.config.MFA_SECRET_KEY;
}
const codeHash = (key: string, userId: string, code: string) => hmac(key, `${userId}|${code}`);

export const mfaEnabled = async (db: Db, userId: string): Promise<boolean> =>
  Boolean(await db.maybe('SELECT 1 FROM user_mfa WHERE user_id = $1 AND enabled_at IS NOT NULL', [userId]));

export async function clearMfa(db: Db, userId: string): Promise<number> {
  await db.run('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [userId]);
  return db.run('DELETE FROM user_mfa WHERE user_id = $1', [userId]);
}

/** Vérifie et consomme un code. Les mises à jour conditionnelles garantissent l'usage unique, même en parallèle. */
export async function useSecondFactor(app: App, db: Db, userId: string, input: string): Promise<'application' | 'secours' | null> {
  const key = masterKey(app);
  const code = cleanCode(input);
  if (/^[0-9]{6}$/.test(code)) {
    const row = await db.maybe('SELECT secret FROM user_mfa WHERE user_id = $1 AND enabled_at IS NOT NULL', [userId]);
    const step = row ? matchStep(unseal(key, userId, row.secret), code) : null;
    return step !== null && (await db.run('UPDATE user_mfa SET last_step = $2 WHERE user_id = $1 AND last_step < $2', [userId, step])) ? 'application' : null;
  }
  return (await db.run('UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL', [userId, codeHash(key, userId, code)])) ? 'secours' : null;
}

export const recoveryLeft = async (db: Db, userId: string): Promise<number> =>
  (await db.one('SELECT count(*) AS n FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [userId])).n;

async function issueRecoveryCodes(app: App, db: Db, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  await db.run('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [userId]);
  await db.run('INSERT INTO mfa_recovery_codes (school_id, user_id, code_hash) SELECT $1, $2, unnest($3::text[])', [db.schoolId, userId, codes.map((c) => codeHash(masterKey(app), userId, cleanCode(c)))]);
  return codes;
}

// Tentatives : partagées avec la connexion. 5 échecs, puis 1, 2, 4, 8 et 15 minutes d'attente.
export const LOCKED_SQL = 'SELECT ceil(extract(epoch FROM locked_until - now()) / 60)::int AS wait FROM login_attempts WHERE key_hash = $1 AND locked_until > now()';
export const FAILURE_SQL = `INSERT INTO login_attempts AS a (key_hash, failures) VALUES ($1, 1)
  ON CONFLICT (key_hash) DO UPDATE SET
    failures = CASE WHEN a.updated_at < now() - interval '1 day' THEN 1 ELSE a.failures + 1 END, updated_at = now(),
    locked_until = CASE WHEN a.failures >= 4 AND a.updated_at > now() - interval '1 day'
      THEN now() + make_interval(mins => least(15, power(2, least(a.failures - 4, 4)))::int) END`;
export const locked = (wait: number) => new AppError(429, 'compte_verrouille', `Trop de tentatives. Réessayez dans ${wait} minute${wait > 1 ? 's' : ''}.`);

/** Confirme l'identité avant une opération sur le compte. En cas d'échec, l'essai est compté : on répond sans annuler la transaction. */
async function confirm(app: App, db: Db, auth: Auth, reply: FastifyReply, given: { password: string; code?: string }): Promise<{ code: string; message: string } | null> {
  const key = sha256(`identite|${auth.userId}`);
  const wait = (await db.maybe<{ wait: number }>(LOCKED_SQL, [key]))?.wait;
  if (wait) throw locked(wait);
  const { password_hash } = await db.one('SELECT password_hash FROM users WHERE id = $1', [auth.userId]);
  const message = !(await checkPassword(password_hash, given.password)) ? 'Le mot de passe est incorrect.'
    : given.code !== undefined && !(await useSecondFactor(app, db, auth.userId, given.code)) ? WRONG_CODE : null;
  if (!message) { await db.run('DELETE FROM login_attempts WHERE key_hash = $1', [key]); return null; }
  await db.run(FAILURE_SQL, [key]);
  void reply.status(400);
  return { code: 'identite_non_confirmee', message };
}

export function mfaModule(app: App): void {
  route(app, 'GET', '/auth/mfa', { roles: EVERYONE }, async ({ db, auth }) => {
    const row = await db.maybe('SELECT enabled_at FROM user_mfa WHERE user_id = $1 AND enabled_at IS NOT NULL', [auth.userId]);
    return { available: Boolean(app.config.MFA_SECRET_KEY), enabledAt: row?.enabled_at ?? null, recoveryLeft: row ? await recoveryLeft(db, auth.userId) : 0 };
  });

  route(app, 'POST', '/auth/mfa/setup', { roles: EVERYONE, body: { password }, limit: 10 }, async ({ db, auth, body, reply }) => {
    const key = masterKey(app);
    const refused = await confirm(app, db, auth, reply, body);
    if (refused) return refused;
    const secret = newSecret();
    const stored = await db.run(
      `INSERT INTO user_mfa AS m (school_id, user_id, secret) VALUES ($1,$2,$3)
       ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret, last_step = 0, created_at = now() WHERE m.enabled_at IS NULL`, [auth.schoolId, auth.userId, seal(key, auth.userId, secret)]);
    if (!stored) throw conflict('La double authentification est déjà active sur ce compte.');
    const account = await db.one('SELECT coalesce(u.phone, u.email, u.username) AS identifier, s.code FROM users u JOIN schools s ON s.id = u.school_id WHERE u.id = $1', [auth.userId]);
    return { secret: base32(secret), uri: otpauthUri(secret, `${account.identifier} (${account.code})`) };
  });

  route(app, 'POST', '/auth/mfa/enable', { roles: EVERYONE, body: { code: codeField }, limit: 20 }, async ({ db, auth, body }) => {
    const row = await db.maybe("SELECT secret, enabled_at, created_at < now() - interval '1 hour' AS old FROM user_mfa WHERE user_id = $1 FOR UPDATE", [auth.userId]);
    if (row?.enabled_at) throw conflict('La double authentification est déjà active sur ce compte.');
    if (!row || row.old) throw badRequest("Recommencez l'activation depuis le début.");
    const step = matchStep(unseal(masterKey(app), auth.userId, row.secret), cleanCode(body.code));
    if (step === null) throw badRequest("Ce code ne correspond pas. Vérifiez que l'heure du téléphone est réglée automatiquement, puis saisissez le code affiché.");
    await db.run('UPDATE user_mfa SET enabled_at = now(), last_step = $2 WHERE user_id = $1', [auth.userId, step]);
    // Les sessions ouvertes sans second facteur sont fermées.
    await db.run('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [auth.userId, auth.sessionId]);
    await audit(db, auth, 'compte.mfa_activation', { type: 'user', id: auth.userId });
    return { recoveryCodes: await issueRecoveryCodes(app, db, auth.userId) };
  });

  route(app, 'POST', '/auth/mfa/recovery', { roles: EVERYONE, body: { password, code: codeField }, limit: 10 }, async ({ db, auth, body, reply }) => {
    if (!(await mfaEnabled(db, auth.userId))) throw conflict("La double authentification n'est pas active.");
    const refused = await confirm(app, db, auth, reply, body);
    if (refused) return refused;
    await audit(db, auth, 'compte.mfa_codes', { type: 'user', id: auth.userId });
    return { recoveryCodes: await issueRecoveryCodes(app, db, auth.userId) };
  });

  route(app, 'POST', '/auth/mfa/disable', { roles: EVERYONE, body: { password, code: codeField }, limit: 10 }, async ({ db, auth, body, reply }) => {
    if (!(await mfaEnabled(db, auth.userId))) throw conflict("La double authentification n'est pas active.");
    const refused = await confirm(app, db, auth, reply, body);
    if (refused) return refused;
    await clearMfa(db, auth.userId);
    await audit(db, auth, 'compte.mfa_desactivation', { type: 'user', id: auth.userId });
    return { ok: true };
  });

  // Téléphone perdu sans code de secours : la direction vérifie l'identité, puis confirme avec son propre mot de passe.
  route(app, 'POST', '/users/:id/mfa/reset', { roles: ['admin'], params: { id }, body: { password }, limit: 10 }, async ({ db, auth, params, body, reply }) => {
    if (params.id === auth.userId) throw conflict('Pour votre propre compte, passez par « Mon compte » avec un code de secours.');
    const user = await db.maybe('SELECT ARRAY(SELECT role::text FROM user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles FROM users u WHERE u.id = $1', [params.id]);
    if (!user) throw notFound('Compte introuvable.');
    const refused = await confirm(app, db, auth, reply, body);
    if (refused) return refused;
    if (!(await clearMfa(db, params.id))) throw conflict("La double authentification n'est pas active sur ce compte.");
    await db.run('DELETE FROM sessions WHERE user_id = $1', [params.id]);
    await audit(db, auth, 'compte.mfa_reinitialisation', { type: 'user', id: params.id });
    for (const role of user.roles) await notifyUsers(app, db, [params.id], role, { kind: 'securite', title: 'Double authentification retirée', body: `${auth.fullName} a retiré la double authentification de votre compte. Si vous ne l'avez pas demandé, prévenez l'établissement.`, link: '/compte' });
    return { ok: true };
  });
}
