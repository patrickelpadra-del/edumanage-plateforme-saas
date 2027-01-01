import { createECDH, randomBytes } from 'node:crypto';
import * as webpush from 'web-push';
import { afterEach, describe, expect, it } from 'vitest';
import { setPushSender } from '../src/modules/notify.js';
import { buildSchool } from './fixture.js';
import { createWorld } from './world.js';

const vapid = webpush.generateVAPIDKeys();
const world = await createWorld({ VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: 'mailto:test@example.org' });
const s = await buildSchool(world, 'horizon');
const titles = async (c: typeof s.parent, path = '/announcements') => (await c.ok('get', path)).map((a: { title: string }) => a.title);
afterEach(() => setPushSender(undefined));

describe('Annonces et agenda', () => {
  it('atteignent uniquement leur public', async () => {
    const post = (title: string, audience: string, classId?: string) => s.admin.ok('post', '/announcements', { title, body: 'Contenu', category: 'information', audience, classId });
    await post('Pour tous', 'tous'); await post('Parents', 'parents'); await post('Équipe', 'enseignants'); await post('Classe primaire', 'classe', s.otherClassId);
    expect(await titles(s.parent)).toEqual(['Classe primaire', 'Parents', 'Pour tous']);
    expect(await titles(s.otherParent)).toEqual(['Parents', 'Pour tous']);
    expect(await titles(s.teacher)).toEqual(['Équipe', 'Pour tous']);
    expect(await titles(s.pupil)).toEqual(['Pour tous']);
    expect((await s.pupil.ok('get', '/notifications')).items.filter((n: { kind: string }) => n.kind === 'annonce')).toHaveLength(1);
  });
  it('limitent un enseignant à ses classes', async () => {
    const body = { title: 'Devoir', body: 'Page 12', category: 'pedagogie' };
    expect((await s.teacher.post('/announcements', { ...body, audience: 'tous' })).status).toBe(403);
    expect((await s.teacher.post('/announcements', { ...body, audience: 'classe', classId: s.otherClassId })).status).toBe(404);
    await s.teacher.ok('post', '/announcements', { ...body, audience: 'classe', classId: s.classId });
    await s.admin.ok('post', '/events', { title: 'Reprise des cours', startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), location: 'Cour' });
    expect(await titles(s.pupil, '/events')).toEqual(['Reprise des cours']);
  });
});

describe('Messagerie', () => {
  it('passe par la boîte commune de la direction', async () => {
    const { id } = await s.parent.ok('post', '/conversations', { to: 'direction', subject: 'Uniforme', body: 'Bonjour, quelle tenue ?' });
    const second = await s.user('admin', 'Préfet des études');
    for (const admin of [s.admin, second]) expect((await admin.ok('get', '/badges')).messages).toBe(1);
    await second.ok('post', `/conversations/${id}/messages`, { body: 'Bleu et blanc.' });
    expect((await s.parent.ok('get', '/badges')).messages).toBe(1);
    const thread = await s.parent.ok('get', `/conversations/${id}`);
    expect(thread.messages.map((m: { body: string; mine: boolean }) => [m.body, m.mine])).toEqual([['Bonjour, quelle tenue ?', true], ['Bleu et blanc.', false]]);
    expect((await s.parent.ok('get', '/badges')).messages).toBe(0);
    expect((await s.otherParent.get(`/conversations/${id}`)).status).toBe(404);
    expect((await s.teacher.get(`/conversations/${id}`)).status).toBe(404);
  });
  it('relie un parent aux enseignants de ses enfants, et à eux seulement', async () => {
    const stranger = await s.user('teacher', 'Sans Classe');
    const contacts = await s.otherParent.ok('get', '/contacts');
    expect(contacts.map((c: { name: string }) => c.name)).toEqual(['Béatrice Nsimba', 'Joseph Kalala']);
    expect((await s.otherParent.post('/conversations', { to: stranger.userId, subject: 'Bonjour', body: 'x' })).status).toBe(403);
    expect((await s.otherParent.post('/conversations', { to: s.parent.userId, subject: 'Bonjour', body: 'x' })).status).toBe(403);
    const { id } = await s.otherParent.ok('post', '/conversations', { to: s.teacher.userId, subject: 'Devoirs', body: 'Bonjour' });
    await s.teacher.ok('post', `/conversations/${id}/messages`, { body: 'Bonjour Monsieur' });
    // La direction ne lit pas les échanges parent ↔ enseignant.
    expect((await s.admin.get(`/conversations/${id}`)).status).toBe(404);
    const links = (await s.admin.ok('get', `/students/${s.david}`)).guardians;
    await s.admin.ok('patch', `/guardians/${links[0].id}`, { status: 'revoked' });
    expect((await s.otherParent.post(`/conversations/${id}/messages`, { body: 'Encore moi' })).status).toBe(403);
  });
  it('est fermée aux élèves', async () => {
    expect((await s.pupil.get('/contacts')).status).toBe(403);
    expect((await s.teacher.ok('get', '/contacts')).every((c: { role: string }) => c.role === 'parent')).toBe(true);
  });
});

describe('Notifications sur téléphone', () => {
  const keys = () => { const e = createECDH('prime256v1'); e.generateKeys(); return { p256dh: e.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') }; };
  it('refuse une adresse qui n’est pas un service push connu', async () => {
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/latest', 'https://fcm.googleapis.com.pirate.cd/x', 'https://fcm.googleapis.com:8443/x']) {
      expect((await s.parent.post('/push/subscribe', { endpoint, ...keys() })).status, endpoint).toBe(400);
    }
  });
  it('envoie un message chiffré sans détail personnel, et oublie un abonnement expiré', async () => {
    await s.parent.ok('post', '/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', ...keys() });
    const sent: string[] = [];
    setPushSender(async (t, payload) => {
      const req = webpush.generateRequestDetails({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, payload, { vapidDetails: { subject: 'mailto:test@example.org', ...vapid } });
      expect(req.headers['Content-Encoding']).toBe('aes128gcm');
      expect(String(req.body)).not.toContain('Absence');
      sent.push(payload);
      throw Object.assign(new Error('parti'), { statusCode: 410 });
    });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kinshasa' }).format(new Date());
    await s.teacher.ok('put', `/classes/${s.classId}/attendance`, { day, baseVersion: 0, records: [{ studentId: s.sarah, status: 'absent' }] });
    await expect.poll(async () => (await world.owner.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(0);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!)).toMatchObject({ title: 'Absence signalée', link: `/enfant/${s.sarah}/presences` });
    expect(sent[0]).not.toContain('Sarah');
  });
  it('disparaît avec la session', async () => {
    await s.parent.ok('post', '/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/def', ...keys() });
    await s.parent.ok('post', '/auth/logout');
    expect((await world.owner.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(0);
  });
});

describe('Tableau de bord', () => {
  it('ne contient que des chiffres issus de la base', async () => {
    const d = await s.admin.ok('get', '/dashboard');
    expect(d.students.total).toBe(3);
    expect(d.attendance).toMatchObject({ today: 0, classes: 2, taken: 1 });
    expect(d.finance).toEqual([{ currency: 'CDF', expected: 0, collected: 0, overdue: 0 }]);
    expect(d.growth).toHaveLength(6);
    expect(d.growth[5].students).toBe(3);
    expect(d.setup).toEqual({ year: true, classes: true, teachers: true, students: true, fees: false });
  });
});
