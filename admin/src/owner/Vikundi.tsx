// =====================================================================
//  COOPLINK VIKUNDI (Owner) — vikundi vya kijamii vinavyochangishana fedha (familia, msiba, ugonjwa, marafiki…)
//   - Kufungua kikundi na viongozi wake (wanapata PIN kwa SMS)
//   - Kuona michango, matumizi na salio la kila kikundi
//   - Dawati la malipo: msaada ulioidhinishwa na viongozi unatumwa na kuwekewa kumbukumbu ya muamala halisi
// =====================================================================
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAction, useFetch } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, dateTime } from '../lib/format';
import { Alert, Badge, Button, Empty, Loading, Modal, PageHead, SelectField, Stat, TextField } from '../components/ui';
import { money, Section, Tabs } from '../components/owner-ui';
import { LocationFields } from '../components/LocationPicker';
import { PhoneNameFields } from '../components/PhoneName';
const LEADERS = ['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'] as const;

type Row = Record<string, any>;
const TYPES: Record<string, string> = {
  FAMILIA: 'Kikundi cha familia', MSIBA: 'Kusaidiana wakati wa msiba', UGONJWA: 'Kusaidiana wakati wa ugonjwa',
  MAENDELEO: 'Maendeleo ya familia', MARAFIKI: 'Marafiki wanaochangishana', DHARURA: 'Dharura na majanga',
};
const ROLES: Record<string, string> = { MWENYEKITI: 'Mwenyekiti', KATIBU: 'Katibu', MWEKA_HAZINA: 'Mweka hazina', MWANACHAMA: 'Mwanachama' };
const MST: Record<string, [string, string]> = { ACTIVE: ['ACTIVE', 'Hai'], PENDING_FEE: ['PENDING', 'Hajalipa ada'], LEFT: ['DRAFT', 'Ametoka'] };
const XST: Record<string, [string, string]> = {
  PENDING_APPROVAL: ['PENDING', 'Inasubiri viongozi'], APPROVED: ['APPROVED', 'Imeidhinishwa — tuma fedha'], PAID: ['PAID', 'Imelipwa'],
  REJECTED: ['REJECTED', 'Imekataliwa'], CANCELLED: ['DRAFT', 'Imeondolewa'],
};
const PST: Record<string, [string, string]> = { SUCCEEDED: ['PAID', 'Imelipwa'], PENDING: ['PENDING', 'Inasubiri PIN'], SENDING: ['PENDING', 'Inatumwa'], FAILED: ['REJECTED', 'Imeshindwa'] };
const CAT: Record<string, string> = { MSIBA: 'Msiba', UGONJWA: 'Ugonjwa / matibabu', DHARURA: 'Dharura / janga', MAENDELEO: 'Maendeleo', SHEREHE: 'Sherehe', MENGINEYO: 'Mengineyo' };
const local = (p?: string) => (p && /^255/.test(p) ? '0' + p.slice(3) : p ?? '');

export function OwnerVikundi() {
  const { has } = useAuth();
  const [tab, setTab] = useState<'groups' | 'payouts'>('groups');
  const d = useFetch<{ groups: Row[]; totals: Row; joinFee: number; smsHealth: Row }>('/owner/vikundi');
  const [create, setCreate] = useState(false);
  const [fee, setFee] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  if (!d.data) return <Loading />;
  const t = d.data.totals;
  return (
    <div className="stack">
      <PageHead title="COOPLINK VIKUNDI" sub="Vikundi vya familia, msiba, ugonjwa, maendeleo na marafiki wanaochangishana fedha kusaidiana — bila madaftari.">
        {has('vikundi.manage') && <Button onClick={() => setCreate(true)}>+ Fungua kikundi</Button>}
      </PageHead>
      <Alert kind="ok">{ok}</Alert>
      <SmsHealth h={d.data.smsHealth} onFixed={(m) => { setOk(m ?? 'SMS za vikundi zimewashwa'); d.reload(); }} />
      <div className="grid grid-4">
        <Stat label="Vikundi" value={d.data.groups.length} icon="members" />
        <Stat label="Michango iliyopokelewa" value={money(t.contributions)} hint="Fedha za vikundi (si za CoopLink)" tone="green" />
        <Stat label="Ada za usajili" value={money(t.joinFees)} hint={`Wanachama ${t.joinCount} · mapato ya CoopLink`} tone="gold" />
        <Stat label="Msaada wa kutuma" value={money(t.payoutTotal)} hint={`Maombi ${t.payoutQueue} yaliyoidhinishwa`} tone={t.payoutQueue > 0 ? 'red' : undefined} />
      </div>
      <Tabs value={tab} onChange={setTab} items={[['groups', 'Vikundi'], ['payouts', `Dawati la malipo${t.payoutQueue > 0 ? ` (${t.payoutQueue})` : ''}`]]} />
      {tab === 'groups' ? (
        <Section pad={false} title="Vikundi" actions={has('vikundi.manage') && <Button size="sm" variant="secondary" onClick={() => setFee(true)}>Ada ya usajili: {money(d.data.joinFee)}</Button>}>
          {d.data.groups.length === 0 ? <Empty>Bado hakuna kikundi. Bonyeza "+ Fungua kikundi".</Empty> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Kikundi</th><th>Aina</th><th className="num">Wanachama</th><th className="num">Michango</th><th className="num">Msaada uliotolewa</th><th>Hali</th><th /></tr></thead>
              <tbody>{d.data.groups.map((g) => (
                <tr key={g.id}>
                  <td><Link to={`/owner/vikundi/${g.id}`}><strong>{g.name}</strong></Link><div className="muted" style={{ fontSize: 12 }}>{g.code}{g.district ? ` · ${g.district}` : ''}</div></td>
                  <td>{TYPES[g.type] ?? g.type}</td>
                  <td className="num">{g.active}{g.pendingFee > 0 && <div className="muted" style={{ fontSize: 12 }}>+{g.pendingFee} hawajalipa ada</div>}</td>
                  <td className="num">{money(g.collected)}</td>
                  <td className="num">{money(g.paidOut)}{g.toPay > 0 && <div className="text-bad" style={{ fontSize: 12 }}>{g.toPay} ya kutuma</div>}</td>
                  <td><Badge status={g.status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED'} label={g.status === 'ACTIVE' ? 'Hai' : 'Kimesimamishwa'} /></td>
                  <td style={{ textAlign: 'right' }}><Link className="btn btn-secondary btn-sm" to={`/owner/vikundi/${g.id}`}>Fungua</Link></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Section>
      ) : <Payouts onChange={() => d.reload()} />}
      {create && <CreateGroup joinFee={d.data.joinFee} onClose={() => setCreate(false)} onDone={(m) => { setCreate(false); setOk(m); d.reload(); }} />}
      {fee && <FeeModal value={d.data.joinFee} onClose={() => setFee(false)} onDone={() => { setFee(false); setOk('Ada ya usajili imebadilishwa (inatumika kwa vikundi vipya)'); d.reload(); }} />}
    </div>
  );
}

function CreateGroup({ joinFee, onClose, onDone }: { joinFee: number; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: '', type: 'FAMILIA', district: '', region: '', description: '', contributionAmount: '', contributionFrequency: 'MONTHLY' });
  const [L, setL] = useState({ MWENYEKITI: { name: '', phone: '' }, KATIBU: { name: '', phone: '' }, MWEKA_HAZINA: { name: '', phone: '' } });
  const [pins, setPins] = useState<{ role: string; phone: string; pin: string }[] | null>(null);
  const act = useAction();
  const setLeader = (r: keyof typeof L, k: 'name' | 'phone') => (v: string) => setL((s) => ({ ...s, [r]: { ...s[r], [k]: v } }));
  const save = async () => {
    const r = await act.run(() => api<{ group: Row; delivery: { role: string; phone: string; status: string; pin: string | null }[] }>('/owner/vikundi', { method: 'POST', body: {
      ...f, contributionAmount: f.contributionAmount ? Number(f.contributionAmount) : undefined, leaders: L } }));
    if (!r) return;
    const failed = r.delivery.filter((x) => x.pin);
    if (failed.length) setPins(failed.map((x) => ({ role: x.role, phone: x.phone, pin: x.pin! })));
    else onDone(`Kikundi ${r.group.code} kimefunguliwa. Viongozi wametumiwa PIN kwa SMS.`);
  };
  if (pins) return (
    <Modal open title="SMS hazikufika" onClose={() => onDone('Kikundi kimefunguliwa')} footer={<Button onClick={() => onDone('Kikundi kimefunguliwa')}>Nimewapa</Button>}>
      <Alert kind="warn">SMS za PIN hazikutumwa kwa viongozi hawa. Wape PIN hizi mara moja (watalazimika kuzibadilisha wakiingia):</Alert>
      <ul>{pins.map((p) => <li key={p.phone}>{ROLES[p.role]} · {local(p.phone)} · PIN <strong>{p.pin}</strong></li>)}</ul>
    </Modal>
  );
  return (
    <Modal open size="lg" title="Fungua kikundi kipya" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} onClick={save} disabled={!f.name.trim() || LEADERS.some((r) => !L[r].phone.trim() || !L[r].name.trim())}>Fungua kikundi</Button></>}>
      <Alert>{act.error}</Alert>
      <div className="form-grid">
        <TextField label="Jina la kikundi *" value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder="mf. Familia ya Mzee Juma" />
        <SelectField label="Aina ya kikundi *" value={f.type} onChange={(v) => setF({ ...f, type: v })} options={Object.entries(TYPES).map(([value, label]) => ({ value, label }))} />
        <LocationFields levels={2} value={{ region: f.region, district: f.district }} onChange={(v) => setF((s) => ({ ...s, region: v.region, district: v.district }))} />
        <TextField label="Mchango wa kawaida (TSh, si lazima)" type="number" min={0} value={f.contributionAmount} onChange={(v) => setF({ ...f, contributionAmount: v })} />
        <SelectField label="Mara ngapi" value={f.contributionFrequency} onChange={(v) => setF({ ...f, contributionFrequency: v })} options={[{ value: 'MONTHLY', label: 'Kila mwezi' }, { value: 'WEEKLY', label: 'Kila wiki' }, { value: 'ANY', label: 'Wakati wowote' }]} />
      </div>
      <div className="form-section">Viongozi watatu (weka namba ya simu — jina linajitokeza lenyewe)</div>
      {LEADERS.map((r) => (
        <div className="form-grid" key={r}>
          <PhoneNameFields phoneLabel={`Simu ya ${ROLES[r]} *`} nameLabel={`Jina la ${ROLES[r]}`} phone={L[r].phone} onPhone={setLeader(r, 'phone')} name={L[r].name} onName={(v) => setLeader(r, 'name')(v)} emptyHint="" />
        </div>
      ))}
      <p className="muted" style={{ fontSize: 13 }}>Fedha za kikundi zinatolewa <strong>TU viongozi wote watatu wakiidhinisha</strong> kwa PIN zao. Kila kiongozi atapata PIN kwa SMS na ataingia <strong>cooplink.site/vikundi</strong>. Kila mwanachama (viongozi pia) analipa ada ya usajili ya <strong>{money(joinFee)}</strong> mara moja kwa simu ili uanachama wake uwe hai.</p>
    </Modal>
  );
}

function FeeModal({ value, onClose, onDone }: { value: number; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState(String(value));
  const [pw, setPw] = useState('');
  const act = useAction();
  return (
    <Modal open title="Ada ya usajili ya mwanachama" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={!pw} onClick={async () => { if (await act.run(() => api('/owner/vikundi/settings', { method: 'PUT', body: { joinFee: Number(v), confirmPassword: pw } }))) onDone(); }}>Hifadhi</Button></>}>
      <Alert>{act.error}</Alert>
      <TextField label="Kiasi (TSh) — mara moja kwa kila mwanachama" type="number" min={500} value={v} onChange={setV} />
      <p className="muted" style={{ fontSize: 13 }}>Inatumika kwa vikundi vitakavyofunguliwa baadaye. Vikundi vilivyopo vinabaki na ada yao.</p>
      <TextField label="Nenosiri lako" type="password" value={pw} onChange={setPw} autoComplete="current-password" />
    </Modal>
  );
}

function Payouts({ onChange }: { onChange: () => void }) {
  const { has } = useAuth();
  const d = useFetch<{ queue: Row[]; recent: Row[] }>('/owner/vikundi/payouts');
  const [pay, setPay] = useState<Row | null>(null);
  if (!d.data) return <Loading />;
  return (
    <>
      <Section pad={false} title="Msaada ulioidhinishwa — unasubiri kutumwa">
        {d.data.queue.length === 0 ? <Empty>Hakuna msaada unaosubiri kutumwa.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Ombi</th><th>Kikundi</th><th>Mnufaika</th><th className="num">Kiasi</th><th>Viongozi</th><th /></tr></thead>
            <tbody>{d.data.queue.map((x) => (
              <tr key={x.id}>
                <td><strong>{x.expense_no}</strong><div className="muted" style={{ fontSize: 12 }}>{CAT[x.category] ?? x.category} · {dateTime(x.approved_at)}</div></td>
                <td>{x.groupName}<div className="muted" style={{ fontSize: 12 }}>{x.groupCode}</div></td>
                <td>{x.beneficiary_name}<div className="muted" style={{ fontSize: 12 }}>Tuma kwa: <strong>{local(x.payout_phone)}</strong></div></td>
                <td className="num"><strong>{money(x.amount)}</strong></td>
                <td style={{ fontSize: 12 }}>{(x.decisions as Row[]).map((dd) => <div key={dd.memberId}>{dd.decision === 'APPROVE' ? '✓' : '✗'} {dd.name} ({ROLES[dd.role] ?? dd.role})</div>)}</td>
                <td style={{ textAlign: 'right' }}>{has('vikundi.payout') && <Button size="sm" onClick={() => setPay(x)}>Nimetuma fedha</Button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section pad={false} title="Yaliyolipwa karibuni">
        {d.data.recent.length === 0 ? <Empty>Bado hakuna.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Ombi</th><th>Kikundi</th><th>Mnufaika</th><th className="num">Kiasi</th><th>Kumbukumbu</th></tr></thead>
            <tbody>{d.data.recent.map((x) => (
              <tr key={x.id}><td>{x.expense_no}</td><td>{x.groupName}</td><td>{x.beneficiary_name}</td><td className="num">{money(x.amount)}</td>
                <td style={{ fontSize: 12 }}>{x.paid_ref} · {x.paid_method}<div className="muted">{dateTime(x.paid_at)}</div></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      {pay && <PaidModal x={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); d.reload(); onChange(); }} />}
    </>
  );
}

function PaidModal({ x, onClose, onDone }: { x: Row; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ method: 'MOBILE_MONEY', reference: '', note: '', confirmPassword: '' });
  const act = useAction();
  return (
    <Modal open title={`Tuma msaada · ${x.expense_no}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={f.reference.trim().length < 4 || !f.confirmPassword}
        onClick={async () => { if (await act.run(() => api(`/owner/vikundi/expenses/${x.id}/paid`, { method: 'POST', body: f }))) onDone(); }}>Thibitisha malipo</Button></>}>
      <Alert kind="warn">Bonyeza hapa TU baada ya kutuma {money(x.amount)} kwa {x.beneficiary_name} ({local(x.payout_phone)}). Wanachama wote watapata SMS ya taarifa na salio jipya.</Alert>
      <Alert>{act.error}</Alert>
      <SelectField label="Njia" value={f.method} onChange={(v) => setF({ ...f, method: v })} options={[{ value: 'MOBILE_MONEY', label: 'Simu (M-Pesa, Airtel Money, Mixx, HaloPesa)' }, { value: 'BANK', label: 'Benki' }, { value: 'CASH', label: 'Taslimu' }]} />
      <TextField label="Kumbukumbu ya muamala *" value={f.reference} onChange={(v) => setF({ ...f, reference: v })} placeholder="mf. namba ya muamala wa M-Pesa" />
      <TextField label="Maelezo (si lazima)" value={f.note} onChange={(v) => setF({ ...f, note: v })} />
      <TextField label="Nenosiri lako" type="password" value={f.confirmPassword} onChange={(v) => setF({ ...f, confirmPassword: v })} autoComplete="current-password" />
    </Modal>
  );
}

export function OwnerVikundiDetail() {
  const { id } = useParams();
  const { has } = useAuth();
  const d = useFetch<{ group: Row; members: Row[]; balance: Row; payments: Row[]; expenses: Row[]; smsHealth: Row }>(`/owner/vikundi/${id}`);
  const [add, setAdd] = useState(false);
  const [status, setStatus] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [pinFor, setPinFor] = useState<Row | null>(null);
  if (!d.data) return <Loading />;
  const { group: g, members, balance: b, payments, expenses } = d.data;
  return (
    <div className="stack">
      <PageHead title={g.name} sub={<>{g.code} · {TYPES[g.type] ?? g.type} · ada ya usajili {money(g.joinFee)} · imefunguliwa {date(g.createdAt)}</>}>
        <Link className="btn btn-secondary" to="/owner/vikundi">← Vikundi</Link>
        {has('vikundi.manage') && <Button variant="secondary" onClick={() => setAdd(true)}>+ Mwanachama</Button>}
        {has('vikundi.manage') && <Button variant={g.status === 'ACTIVE' ? 'danger' : 'primary'} onClick={() => setStatus(true)}>{g.status === 'ACTIVE' ? 'Simamisha' : 'Washa tena'}</Button>}
      </PageHead>
      <Alert kind="ok">{ok}</Alert>
      <SmsHealth h={d.data.smsHealth} group onFixed={(m) => { setOk(m ?? 'SMS za vikundi zimewashwa'); d.reload(); }} />
      {pinFor && <ResendPin m={pinFor} onClose={() => setPinFor(null)} onDone={(msg) => { setPinFor(null); setOk(msg); d.reload(); }} />}
      {g.status !== 'ACTIVE' && <Alert kind="warn">Kikundi kimesimamishwa: {g.statusReason}. Michango na maombi mapya hayapokelewi.</Alert>}
      <div className="grid grid-4">
        <Stat label="Salio la kikundi" value={money(b.balance)} tone="green" />
        <Stat label="Linalopatikana kwa maombi" value={money(b.available)} hint={Number(b.reserved) > 0 ? `${money(b.reserved)} zimeidhinishwa, hazijatumwa` : undefined} />
        <Stat label="Michango yote" value={money(b.collected)} hint={`Wachangiaji ${b.contributors}`} />
        <Stat label="Msaada uliotolewa" value={money(b.paid)} />
      </div>
      <Section pad={false} title={`Wanachama (${members.length})`}>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Namba</th><th>Jina</th><th>Cheo</th><th>Simu</th><th className="num">Michango</th><th>Hali</th><th>SMS ya kuingia</th>{has('vikundi.manage') && <th />}</tr></thead>
          <tbody>{members.map((m) => (
            <tr key={m.id}><td>{m.memberNo}</td><td>{m.name}</td><td>{ROLES[m.role]}</td><td>{local(m.phone)}</td>
              <td className="num">{money(m.total)}<div className="muted" style={{ fontSize: 12 }}>mara {m.count}</div></td>
              <td><Badge status={MST[m.status]?.[0] ?? m.status} label={MST[m.status]?.[1]} /></td>
              <td style={{ fontSize: 12, maxWidth: 260 }}><AccessSms s={m.accessSms} /></td>
              {has('vikundi.manage') && <td>{m.status !== 'LEFT' && <Button size="sm" variant="secondary" onClick={() => setPinFor(m)}>PIN mpya</Button>}</td>}</tr>
          ))}</tbody>
        </table></div>
      </Section>
      <Section pad={false} title="Matumizi / msaada">
        {expenses.length === 0 ? <Empty>Bado hakuna ombi la matumizi.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Ombi</th><th>Mnufaika</th><th>Sababu</th><th className="num">Kiasi</th><th>Hali</th></tr></thead>
            <tbody>{expenses.map((x) => (
              <tr key={x.id}><td>{x.expenseNo}<div className="muted" style={{ fontSize: 12 }}>{CAT[x.category]} · {date(x.createdAt)}</div></td><td>{x.beneficiaryName}</td>
                <td style={{ fontSize: 13 }}>{x.reason}</td><td className="num">{money(x.amount)}</td>
                <td><Badge status={XST[x.status]?.[0] ?? x.status} label={XST[x.status]?.[1]} />{x.paidRef && <div className="muted" style={{ fontSize: 12 }}>kumb. {x.paidRef}</div>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section pad={false} title="Malipo ya simu (ada na michango)">
        {payments.length === 0 ? <Empty>Bado hakuna malipo.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Tarehe</th><th>Mwanachama</th><th>Aina</th><th className="num">Kiasi</th><th>Hali</th><th>Risiti</th><th>SMS ya risiti</th><th /></tr></thead>
            <tbody>{payments.map((p) => (
              <tr key={p.id}><td>{dateTime(p.paidAt ?? p.createdAt)}</td><td>{p.name}<div className="muted" style={{ fontSize: 12 }}>{p.memberNo} · {local(p.phone)}</div></td>
                <td>{p.kind === 'JOIN_FEE' ? 'Ada ya usajili' : p.kind === 'FINE' ? 'Faini' : 'Mchango'}</td><td className="num">{money(p.amount)}</td>
                <td><Badge status={PST[p.status]?.[0] ?? p.status} label={PST[p.status]?.[1]} />{p.status === 'FAILED' && (p.statusDetail || p.lastError) && <div className="muted" style={{ fontSize: 11 }}>{(p.statusDetail || p.lastError)?.slice(0, 80)}</div>}</td>
                <td>{p.receiptNo ?? '—'}</td>
                <td style={{ fontSize: 12, maxWidth: 220 }}>{p.status === 'SUCCEEDED' ? (p.receiptSms ? <AccessSms s={p.receiptSms} /> : <span className="muted">Haikutumwa (aina ya SMS imezimwa?)</span>) : '—'}</td>
                <td>{['PENDING', 'SENDING'].includes(p.status) && <Button size="sm" variant="ghost" onClick={async () => { await api(`/owner/vikundi/payments/${p.id}/sync`, { method: 'POST' }).catch(() => null); d.reload(); }}>Hakiki</Button>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      {add && <AddMember groupId={g.id} onClose={() => setAdd(false)} onDone={(m) => { setAdd(false); setOk(m); d.reload(); }} />}
      {status && <StatusModal g={g} onClose={() => setStatus(false)} onDone={() => { setStatus(false); d.reload(); }} />}
    </div>
  );
}

function AddMember({ groupId, onClose, onDone }: { groupId: string; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: '', phone: '', role: 'MWANACHAMA' });
  const act = useAction();
  return (
    <Modal open title="Ongeza mwanachama" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={!f.name || !f.phone} onClick={async () => {
        const r = await act.run(() => api<{ member: Row; delivery: { status: string; error?: string | null; pin: string | null } }>(`/owner/vikundi/${groupId}/members`, { method: 'POST', body: f }));
        if (r) onDone(r.delivery.pin ? `${r.member.memberNo} ameongezwa. SMS haikutumwa${r.delivery.error ? ` (${r.delivery.error})` : ''} — mpe PIN ${r.delivery.pin} (ataibadilisha akiingia).` : `${r.member.memberNo} ameongezwa na kutumiwa SMS ya uanachama.`);
      }}>Ongeza</Button></>}>
      <Alert>{act.error}</Alert>
      <PhoneNameFields phone={f.phone} onPhone={(v) => setF((s) => ({ ...s, phone: v }))} name={f.name} onName={(v) => setF((s) => ({ ...s, name: v }))} autoFocus />
      <SelectField label="Cheo" value={f.role} onChange={(v) => setF({ ...f, role: v })} options={Object.entries(ROLES).map(([value, label]) => ({ value, label }))} />
    </Modal>
  );
}

/** Kwa nini SMS za vikundi hazifiki: swichi, aina zilizozimwa, mtoa huduma, makosa ya karibuni */
function SmsHealth({ h, group, onFixed }: { h?: Row; group?: boolean; onFixed?: (msg?: string) => void }) {
  const { has } = useAuth();
  const [pw, setPw] = useState('');
  const act = useAction();
  const retry = useAction();
  if (!h) return null;
  const enable = async () => {
    const r = await act.run(() => api('/owner/sms/events', { method: 'PUT', body: { events: Object.fromEntries((h.disabled as Row[]).map((x) => [x.kind, true])), confirmPassword: pw } }));
    if (r) { setPw(''); onFixed?.(); }
  };
  const c = h.last7Days ?? {};
  const issues = !h.mainSwitch || !h.provider || h.disabled.length > 0 || h.errors.length > 0 || c.queued > 0;
  if (!issues && !c.waiting) return null;
  return (
    <div className="stack" style={{ gap: 8 }}>
      {!h.mainSwitch && <Alert>Swichi kuu ya SMS imezimwa — hakuna SMS yoyote inayotumwa. Iwashe kwenye <Link to="/owner/sms">SMS Center</Link>.</Alert>}
      {!h.provider && <Alert>Mtoa huduma wa SMS hajasanidiwa (ASTRACALL_API_KEY haipo kwenye Railway).</Alert>}
      {h.disabled.length > 0 && <Alert kind="warn">SMS hizi za vikundi <b>zimezimwa</b>, kwa hiyo hazitumwi kabisa: {h.disabled.map((x: Row) => x.label).join(' · ')}.
        {has('system.manage') ? <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
          <input className="input" type="password" placeholder="Nenosiri lako" value={pw} onChange={(e) => setPw(e.target.value)} style={{ maxWidth: 220 }} />
          <Button size="sm" busy={act.busy} disabled={!pw} onClick={enable}>Washa SMS zote za vikundi</Button>{act.error && <span style={{ color: 'var(--danger, #b42318)' }}>{act.error}</span>}</span>
          : <> Mwombe Owner aziwashe kwenye SMS Center.</>}</Alert>}
      {h.errors.length > 0 && <Alert>SMS {group ? 'za kikundi hiki ' : 'za vikundi '}zilizoshindwa (siku 7): {h.errors.map((e: Row) => `${e.error} (mara ${e.n}, mwisho ${dateTime(e.last)})`).join(' · ')}
        {h.retryable > 0 && has('vikundi.manage') && <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
          <Button size="sm" busy={retry.busy} onClick={async () => { const r = await retry.run(() => api<{ requeued: number }>('/owner/vikundi/sms/retry', { method: 'POST' })); if (r) onFixed?.(`SMS ${r.requeued} zimerudishwa kwenye foleni na zinatumwa tena`); }}>Tuma tena SMS {h.retryable} zilizoshindwa</Button>
          <span className="muted" style={{ fontSize: 12 }}>Risiti na taarifa tu. SMS za PIN zitumwe kwa kitufe "PIN mpya" cha mwanachama.</span></span>}</Alert>}
      {c.queued > 0 && <Alert kind="warn">SMS {c.queued} ziko kwenye foleni na bado hazijatumwa. Zinatumwa ndani ya dakika moja; zikibaki, angalia SMS Center.</Alert>}
      {c.waiting > 0 && <Alert kind="warn">SMS {c.waiting} zinasubiri asubuhi (saa za utulivu, usiku) — zitatumwa zenyewe.</Alert>}
    </div>
  );
}

const SMS_ST: Record<string, [string, string]> = { DELIVERED: ['ACTIVE', 'Imefika'], SENT: ['PENDING', 'Imetumwa'], QUEUED: ['PENDING', 'Foleni'], FAILED: ['REJECTED', 'Imeshindwa'], SKIPPED: ['REJECTED', 'Haikutumwa'] };
function AccessSms({ s }: { s: Row | null }) {
  if (!s) return <span className="muted">Hakuna SMS iliyorekodiwa</span>;
  return <><Badge status={SMS_ST[s.status]?.[0] ?? s.status} label={SMS_ST[s.status]?.[1] ?? s.status} /> <span className="muted">{dateTime(s.at)}</span>
    {s.error && <div style={{ color: 'var(--danger, #b42318)' }}>{s.error}</div>}</>;
}

/** PIN mpya: kwa SMS, au (SMS isipofika kabisa) ionyeshwe hapa baada ya kuthibitisha nenosiri */
function ResendPin({ m, onClose, onDone }: { m: Row; onClose: () => void; onDone: (msg: string) => void }) {
  const [pw, setPw] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const act = useAction();
  const go = async (mode: 'SMS' | 'SCREEN') => {
    const r = await act.run(() => api<{ delivery: { status: string; error: string | null; pin: string | null } }>(`/owner/vikundi/members/${m.id}/resend`, { method: 'POST', body: { mode, confirmPassword: mode === 'SCREEN' ? pw : undefined } }));
    if (!r) return;
    if (r.delivery.pin) setShown(r.delivery.pin);
    else onDone(`PIN mpya imetumwa kwa SMS kwa ${m.name} (${local(m.phone)}).`);
  };
  return (
    <Modal open title={`PIN mpya — ${m.name}`} onClose={shown ? () => onDone('PIN mpya imetolewa') : onClose}
      footer={shown ? <Button onClick={() => onDone('PIN mpya imetolewa')}>Nimempa</Button> : <><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} onClick={() => go('SMS')}>Tuma kwa SMS</Button></>}>
      <Alert>{act.error}</Alert>
      {shown ? <>
        <Alert kind="warn">Mpe {m.name} ({local(m.phone)}) PIN hii mwenyewe. Ataingia cooplink.site/vikundi na kulazimika kuibadilisha.</Alert>
        <p style={{ fontSize: 32, fontWeight: 800, letterSpacing: 8, textAlign: 'center' }}>{shown}</p>
      </> : <>
        <p className="muted">PIN ya zamani itafutwa. PIN mpya itatumwa kwa SMS (sender ID COOPLINK) kwenda {local(m.phone)}.</p>
        <div className="form-section">SMS haifiki kabisa?</div>
        <p className="muted" style={{ fontSize: 13 }}>Thibitisha nenosiri lako ili PIN ionyeshwe hapa (haitumwi kwa SMS). Kitendo hiki kinaandikwa kwenye kumbukumbu za ukaguzi.</p>
        <TextField label="Nenosiri lako" type="password" value={pw} onChange={setPw} />
        <Button variant="secondary" busy={act.busy} disabled={!pw} onClick={() => go('SCREEN')}>Onyesha PIN hapa</Button>
      </>}
    </Modal>
  );
}

function StatusModal({ g, onClose, onDone }: { g: Row; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const act = useAction();
  const next = g.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
  return (
    <Modal open title={next === 'SUSPENDED' ? 'Simamisha kikundi' : 'Washa kikundi tena'} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={reason.trim().length < 5}
        onClick={async () => { if (await act.run(() => api(`/owner/vikundi/${g.id}/status`, { method: 'POST', body: { status: next, reason } }))) onDone(); }}>Thibitisha</Button></>}>
      <Alert>{act.error}</Alert>
      {next === 'SUSPENDED' && <p className="muted">Kikisimamishwa, wanachama wanaendelea kuona taarifa zao, lakini michango na maombi mapya ya matumizi yanasimama.</p>}
      <TextField label="Sababu" value={reason} onChange={setReason} />
    </Modal>
  );
}
