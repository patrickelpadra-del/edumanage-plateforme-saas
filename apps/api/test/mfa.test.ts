import { describe, expect, it } from 'vitest';
import { base32, matchStep, newRecoveryCode, seal, stepAt, totp, unseal } from '../src/core/totp.js';
import { createAccessLink } from '../src/modules/auth.js';
import { Client, createWorld, PASSWORD, type World } from './world.js';

const world = await createWorld();
const school = await world.school('mfa-test');
const WRONG_KEY = 'une-autre-cle-une-autre-cle-une-autre';

const phoneOf = async (c: Client, w: World = world) => (await w.owner.query('SELECT phone FROM users WHERE id = $1', [c.userId])).rows[0].phone as string;
const login = async (c: Client, extra: object = {}, w: World = world, code = 'mfa-test') => {
  const fresh = w.anonymous();
  return { fresh, res: await fresh.post('/auth/login', { schoolCode: code, identifier: await phoneOf(c, w), password: PASSWORD, ...extra }) };
};
const decode = (s: string) => { const bits = [...s].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join(''); return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))); };
/** Code de l'intervalle courant décalé de `shift`. */
const code = (secret: Buffer, shift = 0) => totp(secret, stepAt(Date.now()) + shift);

async function activate(c: Client) {
  const { secret, uri } = await c.ok('post', '/auth/mfa/setup', { password: PASSWORD });
  const raw = decode(secret);
  const { recoveryCodes } = await c.ok('post', '/auth/mfa/enable', { code: code(raw) });
  return { secret: raw, uri: uri as string, recoveryCodes: recoveryCodes as string[] };
}

describe('Codes à usage unique', () => {
  it('suit les valeurs de référence de la RFC 6238', () => {
    const secret = Buffer.from('12345678901234567890');
    const expected: Array<[number, string]> = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
    for (const [seconds, value] of expected) expect(totp(secret, stepAt(seconds * 1000), 8)).toBe(value);
    expect(base32(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32(Buffer.from('foob'))).toBe('MZXW6YQ');
  });
  it('tolère 30 secondes de décalage, pas davantage', () => {
    const secret = Buffer.from('12345678901234567890'), now = 1_800_000_000_000, s = stepAt(now);
    for (const d of [-1, 0, 1]) expect(matchStep(secret, totp(secret, s + d), now)).toBe(s + d);
    for (const d of [-2, 2]) expect(matchStep(secret, totp(secret, s + d), now)).toBeNull();
  });
  it('chiffre le secret pour un seul compte et une seule clé', () => {
    const sealed = seal('cle', 'compte-a', Buffer.from('secret'));
    expect(unseal('cle', 'compte-a', sealed).toString()).toBe('secret');
    expect(() => unseal('cle', 'compte-b', sealed)).toThrow();
    expect(() => unseal('autre', 'compte-a', sealed)).toThrow();
    expect(newRecoveryCode()).toMatch(/^[A-HJKMNP-TV-Z2-9]{5}-[A-HJKMNP-TV-Z2-9]{5}$/);
  });
});

describe('Activation', () => {
  it("exige le mot de passe, puis un code valide avant d'être effective", async () => {
    const c = await school.user('admin', 'Rose Ilunga');
    expect((await c.post('/auth/mfa/setup', { password: 'faux' })).status).toBe(400);
    expect((await c.post('/auth/mfa/enable', { code: '123456' })).status).toBe(400);
    const { secret, uri } = await c.ok('post', '/auth/mfa/setup', { password: PASSWORD });
    expect(uri).toMatch(/^otpauth:\/\/totp\/EduManage%3A%2B243/);
    expect(new URL(uri).searchParams.get('secret')).toBe(secret);
    // Tant que le code n'est pas confirmé, la connexion ne change pas.
    expect((await login(c)).res.body).toEqual({ ok: true });
    const wrong = code(decode(secret), 5);
    expect((await c.post('/auth/mfa/enable', { code: wrong })).status).toBe(400);
    expect((await c.ok('get', '/auth/me')).mfa).toEqual({ available: true, enabled: false });
    const { recoveryCodes } = await c.ok('post', '/auth/mfa/enable', { code: code(decode(secret)) });
    expect(new Set(recoveryCodes).size).toBe(8);
    expect((await c.ok('get', '/auth/me')).mfa.enabled).toBe(true);
    expect((await c.post('/auth/mfa/setup', { password: PASSWORD })).status).toBe(409);
  });

  it('ferme les autres sessions et ne garde rien en clair dans la base', async () => {
    const c = await school.user('teacher', 'Paul Mutombo');
    const { fresh: other } = await login(c);
    const { secret, recoveryCodes } = await activate(c);
    expect((await other.get('/auth/me')).status).toBe(401);
    expect((await c.get('/auth/me')).status).toBe(200);
    const dump = JSON.stringify((await world.owner.query('SELECT m.*, r.code_hash FROM user_mfa m JOIN mfa_recovery_codes r USING (user_id) WHERE m.user_id = $1', [c.userId])).rows)
      + JSON.stringify((await world.owner.query('SELECT * FROM audit_logs')).rows);
    for (const s of [base32(secret), secret.toString('hex'), secret.toString('base64url'), ...recoveryCodes, ...recoveryCodes.map((r) => r.replace('-', ''))]) expect(dump).not.toContain(s);
  });
});

describe('Connexion avec second facteur', () => {
  it("n'ouvre pas de session sans code, et n'accepte un code qu'une fois", async () => {
    const c = await school.user('admin', 'Odette Ngalula');
    const { secret } = await activate(c);
    const step1 = await login(c);
    expect(step1.res.body).toEqual({ mfaRequired: true });
    expect(step1.fresh.cookie).toBe('');
    expect((await login(c, { code: code(secret) })).res.body.code).toBe('code_incorrect'); // déjà servi à l'activation
    const next = code(secret, 1);
    const results = await Promise.all([1, 2, 3].map(() => login(c, { code: `${next.slice(0, 3)} ${next.slice(3)}` })));
    expect(results.map((r) => r.res.status).sort()).toEqual([200, 401, 401]);
    expect((await results.find((r) => r.res.status === 200)!.fresh.get('/auth/me')).status).toBe(200);
  });

  it('ne révèle pas la seconde étape à qui se trompe de mot de passe', async () => {
    const c = await school.user('admin', 'Serge Kanza');
    await activate(c);
    const res = (await login(c, { password: 'faux' })).res;
    expect([res.status, res.body.code]).toEqual([401, 'non_connecte']);
  });

  it('verrouille les essais de code, même entrecoupés de bons mots de passe', async () => {
    const c = await school.user('admin', 'Nadine Lelo');
    const { secret } = await activate(c);
    for (let i = 0; i < 5; i++) {
      expect((await login(c, { code: code(secret, 7 + i) })).res.status).toBe(401);
      if (i < 4) expect((await login(c)).res.body).toEqual({ mfaRequired: true });
    }
    expect((await login(c, { code: code(secret, 1) })).res.body.code).toBe('compte_verrouille');
  });

  it('accepte un code de secours une seule fois et prévient le titulaire', async () => {
    const c = await school.user('parent', 'Alphonse Muya');
    const { recoveryCodes } = await activate(c);
    const { fresh, res } = await login(c, { code: recoveryCodes[0]!.toLowerCase() });
    expect(res.body).toEqual({ ok: true });
    expect(await fresh.ok('get', '/auth/mfa')).toMatchObject({ recoveryLeft: 7 });
    expect((await fresh.ok('get', '/notifications')).items[0]).toMatchObject({ kind: 'securite', title: 'Code de secours utilisé' });
    expect((await login(c, { code: recoveryCodes[0] })).res.status).toBe(401);
  });

  it("n'accepte pas le code de secours d'un autre compte", async () => {
    const [x, y] = [await school.user('parent', 'Compte Un'), await school.user('parent', 'Compte Deux')];
    await activate(x);
    const { recoveryCodes } = await activate(y);
    expect((await login(x, { code: recoveryCodes[0] })).res.status).toBe(401);
  });

  it("un lien d'accès change le mot de passe sans contourner le second facteur", async () => {
    const c = await school.user('admin', 'Jeanne Mbo');
    const { recoveryCodes } = await activate(c);
    const { link } = await world.app.database.tenant(school.id, (db) => createAccessLink(world.app, db, c.userId, null));
    const thief = world.anonymous();
    expect(await thief.ok('post', '/auth/activation', { token: link.split('#')[1], password: 'Ananas-Rouge-61', acceptTerms: true })).toEqual({ ok: true, loginRequired: true });
    expect(thief.cookie).toBe('');
    expect((await login(c, { password: 'Ananas-Rouge-61' })).res.body).toEqual({ mfaRequired: true });
    expect((await login(c, { password: 'Ananas-Rouge-61', code: recoveryCodes[1] })).res.status).toBe(200);
  });

  it('reste fermée si la clé du serveur manque ou a changé', async () => {
    const c = await school.user('admin', 'Clé Perdue');
    const { secret } = await activate(c);
    const config = world.app.config;
    try {
      world.app.config = { ...config, MFA_SECRET_KEY: undefined };
      // La configuration est lue au démarrage par les routes : on vérifie la fonction elle-même.
      const { useSecondFactor } = await import('../src/modules/mfa.js');
      await expect(world.app.database.tenant(school.id, (db) => useSecondFactor(world.app, db, c.userId, code(secret, 1)))).rejects.toThrow(/pas disponible/);
      world.app.config = { ...config, MFA_SECRET_KEY: WRONG_KEY };
      await expect(world.app.database.tenant(school.id, (db) => useSecondFactor(world.app, db, c.userId, code(secret, 1)))).rejects.toThrow();
    } finally { world.app.config = config; }
  });
});

describe('Gestion', () => {
  it('se désactive avec mot de passe et code, et compte les échecs', async () => {
    const c = await school.user('admin', 'Bruno Tshibangu');
    const { secret, recoveryCodes } = await activate(c);
    expect((await c.post('/auth/mfa/disable', { password: PASSWORD, code: code(secret, 9) })).status).toBe(400);
    expect((await c.post('/auth/mfa/disable', { password: 'faux', code: recoveryCodes[0] })).status).toBe(400);
    await c.ok('post', '/auth/mfa/disable', { password: PASSWORD, code: recoveryCodes[0] }); // le code n'a pas été perdu par l'échec précédent
    expect((await login(c)).res.body).toEqual({ ok: true });

    const d = await school.user('admin', 'Force Brute');
    const again = await activate(d);
    for (let i = 0; i < 5; i++) expect((await d.post('/auth/mfa/disable', { password: PASSWORD, code: code(again.secret, 7 + i) })).status).toBe(400);
    expect((await d.post('/auth/mfa/disable', { password: PASSWORD, code: code(again.secret, 1) })).status).toBe(429);
  });

  it('remplace les codes de secours', async () => {
    const c = await school.user('admin', 'Lydie Kasongo');
    const { secret, recoveryCodes } = await activate(c);
    const next = (await c.ok('post', '/auth/mfa/recovery', { password: PASSWORD, code: code(secret, 1) })).recoveryCodes as string[];
    expect((await login(c, { code: recoveryCodes[0] })).res.status).toBe(401);
    expect((await login(c, { code: next[0] })).res.status).toBe(200);
  });

  it('peut être retirée par une autre personne de la direction, qui confirme son mot de passe', async () => {
    const c = await school.user('teacher', 'Téléphone Perdu');
    await activate(c);
    expect((await school.admin.post(`/users/${c.userId}/mfa/reset`, { password: 'faux' })).status).toBe(400);
    expect((await school.admin.post(`/users/${school.admin.userId}/mfa/reset`, { password: PASSWORD })).status).toBe(409);
    expect((await school.admin.ok('get', '/users?role=teacher&q=Perdu')).items[0].mfa).toBe(true);
    await school.admin.ok('post', `/users/${c.userId}/mfa/reset`, { password: PASSWORD });
    expect((await c.get('/auth/me')).status).toBe(401);
    const { fresh, res } = await login(c);
    expect(res.body).toEqual({ ok: true });
    expect((await fresh.ok('get', '/notifications')).items[0].title).toBe('Double authentification retirée');
    expect((await school.admin.post(`/users/${c.userId}/mfa/reset`, { password: PASSWORD })).status).toBe(409);
  });
});

describe('Serveur sans clé', () => {
  it("ne propose pas la fonction et n'échoue pas à la connexion", async () => {
    const w = await createWorld({ MFA_SECRET_KEY: '' });
    const s = await w.school('sans-cle');
    expect((await s.admin.ok('get', '/auth/me')).mfa).toEqual({ available: false, enabled: false });
    expect((await s.admin.post('/auth/mfa/setup', { password: PASSWORD })).status).toBe(503);
  });
});
