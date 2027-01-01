import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PaymentProvider } from '../payments/provider.js';
import type { Config } from './config.js';
import type { Database, Db } from './db.js';
import { forbidden, unauthorized } from './errors.js';
import { sha256 } from './security.js';

z.config(z.locales.fr());

export const ROLES = ['admin', 'teacher', 'parent', 'student'] as const;
export type Role = (typeof ROLES)[number];
export const EVERYONE: readonly Role[] = ROLES;

export interface Auth {
  sessionId: string;
  userId: string;
  schoolId: string;
  fullName: string;
  role: Role;
  roles: Role[];
  timezone: string;
}

export interface App {
  server: FastifyInstance;
  config: Config;
  database: Database;
  /** Prestataire Mobile Money actif, s'il y en a un. */
  provider: PaymentProvider | null;
  /** Toutes les routes déclarées, pour les tests d'autorisation exhaustifs. */
  routes: Array<{ method: string; url: string; roles: readonly Role[] | 'public' }>;
}

export const COOKIE = 'edumanage_session';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Shape = z.ZodRawShape;
type Out<S extends Shape | undefined> = S extends Shape ? z.infer<z.ZodObject<S>> : Record<string, never>;

interface Input<P extends Shape | undefined, Q extends Shape | undefined, B extends Shape | undefined> {
  params?: P;
  query?: Q;
  body?: B;
  /** Requêtes par minute et par client. */
  limit?: number;
  bodyLimit?: number;
}
interface Parsed<P extends Shape | undefined, Q extends Shape | undefined, B extends Shape | undefined> {
  params: Out<P>;
  query: Out<Q>;
  body: Out<B>;
  req: FastifyRequest;
  reply: FastifyReply;
}

function parse<P extends Shape | undefined, Q extends Shape | undefined, B extends Shape | undefined>(
  input: Input<P, Q, B>,
  req: FastifyRequest,
  reply: FastifyReply,
): Parsed<P, Q, B> {
  const read = (shape: Shape | undefined, value: unknown) => (shape ? z.strictObject(shape).parse(value ?? {}) : {});
  return {
    params: read(input.params, req.params) as Out<P>,
    query: read(input.query, req.query) as Out<Q>,
    body: read(input.body, req.body) as Out<B>,
    req,
    reply,
  };
}

const routeOptions = (input: { limit?: number; bodyLimit?: number }) => ({
  ...(input.bodyLimit ? { bodyLimit: input.bodyLimit } : {}),
  ...(input.limit ? { config: { rateLimit: { max: input.limit, timeWindow: '1 minute' } } } : {}),
});

/** Route ouverte sans session. À réserver à la connexion et à la santé du service. */
export function publicRoute<P extends Shape | undefined = undefined, Q extends Shape | undefined = undefined, B extends Shape | undefined = undefined>(
  app: App,
  method: Method,
  url: string,
  input: Input<P, Q, B>,
  handler: (ctx: Parsed<P, Q, B>) => Promise<unknown>,
): void {
  app.routes.push({ method, url, roles: 'public' });
  app.server.route({ method, url: `/api${url}`, ...routeOptions(input), handler: async (req, reply) => handler(parse(input, req, reply)) });
}

/** Route protégée : session valide, rôle autorisé, transaction limitée à l'établissement. */
export function route<P extends Shape | undefined = undefined, Q extends Shape | undefined = undefined, B extends Shape | undefined = undefined>(
  app: App,
  method: Method,
  url: string,
  input: Input<P, Q, B> & { roles: readonly Role[] },
  handler: (ctx: Parsed<P, Q, B> & { db: Db; auth: Auth }) => Promise<unknown>,
): void {
  if (!input.roles?.length) throw new Error(`Aucun rôle déclaré pour ${method} ${url}`);
  app.routes.push({ method, url, roles: input.roles });
  app.server.route({
    method,
    url: `/api${url}`,
    ...routeOptions(input),
    handler: async (req, reply) => {
      const token = req.cookies[COOKIE];
      if (!token) throw unauthorized();
      const session = await app.database.lookup<{ session_id: string; school_id: string }>('SELECT * FROM auth_find_session($1)', [sha256(token)]);
      if (!session) throw unauthorized('Votre session a expiré. Veuillez vous reconnecter.');
      return app.database.tenant(session.school_id, async (db) => {
        const auth = await loadAuth(db, session.session_id);
        if (!input.roles.includes(auth.role)) throw forbidden();
        return (await handler({ ...parse(input, req, reply), db, auth })) ?? { ok: true };
      });
    },
  });
}

async function loadAuth(db: Db, sessionId: string): Promise<Auth> {
  const row = await db.maybe(
    `SELECT s.id, s.user_id, s.active_role, s.last_seen_at < now() - interval '5 minutes' AS stale,
            u.full_name, u.status, sc.status AS school_status, sc.timezone,
            ARRAY(SELECT role::text FROM user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles
     FROM sessions s JOIN users u ON u.id = s.user_id JOIN schools sc ON sc.id = s.school_id
     WHERE s.id = $1`,
    [sessionId],
  );
  if (!row || row.status !== 'active' || !row.roles.includes(row.active_role)) throw unauthorized();
  if (row.school_status === 'suspended') throw forbidden("L'accès de cet établissement est suspendu. Contactez EduManage.");
  if (row.stale) await db.run('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [sessionId]);
  return {
    sessionId: row.id, userId: row.user_id, schoolId: db.schoolId, fullName: row.full_name,
    role: row.active_role, roles: row.roles, timezone: row.timezone,
  };
}

export async function audit(db: Db, auth: Auth, action: string, entity?: { type: string; id?: string }, details: Record<string, unknown> = {}): Promise<void> {
  await db.run('INSERT INTO audit_logs (school_id, actor_id, actor_role, action, entity_type, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    db.schoolId, auth.userId, auth.role, action, entity?.type ?? null, entity?.id ?? null, JSON.stringify(details),
  ]);
}

/** Date du jour dans le fuseau de l'établissement (Kinshasa et Lubumbashi diffèrent d'une heure). */
export function today(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
}

// Champs réutilisés ----------------------------------------------------------
export const id = z.uuid();
export const day = z.iso.date();
export const text = (min: number, max: number) => z.string().trim().min(min).max(max);
/** Champ facultatif : absent = inchangé, vide = effacé. */
export const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v === undefined ? undefined : v || null));

/** Construit un UPDATE partiel à partir de colonnes connues du code (jamais de l'utilisateur). */
export async function patch(db: Db, table: string, idColumn: string, idValue: string, values: Record<string, unknown>): Promise<number> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  if (!entries.length) return db.run(`SELECT 1 FROM ${table} WHERE ${idColumn} = $1`, [idValue]);
  const set = entries.map(([k], i) => `${k} = $${i + 2}`).join(', ');
  return db.run(`UPDATE ${table} SET ${set} WHERE ${idColumn} = $1`, [idValue, ...entries.map(([, v]) => v)]);
}
