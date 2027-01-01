import { createContext } from 'preact';
import { useContext } from 'preact/hooks';

export type Role = 'admin' | 'teacher' | 'parent' | 'student';
export interface Me {
  user: { id: string; fullName: string; role: Role; roles: Role[] };
  school: { code: string; name: string; city: string; address: string | null; phone: string | null; email: string | null; timezone: string; status: string; plan: string; trial_ends_on: string | null; is_demo: boolean };
  year: { id: string; label: string; starts_on: string; ends_on: string } | null;
  payments: { mobileMoney: boolean; simulated: boolean };
  pushKey: string | null;
  /** Absent d'une copie locale enregistrée par une version précédente. */
  mfa?: { available: boolean; enabled: boolean };
}
export interface Session { me: Me; refresh: () => Promise<void>; logout: () => Promise<void> }
export const SessionContext = createContext<Session | null>(null);
export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('Session absente');
  return s;
}

const SCHOOL_KEY = 'edumanage.ecole';
export const rememberedSchool = () => { try { return localStorage.getItem(SCHOOL_KEY) ?? ''; } catch { return ''; } };
export const rememberSchool = (code: string) => { try { localStorage.setItem(SCHOOL_KEY, code); } catch { /* stockage refusé : sans conséquence */ } };
