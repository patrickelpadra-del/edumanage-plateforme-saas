import { useState } from 'preact/hooks';
import { Download, Plus, Search, Wallet } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { type ApiError, post, useApi } from '../lib/api';
import { CYCLES, date, dateTime, METHODS, num, OPERATORS, PAYMENT_STATUS, plural, today } from '../lib/format';
import { amountText, CODES, convert, IN, inAdvance, money, moneyShort, owed, rateText, readAmount, settlement, SYMBOL, totalInFrancs, type Balance, type Currency } from '../lib/money';
import { useSession } from '../lib/session';
import { attempt, Button, Check, Empty, Form, Input, Load, Modal, orNull, PageHead, Pager, Panel, Pill, Progress, Select, Stat, toast, useDebounced } from '../ui/kit';

/** amount et currency : ce qui a été remis. credited_* : ce qui est porté au compte. rate : francs pour 1 dollar, si la monnaie diffère. */
export interface Money { amount: number; currency: Currency; credited_amount: number; credited_currency: Currency; rate: number | null }
export interface Totals { currency: Currency; expected: number; collected: number; overdue: number }
export interface Rate { rate: number; since: string }
export interface Invoice { id: string; label: string; currency: Currency; amount: number; discount: number; discount_reason: string | null; due_on: string; cancelled: boolean; past_due: boolean; paid: number }
export interface Payment extends Money { id: string; method: string; operator: string | null; status: string; receipt_no: string | null; is_simulated: boolean; failure_reason: string | null; created_at: string; confirmed_at: string | null }
export interface AccountData { id: string; name: string; matricule: string; balance: Balance; rate: Rate | null; invoices: Invoice[]; payments: Payment[] }

export const PaymentPill = ({ p }: { p: { status: string; is_simulated: boolean } }) => <><Pill tone={PAYMENT_STATUS[p.status]!.tone}>{PAYMENT_STATUS[p.status]!.label}</Pill>{p.is_simulated && <> <Pill tone="warn">Simulation</Pill></>}</>;
export const InvoiceState = ({ i }: { i: Invoice }) => { const left = i.amount - i.discount - i.paid; return i.cancelled ? <Pill tone="muted">Annulée</Pill> : left <= 0 ? <Pill tone="good">Réglée</Pill> : i.past_due ? <Pill tone="bad">En retard</Pill> : i.paid ? <Pill tone="warn">En partie</Pill> : <Pill tone="info">À régler</Pill>; };

export const PaidAmount = ({ p }: { p: Money }) => <span>{money(p.amount, p.currency)}{p.rate && <><br /><span class="muted">soit {money(p.credited_amount, p.credited_currency)}</span></>}</span>;
/** Équivalent en francs, seulement si l'école a fixé un taux et qu'il y a des dollars à régler. */
export const RateNote = ({ d }: { d: AccountData }) => (d.rate && d.balance.USD > 0 ? <p class="muted rate-note">{d.balance.CDF > 0 ? 'En tout' : 'Soit'} {money(totalInFrancs(d.balance, d.rate.rate), 'CDF')} au taux de l’école : {rateText(d.rate.rate)}, fixé le {date(d.rate.since)}.</p> : null);

export const AmountInput = ({ currency, label, ...p }: { currency: Currency; label: string; name?: string; value?: string; defaultValue?: string; onInput?: (v: string) => void }) => {
  const { onInput, ...rest } = p;
  return <Input label={`${label} (${SYMBOL[currency]})`} name="amount" required autoComplete="off" inputMode={currency === 'USD' ? 'decimal' : 'numeric'} pattern={currency === 'USD' ? '[0-9\\s]+([.,][0-9]{1,2})?' : '[0-9\\s]+'} title={currency === 'USD' ? 'Un montant en dollars, par exemple 50 ou 49,50' : 'Un montant en francs, sans virgule'} {...rest} {...(onInput ? { onInput: (e: { currentTarget: HTMLInputElement }) => onInput(e.currentTarget.value) } : {})} />;
};
const minor = (text: string | undefined, c: Currency) => { const n = readAmount(text ?? '', c); if (n === null) throw new Error('Montant invalide.'); return n; };

/** Montant, monnaie remise et frais réglés. L'équivalent s'affiche avant l'envoi ; le serveur refait le calcul et refuse un taux périmé. */
export function useCharge(d: AccountData, onRateChanged: () => void) {
  const due = CODES.filter((c) => d.balance[c] > 0);
  const rate = d.rate?.rate ?? null;
  const oldest = d.invoices.find((i) => !i.cancelled && i.amount - i.discount > i.paid)?.currency;
  const [owedIn, setOwedIn] = useState<Currency>(oldest && due.includes(oldest) ? oldest : (due[0] ?? 'CDF'));
  const [paidIn, setPaidIn] = useState<Currency>(owedIn);
  const full = (o: Currency, p: Currency) => amountText(settlement(d.balance[o], o, p, rate ?? 1), p);
  const [text, setText] = useState(() => full(owedIn, paidIn));
  const choose = (o: Currency, p: Currency) => { const q = o !== p && !rate ? o : p; setOwedIn(o); setPaidIn(q); setText(full(o, q)); };
  const amount = readAmount(text, paidIn);
  const converted = owedIn !== paidIn;
  return {
    converted,
    send: async (action: (body: Record<string, unknown>) => Promise<unknown>) => {
      try {
        await action({ studentId: d.id, amount: minor(text, paidIn), currency: paidIn, creditedCurrency: owedIn, rate: converted ? rate : null });
      } catch (e) {
        if ((e as ApiError).code === 'taux_modifie') onRateChanged();
        throw e;
      }
    },
    fields: (label: string) => <>
      {due.length > 1 && <Select label="Frais à régler" name="fees" value={owedIn} onChange={(e) => choose(e.currentTarget.value as Currency, e.currentTarget.value as Currency)}>{due.map((c) => <option key={c} value={c}>Frais {IN[c]} : {money(d.balance[c], c)}</option>)}</Select>}
      <div class="row"><AmountInput label={label} currency={paidIn} value={text} onInput={setText} />
        <Select label="Monnaie" name="currency" value={paidIn} onChange={(e) => choose(owedIn, e.currentTarget.value as Currency)}>{CODES.map((c) => <option key={c} value={c} disabled={c !== owedIn && !rate}>{c === 'CDF' ? 'Francs (FC)' : 'Dollars ($)'}{c !== owedIn && !rate && ' : taux non fixé'}</option>)}</Select></div>
      {converted && rate && <p class="alert info" aria-live="polite">{amount !== null && <><b>{money(amount, paidIn)} = {money(convert(amount, paidIn, owedIn, rate), owedIn)}</b> portés au compte.<br /></>}Taux de l’école : {rateText(rate)}, fixé le {date(d.rate!.since)}.</p>}
    </>,
  };
}

function CashForm({ student, onClose, onDone, onRateChanged }: { student: AccountData; onClose: () => void; onDone: () => void; onRateChanged: () => void }) {
  // Même clé pour toute la durée du formulaire : un renvoi après coupure ne crée pas de second paiement.
  const [key] = useState(() => crypto.randomUUID());
  const [method, setMethod] = useState('especes');
  const charge = useCharge(student, onRateChanged);
  const [receipt, setReceipt] = useState<{ id: string; receiptNo: string } | null>(null);
  if (receipt) return <Modal title="Paiement enregistré" onClose={onDone}><p class="alert good">Reçu {receipt.receiptNo}</p><div class="form-actions"><Button variant="secondary" onClick={onDone}>Fermer</Button><Link class="btn primary" href={`/recu/${receipt.id}`}>Voir et imprimer le reçu</Link></div></Modal>;
  return (
    <Modal title="Enregistrer un paiement" onClose={onClose}>
      <p><b>{student.name}</b> · Solde dû : <b>{owed(student.balance)}</b></p>
      <Form submit="Enregistrer le paiement" onCancel={onClose} onSubmit={(v) => charge.send(async (body) => setReceipt(await post('/payments', { ...body, method, reference: orNull(v.reference), payerName: orNull(v.payer), idempotencyKey: key })))}>
        {charge.fields('Montant reçu')}
        <Select label="Mode" value={method} onChange={(e) => setMethod(e.currentTarget.value)}><option value="especes">Espèces à la caisse</option><option value="banque">Versement en banque</option></Select>
        <Input label={method === 'banque' ? 'Référence du bordereau' : 'Référence (facultatif)'} name="reference" required={method === 'banque'} maxLength={80} />
        <Input label="Payé par (facultatif)" name="payer" maxLength={120} />
        <p class="muted">N’enregistrez que l’argent réellement reçu. Une capture d’écran Mobile Money n’est pas une preuve de paiement.{charge.converted && method === 'especes' && ' Si le compte ne tombe pas juste, vous pouvez arrondir jusqu’à 500 FC ou 1 $ de plus : l’excédent devient une avance.'}</p>
      </Form>
    </Modal>
  );
}

export function StudentAccount({ params }: { params: { id: string } }) {
  const a = useApi<AccountData>(`/students/${params.id}/account`);
  const [dialog, setDialog] = useState<'pay' | { void: Payment } | { discount: Invoice } | { cancel: Invoice } | null>(null);
  const done = () => { setDialog(null); void a.reload(); };
  return <Load from={a}>{(d) => <>
    <PageHead back="/finances" eyebrow={`Compte · ${d.matricule}`} title={d.name} action={<Button icon={Wallet} disabled={!owed(d.balance)} onClick={() => setDialog('pay')}>Enregistrer un paiement</Button>}>Solde dû : <b class={owed(d.balance) ? 'due' : ''}>{owed(d.balance) || 'aucun'}</b>{inAdvance(d.balance) && ` · Avance : ${inAdvance(d.balance)}`}</PageHead>
    <RateNote d={d} />
    <Panel title="Frais facturés">{d.invoices.length ? <div class="table-wrap cards"><table><thead><tr><th>Libellé</th><th>Échéance</th><th class="num">Montant</th><th class="num">Payé</th><th>État</th><th /></tr></thead><tbody>{d.invoices.map((i) => <tr key={i.id}><td><b>{i.label}</b>{i.discount > 0 && <><br /><span class="muted">Remise {money(i.discount, i.currency)} : {i.discount_reason}</span></>}</td><td data-label="Échéance">{date(i.due_on)}</td><td class="num" data-label="Montant">{money(i.amount - i.discount, i.currency)}</td><td class="num" data-label="Payé">{money(i.paid, i.currency)}</td><td data-label="État"><InvoiceState i={i} /></td><td class="actions">{!i.cancelled && <><Button variant="ghost" class="small" onClick={() => setDialog({ discount: i })}>Remise</Button><Button variant="ghost" class="small" onClick={() => setDialog({ cancel: i })}>Annuler</Button></>}</td></tr>)}</tbody></table></div> : <Empty title="Aucun frais facturé" />}</Panel>
    <Panel title="Paiements">{d.payments.length ? <div class="table-wrap cards"><table><thead><tr><th>Date</th><th>Mode</th><th class="num">Montant</th><th>État</th><th>Reçu</th><th /></tr></thead><tbody>{d.payments.map((p) => <tr key={p.id}><td>{dateTime(p.created_at)}</td><td data-label="Mode">{METHODS[p.method]}{p.operator && ` · ${OPERATORS[p.operator]}`}</td><td class="num strong" data-label="Montant"><PaidAmount p={p} /></td><td data-label="État"><PaymentPill p={p} /></td><td data-label="Reçu">{p.receipt_no ? <Link href={`/recu/${p.id}`}>{p.receipt_no}</Link> : '—'}</td><td class="actions">{p.status === 'confirme' && p.method !== 'mobile_money' && <Button variant="ghost" class="small" onClick={() => setDialog({ void: p })}>Annuler</Button>}</td></tr>)}</tbody></table></div> : <Empty title="Aucun paiement" />}</Panel>
    {dialog === 'pay' && <CashForm student={d} onRateChanged={() => void a.reload()} onClose={() => setDialog(null)} onDone={done} />}
    {dialog && typeof dialog === 'object' && 'void' in dialog && <Modal title="Annuler un paiement" onClose={() => setDialog(null)}><Form submit="Annuler ce paiement" onCancel={() => setDialog(null)} onSubmit={async (v) => { await post(`/payments/${dialog.void.id}/void`, { reason: v.reason }); toast('Paiement annulé.'); done(); }}><p>Reçu {dialog.void.receipt_no}, {money(dialog.void.amount, dialog.void.currency)}. Le paiement reste visible, marqué « annulé », et la famille est prévenue.</p><Input label="Motif" name="reason" required minLength={5} maxLength={200} /></Form></Modal>}
    {dialog && typeof dialog === 'object' && 'discount' in dialog && <Modal title="Accorder une remise" onClose={() => setDialog(null)}><Form submit="Enregistrer" onCancel={() => setDialog(null)} onSubmit={async (v) => { await post(`/invoices/${dialog.discount.id}/discount`, { discount: minor(v.amount, dialog.discount.currency), reason: v.reason }); toast('Remise enregistrée.'); done(); }}><p>{dialog.discount.label} : {money(dialog.discount.amount, dialog.discount.currency)}</p><AmountInput label="Montant de la remise" currency={dialog.discount.currency} defaultValue={dialog.discount.discount ? amountText(dialog.discount.discount, dialog.discount.currency) : ''} /><Input label="Motif" name="reason" required minLength={3} maxLength={200} defaultValue={dialog.discount.discount_reason ?? ''} /></Form></Modal>}
    {dialog && typeof dialog === 'object' && 'cancel' in dialog && <Modal title="Annuler une facture" onClose={() => setDialog(null)}><Form submit="Annuler cette facture" onCancel={() => setDialog(null)} onSubmit={async (v) => { await post(`/invoices/${dialog.cancel.id}/cancel`, { reason: v.reason }); toast('Facture annulée.'); done(); }}><p>{dialog.cancel.label} : {money(dialog.cancel.amount, dialog.cancel.currency)}. Les paiements déjà reçus restent acquis à l’élève.</p><Input label="Motif" name="reason" required minLength={3} maxLength={200} /></Form></Modal>}
  </>}</Load>;
}

interface AccountRow { id: string; name: string; matricule: string; class_name: string | null; balance: Balance; guardians: string[] }
function Accounts() {
  const [q, setQ] = useState('');
  const [due, setDue] = useState(true);
  const [page, setPage] = useState(1);
  const list = useApi<{ items: AccountRow[]; total: number; page: number; pageSize: number }>(`/finance/accounts?q=${encodeURIComponent(useDebounced(q))}&onlyDue=${due}&page=${page}`);
  return <Panel>
    <div class="toolbar"><label class="search grow"><Search size={18} aria-hidden /><input type="search" value={q} placeholder="Rechercher un élève, un parent ou une classe" aria-label="Rechercher un compte" onInput={(e) => { setQ(e.currentTarget.value); setPage(1); }} /></label><select aria-label="Filtrer les comptes" value={String(due)} onChange={(e) => { setDue(e.currentTarget.value === 'true'); setPage(1); }}><option value="true">Avec un solde dû</option><option value="false">Tous les comptes</option></select></div>
    <Load from={list}>{(d) => d.items.length ? <><div class="table-wrap cards"><table><thead><tr><th>Élève</th><th>Famille</th><th>Classe</th><th class="num">Solde dû</th><th /></tr></thead><tbody>{d.items.map((s) => <tr key={s.id}><td><Link href={`/finances/${s.id}`}><b>{s.name}</b></Link> <span class="muted">{s.matricule}</span></td><td data-label="Famille">{s.guardians.join(', ') || '—'}</td><td data-label="Classe">{s.class_name ?? '—'}</td><td class="num" data-label="Solde dû">{owed(s.balance) ? <span class="due">{owed(s.balance)}</span> : <Pill tone="good">À jour</Pill>}</td><td class="actions"><Link class="btn secondary small" href={`/finances/${s.id}`}>Ouvrir le compte</Link></td></tr>)}</tbody></table></div><Pager {...d} onPage={setPage} /></> : <Empty title={due && !q ? 'Aucun solde dû' : 'Aucun compte trouvé'} />}</Load>
  </Panel>;
}

interface PaymentRow extends Payment { student: string; student_id: string; void_reason: string | null }
function Payments() {
  const { me } = useSession();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const list = useApi<{ items: PaymentRow[]; total: number; page: number; pageSize: number }>(`/payments?page=${page}${status ? `&status=${status}` : ''}`);
  const now = today(me.school.timezone);
  const [from, setFrom] = useState(`${now.slice(0, 7)}-01`);
  const [to, setTo] = useState(now);
  return <Panel>
    <div class="toolbar"><select aria-label="État" value={status} onChange={(e) => { setStatus(e.currentTarget.value); setPage(1); }}><option value="">Tous les états</option>{Object.entries(PAYMENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select><span style={{ flex: 1 }} /><input type="date" aria-label="Du" value={from} onChange={(e) => setFrom(e.currentTarget.value)} /><input type="date" aria-label="Au" value={to} onChange={(e) => setTo(e.currentTarget.value)} /><a class="btn secondary" href={`/api/payments/export?from=${from}&to=${to}`} download><Download size={18} aria-hidden />Exporter</a></div>
    <Load from={list}>{(d) => d.items.length ? <><div class="table-wrap cards"><table><thead><tr><th>Élève</th><th>Date</th><th>Mode</th><th class="num">Montant</th><th>État</th><th>Reçu</th></tr></thead><tbody>{d.items.map((p) => <tr key={p.id}><td><Link href={`/finances/${p.student_id}`}><b>{p.student}</b></Link></td><td data-label="Date">{dateTime(p.created_at)}</td><td data-label="Mode">{METHODS[p.method]}</td><td class="num strong" data-label="Montant"><PaidAmount p={p} /></td><td data-label="État"><PaymentPill p={p} /></td><td data-label="Reçu">{p.receipt_no ? <Link href={`/recu/${p.id}`}>{p.receipt_no}</Link> : (p.failure_reason ?? '—')}</td></tr>)}</tbody></table></div><Pager {...d} onPage={setPage} /></> : <Empty title="Aucun paiement" />}</Load>
  </Panel>;
}

interface Fee { id: string; label: string; currency: Currency; amount: number; due_on: string; cycle: string | null; class_name: string | null; invoices: number; expected: number; collected: number }
function Fees({ onChange }: { onChange: () => void }) {
  const list = useApi<Fee[]>('/fees');
  const classes = useApi<Array<{ id: string; name: string }>>('/classes');
  const [adding, setAdding] = useState(false);
  const [currency, setCurrency] = useState<Currency>('CDF');
  return <Panel title="Frais de l’année" action={<Button class="small" icon={Plus} onClick={() => { setCurrency(list.data?.at(-1)?.currency ?? 'CDF'); setAdding(true); }}>Nouveaux frais</Button>}>
    <Load from={list}>{(d) => d.length ? <div class="table-wrap cards"><table><thead><tr><th>Libellé</th><th>Concerne</th><th>Échéance</th><th class="num">Montant</th><th class="num">Encaissé</th><th /></tr></thead><tbody>{d.map((f) => <tr key={f.id}><td><b>{f.label}</b></td><td data-label="Concerne">{f.class_name ?? (f.cycle ? CYCLES[f.cycle] : 'Toute l’école')} <span class="muted">({plural(f.invoices, 'élève')})</span></td><td data-label="Échéance">{date(f.due_on)}</td><td class="num" data-label="Montant">{money(f.amount, f.currency)}</td><td class="num" data-label="Encaissé">{f.expected ? `${num((f.collected / f.expected) * 100, 0)} %` : '—'}</td><td class="actions"><Button variant="ghost" class="small" onClick={() => void attempt(async () => { const r = await post<{ issued: number }>(`/fees/${f.id}/issue`); toast(r.issued ? `${plural(r.issued, 'nouvel élève facturé', 'nouveaux élèves facturés')}.` : 'Tous les élèves concernés sont déjà facturés.'); await list.reload(); onChange(); })}>Facturer les nouveaux inscrits</Button></td></tr>)}</tbody></table></div> : <Empty title="Aucun frais défini">Créez par exemple le minerval du premier trimestre.</Empty>}</Load>
    {adding && <Modal title="Nouveaux frais" onClose={() => setAdding(false)}><Form submit="Créer et facturer" onCancel={() => setAdding(false)} onSubmit={async (v) => {
      const [kind, value] = v.scope!.split(':');
      const r = await post<{ issued: number }>('/fees', { label: v.label, currency, amount: minor(v.amount, currency), dueOn: v.due, cycle: kind === 'cycle' ? value : null, classId: kind === 'class' ? value : null });
      toast(`${plural(r.issued, 'élève facturé', 'élèves facturés')}.`); setAdding(false); await list.reload(); onChange();
    }}><Input label="Libellé" name="label" required placeholder="ex. Minerval · 1er trimestre" /><div class="row"><AmountInput label="Montant par élève" currency={currency} /><Select label="Monnaie" name="currency" value={currency} onChange={(e) => setCurrency(e.currentTarget.value as Currency)}><option value="CDF">Francs (FC)</option><option value="USD">Dollars ($)</option></Select></div><Input label="Date limite" name="due" type="date" required /><Select label="Élèves concernés" name="scope"><option value="all">Toute l’école</option>{Object.entries(CYCLES).map(([k, l]) => <option key={k} value={`cycle:${k}`}>{l}</option>)}{classes.data?.map((c) => <option key={c.id} value={`class:${c.id}`}>{c.name}</option>)}</Select><p class="muted">Chaque élève concerné reçoit une facture et sa famille est prévenue dans l’application.</p></Form></Modal>}
  </Panel>;
}

/** Taux propre à l'école. Aucune valeur n'est proposée ni récupérée : la direction la saisit et en répond. */
function DollarRate() {
  const list = useApi<Array<Rate & { set_by: string }>>('/finance/rates');
  const [open, setOpen] = useState(false);
  const [unusual, setUnusual] = useState(false);
  const close = () => { setOpen(false); setUnusual(false); };
  return <Load from={list}>{(rates) => { const now = rates[0]; const old = now && Date.now() - Date.parse(now.since) > 7 * 86_400_000; return <section class="panel rate">
    <p>{now ? <><b>{rateText(now.rate)}</b> <span class="muted">Taux de l’école, fixé le {date(now.since)} par {now.set_by}.</span>{old && <> <Pill tone="warn">À vérifier</Pill></>}</> : <><b>Taux du dollar non fixé.</b> <span class="muted">Il permet d’encaisser en francs des frais en dollars, et l’inverse.</span></>}</p>
    <Button variant="secondary" class="small" onClick={() => setOpen(true)}>{now ? 'Mettre à jour le taux' : 'Fixer le taux'}</Button>
    {open && <Modal title="Taux du dollar" onClose={close}><Form submit="Appliquer ce taux" onCancel={close} onSubmit={async (v) => {
      const rate = readAmount(v.rate!, 'CDF');
      if (rate === null) throw new Error('Taux invalide.');
      try { await post('/finance/rates', { rate, confirmed: v.sure === 'on' }); } catch (e) { if ((e as ApiError).code === 'taux_inhabituel') setUnusual(true); throw e; }
      toast('Taux enregistré.'); close(); await list.reload();
    }}>
      <Input label="Francs pour 1 dollar" name="rate" required inputMode="numeric" pattern="[0-9\s]+" title="Un nombre entier de francs" autoComplete="off" defaultValue={now ? String(now.rate) : ''} hint="Le taux que votre caisse applique aujourd’hui." onInput={() => setUnusual(false)} />
      {unusual && <Check name="sure" required>J’ai vérifié ce taux, il est exact</Check>}
      <p class="muted">Il s’applique aux prochains paiements. Ceux déjà enregistrés gardent le leur.</p>
      {rates.length > 1 && <details><summary>Taux précédents</summary><table><tbody>{rates.slice(1).map((r) => <tr key={r.since}><td>{date(r.since)}</td><td>{r.set_by}</td><td class="num">{money(r.rate, 'CDF')}</td></tr>)}</tbody></table></details>}
    </Form></Modal>}
  </section>; }}</Load>;
}

export function Finance() {
  const { me } = useSession();
  const summary = useApi<{ totals: Totals[]; pending: number }>('/finance/summary');
  const [tab, setTab] = useState<'accounts' | 'payments' | 'fees'>('accounts');
  return <>
    <PageHead eyebrow={me.year ? `Année ${me.year.label}` : 'Finances'} title="Frais scolaires">Suivez les paiements et les soldes des familles. Une dette ne bloque jamais l’accès aux résultats.</PageHead>
    <Load from={summary}>{(s) => <>{s.totals.map((t) => { const c = t.currency; const u = SYMBOL[c]; const where = s.totals.length > 1 ? ` ${IN[c]}` : ''; return <div class="stats" key={c}>
      <Stat label={`Encaissé${where}`} icon={Wallet} tone="green" value={moneyShort(t.collected, c)} unit={u}>Sur {moneyShort(t.expected, c)} {u} attendus<Progress value={t.expected ? (t.collected / t.expected) * 100 : 0} tone="green" /></Stat>
      <Stat label={`Reste à percevoir${where}`} icon={Wallet} tone="blue" value={moneyShort(t.expected - t.collected, c)} unit={u} />
      <Stat label={`Échéance dépassée${where}`} icon={Wallet} tone="orange" value={moneyShort(t.overdue, c)} unit={u} /></div>; })}
      {s.pending > 0 && <p class="alert info">{plural(s.pending, 'paiement')} Mobile Money en attente de confirmation.</p>}</>}</Load>
    <DollarRate />
    <div class="tabs">{([['accounts', 'Comptes des élèves'], ['payments', 'Paiements'], ['fees', 'Frais']] as const).map(([k, l]) => <button key={k} type="button" class={tab === k ? 'active' : ''} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === 'accounts' ? <Accounts /> : tab === 'payments' ? <Payments /> : <Fees onChange={() => void summary.reload()} />}
  </>;
}
