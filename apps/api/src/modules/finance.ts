import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, Row } from '../core/db.js';
import { AppError, badRequest, conflict, notFound } from '../core/errors.js';
import { audit, day, id, optionalText, route, text, today, type App, type Auth } from '../core/http.js';
import { createProvider, OPERATORS, type PaymentProvider } from '../payments/provider.js';
import { assertStudentAccess } from './access.js';
import { convert, CURRENCIES, money, received, settlement, type Balance, type Currency, type Paid } from './money.js';
import { notifyAdmins, notifyGuardians } from './notify.js';
import { readPhone } from './people.js';
import { balanceSql, currentYear, dueSql, escapeLike, matches, nextCounter, studentName } from './sql.js';

const ADMIN = ['admin'] as const;
const FAMILY_FINANCE = ['admin', 'parent'] as const;
const currency = z.enum(CURRENCIES);
const amount = z.number().int().min(100, 'Montant minimum : 100 FC ou 1 $.').max(1_000_000_000);
/** 100 000 $ : au-delà, il s'agit d'une erreur de saisie, souvent des francs entrés comme dollars. */
const MAX_USD = 10_000_000;
const PENDING_HOURS = 24;
/** Payé à la caisse dans l'autre monnaie, le solde tombe rarement sur un billet : on accepte l'arrondi à la coupure supérieure. L'excédent devient une avance. */
const CASH_ROUNDING: Balance = { CDF: 500, USD: 100 };
/** Écart au-delà duquel un nouveau taux doit être confirmé : un zéro oublié fausserait tous les paiements du jour. */
const UNUSUAL_RATE_CHANGE = 0.2;

/** Sérialise les opérations financières d'un même élève. */
async function lockStudent(db: Db, studentId: string): Promise<{ name: string; balance: Balance }> {
  if (!(await db.maybe('SELECT 1 FROM students WHERE id = $1 FOR UPDATE', [studentId]))) throw notFound('Élève introuvable.');
  return db.one(`SELECT ${studentName('s')} AS name, ${balanceSql('s.id')} AS balance FROM students s WHERE s.id = $1`, [studentId]);
}

/** Répartit les paiements confirmés sur les factures de la même monnaie, de la plus ancienne échéance à la plus récente. */
async function reallocate(db: Db, studentId: string): Promise<void> {
  await db.run('DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE student_id = $1)', [studentId]);
  const allInvoices = await db.all<{ id: string; currency: Currency; due: number }>('SELECT id, currency, amount - discount AS due FROM invoices WHERE student_id = $1 AND cancelled_at IS NULL ORDER BY due_on, created_at, id', [studentId]);
  const allPayments = await db.all<{ id: string; currency: Currency; amount: number }>("SELECT id, credited_currency AS currency, credited_amount AS amount FROM payments WHERE student_id = $1 AND status = 'confirme' ORDER BY confirmed_at, id", [studentId]);
  for (const c of CURRENCIES) {
    const invoices = allInvoices.filter((x) => x.currency === c);
    let i = 0;
    for (const p of allPayments.filter((x) => x.currency === c)) {
      let left = p.amount;
      while (left > 0 && i < invoices.length) {
        const invoice = invoices[i]!;
        const part = Math.min(left, invoice.due);
        if (part > 0) await db.run('INSERT INTO payment_allocations (school_id, payment_id, invoice_id, currency, amount) VALUES ($1,$2,$3,$4,$5)', [db.schoolId, p.id, invoice.id, c, part]);
        left -= part;
        invoice.due -= part;
        if (invoice.due === 0) i++;
      }
    }
  }
}

export interface Totals { currency: Currency; expected: number; collected: number; overdue: number }
/** Totaux de l'année par monnaie. « Encaissé » compte les paiements convertis, dans la monnaie des frais. */
export async function financeTotals(db: Db, now: string): Promise<Totals[]> {
  const rows = await db.all<Totals>(
    `SELECT i.currency, sum(i.amount - i.discount)::bigint AS expected, sum(coalesce(a.paid, 0))::bigint AS collected,
            coalesce(sum(i.amount - i.discount - coalesce(a.paid, 0)) FILTER (WHERE i.due_on < $1), 0)::bigint AS overdue
     FROM invoices i JOIN academic_years y ON y.id = i.academic_year_id AND y.is_current LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM payment_allocations WHERE invoice_id = i.id) a ON true
     WHERE i.cancelled_at IS NULL GROUP BY i.currency ORDER BY i.currency`, [now]);
  return rows.length ? rows : [{ currency: 'CDF', expected: 0, collected: 0, overdue: 0 }];
}

const currentRate = (db: Db) => db.maybe<{ rate: number; since: string }>('SELECT rate, created_at AS since FROM exchange_rates ORDER BY id DESC LIMIT 1');

interface Payable { amount: number; currency: Currency; creditedCurrency: Currency; rate?: number | null }
/** Ce qu'un paiement porte au compte. Le taux est celui de l'école : celui envoyé par l'écran sert seulement à détecter qu'il a changé entre-temps. */
async function quote(db: Db, body: Payable, due: number, rounding: Balance | null): Promise<{ credited: number; rate: number | null }> {
  // Pas de minimum en dollars : une conversion peut laisser quelques cents à régler.
  if (body.currency === 'CDF' && body.amount < 100) throw badRequest('Montant minimum : 100 FC.');
  const same = body.currency === body.creditedCurrency;
  let rate: number | null = null;
  if (!same) {
    const current = await currentRate(db);
    if (!current) throw conflict("L'établissement n'a pas encore fixé le taux du dollar.", undefined, 'taux_manquant');
    if (body.rate !== current.rate) throw conflict(`Le taux de l'école a changé : 1 $ = ${money(current.rate, 'CDF')}. Vérifiez le montant puis recommencez.`, { rate: current.rate }, 'taux_modifie');
    rate = current.rate;
  }
  const exact = settlement(Math.max(0, due), body.creditedCurrency, body.currency, rate ?? 1);
  if (exact === 0 || body.amount > exact + (same ? 0 : (rounding?.[body.currency] ?? 0))) throw conflict(`Le montant dépasse le solde dû (${money(exact, body.currency)}).`, { exact }, 'montant_excessif');
  return { credited: convert(body.amount, body.currency, body.creditedCurrency, rate ?? 1), rate };
}

async function issueInvoices(db: Db, feeId: string): Promise<string[]> {
  const rows = await db.all<{ student_id: string }>(
    `INSERT INTO invoices (school_id, student_id, academic_year_id, fee_id, label, currency, amount, due_on)
     SELECT f.school_id, e.student_id, f.academic_year_id, f.id, f.label, f.currency, f.amount, f.due_on
     FROM fees f JOIN classes c ON c.academic_year_id = f.academic_year_id AND (f.class_id IS NULL OR c.id = f.class_id) AND (f.cycle IS NULL OR c.cycle = f.cycle)
     JOIN enrollments e ON e.class_id = c.id AND e.status = 'active' WHERE f.id = $1
     ON CONFLICT (fee_id, student_id) DO NOTHING RETURNING student_id`, [feeId]);
  for (const r of rows) await reallocate(db, r.student_id);
  return rows.map((r) => r.student_id);
}

const nextReceipt = async (db: Db, timezone: string) => {
  const year = today(timezone).slice(0, 4);
  return `REC-${year}-${String(await nextCounter(db, `recu-${year}`)).padStart(6, '0')}`;
};

const event = (db: Db, paymentId: string, source: string, outcome: string) =>
  db.run('INSERT INTO payment_events (school_id, payment_id, source, outcome) VALUES ($1,$2,$3,$4)', [db.schoolId, paymentId, source, outcome]);

/**
 * Interroge le prestataire puis applique le résultat. Seule voie de confirmation d'un paiement Mobile Money.
 * Peut être appelée plusieurs fois ou en parallèle sans double effet.
 */
export async function settle(app: App, provider: PaymentProvider, schoolId: string, paymentId: string): Promise<void> {
  const ref = await app.database.tenant(schoolId, (db) => db.maybe('SELECT provider_ref, provider FROM payments WHERE id = $1', [paymentId]));
  if (!ref || ref.provider !== provider.name) return;
  const status = await provider.fetchStatus(ref.provider_ref);
  await app.database.tenant(schoolId, async (db) => {
    const head = await db.maybe('SELECT student_id FROM payments WHERE id = $1', [paymentId]);
    if (!head) return;
    const student = await lockStudent(db, head.student_id);
    const p = await db.one<Row & Paid>("SELECT *, expires_at < now() AS expired FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
    // « expire » reste confirmable : le prestataire peut répondre très tard.
    if (!['en_attente', 'expire'].includes(p.status)) return;

    const fail = async (reason: string) => {
      await db.run("UPDATE payments SET status = 'echoue', failure_reason = $2 WHERE id = $1", [p.id, reason]);
      await event(db, p.id, 'verification', `echoue : ${reason}`);
      await notifyGuardians(app, db, p.student_id, { kind: 'paiement', title: 'Paiement non abouti', body: `Le paiement de ${money(p.amount, p.currency)} pour ${student.name} n'a pas abouti. ${reason}`, link: `/enfant/${p.student_id}/frais` });
    };

    if (status.state === 'failed') return fail(status.reason ?? 'Refusé par l’opérateur.');
    if (status.state === 'succeeded') {
      if (status.amount !== p.amount || status.currency !== p.currency) {
        await fail('Montant différent de celui demandé : la direction va vérifier.');
        await notifyAdmins(app, db, { kind: 'paiement', title: 'Paiement à vérifier', body: `Montant encaissé différent du montant demandé pour ${student.name}.`, link: '/finances' });
        await db.run("INSERT INTO audit_logs (school_id, action, entity_type, entity_id, details) VALUES ($1,'paiement.montant_different','payment',$2,$3)", [db.schoolId, p.id, JSON.stringify({ montant: `attendu ${money(p.amount, p.currency)}`, valeur_recue: status.amount ?? null, devise_recue: status.currency ?? null })]);
        return;
      }
      const { timezone } = await db.one('SELECT timezone FROM schools');
      const receipt = await nextReceipt(db, timezone);
      await db.run("UPDATE payments SET status = 'confirme', confirmed_at = now(), receipt_no = $2, failure_reason = NULL WHERE id = $1", [p.id, receipt]);
      await reallocate(db, p.student_id);
      await event(db, p.id, 'verification', 'confirme');
      await notifyGuardians(app, db, p.student_id, { kind: 'paiement', title: p.is_simulated ? 'Paiement confirmé (simulation)' : 'Paiement confirmé', body: `${received(p)} pour ${student.name}. Reçu ${receipt}.`, link: `/recu/${p.id}` });
      return;
    }
    if (p.status === 'en_attente' && p.expired) {
      await db.run("UPDATE payments SET status = 'expire', failure_reason = 'Aucune confirmation de l’opérateur.' WHERE id = $1", [p.id]);
      await event(db, p.id, 'verification', 'expire');
    }
  });
}

export async function settlePending(app: App, provider: PaymentProvider): Promise<void> {
  const { rows } = await app.database.pool.query<{ payment_id: string; school_id: string }>('SELECT * FROM payments_list_pending(100)');
  for (const r of rows) await settle(app, provider, r.school_id, r.payment_id);
}

export function financeModule(app: App): PaymentProvider | null {
  const provider = createProvider(app.config);

  // Frais et factures --------------------------------------------------------
  route(app, 'GET', '/fees', { roles: ADMIN }, ({ db }) =>
    db.all(
      `SELECT f.id, f.label, f.currency, f.amount, f.due_on, f.cycle, c.name AS class_name, count(i.id) AS invoices, coalesce(sum(i.amount - i.discount), 0)::bigint AS expected,
              coalesce(sum((SELECT sum(a.amount) FROM payment_allocations a WHERE a.invoice_id = i.id)), 0)::bigint AS collected
       FROM fees f JOIN academic_years y ON y.id = f.academic_year_id AND y.is_current LEFT JOIN classes c ON c.id = f.class_id LEFT JOIN invoices i ON i.fee_id = f.id AND i.cancelled_at IS NULL
       GROUP BY f.id, c.name ORDER BY f.due_on, f.created_at`));

  route(app, 'POST', '/fees', { roles: ADMIN, body: { label: text(2, 100), amount, currency, dueOn: day, cycle: z.enum(['maternelle', 'primaire', 'secondaire']).nullish(), classId: id.nullish() } }, async ({ db, auth, body }) => {
    if (body.cycle && body.classId) throw badRequest('Choisissez un cycle ou une classe, pas les deux.');
    if (body.currency === 'USD' && body.amount > MAX_USD) throw badRequest(`Ce montant est très élevé pour des dollars (${money(body.amount, 'USD')}). Vérifiez la monnaie.`);
    const year = await currentYear(db);
    const fee = await db.one('INSERT INTO fees (school_id, academic_year_id, label, currency, amount, due_on, cycle, class_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
      [auth.schoolId, year.id, body.label, body.currency, body.amount, body.dueOn, body.cycle ?? null, body.classId ?? null, auth.userId]);
    const students = await issueInvoices(db, fee.id);
    for (const s of students) await notifyGuardians(app, db, s, { kind: 'frais', title: 'Nouveaux frais scolaires', body: `${body.label} : ${money(body.amount, body.currency)}, à régler avant le ${body.dueOn.split('-').reverse().join('/')}.`, link: `/enfant/${s}/frais` });
    await audit(db, auth, 'frais.creation', { type: 'fee', id: fee.id }, { libelle: body.label, montant: money(body.amount, body.currency), factures: students.length });
    return { id: fee.id, issued: students.length };
  });

  /** Facture les élèves inscrits après la création des frais. Jamais automatique. */
  route(app, 'POST', '/fees/:id/issue', { roles: ADMIN, params: { id } }, async ({ db, auth, params }) => {
    const issued = (await issueInvoices(db, params.id)).length;
    await audit(db, auth, 'frais.facturation', { type: 'fee', id: params.id }, { factures: issued });
    return { issued };
  });

  route(app, 'POST', '/invoices/:id/discount', { roles: ADMIN, params: { id }, body: { discount: z.number().int().min(0), reason: text(3, 200) } }, async ({ db, auth, params, body }) => {
    const head = await db.maybe('SELECT student_id FROM invoices WHERE id = $1', [params.id]);
    if (!head) throw notFound('Facture introuvable.');
    await lockStudent(db, head.student_id);
    const done = await db.maybe<{ currency: Currency }>('UPDATE invoices SET discount = $2, discount_reason = $3 WHERE id = $1 AND cancelled_at IS NULL AND amount >= $2 RETURNING currency', [params.id, body.discount, body.reason]);
    if (!done) throw badRequest('La remise dépasse le montant, ou la facture est annulée.');
    await reallocate(db, head.student_id);
    await audit(db, auth, 'facture.remise', { type: 'invoice', id: params.id }, { montant: money(body.discount, done.currency), motif: body.reason });
  });

  route(app, 'POST', '/invoices/:id/cancel', { roles: ADMIN, params: { id }, body: { reason: text(3, 200) } }, async ({ db, auth, params, body }) => {
    const head = await db.maybe('SELECT student_id FROM invoices WHERE id = $1 AND cancelled_at IS NULL', [params.id]);
    if (!head) throw notFound('Facture introuvable ou déjà annulée.');
    await lockStudent(db, head.student_id);
    await db.run('UPDATE invoices SET cancelled_at = now() WHERE id = $1', [params.id]);
    await reallocate(db, head.student_id);
    await audit(db, auth, 'facture.annulation', { type: 'invoice', id: params.id }, { motif: body.reason });
  });

  route(app, 'GET', '/finance/summary', { roles: ADMIN }, async ({ db, auth }) => {
    const { pending } = await db.one("SELECT count(*) AS pending FROM payments WHERE status = 'en_attente'");
    return { totals: await financeTotals(db, today(auth.timezone)), pending };
  });

  // Taux du dollar -----------------------------------------------------------
  route(app, 'GET', '/finance/rates', { roles: ADMIN }, ({ db }) =>
    db.all('SELECT r.rate, r.created_at AS since, u.full_name AS set_by FROM exchange_rates r JOIN users u ON u.id = r.set_by ORDER BY r.id DESC LIMIT 10'));

  /** Fixé par l'établissement, jamais récupéré ailleurs. S'applique aux paiements suivants ; ceux déjà enregistrés gardent le leur. */
  route(app, 'POST', '/finance/rates', {
    roles: ADMIN,
    body: { rate: z.number().int().min(500, 'Le taux doit être entre 500 et 20 000 FC pour 1 $.').max(20_000, 'Le taux doit être entre 500 et 20 000 FC pour 1 $.'), confirmed: z.boolean().default(false) },
  }, async ({ db, auth, body }) => {
    const previous = await currentRate(db);
    if (previous && !body.confirmed && Math.abs(body.rate / previous.rate - 1) > UNUSUAL_RATE_CHANGE) {
      throw conflict(`Ce taux s'écarte de plus de 20 % du précédent (1 $ = ${money(previous.rate, 'CDF')}). Vérifiez-le, puis confirmez.`, { previous: previous.rate }, 'taux_inhabituel');
    }
    await db.run('INSERT INTO exchange_rates (school_id, rate, set_by) VALUES ($1,$2,$3)', [auth.schoolId, body.rate, auth.userId]);
    await audit(db, auth, 'taux.modification', undefined, { taux: `1 $ = ${money(body.rate, 'CDF')}`, precedent: previous ? previous.rate : null });
  });

  route(app, 'GET', '/finance/accounts', { roles: ADMIN, query: { q: z.string().trim().max(80).default(''), onlyDue: z.enum(['true', 'false']).default('false'), page: z.coerce.number().int().min(1).default(1) } }, async ({ db, query }) => {
    const from = `FROM (SELECT s.id, s.matricule, ${studentName('s')} AS name, s.last_name, c.name AS class_name, ${dueSql('s.id', 'CDF')} AS cdf, ${dueSql('s.id', 'USD')} AS usd,
        ARRAY(SELECT u.full_name FROM student_guardians g JOIN users u ON u.id = g.parent_id WHERE g.student_id = s.id AND g.status = 'verified' ORDER BY 1) AS guardians
      FROM students s LEFT JOIN (enrollments e JOIN academic_years y ON y.id = e.academic_year_id AND y.is_current) ON e.student_id = s.id AND e.status = 'active' LEFT JOIN classes c ON c.id = e.class_id WHERE s.status = 'active') t
      WHERE ($2 = 'false' OR cdf > 0 OR usd > 0) AND ($1 = '' OR ${matches("concat_ws(' ', name, matricule, class_name, array_to_string(guardians, ' '))", '$1')})`;
    const params = [escapeLike(query.q), query.onlyDue];
    return {
      // Le taux ne sert ici qu'à classer les dettes de la plus forte à la plus faible, jamais à les additionner à l'écran.
      items: await db.all(`SELECT id, matricule, name, class_name, jsonb_build_object('CDF', cdf, 'USD', usd) AS balance, guardians ${from}
        ORDER BY cdf + usd * coalesce((SELECT rate FROM exchange_rates ORDER BY id DESC LIMIT 1), 0) / 100.0 DESC, usd DESC, last_name LIMIT 25 OFFSET $3`, [...params, (query.page - 1) * 25]),
      total: (await db.one(`SELECT count(*) AS total ${from}`, params)).total, page: query.page, pageSize: 25,
    };
  });

  route(app, 'GET', '/students/:id/account', { roles: FAMILY_FINANCE, params: { id } }, async ({ db, auth, params }) => {
    await assertStudentAccess(db, auth, params.id);
    const student = await db.one(`SELECT s.id, s.matricule, ${studentName('s')} AS name, ${balanceSql('s.id')} AS balance FROM students s WHERE s.id = $1`, [params.id]);
    return {
      ...student,
      rate: (await currentRate(db)) ?? null,
      invoices: await db.all(
        `SELECT i.id, i.label, i.currency, i.amount, i.discount, i.discount_reason, i.due_on, i.cancelled_at IS NOT NULL AS cancelled, i.due_on < $2 AS past_due, coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)::bigint AS paid
         FROM invoices i WHERE i.student_id = $1 ${auth.role === 'parent' ? 'AND i.cancelled_at IS NULL' : ''} ORDER BY i.due_on, i.created_at`, [params.id, today(auth.timezone)]),
      payments: await db.all('SELECT id, amount, currency, credited_amount, credited_currency, rate, method, operator, status, receipt_no, is_simulated, failure_reason, created_at, confirmed_at FROM payments WHERE student_id = $1 ORDER BY created_at DESC LIMIT 100', [params.id]),
    };
  });

  // Paiements ----------------------------------------------------------------
  const replay = async (db: Db, body: Payable & { idempotencyKey: string; studentId: string }) => {
    const known = await db.maybe('SELECT id, student_id, amount, currency, credited_currency, status, receipt_no FROM payments WHERE idempotency_key = $1', [body.idempotencyKey]);
    if (known && (known.student_id !== body.studentId || known.amount !== body.amount || known.currency !== body.currency || known.credited_currency !== body.creditedCurrency)) throw conflict('Cette opération a déjà servi pour un autre paiement.');
    return known;
  };

  // currency : monnaie remise. creditedCurrency : monnaie des frais réglés. Si elles diffèrent, rate est le taux affiché à l'écran.
  const payable = { studentId: id, amount: z.number().int().min(1, 'Indiquez un montant.').max(1_000_000_000), currency, creditedCurrency: currency, rate: z.number().int().nullish(), idempotencyKey: id };

  route(app, 'POST', '/payments', {
    roles: ADMIN,
    body: { ...payable, method: z.enum(['especes', 'banque']), reference: optionalText(80), payerName: optionalText(120) },
  }, async ({ db, auth, body }) => {
    const student = await lockStudent(db, body.studentId);
    const known = await replay(db, body);
    if (known) return { id: known.id, receiptNo: known.receipt_no };
    if (body.method === 'banque' && !body.reference) throw badRequest('Indiquez la référence du bordereau bancaire.');
    const { credited, rate } = await quote(db, body, student.balance[body.creditedCurrency], body.method === 'especes' ? CASH_ROUNDING : null);
    const receipt = await nextReceipt(db, auth.timezone);
    const p = await db.one<Row & Paid>(
      `INSERT INTO payments (school_id, student_id, amount, currency, credited_amount, credited_currency, rate, method, status, receipt_no, payer_name, reference, idempotency_key, created_by, confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'confirme',$9,$10,$11,$12,$13, now()) RETURNING id, amount, currency, credited_amount, credited_currency, rate`,
      [auth.schoolId, body.studentId, body.amount, body.currency, credited, body.creditedCurrency, rate, body.method, receipt, body.payerName ?? null, body.reference ?? null, body.idempotencyKey, auth.userId]);
    await reallocate(db, body.studentId);
    await event(db, p.id, 'utilisateur', 'confirme');
    await audit(db, auth, 'paiement.enregistrement', { type: 'payment', id: p.id }, { montant: received(p), mode: body.method, recu: receipt });
    await notifyGuardians(app, db, body.studentId, { kind: 'paiement', title: 'Paiement enregistré', body: `${received(p)} pour ${student.name}. Reçu ${receipt}.`, link: `/recu/${p.id}` });
    return { id: p.id, receiptNo: receipt };
  });

  route(app, 'POST', '/payments/:id/void', { roles: ADMIN, params: { id }, body: { reason: text(5, 200) } }, async ({ db, auth, params, body }) => {
    const head = await db.maybe('SELECT student_id FROM payments WHERE id = $1', [params.id]);
    if (!head) throw notFound('Paiement introuvable.');
    const student = await lockStudent(db, head.student_id);
    const p = await db.one<Row & Paid>('SELECT * FROM payments WHERE id = $1', [params.id]);
    if (p.status !== 'confirme') throw conflict('Seul un paiement confirmé peut être annulé.');
    if (p.method === 'mobile_money') throw conflict('Un paiement Mobile Money se rembourse auprès du prestataire, pas ici.');
    await db.run("UPDATE payments SET status = 'annule', voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1", [p.id, auth.userId, body.reason]);
    await reallocate(db, p.student_id);
    await event(db, p.id, 'utilisateur', 'annule');
    await audit(db, auth, 'paiement.annulation', { type: 'payment', id: p.id }, { montant: received(p), recu: p.receipt_no, motif: body.reason });
    await notifyGuardians(app, db, p.student_id, { kind: 'paiement', title: 'Paiement annulé', body: `Le reçu ${p.receipt_no} (${money(p.amount, p.currency)}) pour ${student.name} a été annulé par l'établissement.`, link: `/enfant/${p.student_id}/frais` });
  });

  route(app, 'GET', '/payments', { roles: ADMIN, query: { status: z.enum(['en_attente', 'confirme', 'echoue', 'expire', 'annule']).optional(), page: z.coerce.number().int().min(1).default(1) } }, async ({ db, query }) => {
    const from = 'FROM payments p JOIN students s ON s.id = p.student_id WHERE $1::text IS NULL OR p.status = $1';
    return {
      items: await db.all(`SELECT p.id, p.amount, p.currency, p.credited_amount, p.credited_currency, p.rate, p.method, p.operator, p.status, p.receipt_no, p.reference, p.is_simulated, p.created_at, p.confirmed_at, p.void_reason, s.id AS student_id, ${studentName('s')} AS student ${from} ORDER BY p.created_at DESC LIMIT 25 OFFSET $2`, [query.status ?? null, (query.page - 1) * 25]),
      total: (await db.one(`SELECT count(*) AS total ${from}`, [query.status ?? null])).total, page: query.page, pageSize: 25,
    };
  });

  route(app, 'GET', '/payments/export', { roles: ADMIN, query: { from: day, to: day } }, async ({ db, auth, query, reply }) => {
    const rows = await db.all(
      `SELECT to_char(p.confirmed_at AT TIME ZONE sc.timezone, 'YYYY-MM-DD HH24:MI') AS date, p.receipt_no, s.matricule, ${studentName('s')} AS eleve, p.amount, p.currency, p.credited_amount, p.credited_currency, p.rate, p.method, p.reference, p.status, p.is_simulated
       FROM payments p JOIN students s ON s.id = p.student_id JOIN schools sc ON sc.id = p.school_id WHERE p.status IN ('confirme', 'annule') AND (p.confirmed_at AT TIME ZONE sc.timezone)::date BETWEEN $1 AND $2 ORDER BY p.confirmed_at`, [query.from, query.to]);
    await audit(db, auth, 'paiement.export', undefined, { du: query.from, au: query.to, lignes: rows.length });
    // Un tableur exécute une cellule commençant par = + - @ : on la neutralise.
    const cell = (v: unknown) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
    // Une colonne par monnaie : une somme dans le tableur ne mélange jamais francs et dollars. Virgule décimale, comme le séparateur « ; ».
    const plain = (n: number, c: Currency) => (c === 'USD' ? (n / 100).toFixed(2).replace('.', ',') : String(n));
    const only = (n: number, c: Currency, wanted: Currency) => (c === wanted ? plain(n, c) : '');
    const lines = [['Date', 'Reçu', 'Matricule', 'Élève', 'Reçu en FC', 'Reçu en $', 'Taux (FC pour 1 $)', 'Porté au compte en FC', 'Porté au compte en $', 'Mode', 'Référence', 'Statut'], ...rows.map((r) => [r.date, r.receipt_no, r.matricule, r.eleve,
      only(r.amount, r.currency, 'CDF'), only(r.amount, r.currency, 'USD'), r.rate, only(r.credited_amount, r.credited_currency, 'CDF'), only(r.credited_amount, r.credited_currency, 'USD'), r.method, r.reference, r.is_simulated ? `${r.status} (simulation)` : r.status])];
    reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="paiements-${query.from}-${query.to}.csv"`);
    return `\uFEFF${lines.map((l) => l.map(cell).join(';')).join('\r\n')}`;
  });

  route(app, 'GET', '/payments/:id', { roles: FAMILY_FINANCE, params: { id } }, async ({ db, auth, params }) => {
    const p = await db.maybe(
      `SELECT p.id, p.student_id, p.amount, p.currency, p.credited_amount, p.credited_currency, p.rate, p.method, p.operator, p.status, p.receipt_no, p.payer_name, p.reference, p.is_simulated, p.failure_reason, p.void_reason, p.created_at, p.confirmed_at,
              ${studentName('s')} AS student, s.matricule, u.full_name AS recorded_by, ${balanceSql('s.id')} AS balance, sc.name AS school_name, sc.city AS school_city, sc.address AS school_address, sc.phone AS school_phone,
              (SELECT c.name FROM enrollments e JOIN classes c ON c.id = e.class_id JOIN academic_years y ON y.id = e.academic_year_id AND y.is_current WHERE e.student_id = s.id AND e.status = 'active') AS class_name
       FROM payments p JOIN students s ON s.id = p.student_id JOIN users u ON u.id = p.created_by JOIN schools sc ON sc.id = p.school_id WHERE p.id = $1`, [params.id]);
    if (!p) throw notFound('Paiement introuvable.');
    await assertStudentAccess(db, auth, p.student_id);
    const lines = await db.all('SELECT i.label, a.amount FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id WHERE a.payment_id = $1 ORDER BY i.due_on', [p.id]);
    return { ...p, lines };
  });

  // Mobile Money -------------------------------------------------------------
  route(app, 'POST', '/payments/mobile-money', {
    roles: ['parent'], limit: 10,
    body: { ...payable, phone: text(6, 20), operator: z.enum(OPERATORS) },
  }, async ({ db, auth, body }: { db: Db; auth: Auth; body: Payable & { studentId: string; phone: string; operator: (typeof OPERATORS)[number]; idempotencyKey: string } }) => {
    if (!provider) throw new AppError(503, 'mobile_money_inactif', "Le paiement Mobile Money n'est pas encore activé. Réglez auprès de l'établissement.");
    await assertStudentAccess(db, auth, body.studentId);
    const phone = readPhone(body.phone)!;
    const student = await lockStudent(db, body.studentId);
    const known = await replay(db, body);
    if (known) return { id: known.id, status: known.status };
    const { waiting } = await db.one("SELECT coalesce(sum(credited_amount), 0)::bigint AS waiting FROM payments WHERE student_id = $1 AND credited_currency = $2 AND status = 'en_attente'", [body.studentId, body.creditedCurrency]);
    // Le taux est figé ici : le parent est débité du montant qu'il a vu, même si la confirmation arrive plus tard.
    const { credited, rate } = await quote(db, body, student.balance[body.creditedCurrency] - waiting, null).catch((e: unknown) => {
      if (waiting && e instanceof AppError && e.code === 'montant_excessif') throw conflict('Un paiement est déjà en cours pour cet élève. Attendez sa confirmation.', undefined, 'montant_excessif');
      throw e;
    });
    const reference = randomUUID();
    const p = await db.one(
      `INSERT INTO payments (school_id, student_id, amount, currency, credited_amount, credited_currency, rate, method, status, operator, payer_name, payer_phone, provider, provider_ref, is_simulated, idempotency_key, created_by, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'mobile_money','en_attente',$8,$9,$10,$11,$12,$13,$14,$15, now() + make_interval(hours => $16)) RETURNING id`,
      [auth.schoolId, body.studentId, body.amount, body.currency, credited, body.creditedCurrency, rate, body.operator, auth.fullName, phone, provider.name, reference, provider.simulated, body.idempotencyKey, auth.userId, PENDING_HOURS]);
    await event(db, p.id, 'initiation', 'en_attente');
    // L'appel externe part après validation : le paiement existe toujours en base, même si le réseau coupe ensuite.
    db.afterCommit(() => {
      void provider.initiate({ reference, amount: body.amount, currency: body.currency, phone, operator: body.operator })
        .then(async (r) => {
          if (r.accepted) return;
          await app.database.tenant(auth.schoolId, async (tx) => {
            await tx.run("UPDATE payments SET status = 'echoue', failure_reason = $2 WHERE id = $1 AND status = 'en_attente'", [p.id, r.reason ?? 'Refusé par l’opérateur.']);
            await event(tx, p.id, 'initiation', 'echoue');
          });
        })
        // Issue inconnue : le paiement reste en attente et la tâche périodique tranchera.
        .catch((err: unknown) => app.server.log.warn({ err, paymentId: p.id }, 'initiation incertaine'));
    });
    return { id: p.id, status: 'en_attente' };
  });

  if (provider) {
    // Corps brut nécessaire à la vérification de la signature.
    void app.server.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => done(null, body));
      scope.post(`/api/webhooks/payments/${provider.name}`, async (req, reply) => {
        const notice = provider.readWebhook(req.headers, String(req.body ?? ''));
        if (!notice) return reply.status(401).send({ code: 'signature', message: 'Signature invalide.' });
        const found = await app.database.lookup<{ payment_id: string; school_id: string }>('SELECT * FROM payments_find_by_provider_ref($1, $2)', [provider.name, notice.reference]);
        if (found) {
          await app.database.tenant(found.school_id, (db) => event(db, found.payment_id, 'webhook', 'recu'));
          await settle(app, provider, found.school_id, found.payment_id);
        }
        return { ok: true };
      });
    });
  }
  return provider;
}
