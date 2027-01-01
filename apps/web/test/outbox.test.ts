import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idb } from '../src/lib/idb';
import { differences, outbox, pendingKey, syncOutbox, type Pending } from '../src/lib/outbox';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const server = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const pending = (classId: string, over: Partial<Pending> = {}): Pending => ({
  key: pendingKey('u1', classId, '2026-12-01'), userId: 'u1', classId, className: classId, day: '2026-12-01', baseVersion: 1, savedAt: 1,
  records: [{ studentId: 's1', status: 'absent', note: null }], state: 'pending', ...over,
});

beforeEach(async () => { vi.stubGlobal('fetch', server); server.mockReset(); await idb.clear('outbox'); });
afterEach(() => vi.unstubAllGlobals());

describe('Appels en attente', () => {
  it('envoie dans l’ordre de saisie puis vide la file', async () => {
    await outbox.put(pending('B', { savedAt: 2 }));
    await outbox.put(pending('A', { savedAt: 1 }));
    server.mockImplementation(async () => reply(200, { version: 2, ignored: [] }));
    expect(await syncOutbox('u1')).toBe(2);
    expect(server.mock.calls.map(([url]) => url)).toEqual(['/api/classes/A/attendance', '/api/classes/B/attendance']);
    expect(JSON.parse(server.mock.calls[0]![1].body as string)).toEqual({ day: '2026-12-01', baseVersion: 1, records: [{ studentId: 's1', status: 'absent', note: null }] });
    expect(await outbox.list('u1')).toEqual([]);
  });

  it.each([
    ['réseau coupé', async () => { throw new TypeError('network'); }],
    ['session expirée', async () => reply(401, { code: 'non_connecte', message: 'x' })],
    ['page d’erreur du relais', async () => new Response('<html>502</html>', { status: 502 })],
  ])('garde tout : %s', async (_, impl) => {
    await outbox.put(pending('A')); await outbox.put(pending('B', { savedAt: 2 }));
    server.mockImplementation(impl);
    expect(await syncOutbox('u1')).toBe(0);
    expect(server).toHaveBeenCalledTimes(1); // inutile d'insister sans réseau
    expect((await outbox.list('u1')).map((p) => p.state)).toEqual(['pending', 'pending']);
  });

  it('n’écrase jamais une version plus récente : le conflit attend un choix', async () => {
    await outbox.put(pending('A'));
    const theirs = { version: 3, takenBy: 'Direction', updatedAt: null, students: [{ id: 's1', name: 'Sarah', status: 'present', note: null }, { id: 's2', name: 'David', status: 'present', note: null }] };
    server.mockImplementation(async () => reply(409, { code: 'conflit_version', message: 'x', details: theirs }));
    expect(await syncOutbox('u1')).toBe(0);
    const [p] = await outbox.list('u1');
    expect(p).toMatchObject({ state: 'conflict', server: { version: 3 } });
    expect(differences(p!)).toEqual([{ id: 's1', name: 'Sarah', mine: 'absent', theirs: 'present' }]);
    server.mockClear();
    await syncOutbox('u1');
    expect(server).not.toHaveBeenCalled(); // pas de renvoi automatique d'un conflit
  });

  it('un refus n’empêche pas les suivants', async () => {
    await outbox.put(pending('A')); await outbox.put(pending('B', { savedAt: 2 }));
    server.mockImplementation(async (url) => (url.includes('/A/') ? reply(400, { code: 'requete_invalide', message: 'Trop ancien' }) : reply(200, { version: 1, ignored: [] })));
    expect(await syncOutbox('u1')).toBe(1);
    expect(await outbox.list('u1')).toMatchObject([{ classId: 'A', state: 'rejected', message: 'Trop ancien' }]);
  });

  it('n’envoie jamais l’appel d’un autre utilisateur du téléphone', async () => {
    await outbox.put(pending('A', { key: 'u2|A', userId: 'u2' }));
    expect(await syncOutbox('u1')).toBe(0);
    expect(server).not.toHaveBeenCalled();
    expect(await outbox.list('u2')).toHaveLength(1);
  });
});
