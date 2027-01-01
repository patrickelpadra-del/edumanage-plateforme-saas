import type { ButtonHTMLAttributes, ComponentChildren, ComponentType, InputHTMLAttributes, LooseInputHTMLAttributes, LooseSelectHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, WifiOff, X } from 'lucide-preact';
import { ApiError, type Loaded } from '../lib/api';
import { dateTime, initials } from '../lib/format';

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;

export function Button({ variant = 'primary', busy, icon: I, children, ...rest }: { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; busy?: boolean; icon?: Icon } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} class={`btn ${variant} ${rest.class ?? ''}`} disabled={Boolean(rest.disabled) || busy} aria-busy={busy}>{I && <I size={18} aria-hidden />}{busy ? 'Patientez…' : children}</button>;
}

export function Field({ label, hint, children, error }: { label: string; hint?: ComponentChildren; error?: string; children: (id: string) => ComponentChildren }) {
  const id = useId();
  return <div class="field"><label for={id}>{label}</label>{children(id)}{hint && <small>{hint}</small>}{error && <small class="error-text">{error}</small>}</div>;
}
type InputProps = { label: string; hint?: ComponentChildren } & Omit<LooseInputHTMLAttributes<HTMLInputElement>, 'label'>;
export const Input = ({ label, hint, ...p }: InputProps) => <Field label={label} hint={hint}>{(id) => <input id={id} {...(p as InputHTMLAttributes)} />}</Field>;
export const TextArea = ({ label, ...p }: { label: string } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'label'>) => <Field label={label}>{(id) => <textarea id={id} rows={4} {...p} />}</Field>;
export const Select = ({ label, hint, children, ...p }: { label: string; hint?: string; children: ComponentChildren } & Omit<LooseSelectHTMLAttributes<HTMLSelectElement>, 'label'>) => <Field label={label} hint={hint}>{(id) => <select id={id} {...(p as SelectHTMLAttributes)}>{children}</select>}</Field>;
export const Check = ({ children, ...p }: { children: ComponentChildren } & LooseInputHTMLAttributes<HTMLInputElement>) => <label class="check"><input {...(p as object)} type="checkbox" /><span>{children}</span></label>;

/** Second facteur : code de l'application ou, à défaut, code de secours. */
export const CodeInput = ({ hint, recovery = true }: { hint?: string; recovery?: boolean }) => (
  <Input label={recovery ? 'Code à 6 chiffres ou code de secours' : 'Code à 6 chiffres'} name="code" required minLength={6} maxLength={recovery ? 12 : 7} autoComplete="one-time-code" inputMode={recovery ? 'text' : 'numeric'} autoCapitalize="characters" autoCorrect="off" spellcheck={false} hint={hint} />
);

export const values = (form: HTMLFormElement) => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v).trim()])) as Record<string, string>;
export const orNull = (v: string | undefined) => v || null;

/** Formulaire avec état d'envoi et message d'erreur. Empêche le double envoi. */
export function Form({ onSubmit, submit, children, onCancel }: { onSubmit: (v: Record<string, string>, form: HTMLFormElement) => Promise<unknown>; submit: string; children: ComponentChildren; onCancel?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <form onSubmit={async (e) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true); setError('');
      try { await onSubmit(values(e.currentTarget), e.currentTarget); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
    }}>
      {children}
      {error && <p class="alert bad" role="alert">{error}</p>}
      <div class="form-actions">{onCancel && <Button variant="secondary" onClick={onCancel}>Annuler</Button>}<Button type="submit" busy={busy}>{submit}</Button></div>
    </form>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose}>
      <header><h2 id={id}>{title}</h2><button type="button" class="icon-btn" aria-label="Fermer" onClick={() => ref.current?.close()}><X size={20} /></button></header>
      <div class="dialog-body">{children}</div>
    </dialog>
  );
}

// Messages brefs -------------------------------------------------------------
type ToastItem = { id: number; text: string; tone: 'good' | 'bad' };
let push: (t: Omit<ToastItem, 'id'>) => void = () => undefined;
export const toast = (text: string, tone: ToastItem['tone'] = 'good') => push({ text, tone });
/** Exécute une action et affiche son échec. Renvoie vrai si elle a réussi. */
export async function attempt(action: () => Promise<unknown>, success?: string): Promise<boolean> {
  try { await action(); if (success) toast(success); return true; } catch (e) { toast((e as Error).message, 'bad'); return false; }
}
export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    let n = 0;
    push = (t) => {
      const id = ++n;
      setItems((l) => [...l.slice(-2), { ...t, id }]);
      setTimeout(() => setItems((l) => l.filter((x) => x.id !== id)), t.tone === 'bad' ? 7000 : 4000);
    };
  }, []);
  return <div class="toasts" role="status" aria-live="polite">{items.map((t) => <div key={t.id} class={`toast ${t.tone}`}>{t.text}</div>)}</div>;
}

// États ----------------------------------------------------------------------
export const Empty = ({ title, children, icon: I = Inbox }: { title: string; children?: ComponentChildren; icon?: Icon }) => <div class="empty"><span class="empty-icon"><I size={22} aria-hidden /></span><h3>{title}</h3>{children && <div>{children}</div>}</div>;
export const Loading = () => <div class="loading" role="status"><span class="sr-only">Chargement…</span><i /><i /><i /></div>;

/** Enveloppe d'un chargement : attente, erreur avec reprise, copie locale datée, puis contenu. */
export function Load<T>({ from, children }: { from: Loaded<T>; children: (data: T) => ComponentChildren }) {
  if (from.data === undefined) {
    if (from.loading) return <Loading />;
    const e = from.error as ApiError;
    return <div class="empty" role="alert"><span class="empty-icon bad">{e.offline ? <WifiOff size={22} aria-hidden /> : <AlertTriangle size={22} aria-hidden />}</span><h3>{e.offline ? 'Pas de connexion' : 'Impossible d’afficher cette page'}</h3><p>{e.message}</p><Button variant="secondary" onClick={() => void from.reload()}>Réessayer</Button></div>;
  }
  return <>{from.error && from.cachedAt && <p class="alert warn"><WifiOff size={16} aria-hidden /> Hors connexion. Données du {dateTime(from.cachedAt)}. <button type="button" class="link" onClick={() => void from.reload()}>Actualiser</button></p>}{children(from.data)}</>;
}

// Présentation ---------------------------------------------------------------
export const PageHead = ({ eyebrow, title, children, action, back }: { eyebrow?: string; title: string; children?: ComponentChildren; action?: ComponentChildren; back?: string }) => (
  <div class="page-heading"><div>{back && <a class="back" href={back} onClick={(e) => { if (history.length > 1 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); history.back(); } }}><ChevronLeft size={16} aria-hidden /> Retour</a>}{eyebrow && <div class="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{children && <p>{children}</p>}</div>{action && <div class="head-actions">{action}</div>}</div>
);
export const Panel = ({ title, sub, action, children, class: c = '' }: { title?: string; sub?: string; action?: ComponentChildren; children: ComponentChildren; class?: string }) => (
  <section class={`panel ${c}`}>{(title || action) && <div class="panel-head"><div>{title && <h2>{title}</h2>}{sub && <p>{sub}</p>}</div>{action}</div>}{children}</section>
);
export const Pill = ({ tone, children }: { tone: string; children: ComponentChildren }) => <span class={`pill ${tone}`}>{children}</span>;
export const Avatar = ({ name, large }: { name: string; large?: boolean }) => <span class={`avatar ${large ? 'large' : ''}`} aria-hidden="true">{initials(name)}</span>;
export function Stat({ label, icon: I, tone, value, unit, children }: { label: string; icon: Icon; tone: 'blue' | 'purple' | 'green' | 'orange'; value: ComponentChildren; unit?: string; children?: ComponentChildren }) {
  return <article class="stat-card"><div class="stat-top"><span>{label}</span><span class={`tile ${tone}`}><I size={18} aria-hidden /></span></div><strong>{value}{unit && <small> {unit}</small>}</strong><div class="stat-note">{children}</div></article>;
}
export const Progress = ({ value, tone }: { value: number; tone: 'green' | 'orange' }) => <div class={`progress ${tone}`} aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, value))}%` }} /></div>;

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.ceil(total / pageSize);
  if (pages <= 1) return null;
  return <nav class="pager" aria-label="Pagination"><Button variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Page précédente"><ChevronLeft size={18} /></Button><span>Page {page} sur {pages}</span><Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Page suivante"><ChevronRight size={18} /></Button></nav>;
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, set] = useState(value);
  useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Lien d'accès à remettre à la personne. Il n'est affiché qu'une fois. */
export function AccessLink({ data, onClose }: { data: { link: string; identifier?: string; expiresInDays: number }; onClose: () => void }) {
  const share = async () => {
    try { await navigator.clipboard.writeText(data.link); toast('Lien copié.'); } catch { toast('Copiez le lien à la main.', 'bad'); }
  };
  return (
    <Modal title="Lien d’accès personnel" onClose={onClose}>
      <p>Remettez ce lien à la personne concernée, et à elle seule. Elle y choisira son mot de passe. Il fonctionne une fois et expire dans {data.expiresInDays} jours.</p>
      {data.identifier && <p>Identifiant de connexion : <b>{data.identifier}</b></p>}
      <input class="copy" readOnly value={data.link} aria-label="Lien d’accès" onFocus={(e) => e.currentTarget.select()} />
      <p class="alert info">EduManage n’envoie ni SMS ni WhatsApp : c’est à vous de transmettre ce lien.</p>
      <div class="form-actions"><Button variant="secondary" onClick={onClose}>Fermer</Button><Button onClick={() => void share()}>Copier le lien</Button></div>
    </Modal>
  );
}
