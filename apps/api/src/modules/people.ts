import { z } from 'zod';
import type { Db } from '../core/db.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { audit, day, id, optionalText, patch, route, text, today, type App, type Auth } from '../core/http.js';
import { normalizePhone } from '../core/security.js';
import { assertStudentAccess, teacherClassFilter } from './access.js';
import { createAccessLink } from './auth.js';
import { parseStudentsCsv } from './csv.js';
import { clearMfa } from './mfa.js';
import { notifyAdmins, notifyUsers } from './notify.js';
import { averageSql, balanceSql, currentYear, escapeLike, matches, nextCounter, studentName } from './sql.js';

const ADMIN = ['admin'] as const;
const RELATIONSHIPS = ['mere', 'pere', 'tuteur', 'autre'] as const;
const page = z.coerce.number().int().min(1).max(10_000).default(1);
const PAGE_SIZE = 25;

export function readPhone(value: string | null | undefined): string | null {
  if (!value) return null;
  const phone = normalizePhone(value);
  if (!phone) throw badRequest('Numéro de téléphone invalide. Exemple : 081 234 56 78.');
  return phone;
}

async function setRoles(db: Db, userId: string, roles: readonly string[]): Promise<void> {
  await db.run("DELETE FROM user_roles WHERE user_id = $1 AND NOT (role::text = ANY($2)) AND role <> 'student'", [userId, roles]);
  for (const role of roles) {
    await db.run('INSERT INTO user_roles (school_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [db.schoolId, userId, role]);
    if (role === 'teacher') await db.run('INSERT INTO teachers (school_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [db.schoolId, userId]);
    if (role === 'parent') await db.run('INSERT INTO parents (school_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [db.schoolId, userId]);
  }
}

async function createUser(db: Db, fields: { fullName: string; phone: string | null; email?: string | null; username?: string }, roles: readonly string[]): Promise<string> {
  if (!fields.phone && !fields.email && !fields.username) throw badRequest('Indiquez un numéro de téléphone ou une adresse e-mail.');
  const user = await db.one('INSERT INTO users (school_id, full_name, phone, email, username) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [db.schoolId, fields.fullName, fields.phone, fields.email ?? null, fields.username ?? null]);
  await setRoles(db, user.id, roles);
  return user.id;
}

/** Efface l'identité et les accès d'un compte. Les lignes comptables et pédagogiques qui le citent restent, sans nom. */
async function eraseAccount(db: Db, userId: string): Promise<void> {
  await clearMfa(db, userId);
  for (const table of ['sessions', 'access_tokens', 'notifications', 'user_roles']) await db.run(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
  await db.run('UPDATE parents SET address = NULL, occupation = NULL WHERE user_id = $1', [userId]);
  await db.run('UPDATE teachers SET speciality = NULL, on_leave = false WHERE user_id = $1', [userId]);
  await db.run("UPDATE student_guardians SET status = 'revoked' WHERE parent_id = $1", [userId]);
  await db.run(
    "UPDATE users SET full_name = 'Compte anonymisé', phone = NULL, email = NULL, username = 'anonyme-' || id, password_hash = NULL, status = 'disabled', last_login_at = NULL, anonymized_at = now() WHERE id = $1", [userId]);
}

/** Retrouve le parent par téléphone dans l'établissement, ou crée sa fiche (sans accès tant que le lien n'est pas activé). */
export async function findOrCreateParent(db: Db, fullName: string, phone: string): Promise<{ id: string; existing: boolean }> {
  const known = await db.maybe('SELECT id FROM users WHERE phone = $1', [phone]);
  if (!known) return { id: await createUser(db, { fullName, phone }, ['parent']), existing: false };
  await db.run("INSERT INTO user_roles (school_id, user_id, role) VALUES ($1,$2,'parent') ON CONFLICT DO NOTHING", [db.schoolId, known.id]);
  await db.run('INSERT INTO parents (school_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [db.schoolId, known.id]);
  return { id: known.id, existing: true };
}

export async function linkGuardian(db: Db, auth: Auth, studentId: string, parentId: string, relationship: string, verified: boolean): Promise<void> {
  await db.run(
    `INSERT INTO student_guardians (school_id, student_id, parent_id, relationship, status, decided_at, decided_by)
     VALUES ($1,$2,$3,$4,$5, CASE WHEN $5 = 'verified' THEN now() END, CASE WHEN $5 = 'verified' THEN $6::uuid END)
     ON CONFLICT (student_id, parent_id) DO UPDATE SET relationship = excluded.relationship, status = excluded.status, decided_at = excluded.decided_at, decided_by = excluded.decided_by`,
    [db.schoolId, studentId, parentId, relationship, verified ? 'verified' : 'pending', auth.userId]);
}

export async function enroll(db: Db, studentId: string, classId: string, on: string): Promise<void> {
  const target = await db.maybe('SELECT id, academic_year_id FROM classes WHERE id = $1', [classId]);
  if (!target) throw badRequest('Classe introuvable.');
  await db.run("UPDATE enrollments SET status = 'transferred', left_on = $3 WHERE student_id = $1 AND academic_year_id = $2 AND status = 'active'", [studentId, target.academic_year_id, on]);
  await db.run('INSERT INTO enrollments (school_id, student_id, class_id, academic_year_id, enrolled_on) VALUES ($1,$2,$3,$4,$5)', [db.schoolId, studentId, classId, target.academic_year_id, on]);
}

export async function createStudent(db: Db, s: { lastName: string; middleName?: string | null; firstName: string; gender?: string | null; birthDate?: string | null; birthPlace?: string | null; address?: string | null; matricule?: string | null }): Promise<{ id: string; matricule: string }> {
  const matricule = s.matricule || `ELV-${String(await nextCounter(db, 'matricule')).padStart(4, '0')}`;
  return db.one('INSERT INTO students (school_id, matricule, last_name, middle_name, first_name, gender, birth_date, birth_place, address) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, matricule',
    [db.schoolId, matricule, s.lastName, s.middleName ?? null, s.firstName, s.gender ?? null, s.birthDate ?? null, s.birthPlace ?? null, s.address ?? null]);
}

export function peopleModule(app: App): void {
  // Élèves -------------------------------------------------------------------
  route(app, 'GET', '/students', {
    roles: ['admin', 'teacher'],
    query: { q: z.string().trim().max(80).default(''), classId: id.optional(), status: z.enum(['active', 'archived']).default('active'), page },
  }, async ({ db, auth, query }) => {
    const year = await db.maybe('SELECT id FROM academic_years WHERE is_current');
    const params: unknown[] = [year?.id ?? null, query.status, escapeLike(query.q), query.classId ?? null];
    let where = `s.status = $2 AND ($4::uuid IS NULL OR c.id = $4)
      AND ($3 = '' OR ${matches(`concat_ws(' ', s.first_name, s.last_name, s.middle_name, s.first_name, s.matricule, c.name)`, '$3')})`;
    if (auth.role === 'teacher') {
      params.push(auth.userId);
      where += ` AND c.id IS NOT NULL AND ${teacherClassFilter('c', '$5')}`;
    }
    const from = `FROM students s LEFT JOIN enrollments e ON e.student_id = s.id AND e.academic_year_id = $1 AND e.status = 'active' LEFT JOIN classes c ON c.id = e.class_id WHERE ${where}`;
    const { total } = await db.one(`SELECT count(*) AS total ${from}`, params);
    const n = params.length;
    const items = await db.all(
      `SELECT s.id, s.matricule, ${studentName('s')} AS name, c.name AS class_name, ${averageSql('s.id', '$1', false)} AS average,
              (SELECT r.status FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id WHERE r.student_id = s.id AND sh.day = $${n + 1}) AS today
              ${auth.role === 'admin' ? `, ${balanceSql('s.id')} AS balance` : ''}
       ${from} ORDER BY s.last_name, s.middle_name, s.first_name LIMIT ${PAGE_SIZE} OFFSET $${n + 2}`,
      [...params, today(auth.timezone), (query.page - 1) * PAGE_SIZE]);
    return { items, total, page: query.page, pageSize: PAGE_SIZE };
  });

  const identity = {
    lastName: text(1, 60), middleName: optionalText(60), firstName: text(1, 60), gender: z.enum(['F', 'M']).nullish(),
    birthDate: day.nullish(), birthPlace: optionalText(80), address: optionalText(200),
  };

  route(app, 'POST', '/students', { roles: ADMIN, body: { ...identity, matricule: optionalText(30), classId: id.nullish() } }, async ({ db, auth, body }) => {
    if (body.birthDate && body.birthDate > today(auth.timezone)) throw badRequest('La date de naissance est dans le futur.');
    const student = await createStudent(db, body);
    if (body.classId) await enroll(db, student.id, body.classId, today(auth.timezone));
    await audit(db, auth, 'eleve.creation', { type: 'student', id: student.id }, { matricule: student.matricule });
    return student;
  });

  route(app, 'POST', '/students/import', { roles: ADMIN, body: { csv: z.string().min(10).max(900_000), dryRun: z.boolean(), guardiansVerified: z.boolean().default(false) }, bodyLimit: 1_000_000, limit: 10 }, async ({ db, auth, body }) => {
    const year = await currentYear(db);
    const classes = await db.all<{ id: string; name: string }>('SELECT id, name FROM classes WHERE academic_year_id = $1', [year.id]);
    const { rows, errors } = parseStudentsCsv(body.csv, classes, today(auth.timezone));
    const known = new Set((await db.all("SELECT lower(unaccent(concat_ws('|', last_name, middle_name, first_name, birth_date))) AS k FROM students WHERE status = 'active'")).map((r) => r.k));
    const keys = await db.all<{ k: string }>(`SELECT lower(unaccent(k)) AS k FROM unnest($1::text[]) WITH ORDINALITY AS t(k, n) ORDER BY n`, [rows.map((r) => [r.lastName, r.middleName, r.firstName, r.birthDate].filter(Boolean).join('|'))]);
    rows.forEach((r, i) => {
      const key = keys[i]!.k;
      if (known.has(key)) errors.push({ line: r.line, message: `${r.firstName} ${r.lastName} existe déjà.` });
      known.add(key);
    });
    if (errors.length || body.dryRun) return { imported: 0, valid: rows.length, errors: errors.sort((x, y) => x.line - y.line).slice(0, 100) };
    for (const r of rows) {
      const student = await createStudent(db, r);
      await enroll(db, student.id, r.classId, today(auth.timezone));
      if (r.parentName && r.parentPhone) {
        const parent = await findOrCreateParent(db, r.parentName, r.parentPhone);
        await linkGuardian(db, auth, student.id, parent.id, r.relationship, body.guardiansVerified);
      }
    }
    await audit(db, auth, 'eleve.import', undefined, { nombre: rows.length, liens_verifies: body.guardiansVerified });
    return { imported: rows.length, valid: rows.length, errors: [] };
  });

  route(app, 'GET', '/students/:id', { roles: ['admin', 'teacher'], params: { id } }, async ({ db, auth, params }) => {
    await assertStudentAccess(db, auth, params.id);
    const admin = auth.role === 'admin';
    const year = await db.maybe('SELECT id FROM academic_years WHERE is_current');
    const student = await db.one(
      `SELECT s.id, s.matricule, s.last_name, s.middle_name, s.first_name, ${studentName('s')} AS name, s.gender, s.birth_date, s.status,
              c.id AS class_id, c.name AS class_name, ${averageSql('s.id', '$2', false)} AS average
              ${admin ? `, s.birth_place, s.address, ${balanceSql('s.id')} AS balance, u.id AS account_id, u.status AS account_status` : ''}
       FROM students s LEFT JOIN enrollments e ON e.student_id = s.id AND e.academic_year_id = $2 AND e.status = 'active' LEFT JOIN classes c ON c.id = e.class_id
       LEFT JOIN users u ON u.id = s.user_id WHERE s.id = $1`, [params.id, year?.id ?? null]);
    // L'enseignant voit qui est le responsable, pas ses coordonnées : le contact passe par la messagerie.
    const guardians = await db.all(
      `SELECT g.id, g.parent_id, u.full_name, g.relationship, g.status ${admin ? ', u.phone, u.email, u.status AS account_status' : ''}
       FROM student_guardians g JOIN users u ON u.id = g.parent_id WHERE g.student_id = $1 ${admin ? "AND g.status <> 'revoked'" : "AND g.status = 'verified'"} ORDER BY u.full_name`, [params.id]);
    const history = await db.all('SELECT y.label AS year, c.name AS class_name, e.status, e.enrolled_on, e.left_on FROM enrollments e JOIN classes c ON c.id = e.class_id JOIN academic_years y ON y.id = e.academic_year_id WHERE e.student_id = $1 ORDER BY e.enrolled_on DESC', [params.id]);
    return { ...student, guardians, history };
  });

  route(app, 'PATCH', '/students/:id', { roles: ADMIN, params: { id }, body: { ...identity, lastName: identity.lastName.optional(), firstName: identity.firstName.optional() } }, async ({ db, auth, params, body }) => {
    const n = await patch(db, 'students', 'id', params.id, {
      last_name: body.lastName, middle_name: body.middleName, first_name: body.firstName, gender: body.gender, birth_date: body.birthDate, birth_place: body.birthPlace, address: body.address,
    });
    if (!n) throw notFound('Élève introuvable.');
    await audit(db, auth, 'eleve.modification', { type: 'student', id: params.id }, { champs: Object.keys(body) });
  });

  route(app, 'POST', '/students/:id/enroll', { roles: ADMIN, params: { id }, body: { classId: id } }, async ({ db, auth, params, body }) => {
    await assertStudentAccess(db, auth, params.id);
    await enroll(db, params.id, body.classId, today(auth.timezone));
    await audit(db, auth, 'eleve.inscription', { type: 'student', id: params.id }, { classe: body.classId });
  });

  route(app, 'POST', '/students/:id/archive', { roles: ADMIN, params: { id }, body: { archived: z.boolean() } }, async ({ db, auth, params, body }) => {
    const n = await db.run("UPDATE students SET status = $2 WHERE id = $1 AND status <> 'anonymized'", [params.id, body.archived ? 'archived' : 'active']);
    if (!n) throw notFound('Élève introuvable.');
    if (body.archived) await db.run("UPDATE enrollments SET status = 'left', left_on = $2 WHERE student_id = $1 AND status = 'active'", [params.id, today(auth.timezone)]);
    await audit(db, auth, body.archived ? 'eleve.archivage' : 'eleve.reactivation', { type: 'student', id: params.id });
  });

  // Droits sur les données personnelles : copie et effacement.
  route(app, 'GET', '/students/:id/export', { roles: ADMIN, params: { id } }, async ({ db, auth, params }) => {
    await assertStudentAccess(db, auth, params.id);
    await audit(db, auth, 'eleve.export', { type: 'student', id: params.id });
    const all = (sql: string) => db.all(sql, [params.id]);
    return {
      unites: 'Montants en francs (CDF) ou en cents de dollar (USD). Taux : francs pour 1 dollar.',
      eleve: await db.one('SELECT matricule, last_name, middle_name, first_name, gender, birth_date, birth_place, address, status, created_at FROM students WHERE id = $1', [params.id]),
      responsables: await all('SELECT u.full_name, u.phone, u.email, g.relationship, g.status FROM student_guardians g JOIN users u ON u.id = g.parent_id WHERE g.student_id = $1'),
      inscriptions: await all('SELECT y.label AS annee, c.name AS classe, e.status, e.enrolled_on, e.left_on FROM enrollments e JOIN classes c ON c.id = e.class_id JOIN academic_years y ON y.id = e.academic_year_id WHERE e.student_id = $1'),
      presences: await all('SELECT sh.day, r.status, r.note FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id WHERE r.student_id = $1 ORDER BY sh.day'),
      notes: await all('SELECT sb.name AS matiere, a.title, a.given_on, g.score, a.max_score, g.is_absent FROM grades g JOIN assessments a ON a.id = g.assessment_id JOIN class_subjects cs ON cs.id = a.class_subject_id JOIN subjects sb ON sb.id = cs.subject_id WHERE g.student_id = $1 ORDER BY a.given_on'),
      frais: await all('SELECT label, currency AS monnaie, amount AS montant, discount AS remise, due_on, cancelled_at FROM invoices WHERE student_id = $1'),
      paiements: await all('SELECT receipt_no, currency AS monnaie_recue, amount AS montant_recu, credited_currency AS monnaie_du_compte, credited_amount AS montant_porte_au_compte, rate AS taux, method, status, created_at FROM payments WHERE student_id = $1'),
    };
  });

  route(app, 'POST', '/students/:id/anonymize', { roles: ADMIN, params: { id }, body: { confirmMatricule: text(1, 30) } }, async ({ db, auth, params, body }) => {
    const student = await db.maybe(`SELECT matricule, status, user_id, ${studentName('s')} AS name FROM students s WHERE id = $1 FOR UPDATE`, [params.id]);
    if (!student) throw notFound('Élève introuvable.');
    if (student.status !== 'archived') throw conflict("Archivez d'abord ce dossier : seuls les dossiers archivés peuvent être anonymisés.");
    if (student.matricule !== body.confirmMatricule) throw badRequest('Le matricule saisi ne correspond pas.');
    await db.run(`UPDATE students SET status = 'anonymized', last_name = 'Anonymisé', middle_name = NULL, first_name = 'Élève', matricule = 'ANONYME-' || id, gender = NULL, birth_date = NULL, birth_place = NULL, address = NULL, user_id = NULL WHERE id = $1`, [params.id]);
    await db.run("UPDATE student_guardians SET status = 'revoked' WHERE student_id = $1", [params.id]);
    await db.run('UPDATE attendance_records SET note = NULL WHERE student_id = $1', [params.id]);
    await db.run(
      `DELETE FROM notifications WHERE link LIKE $2 OR link IN (SELECT '/recu/' || id FROM payments WHERE student_id = $1) OR position($3 IN body) > 0`, [params.id, `/enfant/${params.id}/%`, student.name]);
    await db.run('UPDATE payments SET payer_name = NULL, payer_phone = NULL WHERE student_id = $1', [params.id]);
    if (student.user_id) await eraseAccount(db, student.user_id);
    await audit(db, auth, 'eleve.anonymisation', { type: 'student', id: params.id });
  });

  route(app, 'POST', '/students/:id/account', { roles: ADMIN, params: { id } }, async ({ db, auth, params }) => {
    const student = await db.maybe(`SELECT matricule, user_id, ${studentName('s')} AS name FROM students s WHERE id = $1 AND status = 'active' FOR UPDATE`, [params.id]);
    if (!student) throw notFound('Élève introuvable.');
    const userId: string = student.user_id ?? (await createUser(db, { fullName: student.name, phone: null, username: student.matricule.toLowerCase() }, ['student']));
    if (!student.user_id) await db.run('UPDATE students SET user_id = $2 WHERE id = $1', [params.id, userId]);
    await audit(db, auth, 'compte.lien_acces', { type: 'user', id: userId });
    return { identifier: student.matricule, ...(await createAccessLink(app, db, userId, auth.userId)) };
  });

  // Responsables -------------------------------------------------------------
  route(app, 'POST', '/students/:id/guardians', {
    roles: ADMIN, params: { id },
    body: { fullName: text(2, 120), phone: text(6, 20), relationship: z.enum(RELATIONSHIPS), identityChecked: z.literal(true, 'Confirmez avoir vérifié le lien de parenté.') },
  }, async ({ db, auth, params, body }) => {
    await assertStudentAccess(db, auth, params.id);
    const parent = await findOrCreateParent(db, body.fullName, readPhone(body.phone)!);
    await linkGuardian(db, auth, params.id, parent.id, body.relationship, true);
    await audit(db, auth, 'parente.verification', { type: 'student', id: params.id }, { parent: parent.id });
    return parent;
  });

  route(app, 'GET', '/guardians/pending', { roles: ADMIN }, ({ db }) =>
    db.all(`SELECT g.id, g.relationship, g.requested_at, u.full_name AS parent, u.phone, s.id AS student_id, ${studentName('s')} AS student, s.matricule
            FROM student_guardians g JOIN users u ON u.id = g.parent_id JOIN students s ON s.id = g.student_id WHERE g.status = 'pending' ORDER BY g.requested_at`));

  route(app, 'PATCH', '/guardians/:id', { roles: ADMIN, params: { id }, body: { status: z.enum(['verified', 'revoked']) } }, async ({ db, auth, params, body }) => {
    const link = await db.maybe(`UPDATE student_guardians g SET status = $2, decided_at = now(), decided_by = $3 FROM students s WHERE g.id = $1 AND s.id = g.student_id RETURNING g.parent_id, g.student_id, ${studentName('s')} AS student`, [params.id, body.status, auth.userId]);
    if (!link) throw notFound('Lien introuvable.');
    await audit(db, auth, body.status === 'verified' ? 'parente.verification' : 'parente.revocation', { type: 'student', id: link.student_id }, { parent: link.parent_id });
    if (body.status === 'verified') await notifyUsers(app, db, [link.parent_id], 'parent', { kind: 'parente', title: 'Rattachement confirmé', body: `Vous pouvez maintenant suivre la scolarité de ${link.student}.`, link: '/' });
  });

  /** Demande d'un parent. La réponse est identique que l'élève existe ou non. */
  route(app, 'POST', '/guardians/request', { roles: ['parent'], body: { matricule: text(3, 30), birthDate: day, relationship: z.enum(RELATIONSHIPS) }, limit: 5 }, async ({ db, auth, body }) => {
    const student = await db.maybe("SELECT id FROM students WHERE upper(matricule) = upper($1) AND birth_date = $2 AND status = 'active'", [body.matricule, body.birthDate]);
    if (student) {
      const created = await db.run("INSERT INTO student_guardians (school_id, student_id, parent_id, relationship) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [auth.schoolId, student.id, auth.userId, body.relationship]);
      if (created) await notifyAdmins(app, db, { kind: 'parente', title: 'Demande de rattachement', body: `${auth.fullName} demande à suivre un élève. À vérifier.`, link: '/familles' });
    }
    return { message: "Si ces informations correspondent à un élève, la direction recevra votre demande et la vérifiera." };
  });

  // Comptes ------------------------------------------------------------------
  route(app, 'GET', '/users', { roles: ADMIN, query: { role: z.enum(['admin', 'teacher', 'parent']), q: z.string().trim().max(80).default(''), page } }, async ({ db, query }) => {
    const params = [query.role, escapeLike(query.q)];
    const from = `FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = $1 LEFT JOIN teachers t ON t.user_id = u.id
      WHERE $2 = '' OR ${matches(`concat_ws(' ', u.full_name, u.phone, u.email, t.speciality)`, '$2')}`;
    const { total } = await db.one(`SELECT count(*) AS total ${from}`, params);
    const items = await db.all(
      `SELECT u.id, u.full_name, u.phone, u.email, u.status, u.last_login_at, t.speciality, coalesce(t.on_leave, false) AS on_leave,
              EXISTS (SELECT 1 FROM user_mfa m WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL) AS mfa,
              ARRAY(SELECT role::text FROM user_roles x WHERE x.user_id = u.id ORDER BY x.role) AS roles,
              ARRAY(SELECT DISTINCT c.name FROM class_subjects cs JOIN classes c ON c.id = cs.class_id JOIN academic_years y ON y.id = c.academic_year_id AND y.is_current WHERE cs.teacher_id = u.id ORDER BY c.name) AS classes,
              ARRAY(SELECT ${studentName('s')} FROM student_guardians g JOIN students s ON s.id = g.student_id WHERE g.parent_id = u.id AND g.status = 'verified' ORDER BY 1) AS children
       ${from} ORDER BY u.full_name LIMIT ${PAGE_SIZE} OFFSET $3`, [...params, (query.page - 1) * PAGE_SIZE]);
    return { items, total, page: query.page, pageSize: PAGE_SIZE };
  });

  const roles = z.array(z.enum(['admin', 'teacher', 'parent'])).min(1).max(3);

  route(app, 'POST', '/users', { roles: ADMIN, body: { fullName: text(2, 120), phone: optionalText(20), email: z.email().toLowerCase().nullish(), roles, speciality: optionalText(80) } }, async ({ db, auth, body }) => {
    const userId = await createUser(db, { fullName: body.fullName, phone: readPhone(body.phone), email: body.email }, body.roles);
    if (body.speciality) await db.run('UPDATE teachers SET speciality = $2 WHERE user_id = $1', [userId, body.speciality]);
    await audit(db, auth, 'compte.creation', { type: 'user', id: userId }, { roles: body.roles });
    return { id: userId, ...(await createAccessLink(app, db, userId, auth.userId)) };
  });

  route(app, 'PATCH', '/users/:id', {
    roles: ADMIN, params: { id },
    body: { fullName: text(2, 120).optional(), phone: optionalText(20), email: z.email().toLowerCase().nullish(), roles: roles.optional(), speciality: optionalText(80), onLeave: z.boolean().optional(), disabled: z.boolean().optional() },
  }, async ({ db, auth, params, body }) => {
    if (params.id === auth.userId && (body.disabled || (body.roles && !body.roles.includes('admin')))) throw conflict('Vous ne pouvez pas retirer votre propre accès de direction.');
    const phone = body.phone === undefined ? undefined : readPhone(body.phone);
    // Réactivation : retour à « active » si un mot de passe existe, sinon « invited ».
    const current = await db.maybe('SELECT password_hash IS NOT NULL AS has_password FROM users WHERE id = $1 AND anonymized_at IS NULL', [params.id]);
    if (!current) throw notFound('Compte introuvable.');
    const status = body.disabled === undefined ? undefined : body.disabled ? 'disabled' : current.has_password ? 'active' : 'invited';
    await patch(db, 'users', 'id', params.id, { full_name: body.fullName, phone, email: body.email, status });
    if (body.disabled) await db.run('DELETE FROM sessions WHERE user_id = $1', [params.id]);
    if (body.roles) await setRoles(db, params.id, body.roles);
    await patch(db, 'teachers', 'user_id', params.id, { speciality: body.speciality, on_leave: body.onLeave });
    await audit(db, auth, 'compte.modification', { type: 'user', id: params.id }, { champs: Object.keys(body), ...(body.roles ? { roles: body.roles } : {}) });
  });

  route(app, 'POST', '/users/:id/anonymize', { roles: ADMIN, params: { id }, body: { confirmName: text(1, 120) } }, async ({ db, auth, params, body }) => {
    const user = await db.maybe('SELECT full_name, status, EXISTS (SELECT 1 FROM students s WHERE s.user_id = u.id) AS is_student FROM users u WHERE id = $1 AND anonymized_at IS NULL FOR UPDATE', [params.id]);
    if (!user) throw notFound('Compte introuvable.');
    if (user.is_student) throw conflict("Ce compte appartient à un élève : passez par son dossier.");
    if (user.status !== 'disabled') throw conflict("Désactivez d'abord ce compte : seuls les comptes désactivés peuvent être anonymisés.");
    if (user.full_name.trim().toLowerCase() !== body.confirmName.toLowerCase()) throw badRequest('Le nom saisi ne correspond pas.');
    // Payeur : ses paiements Mobile Money, et ceux enregistrés à son nom pour ses enfants.
    await db.run(
      `UPDATE payments SET payer_name = NULL, payer_phone = NULL WHERE (created_by = $1 AND method = 'mobile_money')
         OR (lower(payer_name) = lower($2) AND student_id IN (SELECT student_id FROM student_guardians WHERE parent_id = $1))`, [params.id, user.full_name]);
    await db.run('DELETE FROM notifications WHERE position($1 IN title) > 0 OR position($1 IN body) > 0', [user.full_name]);
    // Les classes de l'année en cours redeviennent « sans enseignant » : la direction voit qu'il faut les attribuer.
    await db.run('UPDATE class_subjects SET teacher_id = NULL WHERE teacher_id = $1 AND class_id IN (SELECT c.id FROM classes c JOIN academic_years y ON y.id = c.academic_year_id AND y.is_current)', [params.id]);
    await db.run('UPDATE classes SET head_teacher_id = NULL WHERE head_teacher_id = $1 AND academic_year_id IN (SELECT id FROM academic_years WHERE is_current)', [params.id]);
    await eraseAccount(db, params.id);
    await audit(db, auth, 'compte.anonymisation', { type: 'user', id: params.id });
  });

  route(app, 'POST', '/users/:id/access-link', { roles: ADMIN, params: { id } }, async ({ db, auth, params }) => {
    const user = await db.maybe('SELECT status, phone, email, username FROM users WHERE id = $1 AND anonymized_at IS NULL', [params.id]);
    if (!user) throw notFound('Compte introuvable.');
    if (user.status === 'disabled') throw conflict("Réactivez d'abord ce compte.");
    await audit(db, auth, 'compte.lien_acces', { type: 'user', id: params.id });
    return { identifier: user.phone ?? user.email ?? user.username, ...(await createAccessLink(app, db, params.id, auth.userId)) };
  });
}
