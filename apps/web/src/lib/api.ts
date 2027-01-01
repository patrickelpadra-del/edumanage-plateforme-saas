import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { idb } from './idb';

export class ApiError extends Error {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: any) { super(message); }
  /** Le serveur n'a pas pu être joint : on ne sait pas si la demande est arrivée. */
  get offline(): boolean { return this.status === 0; }
}

let onExpired: () => void = () => undefined;
export const setExpiredHandler = (fn: () => void) => { onExpired = fn; };

const TIMEOUT = 25_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT);
  let res: Response;
  let data: unknown;
  try {
    res = await fetch(`/api${path}`, {
      method, credentials: 'same-origin', signal: abort.signal,
      headers: { 'x-edumanage': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    data = await res.json().catch(() => null);
  } catch {
    throw new ApiError(0, 'hors_ligne', 'Connexion impossible. Vérifiez votre réseau puis réessayez.');
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return data as T;
  const e = data as { code?: string; message?: string; details?: unknown } | null;
  // Un proxy ou un relais de l'opérateur peut répondre sans notre format : traité comme une coupure.
  if (!e?.code && res.status >= 500) throw new ApiError(0, 'hors_ligne', 'Le service est momentanément injoignable. Réessayez.');
  if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/activation')) onExpired();
  const detail = Array.isArray(e?.details) && e.details[0]?.message ? ` ${e.details[0].message}` : '';
  throw new ApiError(res.status, e?.code ?? 'erreur', (e?.message ?? 'Une erreur est survenue.') + detail, e?.details);
}
export const post = <T = unknown>(path: string, body: unknown = {}) => api<T>('POST', path, body);

// Lecture avec copie locale -------------------------------------------------
interface Cached { at: number; data: unknown }
let scope = '';
/** Change quand la forme des réponses change : une ancienne copie relue par un nouvel écran afficherait un solde faux. */
const SHAPE = 2;
/** Les copies sont séparées par utilisateur et par espace. */
export const setCacheScope = (s: string) => { scope = s; };
export const cacheKey = (path: string) => `${SHAPE}|${scope}|${path}`;
const MAX_AGE = 7 * 86_400_000;

export interface Loaded<T> { data: T | undefined; error: ApiError | null; loading: boolean; cachedAt: number | null; reload: () => Promise<void> }

/** `offline` : garde une copie consultable sans réseau. À réserver aux écrans utiles hors connexion. */
export function useApi<T>(path: string | null, options: { offline?: boolean; every?: number } = {}): Loaded<T> {
  const [state, setState] = useState<{ path: string | null; data?: T; error: ApiError | null; loading: boolean; cachedAt: number | null }>({ path, error: null, loading: path !== null, cachedAt: null });
  const latest = useRef(path);
  latest.current = path;

  const load = useCallback(async (silent: boolean) => {
    if (path === null) return;
    const current = () => latest.current === path;
    const key = cacheKey(path);
    if (!silent) {
      setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: null, loading: true, cachedAt: s.path === path ? s.cachedAt : null }));
      if (options.offline) {
        const hit = await idb.get<Cached>('cache', key);
        if (hit && Date.now() - hit.at < MAX_AGE && current()) setState((s) => (s.loading && s.data === undefined ? { ...s, data: hit.data as T, cachedAt: hit.at } : s));
      }
    }
    try {
      const data = await api<T>('GET', path);
      if (current()) setState({ path, data, error: null, loading: false, cachedAt: null });
      if (options.offline) void idb.set('cache', key, { at: Date.now(), data } satisfies Cached).catch(() => undefined);
    } catch (e) {
      if (current() && !(silent && (e as ApiError).offline)) setState((s) => ({ ...s, error: e as ApiError, loading: false }));
    }
  }, [path, options.offline]);

  useEffect(() => {
    void load(false);
    if (!options.every) return;
    // Rafraîchissement discret, seulement quand l'écran est regardé : économise le forfait et la batterie.
    const tick = () => { if (document.visibilityState === 'visible') void load(true); };
    const timer = setInterval(tick, options.every);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [load, options.every]);

  const stale = state.path !== path;
  return { data: stale ? undefined : state.data, error: stale ? null : state.error, loading: stale || state.loading, cachedAt: stale ? null : state.cachedAt, reload: () => load(false) };
}
