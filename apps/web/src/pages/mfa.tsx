import { useEffect, useState } from 'preact/hooks';
import { ShieldCheck } from 'lucide-preact';
import { post, useApi } from '../lib/api';
import { date, plural } from '../lib/format';
import { useSession } from '../lib/session';
import { Button, CodeInput, Form, Input, Load, Modal, Panel, Pill, toast } from '../ui/kit';

interface Status { available: boolean; enabledAt: string | null; recoveryLeft: number }

/** Le QR code est dessiné sur l'appareil : le secret n'est envoyé à aucun service extérieur. */
function Qr({ text }: { text: string }) {
  const [code, setCode] = useState<{ size: number; path: string } | null>(null);
  useEffect(() => {
    void import('uqr').then(({ encode }) => {
      const { data, size } = encode(text, { border: 2 });
      setCode({ size, path: data.flatMap((r, y) => r.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('') });
    }, () => undefined);
  }, [text]);
  return code && <svg class="qr" viewBox={`0 0 ${code.size} ${code.size}`} role="img" aria-label="QR code à scanner avec votre application d’authentification" shape-rendering="crispEdges"><path d={code.path} fill="#000" /></svg>;
}

function RecoveryCodes({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const { me } = useSession();
  const text = `EduManage, codes de secours\n${me.user.fullName}, ${me.school.name}\nChaque code ne sert qu'une fois.\n\n${codes.join('\n')}\n`;
  const copy = async () => { try { await navigator.clipboard.writeText(text); toast('Codes copiés.'); } catch { toast('Recopiez les codes à la main.', 'bad'); } };
  const save = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = 'edumanage-codes-de-secours.txt'; a.click(); URL.revokeObjectURL(a.href); };
  return (
    <Modal title="Vos codes de secours" onClose={onClose}>
      <p class="alert warn">Notez ces codes maintenant : ils ne seront plus affichés. Ils servent à vous connecter si vous perdez votre téléphone. Chacun fonctionne une seule fois.</p>
      <ul class="codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <p class="muted">Le plus sûr : une feuille gardée dans un endroit fermé, pas dans ce téléphone.</p>
      <div class="form-actions"><Button variant="secondary" onClick={save}>Télécharger</Button><Button variant="secondary" onClick={() => void copy()}>Copier</Button><Button onClick={onClose}>J’ai noté mes codes</Button></div>
    </Modal>
  );
}

type Step = { kind: 'start' } | { kind: 'scan'; secret: string; uri: string } | { kind: 'codes'; codes: string[] } | { kind: 'renew' } | { kind: 'disable' };

export function MfaPanel() {
  const { refresh } = useSession();
  const status = useApi<Status>('/auth/mfa');
  const [step, setStep] = useState<Step | null>(null);
  const close = () => setStep(null);
  const changed = async () => { await Promise.all([status.reload(), refresh()]); };
  return (
    <Panel title="Double authentification" action={status.data?.enabledAt ? <Pill tone="good">Active</Pill> : undefined}>
      <Load from={status}>{(s) => s.enabledAt ? <>
        <p>Active depuis le {date(s.enabledAt)}. {s.recoveryLeft ? `Il vous reste ${plural(s.recoveryLeft, 'code')} de secours.` : ''}</p>
        {s.recoveryLeft < 3 && <p class="alert warn" style={{ marginTop: '12px' }}>{s.recoveryLeft ? 'Il vous reste peu de codes de secours.' : 'Vous n’avez plus de code de secours.'} Créez-en de nouveaux pour ne pas perdre l’accès avec votre téléphone.</p>}
        <div class="toolbar" style={{ margin: '12px 0 0' }}><Button variant="secondary" class="small" onClick={() => setStep({ kind: 'renew' })}>Nouveaux codes de secours</Button><Button variant="danger" class="small" onClick={() => setStep({ kind: 'disable' })}>Désactiver</Button></div>
      </> : !s.available ? <p class="muted">Ce service n’est pas encore activé sur ce serveur.</p> : <>
        <p style={{ marginBottom: '12px' }}>En plus du mot de passe, un code de votre téléphone sera demandé à la connexion. Un mot de passe volé ne suffira plus.</p>
        <Button icon={ShieldCheck} onClick={() => setStep({ kind: 'start' })}>Activer</Button>
      </>}</Load>
      {step?.kind === 'start' && <Modal key="start" title="Activer la double authentification" onClose={close}><Form submit="Continuer" onCancel={close} onSubmit={async (v) => setStep({ kind: 'scan', ...(await post<{ secret: string; uri: string }>('/auth/mfa/setup', { password: v.password })) })}>
        <p style={{ marginBottom: '12px' }}>Installez d’abord une application d’authentification gratuite, par exemple Google Authenticator. Elle fonctionne ensuite sans réseau.</p>
        <Input label="Votre mot de passe" name="password" type="password" required autoComplete="current-password" />
      </Form></Modal>}
      {step?.kind === 'scan' && <Modal key="scan" title="Relier votre téléphone" onClose={close}><Form submit="Vérifier et activer" onCancel={close} onSubmit={async (v) => { const r = await post<{ recoveryCodes: string[] }>('/auth/mfa/enable', { code: v.code }); setStep({ kind: 'codes', codes: r.recoveryCodes }); await changed(); }}>
        <p>Scannez ce code avec l’application d’authentification.</p>
        <Qr text={step.uri} />
        <p style={{ marginBottom: '10px' }}>Vous êtes déjà sur ce téléphone ? <a href={step.uri}>Ouvrir l’application</a>, ou saisissez-y cette clé :</p>
        <p class="secret">{step.secret.match(/.{1,4}/g)!.join(' ')}</p>
        <CodeInput recovery={false} hint="Celui que l’application affiche maintenant pour EduManage." />
      </Form></Modal>}
      {step?.kind === 'codes' && <RecoveryCodes key="codes" codes={step.codes} onClose={() => { close(); void status.reload(); }} />}
      {(step?.kind === 'renew' || step?.kind === 'disable') && <Modal key={step.kind} title={step.kind === 'renew' ? 'Nouveaux codes de secours' : 'Désactiver la double authentification'} onClose={close}><Form submit={step.kind === 'renew' ? 'Créer de nouveaux codes' : 'Désactiver'} onCancel={close} onSubmit={async (v) => {
        const body = { password: v.password, code: v.code };
        if (step.kind === 'renew') setStep({ kind: 'codes', codes: (await post<{ recoveryCodes: string[] }>('/auth/mfa/recovery', body)).recoveryCodes });
        else { await post('/auth/mfa/disable', body); toast('Double authentification désactivée.'); close(); await changed(); }
      }}>
        <p style={{ marginBottom: '12px' }}>{step.kind === 'renew' ? 'Les anciens codes de secours ne fonctionneront plus.' : 'Votre compte ne sera plus protégé que par votre mot de passe.'}</p>
        <Input label="Votre mot de passe" name="password" type="password" required autoComplete="current-password" /><CodeInput />
      </Form></Modal>}
    </Panel>
  );
}
