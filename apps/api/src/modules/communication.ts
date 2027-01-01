import { z } from 'zod';
import type { Db } from '../core/db.js';
import { badRequest, forbidden, notFound } from '../core/errors.js';
import { audit, EVERYONE, id, optionalText, route, text, type App, type Auth, type Role } from '../core/http.js';
import { assertClassAccess, teacherClassFilter } from './access.js';
import { notifyAdmins, notifyUsers } from './notify.js';
import { studentName } from './sql.js';

const STAFF = ['admin', 'teacher'] as const;
const CORRESPONDENTS = ['admin', 'teacher', 'parent'] as const;
const AUDIENCES = ['tous', 'parents', 'enseignants', 'eleves', 'classe'] as const;

/** Classes qui concernent l'utilisateur, selon son espace actif. $1 = utilisateur. */
const MY_CLASSES: Record<Role, string> = {
  admin: 'SELECT id FROM classes WHERE $1::uuid IS NOT NULL',
  teacher: `SELECT c.id FROM classes c WHERE ${teacherClassFilter('c', '$1')}`,
  parent: "SELECT e.class_id FROM enrollments e JOIN student_guardians g ON g.student_id = e.student_id AND g.status = 'verified' WHERE g.parent_id = $1 AND e.status = 'active'",
  student: "SELECT e.class_id FROM enrollments e JOIN students s ON s.id = e.student_id WHERE s.user_id = $1 AND e.status = 'active'",
};
const MY_AUDIENCE: Record<Role, string[]> = { admin: ['tous', 'parents', 'enseignants', 'eleves'], teacher: ['tous', 'enseignants'], parent: ['tous', 'parents'], student: ['tous', 'eleves'] };

export const listAnnouncements = (db: Db, auth: Auth, limit: number) =>
  db.all(
    `SELECT a.id, a.title, a.body, a.category, a.audience, c.name AS class_name, a.created_at, u.full_name AS author, a.created_by = $1 AS mine
     FROM announcements a JOIN users u ON u.id = a.created_by LEFT JOIN classes c ON c.id = a.class_id
     WHERE a.audience = ANY($2) OR a.class_id IN (${MY_CLASSES[auth.role]}) ORDER BY a.created_at DESC LIMIT $3`, [auth.userId, MY_AUDIENCE[auth.role], limit]);

export const listEvents = (db: Db, auth: Auth, limit: number) =>
  db.all(
    `SELECT e.id, e.title, e.location, e.starts_at, c.name AS class_name, e.created_by = $1 AS mine FROM events e LEFT JOIN classes c ON c.id = e.class_id
     WHERE e.starts_at > now() - interval '3 hours' AND (e.class_id IS NULL OR e.class_id IN (${MY_CLASSES[auth.role]})) ORDER BY e.starts_at LIMIT $2`, [auth.userId, limit]);

/** Destinataires réels d'une annonce, par espace. */
async function recipients(db: Db, audience: string, classId: string | null): Promise<Array<[Role, string[]]>> {
  const ids = async (sql: string, params: unknown[] = []) => (await db.all<{ id: string }>(sql, params)).map((r) => r.id);
  if (audience === 'classe') {
    return [
      ['parent', await ids("SELECT DISTINCT g.parent_id AS id FROM student_guardians g JOIN enrollments e ON e.student_id = g.student_id AND e.status = 'active' WHERE e.class_id = $1 AND g.status = 'verified'", [classId])],
      ['student', await ids("SELECT s.user_id AS id FROM students s JOIN enrollments e ON e.student_id = s.id AND e.status = 'active' WHERE e.class_id = $1 AND s.user_id IS NOT NULL", [classId])],
    ];
  }
  const roles: Record<string, Role[]> = { tous: ['teacher', 'parent', 'student'], parents: ['parent'], enseignants: ['teacher'], eleves: ['student'] };
  const out: Array<[Role, string[]]> = [];
  for (const role of roles[audience]!) out.push([role, await ids('SELECT user_id AS id FROM user_roles WHERE role = $1', [role])]);
  return out;
}

/** Contacts autorisés. Pas de messagerie adulte ↔ élève ; un parent ne joint que les enseignants de ses enfants. */
function contacts(db: Db, auth: { role: Role; userId: string }): Promise<Array<{ user_id: string; name: string; role: Role; student_id: string | null; context: string }>> {
  const linked = (select: string, where: string) =>
    `SELECT DISTINCT ${select}, s.id AS student_id, concat(${studentName('s')}, ' · ', c.name) AS context
     FROM student_guardians g JOIN students s ON s.id = g.student_id AND s.status = 'active' JOIN enrollments e ON e.student_id = s.id AND e.status = 'active' JOIN classes c ON c.id = e.class_id
     JOIN users p ON p.id = g.parent_id AND p.status = 'active'
     JOIN users t ON t.status = 'active' AND (t.id = c.head_teacher_id OR EXISTS (SELECT 1 FROM class_subjects cs WHERE cs.class_id = c.id AND cs.teacher_id = t.id))
     WHERE g.status = 'verified' AND ${where} ORDER BY name`;
  if (auth.role === 'parent') return db.all(linked("t.id AS user_id, t.full_name AS name, 'teacher' AS role", 'g.parent_id = $1'), [auth.userId]);
  if (auth.role === 'teacher') return db.all(linked("p.id AS user_id, p.full_name AS name, 'parent' AS role", 't.id = $1'), [auth.userId]);
  return db.all(
    `SELECT u.id AS user_id, u.full_name AS name, r.role::text AS role, NULL::uuid AS student_id,
            CASE r.role WHEN 'parent' THEN coalesce((SELECT string_agg(${studentName('s')}, ', ') FROM student_guardians g JOIN students s ON s.id = g.student_id WHERE g.parent_id = u.id AND g.status = 'verified'), 'Parent') ELSE 'Enseignant' END AS context
     FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role IN ('teacher', 'parent') WHERE u.status = 'active' AND u.id <> $1 ORDER BY u.full_name LIMIT 1000`, [auth.userId]);
}

/** Conversations visibles : les siennes dans l'espace actif, plus la boîte commune de la direction. */
const VISIBLE = `(EXISTS (SELECT 1 FROM conversation_participants p WHERE p.conversation_id = c.id AND p.user_id = $1 AND p.role = $2) OR ($2 = 'admin' AND c.to_direction))`;
const UNREAD = `EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.sender_id <> $1 AND m.created_at > coalesce((SELECT last_read_at FROM conversation_participants p WHERE p.conversation_id = c.id AND p.user_id = $1), '-infinity'))`;

export const countUnreadConversations = async (db: Db, auth: Auth) =>
  (await db.one(`SELECT count(*) AS n FROM conversations c WHERE ${VISIBLE} AND ${UNREAD}`, [auth.userId, auth.role])).n as number;

export function communicationModule(app: App): void {
  // Annonces -----------------------------------------------------------------
  route(app, 'GET', '/announcements', { roles: EVERYONE }, ({ db, auth }) => listAnnouncements(db, auth, 50));

  route(app, 'POST', '/announcements', { roles: STAFF, body: { title: text(2, 120), body: text(2, 4000), category: z.enum(['information', 'pedagogie', 'finance', 'urgence']), audience: z.enum(AUDIENCES), classId: id.nullish() } }, async ({ db, auth, body }) => {
    if ((body.audience === 'classe') !== Boolean(body.classId)) throw badRequest('Choisissez la classe concernée.');
    if (auth.role === 'teacher' && body.audience !== 'classe') throw forbidden('Un enseignant publie uniquement pour ses classes.');
    if (body.classId) await assertClassAccess(db, auth, body.classId);
    const row = await db.one('INSERT INTO announcements (school_id, title, body, category, audience, class_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [auth.schoolId, body.title, body.body, body.category, body.audience, body.classId ?? null, auth.userId]);
    let notified = 0;
    for (const [role, ids] of await recipients(db, body.audience, body.classId ?? null)) {
      await notifyUsers(app, db, ids, role, { kind: 'annonce', title: body.title, body: body.body.slice(0, 160), link: '/communication' });
      notified += ids.length;
    }
    await audit(db, auth, 'annonce.publication', { type: 'announcement', id: row.id }, { public: body.audience, destinataires: notified });
    return { id: row.id, notified };
  });

  route(app, 'DELETE', '/announcements/:id', { roles: STAFF, params: { id } }, async ({ db, auth, params }) => {
    if (!(await db.run("DELETE FROM announcements WHERE id = $1 AND (created_by = $2 OR $3 = 'admin')", [params.id, auth.userId, auth.role]))) throw notFound('Annonce introuvable.');
    await audit(db, auth, 'annonce.suppression', { type: 'announcement', id: params.id });
  });

  // Agenda -------------------------------------------------------------------
  route(app, 'GET', '/events', { roles: EVERYONE }, ({ db, auth }) => listEvents(db, auth, 30));

  route(app, 'POST', '/events', { roles: STAFF, body: { title: text(2, 120), location: optionalText(120), startsAt: z.iso.datetime({ offset: true }), classId: id.nullish() } }, async ({ db, auth, body }) => {
    if (auth.role === 'teacher' && !body.classId) throw forbidden('Un enseignant ajoute des rendez-vous uniquement pour ses classes.');
    if (body.classId) await assertClassAccess(db, auth, body.classId);
    return db.one('INSERT INTO events (school_id, title, location, starts_at, class_id, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [auth.schoolId, body.title, body.location ?? null, body.startsAt, body.classId ?? null, auth.userId]);
  });

  route(app, 'DELETE', '/events/:id', { roles: STAFF, params: { id } }, async ({ db, auth, params }) => {
    if (!(await db.run("DELETE FROM events WHERE id = $1 AND (created_by = $2 OR $3 = 'admin')", [params.id, auth.userId, auth.role]))) throw notFound('Rendez-vous introuvable.');
  });

  // Messagerie ---------------------------------------------------------------
  route(app, 'GET', '/contacts', { roles: CORRESPONDENTS }, ({ db, auth }) => contacts(db, auth));

  route(app, 'GET', '/conversations', { roles: CORRESPONDENTS }, ({ db, auth }) =>
    db.all(
      `SELECT c.id, c.subject, c.to_direction, c.last_message_at, ${UNREAD} AS unread, CASE WHEN s.id IS NOT NULL THEN ${studentName('s')} END AS student,
              (SELECT left(m.body, 120) FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS preview,
              CASE WHEN c.to_direction AND $2::user_role <> 'admin' THEN 'Direction' ELSE (SELECT string_agg(u.full_name, ', ') FROM conversation_participants p JOIN users u ON u.id = p.user_id WHERE p.conversation_id = c.id AND p.user_id <> $1 AND (p.role <> 'admin' OR NOT c.to_direction)) END AS correspondent
       FROM conversations c LEFT JOIN students s ON s.id = c.student_id WHERE ${VISIBLE} ORDER BY c.last_message_at DESC LIMIT 100`, [auth.userId, auth.role]));

  const assertVisible = async (db: Db, auth: Auth, conversationId: string) => {
    const c = await db.maybe(`SELECT c.* FROM conversations c WHERE c.id = $3 AND ${VISIBLE}`, [auth.userId, auth.role, conversationId]);
    if (!c) throw notFound('Conversation introuvable.');
    return c;
  };

  const markRead = (db: Db, auth: Auth, conversationId: string) =>
    db.run('INSERT INTO conversation_participants (school_id, conversation_id, user_id, role, last_read_at) VALUES ($1,$2,$3,$4, now()) ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = now()', [auth.schoolId, conversationId, auth.userId, auth.role]);

  const send = async (db: Db, auth: Auth, conversation: { id: string; subject: string; to_direction: boolean }, body: string) => {
    await db.run('INSERT INTO messages (school_id, conversation_id, sender_id, body, created_at) VALUES ($1,$2,$3,$4, clock_timestamp())', [auth.schoolId, conversation.id, auth.userId, body]);
    await db.run('UPDATE conversations SET last_message_at = now() WHERE id = $1', [conversation.id]);
    await db.run('UPDATE conversation_participants SET last_read_at = clock_timestamp() WHERE conversation_id = $1 AND user_id = $2', [conversation.id, auth.userId]);
    // Expéditeur et objet seulement : le contenu se lit dans la conversation.
    const notice = { kind: 'message', title: 'Nouveau message', body: `${auth.role === 'admin' ? 'Direction' : auth.fullName} : ${conversation.subject}`, link: `/communication/${conversation.id}` };
    const others = await db.all<{ user_id: string; role: Role }>("SELECT user_id, role FROM conversation_participants WHERE conversation_id = $1 AND user_id <> $2 AND NOT (role = 'admin' AND $3)", [conversation.id, auth.userId, conversation.to_direction]);
    for (const o of others) await notifyUsers(app, db, [o.user_id], o.role, notice);
    if (conversation.to_direction && auth.role !== 'admin') await notifyAdmins(app, db, notice);
  };

  route(app, 'POST', '/conversations', { roles: CORRESPONDENTS, body: { to: z.union([z.literal('direction'), id]), studentId: id.nullish(), subject: text(2, 120), body: text(1, 4000) }, limit: 20 }, async ({ db, auth, body }) => {
    const toDirection = body.to === 'direction' || auth.role === 'admin';
    let studentId: string | null = null;
    let other: { user_id: string; role: Role } | undefined;
    if (body.to !== 'direction') {
      other = (await contacts(db, auth)).find((c) => c.user_id === body.to && (auth.role === 'admin' || !body.studentId || c.student_id === body.studentId));
      if (!other) throw forbidden('Vous ne pouvez pas écrire à cette personne.');
      studentId = (other as { student_id?: string | null }).student_id ?? null;
    } else if (auth.role === 'admin') throw badRequest('Choisissez un destinataire.');
    const c = await db.one('INSERT INTO conversations (school_id, subject, student_id, to_direction, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, subject, to_direction', [auth.schoolId, body.subject, studentId, toDirection, auth.userId]);
    await markRead(db, auth, c.id);
    if (other) await db.run('INSERT INTO conversation_participants (school_id, conversation_id, user_id, role) VALUES ($1,$2,$3,$4)', [auth.schoolId, c.id, other.user_id, other.role]);
    await send(db, auth, c as never, body.body);
    return { id: c.id };
  });

  route(app, 'GET', '/conversations/:id', { roles: CORRESPONDENTS, params: { id } }, async ({ db, auth, params }) => {
    const c = await assertVisible(db, auth, params.id);
    await markRead(db, auth, c.id);
    return {
      id: c.id, subject: c.subject,
      messages: await db.all(
        `SELECT m.id, m.body, m.created_at, m.sender_id = $2 AS mine, u.full_name AS sender, coalesce((SELECT role::text FROM conversation_participants p WHERE p.conversation_id = m.conversation_id AND p.user_id = m.sender_id), 'admin') AS role
         FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = $1 ORDER BY m.created_at LIMIT 500`, [c.id, auth.userId]),
    };
  });

  route(app, 'POST', '/conversations/:id/messages', { roles: CORRESPONDENTS, params: { id }, body: { body: text(1, 4000) }, limit: 30 }, async ({ db, auth, params, body }) => {
    const c = await assertVisible(db, auth, params.id);
    if (!c.to_direction) {
      // Le lien parent ↔ enseignant doit toujours exister : un rattachement révoqué ferme la discussion.
      const other = await db.maybe('SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND user_id <> $2', [c.id, auth.userId]);
      if (!other || !(await contacts(db, auth)).some((x) => x.user_id === other.user_id)) throw forbidden('Cette conversation est fermée. Écrivez à la direction.');
    }
    await markRead(db, auth, c.id);
    await send(db, auth, c as never, body.body);
  });
}
