import type { Db } from '../core/db.js';
import { notFound } from '../core/errors.js';
import type { Auth } from '../core/http.js';

// Point unique de décision : qui peut voir quoi à l'intérieur d'un établissement.
// Un refus renvoie « introuvable » pour ne pas confirmer l'existence de l'élément.

const TEACHES = `(c.head_teacher_id = $2 OR EXISTS (SELECT 1 FROM class_subjects cs WHERE cs.class_id = c.id AND cs.teacher_id = $2))`;

export async function assertClassAccess(db: Db, auth: Auth, classId: string): Promise<{ id: string; academic_year_id: string; cycle: string; name: string; head_teacher_id: string | null }> {
  const row =
    auth.role === 'admin' ? await db.maybe('SELECT * FROM classes WHERE id = $1', [classId])
    : auth.role === 'teacher' ? await db.maybe(`SELECT c.* FROM classes c WHERE c.id = $1 AND ${TEACHES}`, [classId, auth.userId])
    : undefined;
  if (!row) throw notFound('Classe introuvable.');
  return row as never;
}

/** Cours = matière dans une classe. L'enseignant n'encode que ses propres cours. */
export async function assertCourseAccess(db: Db, auth: Auth, classSubjectId: string): Promise<{ id: string; class_id: string; max_points: number }> {
  const row =
    auth.role === 'admin' ? await db.maybe('SELECT * FROM class_subjects WHERE id = $1', [classSubjectId])
    : auth.role === 'teacher' ? await db.maybe('SELECT * FROM class_subjects WHERE id = $1 AND teacher_id = $2', [classSubjectId, auth.userId])
    : undefined;
  if (!row) throw notFound('Cours introuvable.');
  return row as never;
}

export async function assertStudentAccess(db: Db, auth: Auth, studentId: string): Promise<void> {
  const sql: Record<string, string> = {
    admin: 'SELECT 1 FROM students WHERE id = $1 AND $2::uuid IS NOT NULL',
    teacher: `SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id WHERE e.student_id = $1 AND e.status = 'active' AND ${TEACHES}`,
    parent: "SELECT 1 FROM student_guardians g JOIN students s ON s.id = g.student_id WHERE g.student_id = $1 AND g.parent_id = $2 AND g.status = 'verified' AND s.status = 'active'",
    student: "SELECT 1 FROM students WHERE id = $1 AND user_id = $2 AND status = 'active'",
  };
  if (!(await db.maybe(sql[auth.role]!, [studentId, auth.userId]))) throw notFound('Élève introuvable.');
}

export const teacherClassFilter = (alias: string, param: string) =>
  `(${alias}.head_teacher_id = ${param} OR EXISTS (SELECT 1 FROM class_subjects cs WHERE cs.class_id = ${alias}.id AND cs.teacher_id = ${param}))`;
