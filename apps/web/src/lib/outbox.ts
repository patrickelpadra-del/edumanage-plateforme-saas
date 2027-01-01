import { useEffect, useState } from 'preact/hooks';
import { api, ApiError } from './api';
import { idb } from './idb';

// File des appels saisis sans réseau. Un conflit n'est jamais résolu automatiquement.
export interface AttendanceRecord { studentId: string; status: string; note?: string | null }
export interface ServerSheet { version: number; takenBy: string | null; updatedAt: string | null; students: Array<{ id: string; name: string; status: string | null; note: string | null }> }
export interface Pending {
  key: string; userId: string; classId: string; className: string; day: string; baseVersion: number; records: AttendanceRecord[]; savedAt: number;
  state: 'pending' | 'conflict' | 'rejected'; server?: ServerSheet; message?: string;
}
export const pendingKey = (userId: string, classId: string, day: string) => `${userId}|${classId}|${day}`;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

export const outbox = {
  list: async (userId: string) => (await idb.all<Pending>('outbox')).filter((p) => p.userId === userId).sort((a, b) => a.savedAt - b.savedAt),
  get: (key: string) => idb.get<Pending>('outbox', key),
  async put(p: Pending) { await idb.set('outbox', p.key, p); changed(); },
  async remove(key: string) { await idb.del('outbox', key); changed(); },
};

export type SendResult = { state: 'sent'; version: number; ignored: string[] } | { state: 'offline' } | { state: 'conflict'; server: ServerSheet } | { state: 'rejected'; message: string };

export async function sendAttendance(p: Pick<Pending, 'classId' | 'day' | 'baseVersion' | 'records'>): Promise<SendResult> {
  try {
    const r = await api<{ version: number; ignored: string[] }>('PUT', `/classes/${p.classId}/attendance`, { day: p.day, baseVersion: p.baseVersion, records: p.records });
    return { state: 'sent', ...r };
  } catch (e) {
    const err = e as ApiError;
    if (err.offline || err.status === 401 || err.status === 429) return { state: 'offline' };
    if (err.code === 'conflit_version') return { state: 'conflict', server: err.details as ServerSheet };
    return { state: 'rejected', message: err.message };
  }
}

let syncing = false;
/** Envoie les appels en attente. Renvoie le nombre d'envois réussis. */
export async function syncOutbox(userId: string): Promise<number> {
  if (syncing) return 0;
  syncing = true;
  let sent = 0;
  try {
    for (const p of await outbox.list(userId)) {
      if (p.state === 'conflict') continue;
      const r = await sendAttendance(p);
      if (r.state === 'offline') break;
      if (r.state === 'sent') { await outbox.remove(p.key); sent++; }
      else if (r.state === 'conflict') await outbox.put({ ...p, state: 'conflict', server: r.server });
      else await outbox.put({ ...p, state: 'rejected', message: r.message });
    }
  } finally { syncing = false; }
  return sent;
}

export function useOutbox(userId: string): Pending[] {
  const [items, setItems] = useState<Pending[]>([]);
  useEffect(() => {
    const refresh = () => void outbox.list(userId).then(setItems);
    refresh();
    listeners.add(refresh);
    return () => { listeners.delete(refresh); };
  }, [userId]);
  return items;
}

/** Élèves dont le statut diffère entre l'appareil et le serveur. */
export function differences(p: Pending): Array<{ id: string; name: string; mine: string; theirs: string | null }> {
  const mine = new Map(p.records.map((r) => [r.studentId, r]));
  return (p.server?.students ?? []).flatMap((s) => {
    const m = mine.get(s.id);
    return m && (m.status !== s.status || (m.note ?? null) !== (s.note ?? null)) ? [{ id: s.id, name: s.name, mine: m.status, theirs: s.status }] : [];
  });
}
