import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Db } from '../core/db.js';
import { AppError, badRequest, forbidden, notFound, unauthorized } from '../core/errors.js';
import { audit, COOKIE, EVERYONE, id, publicRoute, ROLES, route, text, type App, type Role } from '../core/http.js';
import { assertStrongPassword, checkPassword, hashPassword, newToken, normalizePhone, sha256 } from '../core/security.js';
import { codeField, FAILURE_SQL, LOCKED_SQL, locked, mfaEnabled, recoveryLeft, useSecondFactor, WRONG_CODE } from './mfa.js';
import { notifyUsers } from './notify.js';

export const TERMS_VERSION = '2026-12';
const ACTIVATION_DAYS = 7;
const password = z.string().min(1).max(200);

/** Lien d'accès à usage unique. Le jeton n'existe en clair que dans cette réponse. */
export async function createAccessLink(app: Pick<App, 'config'>, db: Db, userId: string, createdBy: string | null): Promise<{ link: string; expiresInDays: number }> {
  const token = newToken();
  await db.run('DELETE FROM access_tokens WHERE user_id = $1 AND used_at IS NULL', [userId]);
  await db.run(
    `INSERT INTO access_tokens (school_id, user_id, token_hash, expires_at, created_by) VALUES ($1,$2,$3, now() + make_interval(days => $4), $5)`,
    [db.schoolId, userId, sha256(token), ACTIVATION_DAYS, createdBy],
  );
  return { link: `${app.config.PUBLIC_ORIGIN}/activation#${token}`, expiresInDays: ACTIVATION_DAYS };
}

async function openSession(app: App, db: Db, reply: FastifyReply, userId: string, userAgent: string | undefined): Promise<void> {
  const roles = (await db.all<{ role: Role }>('SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role', [userId])).map((r) => r.role);
  const role = roles[0];
  if (!role) throw forbidden("Ce compte n'a aucun rôle actif. Contactez l'établissement.");
  // La direction accède à toutes les données : session courte. Les autres évitent des reconnexions coûteuses en réseau.
  const hours = roles.includes('admin') ? 12 : 24 * 30;
  const token = newToken();
  await db.run('DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()', [userId]);
  await db.run(
    `INSERT INTO sessions (school_id, user_id, token_hash, active_role, user_agent, expires_at) VALUES ($1,$2,$3,$4,$5, now() + make_interval(hours => $6))`,
    [db.schoolId, userId, sha256(token), role, userAgent?.slice(0, 200) ?? null, hours],
  );
  await db.run('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, secure: app.config.NODE_ENV === 'production', sameSite: 'lax', maxAge: hours * 3600 });
}

async function dropCurrentSession(app: App, token: string | undefined): Promise<void> {
  if (!token) return;
  const found = await app.database.lookup<{ session_id: string; school_id: string }>('SELECT * FROM auth_find_session($1)', [sha256(token)]);
  if (found) await app.database.tenant(found.school_id, (db) => db.run('DELETE FROM sessions WHERE id = $1', [found.session_id]));
}

/** Second facteur à la connexion. L'usage d'un code de secours est signalé au titulaire. */
async function secondStep(app: App, db: Db, userId: string, code: string): Promise<boolean> {
  const used = await useSecondFactor(app, db, userId, code);
  if (used === 'secours') {
    const left = await recoveryLeft(db, userId);
    await db.run("INSERT INTO audit_logs (school_id, actor_id, action, entity_type, entity_id) VALUES ($1,$2,'compte.mfa_code_secours','user',$2)", [db.schoolId, userId]);
    for (const { role } of await db.all<{ role: Role }>('SELECT role FROM user_roles WHERE user_id = $1', [userId])) {
      await notifyUsers(app, db, [userId], role, { kind: 'securite', title: 'Code de secours utilisé', body: `Une connexion a utilisé un code de secours. Il en reste ${left}. Si ce n'est pas vous, changez votre mot de passe.`, link: '/compte' });
    }
  }
  return used !== null;
}

function slug(name: string): string {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'ecole';
}

export function authModule(app: App): void {
  const { database, config } = app;

  publicRoute(app, 'GET', '/health', {}, async () => {
    await database.lookup('SELECT 1');
    return { status: 'ok' };
  });

  publicRoute(app, 'GET', '/public/config', {}, async () => ({ signup: config.ALLOW_SIGNUP, trialDays: config.TRIAL_DAYS, termsVersion: TERMS_VERSION }));

  publicRoute(app, 'GET', '/public/schools/:code', { params: { code: text(3, 40) }, limit: 30 }, async ({ params }) => {
    const school = await database.lookup('SELECT name, city FROM auth_find_school($1)', [params.code]);
    if (!school) throw notFound('Aucun établissement ne correspond à ce code.');
    return school;
  });

  publicRoute(app, 'POST', '/auth/login', { body: { schoolCode: text(3, 40), identifier: text(3, 120), password, code: codeField.optional() }, limit: 30 }, async ({ body, req, reply }) => {
    const key = sha256(`${body.schoolCode.toLowerCase()}|${normalizePhone(body.identifier) ?? body.identifier.toLowerCase()}`);
    const attempt = await database.lookup<{ wait: number }>(LOCKED_SQL, [key]);
    if (attempt) throw locked(attempt.wait);

    const school = await database.lookup<{ id: string; status: string }>('SELECT id, status FROM auth_find_school($1)', [body.schoolCode]);
    const phone = normalizePhone(body.identifier);
    const user = school && (await database.tenant(school.id, (db) =>
      db.maybe(`SELECT id, password_hash, status FROM users WHERE phone = $1 OR email = $2 OR username = $2`, [phone, body.identifier.toLowerCase()])));
    const ok = await checkPassword(user?.password_hash, body.password);

    if (!school || !user || !ok || user.status !== 'active') {
      await database.lookup(FAILURE_SQL, [key]);
      throw unauthorized("Code de l'école, identifiant ou mot de passe incorrect.");
    }
    if (school.status === 'suspended') throw forbidden("L'accès de cet établissement est suspendu. Contactez EduManage.");
    if (await database.tenant(school.id, (db) => mfaEnabled(db, user.id))) {
      // Le compteur d'échecs n'est pas remis à zéro ici : connaître le mot de passe ne donne pas droit à des essais de code illimités.
      if (!body.code) return { mfaRequired: true };
      if (!(await database.tenant(school.id, (db) => secondStep(app, db, user.id, body.code!)))) {
        await database.lookup(FAILURE_SQL, [key]);
        throw new AppError(401, 'code_incorrect', WRONG_CODE);
      }
    }
    await database.lookup('DELETE FROM login_attempts WHERE key_hash = $1', [key]);
    await dropCurrentSession(app, req.cookies[COOKIE]);
    await database.tenant(school.id, (db) => openSession(app, db, reply, user.id, req.headers['user-agent']));
    return { ok: true };
  });

  publicRoute(app, 'POST', '/auth/logout', {}, async ({ req, reply }) => {
    await dropCurrentSession(app, req.cookies[COOKIE]);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  publicRoute(app, 'POST', '/auth/signup', {
    body: { schoolName: text(2, 120), city: text(2, 60), fullName: text(2, 120), phone: text(6, 20), email: z.email().toLowerCase().optional(), password, acceptTerms: z.literal(true) },
    limit: 5,
  }, async ({ body, req, reply }) => {
    if (!config.ALLOW_SIGNUP) throw forbidden("L'inscription en ligne n'est pas ouverte. Contactez EduManage.");
    const phone = normalizePhone(body.phone);
    if (!phone) throw badRequest('Numéro de téléphone invalide. Exemple : 081 234 56 78.');
    assertStrongPassword(body.password, [body.fullName, phone, body.schoolName]);
    const base = slug(body.schoolName).padEnd(3, 'x');
    const taken = await database.lookup('SELECT 1 FROM auth_find_school($1)', [base]);
    const code = taken ? `${base}-${newToken().replace(/[^a-z0-9]/g, '').slice(0, 4).padEnd(4, '7')}` : base;
    const created = await database.lookup<{ id: string }>('SELECT auth_create_school($1,$2,$3,$4) AS id', [code, body.schoolName, body.city, config.TRIAL_DAYS]);
    const passwordHash = await hashPassword(body.password);
    await database.tenant(created!.id, async (db) => {
      const user = await db.one(
        `INSERT INTO users (school_id, full_name, phone, email, password_hash, status, terms_accepted_at, terms_version)
         VALUES ($1,$2,$3,$4,$5,'active', now(), $6) RETURNING id`, [db.schoolId, body.fullName, phone, body.email ?? null, passwordHash, TERMS_VERSION]);
      await db.run("INSERT INTO user_roles (school_id, user_id, role) VALUES ($1,$2,'admin')", [db.schoolId, user.id]);
      await db.run("INSERT INTO audit_logs (school_id, actor_id, actor_role, action) VALUES ($1,$2,'admin','etablissement.creation')", [db.schoolId, user.id]);
      await openSession(app, db, reply, user.id, req.headers['user-agent']);
    });
    return { schoolCode: code };
  });

  const readToken = async (token: string) => {
    const found = await database.lookup<{ token_id: string; school_id: string }>('SELECT * FROM auth_find_access_token($1)', [sha256(token)]);
    if (!found) throw badRequest("Ce lien n'est plus valable. Demandez un nouveau lien à l'établissement.");
    return found;
  };
  const holder = (db: Db, tokenId: string) =>
    db.one(
      `SELECT u.id, u.full_name, u.phone, u.email, u.username, u.status, s.name AS school_name, s.code AS school_code, s.status AS school_status
       FROM access_tokens t JOIN users u ON u.id = t.user_id JOIN schools s ON s.id = t.school_id WHERE t.id = $1`, [tokenId]);

  publicRoute(app, 'POST', '/auth/activation/check', { body: { token: text(20, 100) }, limit: 20 }, async ({ body }) => {
    const found = await readToken(body.token);
    const user = await database.tenant(found.school_id, (db) => holder(db, found.token_id));
    return { fullName: user.full_name, schoolName: user.school_name, schoolCode: user.school_code, identifier: user.phone ?? user.email ?? user.username };
  });

  publicRoute(app, 'POST', '/auth/activation', { body: { token: text(20, 100), password, acceptTerms: z.literal(true) }, limit: 20 }, async ({ body, req, reply }) => {
    const found = await readToken(body.token);
    const passwordHash = await hashPassword(body.password);
    await dropCurrentSession(app, req.cookies[COOKIE]);
    const loginRequired = await database.tenant(found.school_id, async (db) => {
      const user = await holder(db, found.token_id);
      if (user.status === 'disabled' || user.school_status === 'suspended') throw forbidden("Ce compte est désactivé. Contactez l'établissement.");
      assertStrongPassword(body.password, [user.full_name, user.phone, user.username, user.school_name]);
      // Le verrou sur used_at garantit l'usage unique, même avec deux envois simultanés.
      if (!(await db.run('UPDATE access_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL', [found.token_id]))) {
        throw badRequest('Ce lien a déjà été utilisé.');
      }
      await db.run(`UPDATE users SET password_hash = $2, status = 'active', terms_accepted_at = now(), terms_version = $3 WHERE id = $1`, [user.id, passwordHash, TERMS_VERSION]);
      await db.run('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      await db.run("INSERT INTO audit_logs (school_id, actor_id, action, entity_type, entity_id) VALUES ($1,$2,'compte.activation','user',$2)", [db.schoolId, user.id]);
      // Le lien remplace le mot de passe, jamais le second facteur.
      if (await mfaEnabled(db, user.id)) return true;
      await openSession(app, db, reply, user.id, req.headers['user-agent']);
      return false;
    });
    if (loginRequired) reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true, loginRequired };
  });

  route(app, 'GET', '/auth/me', { roles: EVERYONE }, async ({ db, auth }) => {
    const school = await db.one('SELECT code, name, city, address, phone, email, timezone, status, plan, trial_ends_on, is_demo FROM schools');
    const year = await db.maybe('SELECT id, label, starts_on, ends_on FROM academic_years WHERE is_current');
    return {
      user: { id: auth.userId, fullName: auth.fullName, role: auth.role, roles: auth.roles },
      school,
      year: year ?? null,
      payments: { mobileMoney: config.PAYMENT_PROVIDER !== 'aucun', simulated: config.PAYMENT_PROVIDER === 'simulateur' },
      pushKey: config.VAPID_PUBLIC_KEY ?? null,
      mfa: { available: Boolean(config.MFA_SECRET_KEY), enabled: await mfaEnabled(db, auth.userId) },
    };
  });

  route(app, 'POST', '/auth/role', { roles: EVERYONE, body: { role: z.enum(ROLES) } }, async ({ db, auth, body }) => {
    if (!auth.roles.includes(body.role)) throw forbidden("Ce rôle ne vous est pas attribué.");
    await db.run('UPDATE sessions SET active_role = $2 WHERE id = $1', [auth.sessionId, body.role]);
  });

  route(app, 'POST', '/auth/password', { roles: EVERYONE, body: { current: password, next: password }, limit: 10 }, async ({ db, auth, body }) => {
    const user = await db.one('SELECT password_hash, phone, username FROM users WHERE id = $1', [auth.userId]);
    if (!(await checkPassword(user.password_hash, body.current))) throw badRequest('Le mot de passe actuel est incorrect.');
    assertStrongPassword(body.next, [auth.fullName, user.phone, user.username]);
    await db.run('UPDATE users SET password_hash = $2 WHERE id = $1', [auth.userId, await hashPassword(body.next)]);
    await db.run('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [auth.userId, auth.sessionId]);
    await audit(db, auth, 'compte.mot_de_passe', { type: 'user', id: auth.userId });
  });

  route(app, 'GET', '/auth/sessions', { roles: EVERYONE }, ({ db, auth }) =>
    db.all('SELECT id, user_agent, created_at, last_seen_at, id = $2 AS current FROM sessions WHERE user_id = $1 AND expires_at > now() ORDER BY last_seen_at DESC', [auth.userId, auth.sessionId]));

  route(app, 'DELETE', '/auth/sessions/:id', { roles: EVERYONE, params: { id } }, async ({ db, auth, params }) => {
    if (!(await db.run('DELETE FROM sessions WHERE id = $1 AND user_id = $2', [params.id, auth.userId]))) throw notFound();
  });
}
