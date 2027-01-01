import { beforeAll, describe, expect, it } from 'vitest';
import { settlePending } from '../src/modules/finance.js';
import type { Simulator } from '../src/payments/simulator.js';
import { buildSchool, dayOffset } from './fixture.js';
import { createWorld, uuid } from './world.js';

const world = await createWorld();
const s = await buildSchool(world, 'horizon');
const sim = world.app.provider as Simulator;
sim.delayMs = 0;
const FC = { currency: 'CDF', creditedCurrency: 'CDF' };
const account = (id = s.sarah) => s.admin.ok('get', `/students/${id}/account`);
const cash = (amount: number, extra: Record<string, unknown> = {}) => s.admin.post('/payments', { studentId: s.sarah, amount, ...FC, method: 'especes', idempotencyKey: uuid(), ...extra });

beforeAll(async () => {
  expect(await s.admin.ok('post', '/fees', { label: 'Minerval T1', currency: 'CDF', amount: 100_000, dueOn: dayOffset(-10) })).toMatchObject({ issued: 3 });
  expect(await s.admin.ok('post', '/fees', { label: 'Frais techniques', currency: 'CDF', amount: 45_000, dueOn: dayOffset(30), classId: s.classId })).toMatchObject({ issued: 2 });
});

describe('Frais', () => {
  it('facture les bons élèves et prévient les familles', async () => {
    expect((await account()).balance.CDF).toBe(145_000);
    expect((await account(s.grace)).balance.CDF).toBe(100_000);
    expect((await s.parent.ok('get', '/notifications')).items.filter((n: { kind: string }) => n.kind === 'frais')).toHaveLength(3);
  });
  it('facture un nouvel inscrit seulement sur demande, sans doublon', async () => {
    const fees = await s.admin.ok('get', '/fees');
    const { id } = await s.admin.ok('post', '/students', { firstName: 'Nouveau', lastName: 'Venu', classId: s.otherClassId });
    expect((await account(id)).balance.CDF).toBe(0);
    expect((await s.admin.ok('post', `/fees/${fees[0].id}/issue`)).issued).toBe(1);
    expect((await s.admin.ok('post', `/fees/${fees[0].id}/issue`)).issued).toBe(0);
  });
});

describe('Paiements à la caisse', () => {
  it('refuse montants invalides ou supérieurs au solde', async () => {
    for (const bad of [0, -5000, 1000.5, 99]) expect((await cash(bad)).status).toBe(400);
    expect((await cash(145_001)).body.code).toBe('montant_excessif');
    expect((await cash(5000, { method: 'banque' })).status).toBe(400);
  });
  it('ne compte qu’une fois un envoi répété, même simultané', async () => {
    const key = uuid();
    const results = await Promise.all([1, 2, 3].map(() => cash(110_000, { idempotencyKey: key })));
    expect(new Set(results.map((r) => r.body.receiptNo)).size).toBe(1);
    const a = await account();
    expect(a.balance.CDF).toBe(35_000);
    // Répartition : la plus ancienne échéance d'abord.
    expect(a.invoices.map((i: { paid: number }) => i.paid)).toEqual([100_000, 10_000]);
    expect((await cash(1000, { idempotencyKey: key })).status).toBe(409);
  });
  it('empêche deux paiements concurrents de dépasser le solde', async () => {
    const results = await Promise.all([cash(30_000), cash(30_000)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await account()).balance.CDF).toBe(5000);
  });
  it('numérote les reçus sans trou ni doublon', async () => {
    const { rows } = await world.owner.query('SELECT receipt_no FROM payments WHERE school_id = $1 ORDER BY receipt_no', [s.id]);
    expect(rows.map((r) => r.receipt_no.slice(-6))).toEqual(['000001', '000002']);
  });
  it('annule avec motif, sans effacer, et rétablit le solde', async () => {
    const { items } = await s.admin.ok('get', '/payments');
    const p = items.find((x: { amount: number }) => x.amount === 30_000);
    expect((await s.admin.post(`/payments/${p.id}/void`, { reason: '' })).status).toBe(400);
    await s.admin.ok('post', `/payments/${p.id}/void`, { reason: 'Erreur de caisse' });
    expect((await s.admin.post(`/payments/${p.id}/void`, { reason: 'Encore une fois' })).status).toBe(409);
    expect((await account()).balance.CDF).toBe(35_000);
    expect(await s.parent.ok('get', `/payments/${p.id}`)).toMatchObject({ status: 'annule', void_reason: 'Erreur de caisse' });
  });
  it('applique une remise motivée', async () => {
    const invoice = (await account(s.david)).invoices[0];
    expect((await s.admin.post(`/invoices/${invoice.id}/discount`, { discount: 200_000, reason: 'Trop' })).status).toBe(400);
    await s.admin.ok('post', `/invoices/${invoice.id}/discount`, { discount: 40_000, reason: 'Bourse' });
    expect((await account(s.david)).balance.CDF).toBe(105_000);
  });
  it('exporte un CSV sans formule exécutable', async () => {
    await cash(1000, { method: 'banque', reference: '=HYPERLINK("http://x")' });
    const res = await world.app.server.inject({ method: 'GET', url: `/api/payments/export?from=${dayOffset(-1)}&to=${dayOffset(1)}`, headers: { cookie: s.admin.cookie } });
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body).toContain(`"'=HYPERLINK(""http://x"")"`);
  });
});

describe('Mobile Money (simulateur)', () => {
  const pay = (phone: string, amount = 10_000, extra = {}) => s.parent.post('/payments/mobile-money', { studentId: s.grace, amount, ...FC, phone, operator: 'mpesa', idempotencyKey: uuid(), ...extra });
  const read = (id: string) => s.parent.ok('get', `/payments/${id}`);
  const ref = async (id: string) => (await world.owner.query('SELECT provider_ref FROM payments WHERE id = $1', [id])).rows[0].provider_ref as string;
  const webhook = (reference: string, headers?: Record<string, string>) => {
    const raw = JSON.stringify({ reference, status: 'SUCCESS' });
    return world.app.server.inject({ method: 'POST', url: '/api/webhooks/payments/simulateur', headers: { 'content-type': 'application/json', ...(headers ?? sim.sign(raw, Math.floor(Date.now() / 1000))) }, payload: raw });
  };
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it('reste en attente et ne touche pas au solde tant que le prestataire n’a pas confirmé', async () => {
    const { body } = await pay('0812345678');
    expect(body.status).toBe('en_attente');
    expect(await read(body.id)).toMatchObject({ status: 'en_attente', receipt_no: null, is_simulated: true });
    expect((await account(s.grace)).balance.CDF).toBe(100_000);
    await flush();
    await settlePending(world.app, sim);
    expect(await read(body.id)).toMatchObject({ status: 'confirme', receipt_no: expect.stringMatching(/^REC-/) });
    expect((await account(s.grace)).balance.CDF).toBe(90_000);
  });

  it('rejette un callback non signé, falsifié ou rejoué trop tard', async () => {
    const { body } = await pay('0812345678');
    const reference = await ref(body.id);
    const raw = JSON.stringify({ reference, status: 'SUCCESS' });
    expect((await webhook(reference, {})).statusCode).toBe(401);
    expect((await webhook(reference, { ...sim.sign(raw, Math.floor(Date.now() / 1000)), 'x-signature': 'a'.repeat(64) })).statusCode).toBe(401);
    expect((await webhook(reference, sim.sign(raw, Math.floor(Date.now() / 1000) - 3600))).statusCode).toBe(401);
    expect((await webhook(reference, sim.sign('{"reference":"autre"}', Math.floor(Date.now() / 1000)))).statusCode).toBe(401);
    expect((await read(body.id)).status).toBe('en_attente');
    await flush();
    await Promise.all([webhook(reference), webhook(reference), settlePending(world.app, sim)]);
    expect((await read(body.id)).status).toBe('confirme');
    expect((await account(s.grace)).balance.CDF).toBe(80_000); // un seul effet malgré trois confirmations
  });

  it('un callback signé « SUCCESS » ne suffit pas si le prestataire dit non', async () => {
    const { body } = await pay('0812345600');
    await flush();
    expect((await webhook(await ref(body.id))).statusCode).toBe(200);
    expect(await read(body.id)).toMatchObject({ status: 'echoue', receipt_no: null });
    expect((await account(s.grace)).balance.CDF).toBe(80_000);
  });

  it('refuse un montant ou une devise différents et alerte la direction', async () => {
    for (const override of [{ state: 'succeeded' as const, amount: 100, currency: 'CDF' }, { state: 'succeeded' as const, amount: 10_000, currency: 'USD' }]) {
      const { body } = await pay('0812345678');
      await flush();
      sim.transactions.get(await ref(body.id))!.override = override;
      await settlePending(world.app, sim);
      expect((await read(body.id)).status).toBe('echoue');
    }
    expect((await s.admin.ok('get', '/notifications')).items[0].title).toBe('Paiement à vérifier');
    expect((await account(s.grace)).balance.CDF).toBe(80_000);
  });

  it('expire sans réponse, puis accepte une confirmation tardive', async () => {
    const { body } = await pay('0812345699');
    expect((await pay('0812345678', 80_000)).body.message).toMatch(/déjà en cours/);
    await flush();
    await world.owner.query("UPDATE payments SET expires_at = now() - interval '1 minute' WHERE id = $1", [body.id]);
    await settlePending(world.app, sim);
    expect((await read(body.id)).status).toBe('expire');
    sim.transactions.get(await ref(body.id))!.override = { state: 'succeeded', amount: 10_000, currency: 'CDF' };
    await webhook(await ref(body.id));
    expect((await read(body.id)).status).toBe('confirme');
  });

  it('ne s’annule pas depuis la caisse', async () => {
    const { items } = await s.admin.ok('get', '/payments?status=confirme');
    const momo = items.find((x: { method: string }) => x.method === 'mobile_money');
    expect((await s.admin.post(`/payments/${momo.id}/void`, { reason: 'Remboursement' })).status).toBe(409);
  });

  it('est inactif sans prestataire configuré', async () => {
    const off = await createWorld({ PAYMENT_PROVIDER: 'aucun' });
    const o = await buildSchool(off, 'sans-momo');
    await o.admin.ok('post', '/fees', { label: 'Minerval', currency: 'CDF', amount: 10_000, dueOn: dayOffset(5) });
    expect((await o.parent.ok('get', '/auth/me')).payments).toEqual({ mobileMoney: false, simulated: false });
    expect((await o.parent.post('/payments/mobile-money', { studentId: o.sarah, amount: 1000, ...FC, phone: '0812345678', operator: 'mpesa', idempotencyKey: uuid() })).status).toBe(503);
    expect((await off.app.server.inject({ method: 'POST', url: '/api/webhooks/payments/simulateur', payload: {} })).statusCode).toBe(404);
  });
});

it('synthèse financière cohérente avec les comptes', async () => {
  const sum = await s.admin.ok('get', '/finance/summary');
  const accounts = await s.admin.ok('get', '/finance/accounts');
  expect(sum.totals).toHaveLength(1);
  expect(sum.totals[0].expected - sum.totals[0].collected).toBe(accounts.items.reduce((n: number, x: { balance: { CDF: number } }) => n + x.balance.CDF, 0));
  expect((await s.admin.ok('get', '/finance/accounts?onlyDue=true&q=kabeya')).items.every((x: { balance: { CDF: number } }) => x.balance.CDF > 0)).toBe(true);
});
