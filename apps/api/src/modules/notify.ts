import * as webpush from 'web-push';
import { z } from 'zod';
import type { Db } from '../core/db.js';
import { badRequest } from '../core/errors.js';
import { EVERYONE, id, route, type App, type Role } from '../core/http.js';

export interface Notice { kind: string; title: string; body: string; link?: string }
export interface PushTarget { endpoint: string; p256dh: string; auth: string }
type PushSender = (target: PushTarget, payload: string) => Promise<void>;

// Le serveur envoie une requête à l'adresse fournie par le navigateur : on n'accepte que les services push connus.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/];

let sender: PushSender | undefined;
/** Remplace l'envoi réel (tests). */
export const setPushSender = (fn: PushSender | undefined) => { sender = fn; };

function realSender(app: App): PushSender | undefined {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = app.config;
  if (!publicKey || !privateKey || !subject) return undefined;
  return async (t, payload) => {
    await webpush.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, payload, { vapidDetails: { subject, publicKey, privateKey }, TTL: 24 * 3600, timeout: 10_000 });
  };
}

async function push(app: App, schoolId: string, targets: Array<PushTarget & { id: string }>, notice: Notice): Promise<void> {
  const send = sender ?? realSender(app);
  if (!send) return;
  // L'écran verrouillé est visible par d'autres : le détail reste dans l'application.
  const payload = JSON.stringify({ title: notice.title, body: 'Ouvrez EduManage pour voir le détail.', link: notice.link ?? '/' });
  for (const t of targets) {
    try {
      await send(t, payload);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await app.database.tenant(schoolId, (db) => db.run('DELETE FROM push_subscriptions WHERE id = $1', [t.id]));
      else app.server.log.warn({ status }, 'notification push non remise');
    }
  }
}

/** Notifie dans l'application, puis sur les téléphones abonnés une fois la transaction validée. */
export async function notifyUsers(app: App, db: Db, userIds: string[], role: Role, notice: Notice): Promise<void> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  await db.run(
    `INSERT INTO notifications (school_id, user_id, role, kind, title, body, link)
     SELECT $1, u.id, $3, $4, $5, $6, $7 FROM users u WHERE u.id = ANY($2::uuid[]) AND u.status <> 'disabled'`,
    [db.schoolId, ids, role, notice.kind, notice.title, notice.body, notice.link ?? null]);
  const targets = await db.all<PushTarget & { id: string }>('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ANY($1::uuid[])', [ids]);
  if (targets.length) db.afterCommit(() => void push(app, db.schoolId, targets, notice).catch((err: unknown) => app.server.log.error({ err }, 'envoi push')));
}

export async function notifyAdmins(app: App, db: Db, notice: Notice): Promise<void> {
  const rows = await db.all<{ user_id: string }>("SELECT user_id FROM user_roles WHERE role = 'admin'");
  await notifyUsers(app, db, rows.map((r) => r.user_id), 'admin', notice);
}

/** Responsables vérifiés d'un élève. */
export async function notifyGuardians(app: App, db: Db, studentId: string, notice: Notice): Promise<void> {
  const rows = await db.all<{ parent_id: string }>("SELECT parent_id FROM student_guardians WHERE student_id = $1 AND status = 'verified'", [studentId]);
  await notifyUsers(app, db, rows.map((r) => r.parent_id), 'parent', notice);
}

export async function notifyStudent(app: App, db: Db, studentId: string, notice: Notice): Promise<void> {
  const rows = await db.all<{ user_id: string }>('SELECT user_id FROM students WHERE id = $1 AND user_id IS NOT NULL', [studentId]);
  await notifyUsers(app, db, rows.map((r) => r.user_id), 'student', notice);
}

export function notifyModule(app: App): void {
  route(app, 'GET', '/notifications', { roles: EVERYONE }, async ({ db, auth }) => ({
    unread: (await db.one('SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND role = $2 AND read_at IS NULL', [auth.userId, auth.role])).n,
    items: await db.all('SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE user_id = $1 AND role = $2 ORDER BY created_at DESC LIMIT 30', [auth.userId, auth.role]),
  }));

  route(app, 'POST', '/notifications/read', { roles: EVERYONE, body: { ids: z.array(id).max(100).optional() } }, async ({ db, auth, body }) => {
    await db.run('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND role = $2 AND read_at IS NULL AND ($3::uuid[] IS NULL OR id = ANY($3))', [auth.userId, auth.role, body.ids ?? null]);
  });

  route(app, 'POST', '/push/subscribe', { roles: EVERYONE, body: { endpoint: z.url().max(1000), p256dh: z.string().max(200), auth: z.string().max(100) } }, async ({ db, auth, body }) => {
    if (!app.config.VAPID_PUBLIC_KEY) throw badRequest('Les notifications sur téléphone ne sont pas activées sur ce serveur.');
    const url = new URL(body.endpoint);
    if (url.protocol !== 'https:' || url.port || !PUSH_HOSTS.some((h) => h.test(url.hostname))) throw badRequest('Service de notification non reconnu.');
    await db.run(
      `INSERT INTO push_subscriptions (school_id, user_id, session_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, endpoint) DO UPDATE SET session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      [auth.schoolId, auth.userId, auth.sessionId, body.endpoint, body.p256dh, body.auth]);
  });

  route(app, 'POST', '/push/unsubscribe', { roles: EVERYONE, body: { endpoint: z.string().max(1000) } }, async ({ db, auth, body }) => {
    await db.run('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [auth.userId, body.endpoint]);
  });
}
