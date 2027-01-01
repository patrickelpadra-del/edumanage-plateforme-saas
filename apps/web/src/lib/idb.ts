// Petit stockage clé/valeur sur l'appareil. Si IndexedDB est indisponible, l'application continue sans mode hors connexion.
export type Store = 'cache' | 'outbox';

let opening: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('edumanage', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('cache'); req.result.createObjectStore('outbox'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}
async function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await open()).transaction(store, mode);
  const req = fn(tx.objectStore(store));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
export const idb = {
  get: <T>(store: Store, key: string) => run<T | undefined>(store, 'readonly', (s) => s.get(key)).catch(() => undefined),
  all: <T>(store: Store) => run<T[]>(store, 'readonly', (s) => s.getAll()).catch(() => [] as T[]),
  set: (store: Store, key: string, value: unknown) => run(store, 'readwrite', (s) => s.put(value, key)),
  del: (store: Store, key: string) => run(store, 'readwrite', (s) => s.delete(key)),
  clear: (store: Store) => run(store, 'readwrite', (s) => s.clear()).catch(() => undefined),
};
