import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config.js';
import { normalizePhone } from '../src/core/security.js';
import { createAccessLink } from '../src/modules/auth.js';
import { Client, createWorld, nextPhone, PASSWORD } from './world.js';

const world = await createWorld();
const school = await world.school('lycee-test');

async function invite(role = 'parent') {
  const phone = nextPhone();
  const id = (await world.owner.query("INSERT INTO users (school_id, full_name, phone) VALUES ($1,'Mireille Tshala',$2) RETURNING id", [school.id, phone])).rows[0].id;
  await world.owner.query('INSERT INTO user_roles (school_id, user_id, role) VALUES ($1,$2,$3)', [school.id, id, role]);
  const { link } = await world.app.database.tenant(school.id, (db) => createAccessLink(world.app, db, id, null));
  return { id, phone, token: link.split('#')[1]! };
}

describe('Numéros congolais', () => {
  it.each([['0812345678', '+243812345678'], ['812 345 678', '+243812345678'], ['+243 81 234 56 78', '+243812345678'], ['00243812345678', '+243812345678'], ['243812345678', '+243812345678'], ['+32470123456', '+32470123456'], ['12345', null], ['+24381234', null], ['abc', null]])(
    '%s → %s', (input, expected) => expect(normalizePhone(input)).toBe(expected));
});

describe('Connexion', () => {
  it('ouvre une session dans un cookie inaccessible au JavaScript', async () => {
    const phone = nextPhone();
    const c = await school.user('parent', 'Alice Kabongo');
    expect(c.cookie).not.toBe('');
    const res = await world.app.server.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-edumanage': '1' }, payload: { schoolCode: 'lycee-test', identifier: phone, password: PASSWORD } });
    expect(res.statusCode).toBe(401);
    const me = await c.ok('get', '/auth/me');
    expect(me.user).toMatchObject({ fullName: 'Alice Kabongo', role: 'parent' });
    expect(JSON.stringify(me)).not.toMatch(/password|hash/);
  });

  it('pose les attributs de sécurité et ne stocke que l’empreinte du jeton', async () => {
    const { phone, token } = await invite();
    await world.anonymous().ok('post', '/auth/activation', { token, password: PASSWORD, acceptTerms: true });
    const res = await world.app.server.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-edumanage': '1' }, payload: { schoolCode: 'LYCEE-TEST', identifier: phone.replace('+243', '0'), password: PASSWORD } });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies[0]!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect((await world.owner.query('SELECT 1 FROM sessions WHERE token_hash = $1', [cookie.value])).rowCount).toBe(0);
  });

  it('répond pareil pour un compte inconnu et un mauvais mot de passe', async () => {
    const { phone, token } = await invite();
    await world.anonymous().ok('post', '/auth/activation', { token, password: PASSWORD, acceptTerms: true });
    const wrong = await world.anonymous().post('/auth/login', { schoolCode: 'lycee-test', identifier: phone, password: 'mauvais-mdp' });
    const unknown = await world.anonymous().post('/auth/login', { schoolCode: 'lycee-test', identifier: '0999999999', password: 'mauvais-mdp' });
    const noSchool = await world.anonymous().post('/auth/login', { schoolCode: 'inexistante', identifier: phone, password: 'mauvais-mdp' });
    expect([wrong.status, wrong.body]).toEqual([unknown.status, unknown.body]);
    expect([wrong.status, wrong.body]).toEqual([noSchool.status, noSchool.body]);
  });

  it('verrouille après 5 échecs, y compris avec le bon mot de passe et pour un compte inexistant', async () => {
    const { phone, token } = await invite();
    await world.anonymous().ok('post', '/auth/activation', { token, password: PASSWORD, acceptTerms: true });
    for (const identifier of [phone, '0888888888']) {
      for (let i = 0; i < 5; i++) expect((await world.anonymous().post('/auth/login', { schoolCode: 'lycee-test', identifier, password: 'x' })).status).toBe(401);
      expect((await world.anonymous().post('/auth/login', { schoolCode: 'lycee-test', identifier, password: PASSWORD })).body.code).toBe('compte_verrouille');
    }
  });

  it('refuse un compte désactivé et une école suspendue, y compris en cours de session', async () => {
    const c = await school.user('teacher', 'Jean Mutombo');
    await world.owner.query("UPDATE users SET status = 'disabled' WHERE id = $1", [c.userId]);
    expect((await c.get('/auth/me')).status).toBe(401);
    const other = await world.school('suspendue');
    await world.owner.query("UPDATE schools SET status = 'suspended' WHERE id = $1", [other.id]);
    expect((await other.admin.get('/auth/me')).status).toBe(403);
  });

  it('révoque immédiatement la session à la déconnexion', async () => {
    const c = await school.user('parent', 'Chantal Mbala');
    const stolen = new Client(world.app);
    stolen.cookie = c.cookie;
    await c.ok('post', '/auth/logout');
    expect((await stolen.get('/auth/me')).status).toBe(401);
  });
});

describe('Activation du compte', () => {
  it('fonctionne une seule fois et enregistre le consentement', async () => {
    const { id, token } = await invite();
    const check = await world.anonymous().ok('post', '/auth/activation/check', { token });
    expect(check).toMatchObject({ fullName: 'Mireille Tshala', schoolCode: 'lycee-test' });
    expect((await world.anonymous().post('/auth/activation', { token, password: PASSWORD })).status).toBe(400);
    const results = await Promise.all([1, 2].map(() => world.anonymous().post('/auth/activation', { token, password: PASSWORD, acceptTerms: true })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await world.owner.query('SELECT terms_version, terms_accepted_at FROM users WHERE id = $1', [id])).rows[0]).toMatchObject({ terms_version: '2026-12', terms_accepted_at: expect.any(Date) });
  });

  it.each(['court', '1234567890', 'motdepasse1', 'Tshala-aaaaaa', 'aaaaaaaaaaaaa'])('refuse le mot de passe faible « %s »', async (weak) => {
    const { token } = await invite();
    const res = await world.anonymous().post('/auth/activation', { token, password: weak.replace('Tshala-aaaaaa', 'Mireille Tshala'), acceptTerms: true });
    expect(res.status).toBe(400);
  });

  it('refuse un lien expiré', async () => {
    const { id, token } = await invite();
    await world.owner.query("UPDATE access_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1", [id]);
    expect((await world.anonymous().post('/auth/activation/check', { token })).status).toBe(400);
  });
});

describe('Rôles et sessions', () => {
  it('bascule entre ses propres rôles seulement', async () => {
    const c = await school.user(['teacher', 'parent'], 'Paul Lukusa');
    expect((await c.ok('get', '/auth/me')).user.role).toBe('teacher');
    await c.ok('post', '/auth/role', { role: 'parent' });
    expect((await c.ok('get', '/auth/me')).user.role).toBe('parent');
    expect((await c.post('/auth/role', { role: 'admin' })).status).toBe(403);
  });

  it('change le mot de passe et ferme les autres sessions', async () => {
    const c = await school.user('parent', 'Ruth Ngoy');
    const phone = (await world.owner.query('SELECT phone FROM users WHERE id = $1', [c.userId])).rows[0].phone;
    const second = world.anonymous();
    await second.ok('post', '/auth/login', { schoolCode: 'lycee-test', identifier: phone, password: PASSWORD });
    expect(await c.ok('get', '/auth/sessions')).toHaveLength(2);
    expect((await c.post('/auth/password', { current: 'faux', next: 'Riviere-Bleue-42' })).status).toBe(400);
    await c.ok('post', '/auth/password', { current: PASSWORD, next: 'Riviere-Bleue-42' });
    expect((await second.get('/auth/me')).status).toBe(401);
    expect((await c.get('/auth/me')).status).toBe(200);
  });
});

describe('Inscription d’un établissement', () => {
  const form = { schoolName: 'Complexe Scolaire La Fraternité', city: 'Kinshasa', fullName: 'Odette Mpiana', phone: '0820000001', password: PASSWORD, acceptTerms: true };
  it('crée une école isolée en période d’essai et connecte sa direction', async () => {
    const c = world.anonymous();
    const { schoolCode } = await c.ok('post', '/auth/signup', form);
    expect(schoolCode).toBe('complexe-scolaire-la-fraternite');
    const me = await c.ok('get', '/auth/me');
    expect(me).toMatchObject({ user: { role: 'admin' }, school: { status: 'trial', plan: 'essai' } });
    const again = await world.anonymous().ok('post', '/auth/signup', form);
    expect(again.schoolCode).not.toBe(schoolCode);
  });
});

describe('Protections HTTP', () => {
  it('rejette les requêtes venant d’un autre site', async () => {
    const res = await world.app.server.inject({ method: 'POST', url: '/api/auth/logout' });
    expect(res.statusCode).toBe(403);
    expect((await world.anonymous().call('POST', '/auth/logout', {}, { origin: 'https://pirate.example' })).status).toBe(403);
  });
  it('envoie une politique de contenu stricte', async () => {
    const res = await world.anonymous().get('/health');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(res.headers['cache-control']).toBe('no-store');
  });
  it('refuse une configuration de production dangereuse', () => {
    const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://x', PUBLIC_ORIGIN: 'https://ecole.cd' };
    expect(() => loadConfig(prod)).not.toThrow();
    expect(() => loadConfig({ ...prod, PAYMENT_PROVIDER: 'simulateur', PAYMENT_WEBHOOK_SECRET: 'x'.repeat(32) })).toThrow(/interdit/);
    expect(() => loadConfig({ ...prod, PUBLIC_ORIGIN: 'http://ecole.cd' })).toThrow(/https/);
  });
});
