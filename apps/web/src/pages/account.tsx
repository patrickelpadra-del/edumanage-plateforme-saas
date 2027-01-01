import { useEffect, useState } from 'preact/hooks';
import { api, post, useApi } from '../lib/api';
import { dateTime, ROLE_LABELS } from '../lib/format';
import { disablePush, enablePush, pushEnabled, pushSupported } from '../lib/push';
import { useSession } from '../lib/session';
import { MfaPanel } from './mfa';
import { attempt, Button, Form, Input, Load, PageHead, Panel, Pill, toast } from '../ui/kit';

const device = (ua: string | null) => { if (!ua) return 'Appareil inconnu'; const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone ou iPad' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Appareil'; const b = /Edg/.test(ua) ? 'Edge' : /OPR|Opera/.test(ua) ? 'Opera' : /Chrome/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : ''; return [os, b].filter(Boolean).join(' · '); };

export function Account() {
  const { me, logout } = useSession();
  const sessions = useApi<Array<{ id: string; user_agent: string | null; last_seen_at: string; current: boolean }>>('/auth/sessions');
  const [push, setPush] = useState<boolean | null>(null);
  useEffect(() => { void pushEnabled().then(setPush, () => setPush(false)); }, []);
  return <>
    <PageHead eyebrow={me.user.roles.map((r) => ROLE_LABELS[r]).join(', ')} title={me.user.fullName}>{me.school.name} · code {me.school.code}</PageHead>
    <div class="grid-2">
      <Panel title="Changer le mot de passe"><Form submit="Changer le mot de passe" onSubmit={async (v, form) => { if (v.next !== v.confirm) throw new Error('Les deux nouveaux mots de passe sont différents.'); await post('/auth/password', { current: v.current, next: v.next }); form.reset(); toast('Mot de passe changé. Vos autres appareils sont déconnectés.'); await sessions.reload(); }}><Input label="Mot de passe actuel" name="current" type="password" required autoComplete="current-password" /><Input label="Nouveau mot de passe" name="next" type="password" required minLength={10} autoComplete="new-password" hint="Au moins 10 caractères." /><Input label="Confirmez le nouveau mot de passe" name="confirm" type="password" required autoComplete="new-password" /></Form></Panel>
      <div>
        <MfaPanel />
        <Panel title="Notifications sur ce téléphone">
          {!me.pushKey ? <p class="muted">L’école n’a pas encore activé ce service. Les notifications restent visibles dans l’application.</p> : !pushSupported() ? <p class="muted">Ce navigateur ne les prend pas en charge.</p> : <><p style={{ marginBottom: '12px' }}>Soyez prévenu(e) d’une absence, d’un résultat ou d’un message, même application fermée.</p><Button variant={push ? 'secondary' : 'primary'} disabled={push === null} onClick={() => void attempt(async () => { await (push ? disablePush() : enablePush(me.pushKey!)); setPush(!push); }, push ? 'Notifications désactivées.' : 'Notifications activées.')}>{push ? 'Désactiver' : 'Activer'}</Button></>}
        </Panel>
        <Panel title="Appareils connectés"><Load from={sessions}>{(l) => l.map((s) => <div class="notice" key={s.id}><div><b>{device(s.user_agent)}</b> {s.current && <Pill tone="good">Cet appareil</Pill>}<p class="muted">Dernière activité : {dateTime(s.last_seen_at)}</p></div>{!s.current && <Button variant="ghost" class="small" onClick={() => void attempt(() => api('DELETE', `/auth/sessions/${s.id}`), 'Appareil déconnecté.').then(() => sessions.reload())}>Déconnecter</Button>}</div>)}</Load></Panel>
        <Button variant="danger" onClick={() => void logout()}>Se déconnecter de cet appareil</Button>
      </div>
    </div>
  </>;
}
