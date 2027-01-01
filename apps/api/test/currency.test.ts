import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { settlePending } from '../src/modules/finance.js';
import { convert, money, settlement } from '../src/modules/money.js';
import type { Simulator } from '../src/payments/simulator.js';
import { buildSchool, dayOffset } from './fixture.js';
import { createWorld, uuid } from './world.js';

const world = await createWorld();
const s = await buildSchool(world, 'devises');
const other = await buildSchool(world, 'autre');
const sim = world.app.provider as Simulator;
sim.delayMs = 0;

const account = (id = s.sarah) => s.admin.ok('get', `/students/${id}/account`);
const pay = (amount: number, currency: string, creditedCurrency: string, extra: Record<string, unknown> = {}) =>
  s.admin.post('/payments', { studentId: s.sarah, amount, currency, creditedCurrency, method: 'especes', idempotencyKey: uuid(), ...extra });

describe('Calcul', () => {
  it('convertit à l’unité la plus proche', () => {
    expect(convert(140_000, 'CDF', 'USD', 2800)).toBe(50_00);
    expect(convert(100_000, 'CDF', 'USD', 2800)).toBe(35_71);
    expect(convert(50_00, 'USD', 'CDF', 2847)).toBe(142_350);
    expect(convert(777, 'USD', 'USD', 1)).toBe(777);
  });
  it('le montant proposé solde toujours exactement une dette en dollars, et une dette en francs à un cent près', () => {
    for (let rate = 500; rate <= 20_000; rate += 37) {
      for (const due of [1, 99, 35_71, 50_00, 1_234_56, 99_999_99]) expect(convert(settlement(due, 'USD', 'CDF', rate), 'CDF', 'USD', rate), `${due} à ${rate}`).toBe(due);
      for (const due of [100, 149_999, 150_000, 1_000_003]) {
        const credited = convert(settlement(due, 'CDF', 'USD', rate), 'USD', 'CDF', rate);
        expect(credited, `${due} à ${rate}`).toBeGreaterThanOrEqual(due);
        expect(credited - due).toBeLessThanOrEqual(Math.ceil(rate / 100));
      }
    }
  });
  it('écrit chaque monnaie d’une seule façon', () => {
    expect([money(140_000, 'CDF'), money(50_00, 'USD'), money(1_250_05, 'USD')]).toEqual(['140 000 FC', '50,00 $', '1 250,05 $']);
  });
});

describe('Frais en dollars', () => {
  it('facture en dollars, prévient la famille et sépare les deux soldes', async () => {
    await s.admin.ok('post', '/fees', { label: 'Minerval', currency: 'USD', amount: 50_00, dueOn: dayOffset(-5) });
    await s.admin.ok('post', '/fees', { label: 'Uniforme', currency: 'CDF', amount: 60_000, dueOn: dayOffset(-10) });
    const a = await account();
    expect(a.balance).toEqual({ CDF: 60_000, USD: 50_00 });
    expect(a.rate).toBeNull();
    const news = (await s.parent.ok('get', '/notifications')).items.map((n: { body: string }) => n.body).join('\n');
    expect(news).toContain('Minerval : 50,00 $');
    expect(news).toContain('Uniforme : 60 000 FC');
    expect((await s.parent.ok('get', '/family')).children.find((c: { id: string }) => c.id === s.sarah).balance).toEqual({ CDF: 60_000, USD: 50_00 });
  });
  it('refuse une monnaie inconnue, absente, ou des francs saisis comme dollars', async () => {
    const fee = (extra: Record<string, unknown>) => s.admin.post('/fees', { label: 'Test', amount: 10_000, dueOn: dayOffset(1), ...extra });
    expect((await fee({})).status).toBe(400);
    expect((await fee({ currency: 'EUR' })).status).toBe(400);
    expect((await fee({ currency: 'USD', amount: 150_000_00 })).body.message).toContain('Vérifiez la monnaie');
    expect((await fee({ currency: 'USD', amount: 49.99 })).status).toBe(400);
  });
});

describe('Taux de l’école', () => {
  it('sans taux, on règle dans la monnaie des frais seulement', async () => {
    expect((await pay(28_000, 'CDF', 'USD', { rate: 2800 })).body.code).toBe('taux_manquant');
    const direct = await pay(10_00, 'USD', 'USD');
    expect(direct.status).toBe(200);
    expect((await account()).balance).toEqual({ CDF: 60_000, USD: 40_00 });
    await s.admin.ok('post', `/payments/${direct.body.id}/void`, { reason: 'Remise à zéro' });
  });
  it('se fixe, se date et garde son historique', async () => {
    for (const bad of [0, 28, 499, 20_001, 2800.5, '2800']) expect((await s.admin.post('/finance/rates', { rate: bad })).status, String(bad)).toBe(400);
    await s.admin.ok('post', '/finance/rates', { rate: 2800 });
    await s.admin.ok('post', '/finance/rates', { rate: 2850 });
    const rates = await s.admin.ok('get', '/finance/rates');
    expect(rates.map((r: { rate: number }) => r.rate)).toEqual([2850, 2800]);
    expect(rates[0].set_by).toBeTruthy();
    expect((await s.parent.ok('get', `/students/${s.sarah}/account`)).rate.rate).toBe(2850);
    await s.admin.ok('post', '/finance/rates', { rate: 2800 });
  });
  it('demande confirmation pour un écart inhabituel', async () => {
    const typo = await s.admin.post('/finance/rates', { rate: 8200 });
    expect(typo).toMatchObject({ status: 409, body: { code: 'taux_inhabituel' } });
    expect((await account()).rate.rate).toBe(2800);
    await s.admin.ok('post', '/finance/rates', { rate: 8200, confirmed: true });
    await s.admin.ok('post', '/finance/rates', { rate: 2800, confirmed: true });
  });
  it('reste propre à chaque école', async () => {
    expect(await other.admin.ok('get', '/finance/rates')).toEqual([]);
    expect((await other.admin.ok('get', `/students/${other.sarah}/account`)).rate).toBeNull();
  });
  it('est journalisé', async () => {
    const { rows } = await world.owner.query("SELECT details FROM audit_logs WHERE school_id = $1 AND action = 'taux.modification' ORDER BY id LIMIT 2", [s.id]);
    expect(rows.map((r) => r.details)).toEqual([{ taux: '1 $ = 2 800 FC', precedent: null }, { taux: '1 $ = 2 850 FC', precedent: 2800 }]);
  });
});

describe('Payer dans l’autre monnaie', () => {
  let first = '';
  it('porte des dollars au compte quand des francs sont reçus, et garde les deux montants', async () => {
    const r = await pay(100_000, 'CDF', 'USD', { rate: 2800 });
    expect(r.status).toBe(200);
    first = r.body.id;
    const a = await account();
    expect(a.balance).toEqual({ CDF: 60_000, USD: 50_00 - 35_71 });
    expect(a.invoices.map((i: { currency: string; paid: number }) => [i.currency, i.paid])).toEqual([['CDF', 0], ['USD', 35_71]]); // l'uniforme, plus ancien mais en francs, n'est pas touché
    expect(await s.parent.ok('get', `/payments/${first}`)).toMatchObject({ amount: 100_000, currency: 'CDF', credited_amount: 35_71, credited_currency: 'USD', rate: 2800, lines: [{ label: 'Minerval', amount: 35_71 }] });
    expect((await s.parent.ok('get', '/notifications')).items[0].body).toContain('100 000 FC, soit 35,71 $ (1 $ = 2 800 FC)');
  });
  it('un nouveau taux ne change rien aux paiements passés', async () => {
    await s.admin.ok('post', '/finance/rates', { rate: 3000 });
    expect((await account()).balance.USD).toBe(14_29);
    expect((await s.admin.ok('get', `/payments/${first}`)).rate).toBe(2800);
  });
  it('refuse un écran resté sur l’ancien taux, sans rien enregistrer', async () => {
    const before = await account();
    for (const rate of [2800, undefined, null, 1]) expect((await pay(28_000, 'CDF', 'USD', { rate })).body, String(rate)).toMatchObject({ code: 'taux_modifie', details: { rate: 3000 } });
    expect(await account()).toEqual(before);
  });
  it('mais un renvoi du même paiement après un changement de taux reste sans effet', async () => {
    const key = uuid();
    const send = () => pay(3000, 'CDF', 'USD', { rate: 3000, idempotencyKey: key });
    const a = await send();
    await s.admin.ok('post', '/finance/rates', { rate: 2900 });
    const b = await send();
    expect(b.status).toBe(200);
    expect(b.body).toEqual(a.body);
    expect((await pay(3000, 'USD', 'USD', { idempotencyKey: key })).status).toBe(409); // même nombre, autre monnaie
    expect((await account()).balance.USD).toBe(13_29);
  });
  it('accepte l’arrondi à la coupure supérieure à la caisse, et en fait une avance', async () => {
    const exact = settlement(13_29, 'USD', 'CDF', 2900); // 38 541 FC
    expect(exact).toBe(38_541);
    expect((await pay(exact + 501, 'CDF', 'USD', { rate: 2900 })).body).toMatchObject({ code: 'montant_excessif', details: { exact } });
    expect((await pay(exact + 1, 'CDF', 'USD', { rate: 2900, method: 'banque', reference: 'BV-1' })).status).toBe(409); // un virement peut être exact
    expect((await pay(39_000, 'CDF', 'USD', { rate: 2900 })).status).toBe(200);
    const a = await account();
    expect(a.balance).toEqual({ CDF: 60_000, USD: 13_29 - 13_45 });
    expect(a.invoices.find((i: { currency: string }) => i.currency === 'USD').paid).toBe(50_00);
    expect((await pay(1_00, 'USD', 'USD')).status).toBe(409); // plus rien à régler en dollars, malgré la dette en francs
  });
  it('l’avance en dollars s’impute sur les prochains frais en dollars', async () => {
    await s.admin.ok('post', '/fees', { label: 'Examens', currency: 'USD', amount: 10_00, dueOn: dayOffset(30), classId: s.classId });
    const a = await account();
    expect(a.balance.USD).toBe(10_00 - 16);
    expect(a.invoices.find((i: { label: string }) => i.label === 'Examens').paid).toBe(16);
  });
  it('règle des frais en francs avec des dollars', async () => {
    const r = await pay(20_69, 'USD', 'CDF', { rate: 2900 });
    expect(r.status).toBe(200);
    expect(await s.admin.ok('get', `/payments/${r.body.id}`)).toMatchObject({ amount: 20_69, currency: 'USD', credited_amount: 60_001, credited_currency: 'CDF' });
    expect((await account()).balance.CDF).toBe(-1);
  });
  it('annule un paiement converti en rendant exactement ce qui avait été porté au compte', async () => {
    const { balance } = await account();
    await s.admin.ok('post', `/payments/${first}/void`, { reason: 'Billets refusés' });
    expect((await account()).balance).toEqual({ ...balance, USD: balance.USD + 35_71 });
  });
  it('laisse régler les derniers cents, mais pas moins de 100 FC', async () => {
    const { balance } = await account(s.david);
    const send = (amount: number, currency: string, rate?: number) => pay(amount, currency, 'USD', { studentId: s.david, rate });
    expect((await send(balance.USD - 50, 'USD')).status).toBe(200);
    expect((await send(99, 'CDF', 2900)).status).toBe(400);
    expect((await send(0, 'USD')).status).toBe(400);
    expect((await send(50, 'USD')).status).toBe(200);
    expect((await account(s.david)).balance.USD).toBe(0);
  });
  it('deux paiements simultanés en deux monnaies ne dépassent pas le solde', async () => {
    const due = (await account()).balance.USD;
    const results = await Promise.all([pay(due, 'USD', 'USD'), pay(settlement(due, 'USD', 'CDF', 2900), 'CDF', 'USD', { rate: 2900 })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await account()).balance.USD).toBe(0);
  });
});

describe('Mobile Money', () => {
  const momo = (amount: number, currency: string, extra: Record<string, unknown> = {}) =>
    s.parent.post('/payments/mobile-money', { studentId: s.grace, amount, currency, creditedCurrency: 'USD', rate: 2900, phone: '0812345678', operator: 'mpesa', idempotencyKey: uuid(), ...extra });
  const flush = () => new Promise((r) => setTimeout(r, 20));
  const ref = async (id: string) => (await world.owner.query('SELECT provider_ref FROM payments WHERE id = $1', [id])).rows[0].provider_ref as string;
  const balance = async () => (await account(s.grace)).balance.USD;

  it('demande le débit dans la monnaie choisie et porte le montant au taux du moment de la demande', async () => {
    const { body } = await momo(29_000, 'CDF');
    await flush();
    expect(sim.transactions.get(await ref(body.id))).toMatchObject({ amount: 29_000, currency: 'CDF' });
    await s.admin.ok('post', '/finance/rates', { rate: 2500 }); // le taux change avant la confirmation
    await settlePending(world.app, sim);
    expect(await s.parent.ok('get', `/payments/${body.id}`)).toMatchObject({ status: 'confirme', credited_amount: 10_00, rate: 2900 });
    expect(await balance()).toBe(40_00);
    await s.admin.ok('post', '/finance/rates', { rate: 2900 });
    const direct = await momo(5_00, 'USD');
    await flush();
    expect(sim.transactions.get(await ref(direct.body.id))).toMatchObject({ amount: 5_00, currency: 'USD' });
    await settlePending(world.app, sim);
    expect(await balance()).toBe(35_00);
  });
  it('refuse 500 FC encaissés à la place de 5,00 $', async () => {
    const { body } = await momo(5_00, 'USD');
    await flush();
    sim.transactions.get(await ref(body.id))!.override = { state: 'succeeded', amount: 500, currency: 'CDF' };
    await settlePending(world.app, sim);
    expect((await s.parent.ok('get', `/payments/${body.id}`)).status).toBe('echoue');
    expect(await balance()).toBe(35_00);
  });
  it('compte un paiement en attente dans une monnaie contre une demande dans l’autre', async () => {
    const waiting = await momo(20_00, 'USD', { phone: '0812345699' });
    expect(waiting.status).toBe(200);
    expect((await momo(58_000, 'CDF')).body.message).toMatch(/déjà en cours/);
    expect((await momo(settlement(15_00, 'USD', 'CDF', 2900) + 1, 'CDF')).status).toBe(409); // aucun arrondi en ligne
    expect((await momo(settlement(15_00, 'USD', 'CDF', 2900), 'CDF')).status).toBe(200);
  });
});

describe('Synthèses', () => {
  it('ne mélangent jamais les monnaies', async () => {
    const { totals } = await s.admin.ok('get', '/finance/summary');
    expect(totals.map((t: { currency: string }) => t.currency)).toEqual(['CDF', 'USD']);
    expect((await s.admin.ok('get', '/dashboard')).finance).toEqual(totals);
    const { items } = await s.admin.ok('get', '/finance/accounts');
    for (const c of ['CDF', 'USD'] as const) {
      const t = totals.find((x: { currency: string }) => x.currency === c);
      expect(t.expected - t.collected, c).toBe(items.reduce((n: number, x: { balance: Record<string, number> }) => n + Math.max(0, x.balance[c]!), 0));
    }
  });
  it('filtrent sur une dette dans n’importe quelle monnaie et classent par importance réelle', async () => {
    await s.admin.ok('post', '/fees', { label: 'Stage', currency: 'USD', amount: 500_00, dueOn: dayOffset(20), classId: s.otherClassId });
    const { items } = await s.admin.ok('get', '/finance/accounts?onlyDue=true');
    expect(items[0].id).toBe(s.grace); // 500 $ pèsent plus que 60 000 FC, bien que 50 000 cents < 60 000
    expect(items.every((x: { balance: { CDF: number; USD: number } }) => x.balance.CDF > 0 || x.balance.USD > 0)).toBe(true);
  });
  it('l’export garde une colonne par monnaie, le taux et la virgule décimale', async () => {
    const res = await world.app.server.inject({ method: 'GET', url: `/api/payments/export?from=${dayOffset(-1)}&to=${dayOffset(1)}`, headers: { cookie: s.admin.cookie } });
    const lines = res.body.split('\r\n').map((l) => l.replace(/^\uFEFF/, '').split(';').map((c) => c.slice(1, -1)));
    expect(lines[0]!.slice(4, 9)).toEqual(['Reçu en FC', 'Reçu en $', 'Taux (FC pour 1 $)', 'Porté au compte en FC', 'Porté au compte en $']);
    const row = (...cells: string[]) => lines.some((l) => JSON.stringify(l.slice(4, 9)) === JSON.stringify(cells));
    expect(row('100000', '', '2800', '', '35,71')).toBe(true);
    expect(row('', '20,69', '2900', '60001', '')).toBe(true);
    expect(row('', '5,00', '', '', '5,00')).toBe(true);
  });
  it('la copie des données d’un élève précise les monnaies', async () => {
    const copy = await s.admin.ok('get', `/students/${s.sarah}/export`);
    expect(copy.frais[0]).toHaveProperty('monnaie');
    expect(copy.paiements.some((p: { taux: number | null; monnaie_recue: string }) => p.taux === 2800 && p.monnaie_recue === 'CDF')).toBe(true);
  });
});

describe('Garanties de la base, même si l’application se trompe', () => {
  const insert = (amount: number, currency: string, credited: number, creditedCurrency: string, rate: number | null) => world.owner.query(
    `INSERT INTO payments (school_id, student_id, amount, currency, credited_amount, credited_currency, rate, method, status, idempotency_key, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'especes','echoue',$8,$9) RETURNING id`,
    [s.id, s.david, amount, currency, credited, creditedCurrency, rate, uuid(), s.admin.userId]);
  it('refuse une conversion fausse, sans taux, ou un taux inutile', async () => {
    const wrong: Array<Parameters<typeof insert>> = [[140_000, 'CDF', 50_01, 'USD', 2800], [140_000, 'CDF', 50_00, 'USD', null], [140_000, 'CDF', 140_000, 'USD', null], [5000, 'CDF', 5000, 'CDF', 2800], [5000, 'USD', 4999, 'USD', null]];
    for (const bad of wrong) {
      await expect(insert(...bad), JSON.stringify(bad)).rejects.toThrow(/payments_conversion/);
    }
    await expect(insert(140_000, 'CDF', 50_00, 'USD', 2800)).resolves.toBeTruthy();
  });
  it('fait le même calcul que l’application', async () => {
    const cases = Array.from({ length: 400 }, (_, i) => ({ amount: 100 + i * 7919, rate: 500 + ((i * 6007) % 19_500), from: i % 2 ? 'CDF' as const : 'USD' as const }));
    const { rows } = await world.owner.query("SELECT CASE f WHEN 'CDF' THEN round(a * 100.0 / r) ELSE round(a * r / 100.0) END::int AS n FROM unnest($1::bigint[], $2::int[], $3::text[]) WITH ORDINALITY t(a, r, f, i) ORDER BY i", [cases.map((c) => c.amount), cases.map((c) => c.rate), cases.map((c) => c.from)]);
    expect(rows.map((r) => r.n)).toEqual(cases.map((c) => convert(c.amount, c.from, c.from === 'CDF' ? 'USD' : 'CDF', c.rate)));
  });
  it('refuse qu’un paiement en francs règle directement une facture en dollars', async () => {
    const usd = (await account(s.david)).invoices.find((i: { currency: string }) => i.currency === 'USD').id;
    const p = (await insert(1000, 'CDF', 1000, 'CDF', null)).rows[0].id;
    for (const c of ['CDF', 'USD']) await expect(world.owner.query('INSERT INTO payment_allocations (school_id, payment_id, invoice_id, currency, amount) VALUES ($1,$2,$3,$4,1000)', [s.id, p, usd, c])).rejects.toThrow(/foreign key/);
  });
});

it('la migration garde les montants existants, en francs', async () => {
  const c = await world.owner.connect();
  try {
    await c.query('CREATE SCHEMA avant'); await c.query('SET search_path TO avant');
    await c.query('CREATE FUNCTION avant.current_school() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$');
    const base = readFileSync(new URL('../migrations/001_schema.sql', import.meta.url), 'utf8').replace(/CREATE EXTENSION[^;]*;/g, '');
    await c.query(`SET search_path TO avant, public; ${base}`);
    const ids = { school: uuid(), user: uuid(), year: uuid(), student: uuid(), fee: uuid(), invoice: uuid(), payment: uuid() };
    await c.query(`INSERT INTO avant.schools (id, code, name, city) VALUES ('${ids.school}', 'ancienne', 'Ancienne', 'Goma')`);
    await c.query(`INSERT INTO avant.users (id, school_id, full_name, phone) VALUES ('${ids.user}', '${ids.school}', 'Ancien', '+243899999999')`);
    await c.query(`INSERT INTO avant.academic_years (id, school_id, label, starts_on, ends_on) VALUES ('${ids.year}', '${ids.school}', '2025-2026', '2025-09-01', '2026-07-01')`);
    await c.query(`INSERT INTO avant.students (id, school_id, matricule, last_name, first_name) VALUES ('${ids.student}', '${ids.school}', 'ELV-0001', 'Ancien', 'Élève')`);
    await c.query(`INSERT INTO avant.fees (id, school_id, academic_year_id, label, amount_fc, due_on, created_by) VALUES ('${ids.fee}', '${ids.school}', '${ids.year}', 'Minerval', 150000, '2026-01-01', '${ids.user}')`);
    await c.query(`INSERT INTO avant.invoices (id, school_id, student_id, academic_year_id, fee_id, label, amount_fc, discount_fc, discount_reason, due_on) VALUES ('${ids.invoice}', '${ids.school}', '${ids.student}', '${ids.year}', '${ids.fee}', 'Minerval', 150000, 20000, 'Bourse', '2026-01-01')`);
    await c.query(`INSERT INTO avant.payments (id, school_id, student_id, amount_fc, method, status, receipt_no, idempotency_key, created_by, confirmed_at) VALUES ('${ids.payment}', '${ids.school}', '${ids.student}', 90000, 'especes', 'confirme', 'REC-1', '${uuid()}', '${ids.user}', now())`);
    await c.query(`INSERT INTO avant.payment_allocations (school_id, payment_id, invoice_id, amount_fc) VALUES ('${ids.school}', '${ids.payment}', '${ids.invoice}', 90000)`);
    await c.query(readFileSync(new URL('../migrations/004_devises.sql', import.meta.url), 'utf8'));
    expect((await c.query('SELECT currency, amount FROM avant.fees')).rows).toEqual([{ currency: 'CDF', amount: 150_000 }]);
    expect((await c.query('SELECT currency, amount, discount FROM avant.invoices')).rows).toEqual([{ currency: 'CDF', amount: 150_000, discount: 20_000 }]);
    expect((await c.query('SELECT amount, currency, credited_amount, credited_currency, rate FROM avant.payments')).rows).toEqual([{ amount: 90_000, currency: 'CDF', credited_amount: 90_000, credited_currency: 'CDF', rate: null }]);
    expect((await c.query('SELECT currency, amount FROM avant.payment_allocations')).rows).toEqual([{ currency: 'CDF', amount: 90_000 }]);
  } finally {
    await c.query('RESET search_path'); await c.query('DROP SCHEMA IF EXISTS avant CASCADE'); c.release();
  }
});
