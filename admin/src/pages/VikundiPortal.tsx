// =====================================================================
//  COOPLINK VIKUNDI (/vikundi) — portal ya wanachama na viongozi wa vikundi vya kusaidiana.
//  Token yake ni tofauti (cl_vikundi_token) na inakubaliwa na /api/v1/vikundi tu.
//  Mwanachama: anaona salio la kikundi, michango ya kila mmoja na matumizi yote; analipa ada na michango kwa simu.
//  Kiongozi: anaongeza wanachama, anaomba msaada, anaidhinisha maombi ya viongozi wenzake (kwa PIN yake).
// =====================================================================
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { LogoMark, Wordmark } from '../components/Logo';
import { Alert, Button, Loading } from '../components/ui';
import { date, dateTime, tsh } from '../lib/format';
import { PhoneNameFields, type LookupRes } from '../components/PhoneName';

const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
const vkLookup = (phone: string) => vapi<LookupRes>(`/lookup-name?phone=${encodeURIComponent(phone)}`);

const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || '';
const KEY = 'cl_vikundi_token';
const getToken = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const setToken = (t: string | null) => { try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch { /* */ } };
class VkError extends Error { constructor(msg: string, public code: string, public status: number) { super(msg); } }
async function vapi<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const t = getToken(); if (t) headers.authorization = `Bearer ${t}`;
  let res: Response;
  try { res = await fetch(`${BASE}/api/v1/vikundi${path}`, { method: opts.method ?? 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined }); }
  catch { throw new VkError('Hakuna mtandao. Angalia internet kisha jaribu tena.', 'NETWORK', 0); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (j as { error?: { message?: string; code?: string; details?: { message: string }[] } }).error;
    throw new VkError(e?.details?.[0]?.message ?? e?.message ?? 'Hitilafu imetokea', e?.code ?? 'ERROR', res.status);
  }
  return j as T;
}

type Row = Record<string, any>;
interface Me { person: { name: string; phone: string; mustChange: boolean }; groups: Row[]; types: Record<string, string>; roles: Record<string, string> }
const ROLES: Record<string, string> = { MWENYEKITI: 'Mwenyekiti', KATIBU: 'Katibu', MWEKA_HAZINA: 'Mweka hazina', MWANACHAMA: 'Mwanachama' };
const XST: Record<string, [string, string]> = {
  PENDING_APPROVAL: ['wait', 'Inasubiri viongozi'], APPROVED: ['ok', 'Imeidhinishwa · CoopLink inatuma'], PAID: ['paid', 'Imetolewa'],
  REJECTED: ['bad', 'Imekataliwa'], CANCELLED: ['muted', 'Imeondolewa'],
};

export function VikundiPortal() {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<'loading' | 'login' | 'ready'>(getToken() ? 'loading' : 'login');
  const [notice, setNotice] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const logout = useCallback((msg?: string) => { setToken(null); setMe(null); setGroupId(null); setNotice(msg ?? null); setState('login'); }, []);
  const load = useCallback(async () => {
    try {
      const m = await vapi<Me>('/me'); setMe(m); setState('ready');
      if (m.groups.length === 1) setGroupId(m.groups[0].id);
    } catch (e) { const err = e as VkError; if (err.status === 401 || err.status === 403) logout(err.message); else { setNotice(err.message); setState('login'); } }
  }, [logout]);
  useEffect(() => { if (state === 'loading') load(); }, [state, load]);
  useEffect(() => { document.title = 'COOPLINK VIKUNDI'; }, []);
  return (
    <div className="fp vk">
      <header className="fp-top">
        <div className="fp-brand"><LogoMark size={30} /><Wordmark size={18} /><span className="vk-tag">VIKUNDI</span></div>
        <div className="fp-top-r">{me && <button type="button" className="fp-out" onClick={() => logout()}>Toka</button>}</div>
      </header>
      <main className="fp-main">
        {state === 'loading' && <Loading />}
        {state === 'login' && <Login notice={notice} onDone={() => { setNotice(null); setState('loading'); }} />}
        {state === 'ready' && me && (me.person.mustChange ? <ChangePin forced onDone={load} />
          : groupId ? <GroupHome id={groupId} me={me} onBack={me.groups.length > 1 ? () => setGroupId(null) : undefined} onExpired={logout} onReload={load} />
          : <Groups me={me} onPick={setGroupId} />)}
      </main>
    </div>
  );
}

function Login({ notice, onDone }: { notice: string | null; onDone: () => void }) {
  const [phone, setPhone] = useState(''); const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false); const [sent, setSent] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      if (forgot) { const r = await vapi<{ message: string }>('/forgot-pin', { method: 'POST', body: { phone } }); setSent(r.message); setForgot(false); }
      else { const r = await vapi<{ token: string }>('/login', { method: 'POST', body: { phone, pin } }); setToken(r.token); onDone(); }
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <div className="vk-hero"><span>COOPLINK VIKUNDI</span><h1>{forgot ? 'Umesahau PIN?' : 'Ingia kwenye kikundi chako'}</h1>
        <p className="muted">{forgot ? 'Weka namba yako ya simu. Kama imesajiliwa, utapata PIN mpya kwa SMS.' : 'Ona michango yako, salio la kikundi na matumizi yote — bila daftari.'}</p></div>
      {notice && <Alert kind="warn">{notice}</Alert>}
      {sent && <Alert kind="ok">{sent}</Alert>}
      <div className="field"><label htmlFor="vk-phone">Namba ya simu</label>
        <input id="vk-phone" className="input fp-big" inputMode="tel" autoComplete="tel" placeholder="07XXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} required /></div>
      {!forgot && <div className="field"><label htmlFor="vk-pin">PIN</label>
        <input id="vk-pin" className="input fp-big fp-pin" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} placeholder="••••"
          value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} required /></div>}
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={phone.trim().length < 9 || (!forgot && pin.length < 4)}>{forgot ? 'Nitumie PIN mpya' : 'Ingia'}</Button>
      <button type="button" className="vk-link" onClick={() => { setForgot(!forgot); setErr(null); }}>{forgot ? '← Rudi kuingia' : 'Nimesahau PIN'}</button>
      <p className="fp-help">Huna akaunti? Kikundi kinafunguliwa na CoopLink; kisha kiongozi wa kikundi anakuongeza na unapata PIN kwa SMS.</p>
    </form>
  );
}

function ChangePin({ forced, onDone, onCancel }: { forced?: boolean; onDone: () => void; onCancel?: () => void }) {
  const [cur, setCur] = useState(''); const [pin, setPin] = useState(''); const [pin2, setPin2] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (pin !== pin2) { setErr('PIN mpya hazifanani'); return; }
    setBusy(true);
    try { const r = await vapi<{ token: string }>('/change-pin', { method: 'POST', body: { currentPin: cur, newPin: pin } }); setToken(r.token); onDone(); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <h1>{forced ? 'Weka PIN yako mwenyewe' : 'Badilisha PIN'}</h1>
      {forced && <p className="muted">PIN uliyotumiwa kwa SMS ni ya mara moja tu. Chagua PIN mpya ya tarakimu 4 hadi 6 ambayo wewe peke yako unaijua.</p>}
      <div className="field"><label htmlFor="vk-cur">{forced ? 'PIN ya SMS' : 'PIN ya sasa'}</label>
        <input id="vk-cur" className="input fp-big fp-pin" type="password" inputMode="numeric" value={cur} onChange={(e) => setCur(digits(e.target.value))} required /></div>
      <div className="field"><label htmlFor="vk-new">PIN mpya</label>
        <input id="vk-new" className="input fp-big fp-pin" type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(digits(e.target.value))} required /></div>
      <div className="field"><label htmlFor="vk-new2">Rudia PIN mpya</label>
        <input id="vk-new2" className="input fp-big fp-pin" type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={(e) => setPin2(digits(e.target.value))} required /></div>
      <p className="fp-help">Usitumie PIN rahisi kama 1111 au 1234, wala usimpe mtu PIN yako.</p>
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={cur.length < 4 || pin.length < 4 || pin2.length < 4}>Hifadhi PIN</Button>
      {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Ghairi</Button>}
    </form>
  );
}

function Groups({ me, onPick }: { me: Me; onPick: (id: string) => void }) {
  return (
    <div className="fp-home">
      <section className="fp-hello"><small>COOPLINK VIKUNDI</small><h1>Habari, {me.person.name.split(' ')[0]}</h1><p className="muted">Chagua kikundi</p></section>
      {me.groups.length === 0 ? <div className="card fp-card fp-empty">Huna kikundi kwa sasa.</div> : (
        <div className="fp-cards">{me.groups.map((g) => (
          <button type="button" key={g.id} className="card fp-item vk-pick" onClick={() => onPick(g.id)}>
            <header><strong>{g.name}</strong><span className="muted">{ROLES[g.role]}</span></header>
            <p className="muted">{me.types[g.type] ?? g.type} · {g.memberNo}{g.memberStatus === 'PENDING_FEE' ? ' · ada ya usajili haijalipwa' : ''}</p>
          </button>
        ))}</div>
      )}
    </div>
  );
}

function GroupHome({ id, me, onBack, onExpired, onReload }: { id: string; me: Me; onBack?: () => void; onExpired: (m?: string) => void; onReload: () => void }) {
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<'home' | 'members' | 'expenses' | 'pay' | 'add' | 'request' | 'pin' | 'report'>('home');
  const [payKind, setPayKind] = useState<'JOIN_FEE' | 'CONTRIBUTION'>('CONTRIBUTION');
  const [payFor, setPayFor] = useState<Row | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const load = useCallback(() => {
    vapi<Row>(`/groups/${id}`).then(setD).catch((e: VkError) => { if (e.status === 401) onExpired(e.message); else setErr(e.message); });
  }, [id, onExpired]);
  useEffect(() => { load(); }, [load]);
  if (err) return <Alert>{err}</Alert>;
  if (!d) return <Loading />;
  const g = d.group, b = d.balance, mine = d.me;
  const pendingMine = d.expenses.filter((x: Row) => x.status === 'PENDING_APPROVAL' && mine.leader && x.requestedByMemberId !== mine.memberId && !(x.decisions as Row[]).some((dd) => dd.memberId === mine.memberId));
  const st = d.myStats as { month: string; total: string; count: number };
  const now = new Date();
  const freq = g.contributionAmount ? `Kawaida ${tsh(g.contributionAmount)} ${g.contributionFrequency === 'WEEKLY' ? 'kila wiki' : g.contributionFrequency === 'MONTHLY' ? 'kila mwezi' : ''}` : ' ';
  const done = (msg: string) => { setOk(msg); setView('home'); load(); onReload(); };
  if (view === 'pin') return <ChangePin onDone={() => done('PIN imebadilishwa')} onCancel={() => setView('home')} />;
  if (view === 'pay') return <PayFlow g={g} kind={payKind} phone={me.person.phone} forMember={payFor} onClose={() => { setPayFor(null); setView('home'); }} onDone={(m) => { setPayFor(null); done(m); }} />;
  if (view === 'add') return <AddMember gid={g.id} onClose={() => setView('home')} onDone={done} />;
  if (view === 'report') return <Report gid={g.id} onClose={() => setView('home')} />;
  if (view === 'request') return <RequestHelp g={g} members={d.members} available={b.available} onClose={() => setView('home')} onDone={done} />;
  return (
    <div className="fp-home">
      <section className="fp-hello">
        {onBack && <button type="button" className="vk-link" onClick={onBack}>← Vikundi vyangu</button>}
        <small>{g.code} · {ROLES[mine.role]}</small>
        <h1>{g.name}</h1>
        <p className="muted">{me.person.name} · {mine.memberNo}</p>
      </section>
      <Alert kind="ok">{ok}</Alert>
      {g.status !== 'ACTIVE' && <Alert kind="warn">Kikundi kimesimamishwa kwa muda na CoopLink. Michango mipya haipokelewi.</Alert>}
      {mine.status === 'PENDING_FEE' ? (
        <div className="card fp-card vk-fee">
          <strong>Karibu! Hatua moja tu imebaki</strong>
          <p>Lipa ada ya usajili ya <b>{tsh(g.joinFee)}</b> mara moja kwa simu ili uanze kuchangia na kuona taarifa zote za kikundi.</p>
          <Button onClick={() => { setPayFor(null); setPayKind('JOIN_FEE'); setView('pay'); }} disabled={g.status !== 'ACTIVE'}>Lipa ada ya usajili</Button>
        </div>
      ) : (
        <>
          <div className="fp-balance credit">
            <span>Jumla ya fedha za kikundi</span><strong>{tsh(b.balance)}</strong>
            <small>Michango yote {tsh(b.collected)} · Msaada uliotolewa {tsh(b.paid)}{Number(b.reserved) > 0 ? ` · ${tsh(b.reserved)} zimeidhinishwa` : ''} · Wanachama {d.members.filter((x: Row) => x.status === 'ACTIVE').length}</small>
          </div>
          <div className="fp-kpis">
            <div><span>Mchango wangu {MONTHS[now.getMonth()]} {now.getFullYear()}</span><strong>{tsh(st.month)}</strong><small>{freq}</small></div>
            <div><span>Jumla yangu tangu nijiunge</span><strong>{tsh(st.total)}</strong><small>{mine.joinedAt ? `Tangu ${date(mine.joinedAt)}` : ''}{st.count ? ` · mara ${st.count}` : ''}</small></div>
          </div>
          <div className="vk-actions">
            <Button onClick={() => { setPayFor(null); setPayKind('CONTRIBUTION'); setView('pay'); }} disabled={g.status !== 'ACTIVE'}>Changia sasa</Button>
            {mine.leader && <Button variant="secondary" onClick={() => setView('request')} disabled={g.status !== 'ACTIVE'}>Omba msaada</Button>}
            {mine.leader && <Button variant="secondary" onClick={() => setView('add')}>+ Mwanachama</Button>}
            {mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setView('report')}>Ripoti (PDF)</Button>}
          </div>
          {pendingMine.length > 0 && <Alert kind="warn">Maombi {pendingMine.length} ya msaada yanasubiri uamuzi wako — fungua "Matumizi".</Alert>}
        </>
      )}
      <div className="fp-tabs vk-tabs">
        {([['home', 'Malipo yangu'], ['members', 'Wanachama'], ['expenses', `Matumizi${pendingMine.length ? ` (${pendingMine.length})` : ''}`]] as const).map(([k, l]) =>
          <button key={k} type="button" className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}
      </div>
      {view === 'home' && <MyPayments rows={d.myPayments} />}
      {view === 'members' && <Members rows={d.members} me={mine.memberId} gid={mine.leader ? g.id : null} onMsg={(m) => setOk(m)}
        onPayFor={mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE' && g.status === 'ACTIVE' ? (x) => { setPayFor(x); setPayKind(x.status === 'PENDING_FEE' ? 'JOIN_FEE' : 'CONTRIBUTION'); setView('pay'); } : undefined} />}
      {view === 'expenses' && <Expenses rows={d.expenses} mine={mine} onChange={(m) => { setOk(m); load(); }} />}
      <div className="fp-actions"><Button variant="ghost" onClick={() => setView('pin')}>Badilisha PIN</Button></div>
    </div>
  );
}

function MyPayments({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div className="card fp-card fp-empty">Bado hujalipa chochote.</div>;
  return (
    <div className="card fp-list">{rows.map((p) => (
      <div className="fp-led" key={p.id}>
        <div><strong>{p.kind === 'JOIN_FEE' ? 'Ada ya usajili' : 'Mchango'}</strong><small>{dateTime(p.paidAt ?? p.createdAt)}{p.receiptNo ? ` · ${p.receiptNo}` : ''}</small></div>
        <div className="fp-led-r"><strong>{tsh(p.amount)}</strong><small className={p.status === 'SUCCEEDED' ? 'vk-okt' : p.status === 'FAILED' ? 'vk-bad' : ''}>
          {p.status === 'SUCCEEDED' ? 'Imepokelewa' : p.status === 'FAILED' ? 'Haikufanikiwa' : p.abandonedAt ? 'Imeghairiwa' : 'Inasubiri PIN'}</small></div>
      </div>
    ))}</div>
  );
}

function Members({ rows, me, gid, onMsg, onPayFor }: { rows: Row[]; me: string; gid: string | null; onMsg: (m: string) => void; onPayFor?: (m: Row) => void }) {
  const max = Math.max(1, ...rows.map((r) => Number(r.total)));
  const [busy, setBusy] = useState<string | null>(null);
  const resend = async (m: Row) => {
    setBusy(m.id);
    try {
      const r = await vapi<{ delivery: { status: string; error: string | null; pin: string | null } }>(`/groups/${gid}/members/${m.id}/resend`, { method: 'POST' });
      onMsg(r.delivery.pin ? `SMS haikutumwa kwa ${m.name}${r.delivery.error ? ` (${r.delivery.error})` : ''}. Mpe PIN hii mwenyewe: ${r.delivery.pin} — ataibadilisha akiingia.` : `PIN mpya imetumwa kwa SMS kwa ${m.name}.`);
    } catch (x) { onMsg((x as Error).message); } finally { setBusy(null); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  return (
    <div className="card fp-list">{rows.filter((r) => r.status !== 'LEFT').map((m) => (
      <div className="fp-led vk-mem" key={m.id}>
        <div><strong>{m.name}{m.id === me ? ' (mimi)' : ''}</strong><small>{ROLES[m.role]} · {m.memberNo} · {m.phone}{m.status === 'PENDING_FEE' ? ' · hajalipa ada' : ''}</small>
          <i className="vk-bar"><b style={{ width: `${(Number(m.total) / max) * 100}%` }} /></i></div>
        <div className="fp-led-r"><strong>{tsh(m.total)}</strong><small>{m.count ? `mara ${m.count}${m.last ? ` · ${date(m.last)}` : ''}` : 'bado'}</small>
          {onPayFor && m.id !== me && ['ACTIVE', 'PENDING_FEE'].includes(m.status) && <button type="button" className="vk-link" onClick={() => onPayFor(m)}>{m.status === 'PENDING_FEE' ? 'Mlipie ada' : 'Mlipie mchango'}</button>}
          {gid && m.id !== me && <button type="button" className="vk-link" disabled={busy === m.id} onClick={() => resend(m)}>{busy === m.id ? 'Inatuma…' : 'Tuma PIN upya'}</button>}</div>
      </div>
    ))}</div>
  );
}

function Expenses({ rows, mine, onChange }: { rows: Row[]; mine: Row; onChange: (m: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!rows.length) return <div className="card fp-card fp-empty">Bado hakuna matumizi. Fedha zote ziko salama kwenye salio la kikundi.</div>;
  return (
    <div className="fp-cards">{rows.map((x) => {
      const canDecide = mine.leader && x.status === 'PENDING_APPROVAL' && x.requestedByMemberId !== mine.memberId && !(x.decisions as Row[]).some((d) => d.memberId === mine.memberId);
      return (
        <div className="card fp-item" key={x.id}>
          <header><strong>{tsh(x.amount)} · {x.beneficiaryName}</strong><span className={`vk-st vk-${XST[x.status]?.[0]}`}>{XST[x.status]?.[1] ?? x.status}</span></header>
          <p>{x.reason}</p>
          <p className="muted">{x.expenseNo} · aliyeomba {x.requestedBy} · {date(x.createdAt)}{x.paidRef ? ` · kumb. ${x.paidRef}` : ''}</p>
          {(x.decisions as Row[]).length > 0 && <p className="muted">{x.status === 'PENDING_APPROVAL' ? `Idhini ${(x.decisions as Row[]).filter((d) => d.decision === 'APPROVE').length}/3: ` : ''}{(x.decisions as Row[]).map((d) => `${d.decision === 'APPROVE' ? '✓' : '✗'} ${d.name} (${ROLES[d.role] ?? d.role})`).join(' · ')}</p>}
          {canDecide && (open === x.id ? <Decide id={x.id} onDone={(m) => { setOpen(null); onChange(m); }} onCancel={() => setOpen(null)} />
            : <Button size="sm" onClick={() => setOpen(x.id)}>Amua ombi hili</Button>)}
          {x.status === 'PENDING_APPROVAL' && x.requestedByMemberId === mine.memberId &&
            <Button size="sm" variant="ghost" onClick={async () => { await vapi(`/expenses/${x.id}/cancel`, { method: 'POST' }).catch(() => null); onChange('Ombi limeondolewa'); }}>Ondoa ombi</Button>}
        </div>
      );
    })}</div>
  );
}

function Decide({ id, onDone, onCancel }: { id: string; onDone: (m: string) => void; onCancel: () => void }) {
  const [pin, setPin] = useState(''); const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const go = async (decision: 'APPROVE' | 'REJECT') => {
    setBusy(true); setErr(null);
    try { const r = await vapi<{ expense: Row }>(`/expenses/${id}/decide`, { method: 'POST', body: { decision, pin, note: note || undefined } });
      onDone(r.expense.status === 'APPROVED' ? 'Viongozi wote watatu wameidhinisha — CoopLink itatuma fedha na wanachama wote wanajulishwa kwa SMS' : r.expense.status === 'REJECTED' ? 'Ombi limekataliwa' : 'Idhini yako imehifadhiwa — inasubiri kiongozi aliyebaki'); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="vk-decide">
      <input className="input" placeholder="Maelezo (si lazima)" value={note} onChange={(e) => setNote(e.target.value)} />
      <input className="input fp-pin" type="password" inputMode="numeric" placeholder="PIN yako" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      <Alert>{err}</Alert>
      <div className="vk-actions"><Button size="sm" busy={busy} disabled={pin.length < 4} onClick={() => go('APPROVE')}>Idhinisha</Button>
        <Button size="sm" variant="danger" busy={busy} disabled={pin.length < 4} onClick={() => go('REJECT')}>Kataa</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Ghairi</Button></div>
    </div>
  );
}

/** Malipo kwa simu: ombi la PIN linatumwa, ukurasa unasubiri jibu (sekunde 3 kila mara, hadi dakika 3) */
function PayFlow({ g, kind, phone, forMember, onClose, onDone }: { g: Row; kind: 'JOIN_FEE' | 'CONTRIBUTION'; phone: string; forMember?: Row | null; onClose: () => void; onDone: (m: string) => void }) {
  const [amount, setAmount] = useState(kind === 'JOIN_FEE' ? String(Number(g.joinFee)) : g.contributionAmount ? String(Number(g.contributionAmount)) : '');
  const [ph, setPh] = useState(phone);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [pay, setPay] = useState<Row | null>(null);
  const tries = useRef(0);
  useEffect(() => {
    if (!pay || !['PENDING', 'SENDING'].includes(pay.status)) return;
    const t = setTimeout(async () => {
      tries.current++;
      try { const r = await vapi<{ payment: Row }>(`/payments/${pay.id}`); setPay({ ...pay, ...r.payment }); } catch { /* jaribu tena */ }
    }, 3000);
    return () => clearTimeout(t);
  }, [pay]);
  useEffect(() => {
    if (pay?.status !== 'SUCCEEDED') return;
    if (forMember) onDone(`${kind === 'JOIN_FEE' ? 'Ada ya usajili' : `Mchango wa ${tsh(pay.amount)}`} ya ${forMember.name} imepokelewa (${pay.receiptNo}). Amejulishwa kwa SMS.`);
    else onDone(kind === 'JOIN_FEE' ? `Ada ya usajili imepokelewa (${pay.receiptNo}). Karibu kikundini!` : `Mchango wa ${tsh(pay.amount)} umepokelewa (${pay.receiptNo}). Asante!`);
  }, [pay, kind, onDone, forMember]);
  const start = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true); tries.current = 0;
    try { const r = await vapi<{ payment: Row }>(`/groups/${g.id}/pay`, { method: 'POST', body: { kind, amount: kind === 'CONTRIBUTION' ? Number(amount) : undefined, phone: ph, forMemberId: forMember?.id } });
      if (r.payment.status === 'FAILED') setErr(r.payment.error ?? 'Ombi limekataliwa. Jaribu tena.'); else setPay(r.payment); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const waiting = pay && ['PENDING', 'SENDING'].includes(pay.status);
  return (
    <form className="card fp-card fp-login" onSubmit={start}>
      <h1>{kind === 'JOIN_FEE' ? 'Ada ya usajili' : 'Changia kikundi'}</h1>
      <p className="muted">{g.name}</p>
      {forMember && <div className="fp-balance"><span>Unamlipia</span><strong style={{ fontSize: 22 }}>{forMember.name}</strong><small>{forMember.memberNo ?? ''} · malipo yatahesabiwa kwake na atapata SMS ya risiti</small></div>}
      {waiting ? (
        <div className="vk-wait">
          <div className="vk-spin" aria-hidden="true" />
          <strong>Angalia simu yako {pay!.phone}</strong>
          <p>Weka PIN ya mtandao wako kuthibitisha {tsh(pay!.amount)}. Ukurasa huu utajua yenyewe malipo yakifika.</p>
          {tries.current > 20 && <p className="muted">Bado tunasubiri... kama hukupata ujumbe wa PIN, ghairi na ujaribu tena.</p>}
          <Button type="button" variant="ghost" onClick={async () => { await vapi(`/payments/${pay!.id}/abandon`, { method: 'POST' }).catch(() => null); setPay(null); }}>Push haikufika? Ghairi</Button>
        </div>
      ) : pay?.status === 'FAILED' ? (
        <><Alert>Malipo hayakufanikiwa{pay.detail ? ` (${pay.detail})` : ''}. Hakuna kilichokatwa. Jaribu tena.</Alert><Button type="button" onClick={() => setPay(null)}>Jaribu tena</Button></>
      ) : (
        <>
          {kind === 'CONTRIBUTION' && <div className="field"><label htmlFor="vk-amt">Kiasi (TSh)</label>
            <input id="vk-amt" className="input fp-big" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} required /></div>}
          {kind === 'JOIN_FEE' && <div className="fp-balance"><span>Kiasi</span><strong>{tsh(g.joinFee)}</strong><small>Mara moja tu</small></div>}
          <div className="field"><label htmlFor="vk-ph">Lipa kwa simu namba</label>
            <input id="vk-ph" className="input fp-big" inputMode="tel" value={ph} onChange={(e) => setPh(e.target.value)} required /></div>
          <p className="fp-help">M-Pesa, Airtel Money, Mixx by Yas au HaloPesa. Utapokea ombi la PIN kwenye simu hiyo.</p>
          <Alert>{err}</Alert>
          <Button type="submit" busy={busy} disabled={kind === 'CONTRIBUTION' && Number(amount) < 500}>Tuma ombi la malipo</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Rudi</Button>
        </>
      )}
    </form>
  );
}

function AddMember({ gid, onClose, onDone }: { gid: string; onClose: () => void; onDone: (m: string) => void }) {
  const [name, setName] = useState(''); const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await vapi<{ member: Row; delivery: { pin: string | null; error?: string | null } }>(`/groups/${gid}/members`, { method: 'POST', body: { name: name || undefined, phone } });
      onDone(r.delivery.pin ? `${name} ameongezwa (${r.member.memberNo}). SMS haikutumwa${r.delivery.error ? ` (${r.delivery.error})` : ''} — mpe PIN ${r.delivery.pin}; ataibadilisha akiingia.` : `${name} ameongezwa (${r.member.memberNo}) na kutumiwa SMS ya uanachama yenye PIN.`); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <h1>Ongeza mwanachama</h1>
      <p className="muted">Weka namba ya simu — jina lake linajitokeza lenyewe kutoka usajili wa mobile money. Atapata SMS ya uanachama na PIN ya kuingia, kisha atalipa ada ya usajili kwa simu yake.</p>
      <PhoneNameFields phoneLabel="Namba ya simu ya mwanachama" phone={phone} onPhone={setPhone} name={name} onName={(v) => setName(v)} lookup={vkLookup} autoFocus />
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={!phone.trim() || !name.trim()}>Ongeza</Button>
      <Button type="button" variant="ghost" onClick={onClose}>Ghairi</Button>
    </form>
  );
}

const CATS: [string, string][] = [['MSIBA', 'Msiba'], ['UGONJWA', 'Ugonjwa / matibabu'], ['DHARURA', 'Dharura / janga'], ['MAENDELEO', 'Maendeleo'], ['SHEREHE', 'Sherehe'], ['MENGINEYO', 'Mengineyo']];
function RequestHelp({ g, members, available, onClose, onDone }: { g: Row; members: Row[]; available: string; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ category: 'MSIBA', beneficiaryMemberId: '', beneficiaryName: '', payoutPhone: '', amount: '', reason: '', pin: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const pickMember = (mid: string) => { const m = members.find((x) => x.id === mid); setF({ ...f, beneficiaryMemberId: mid, beneficiaryName: m?.name ?? f.beneficiaryName, payoutPhone: m?.phone && !m.phone.includes('•') ? m.phone : f.payoutPhone }); };
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { await vapi(`/groups/${g.id}/expenses`, { method: 'POST', body: { ...f, beneficiaryMemberId: f.beneficiaryMemberId || undefined, amount: Number(f.amount) } });
      onDone('Ombi limetumwa — viongozi wenzako wawili wanatakiwa kuidhinisha'); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <h1>Omba msaada / matumizi</h1>
      <p className="muted">Salio linalopatikana: <b>{tsh(available)}</b>. Fedha zinatolewa tu <b>viongozi wote watatu</b> (Mwenyekiti, Katibu na Mweka hazina) wakiidhinisha. Wewe unathibitisha ombi kwa PIN yako.</p>
      <div className="field"><label htmlFor="vk-c">Aina</label><select id="vk-c" className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      <div className="field"><label htmlFor="vk-m">Mnufaika ni mwanachama?</label><select id="vk-m" className="select" value={f.beneficiaryMemberId} onChange={(e) => pickMember(e.target.value)}>
        <option value="">— Hapana / mtu mwingine —</option>{members.filter((m) => m.status === 'ACTIVE').map((m) => <option key={m.id} value={m.id}>{m.name} ({m.memberNo})</option>)}</select></div>
      <div className="field"><label htmlFor="vk-b">Jina la anayepokea</label><input id="vk-b" className="input" value={f.beneficiaryName} onChange={(e) => setF({ ...f, beneficiaryName: e.target.value })} required /></div>
      <div className="field"><label htmlFor="vk-pp">Simu itakayopokea fedha</label><input id="vk-pp" className="input" inputMode="tel" value={f.payoutPhone} onChange={(e) => setF({ ...f, payoutPhone: e.target.value })} placeholder="07XXXXXXXX" required /></div>
      <div className="field"><label htmlFor="vk-a">Kiasi (TSh)</label><input id="vk-a" className="input fp-big" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/\D/g, '') })} required /></div>
      <div className="field"><label htmlFor="vk-r">Sababu</label><textarea id="vk-r" className="textarea" rows={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="mf. Msiba wa baba yake Rehema, mazishi tarehe 12" required /></div>
      <div className="field"><label htmlFor="vk-rp">PIN yako (kuthibitisha ombi)</label><input id="vk-rp" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '') })} required /></div>
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={!f.amount || Number(f.amount) > Number(available) || f.pin.length < 4}>Tuma ombi</Button>
      <Button type="button" variant="ghost" onClick={onClose}>Ghairi</Button>
    </form>
  );
}

const FREQ: Record<string, string> = { MONTHLY: 'kila mwezi', WEEKLY: 'kila wiki', ANY: 'wakati wowote' };
/** Ripoti ya Mwenyekiti: waliosajiliwa, waliolipa ada, wanaodaiwa — inachapishwa au kuhifadhiwa kama PDF */
function Report({ gid, onClose }: { gid: string; onClose: () => void }) {
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [part, setPart] = useState<'all' | 'reg' | 'paid' | 'owe' | 'month'>('all');
  const [month, setMonth] = useState('');
  useEffect(() => { vapi<Row>(`/groups/${gid}/report${month ? `?month=${month}` : ''}`).then(setD).catch((e) => setErr((e as Error).message)); }, [gid, month]);
  useEffect(() => {
    if (!d) return;
    const t = document.title;
    document.title = `Ripoti ${d.group.code} ${d.group.name} ${new Date(d.generatedAt).toISOString().slice(0, 10)}`;
    return () => { document.title = t; };
  }, [d]);
  if (err) return <div className="card fp-card"><Alert>{err}</Alert><Button variant="secondary" onClick={onClose}>← Rudi</Button></div>;
  if (!d) return <Loading />;
  const { group: g, summary: s, balance: b } = d;
  const live = (d.members as Row[]).filter((x) => x.status !== 'LEFT');
  const paid = live.filter((x) => x.status === 'ACTIVE');
  const owe = live.filter((x) => Number(x.owed) > 0).sort((a, z) => Number(z.owed) - Number(a.owed));
  const regular = g.contributionAmount && g.contributionFrequency !== 'ANY';
  return (
    <div className="vk-report-wrap">
      <div className="no-print vk-report-bar">
        <Button variant="ghost" onClick={onClose}>← Rudi</Button>
        <select className="input" value={part} onChange={(e) => setPart(e.target.value as typeof part)} aria-label="Sehemu za ripoti">
          <option value="all">Ripoti kamili</option><option value="reg">Waliojisajili tu</option><option value="paid">Waliolipa ada tu</option><option value="owe">Wanaodaiwa tu</option><option value="month">Michango ya mwezi tu</option>
        </select>
        <Button onClick={() => window.print()}>Pakua PDF / Chapisha</Button>
      </div>
      <p className="no-print fp-help">Bonyeza "Pakua PDF", kisha kwenye dirisha la kuchapisha chagua <b>"Save as PDF" / "Hifadhi kama PDF"</b>.</p>
      <article className="vk-report">
        <header className="vk-rep-head">
          <div><LogoMark size={34} /></div>
          <div><small>COOPLINK VIKUNDI · RIPOTI YA KIKUNDI</small><h1>{g.name}</h1>
            <p>{g.code}{g.district ? ` · ${g.district}` : ''}{g.region ? `, ${g.region}` : ''} · Ada ya usajili {tsh(g.joinFee)}{regular ? ` · Mchango ${tsh(g.contributionAmount)} ${FREQ[g.contributionFrequency]}` : ''}</p></div>
          <div className="vk-rep-meta">Tarehe: {dateTime(d.generatedAt)}<br />Imetolewa na: {d.by.name} (Mwenyekiti)</div>
        </header>
        <section className="vk-rep-kpis">
          <div><span>Waliojisajili</span><strong>{s.registered}</strong></div>
          <div><span>Waliolipa ada</span><strong>{s.feePaid}</strong></div>
          <div><span>Hawajalipa ada</span><strong>{s.feeUnpaid}</strong></div>
          <div><span>Wanaodaiwa</span><strong>{s.owing}</strong></div>
          <div><span>Michango yote</span><strong>{tsh(s.contributions)}</strong></div>
          <div><span>Salio la kikundi</span><strong>{tsh(b.balance)}</strong></div>
          <div><span>Jumla ya madeni</span><strong>{tsh(s.owed)}</strong></div>
        </section>
        {(part === 'all' || part === 'reg') && <section><h2>1. Wanachama waliojisajili ({live.length})</h2>
          <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Cheo</th><th>Simu</th><th>Alisajiliwa</th><th>Hali</th><th className="num">Michango</th></tr></thead>
            <tbody>{live.map((x, i) => <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{ROLES[x.role]}</td><td>{x.phone}</td><td>{date(x.createdAt)}</td>
              <td>{x.status === 'ACTIVE' ? 'Hai' : 'Hajalipa ada'}</td><td className="num">{tsh(x.total)}</td></tr>)}</tbody></table></section>}
        {(part === 'all' || part === 'paid') && <section><h2>{part === 'all' ? '2. ' : ''}Waliolipa ada ya usajili ({paid.length})</h2>
          {paid.length === 0 ? <p className="muted">Bado hakuna aliyelipa ada.</p> :
          <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Tarehe ya kulipa</th><th>Risiti</th><th className="num">Ada</th></tr></thead>
            <tbody>{paid.map((x, i) => <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{x.feePaidAt ? date(x.feePaidAt) : x.joinedAt ? date(x.joinedAt) : '-'}</td><td>{x.feeReceipt ?? '-'}</td><td className="num">{tsh(g.joinFee)}</td></tr>)}</tbody>
            <tfoot><tr><td colSpan={5}>Jumla</td><td className="num">{tsh(paid.length * Number(g.joinFee))}</td></tr></tfoot></table>}</section>}
        {(part === 'all' || part === 'owe') && <section><h2>{part === 'all' ? '3. ' : ''}Wanaodaiwa ({owe.length})</h2>
          {owe.length === 0 ? <p className="muted">Hakuna anayedaiwa.</p> :
          <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Simu</th><th className="num">Ada ya usajili</th>{regular && <th className="num">Michango ({FREQ[g.contributionFrequency]})</th>}<th className="num">Jumla ya deni</th></tr></thead>
            <tbody>{owe.map((x, i) => <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{x.phone}</td><td className="num">{Number(x.feeOwed) ? tsh(x.feeOwed) : '-'}</td>
              {regular && <td className="num">{Number(x.contribOwed) ? <>{tsh(x.contribOwed)}<small> (amelipa {tsh(x.total)} kati ya {tsh(x.expected)})</small></> : '-'}</td>}<td className="num"><b>{tsh(x.owed)}</b></td></tr>)}</tbody>
            <tfoot><tr><td colSpan={4}>Jumla</td><td className="num">{tsh(s.feeOwed)}</td>{regular && <td className="num">{tsh(s.contribOwed)}</td>}<td className="num">{tsh(s.owed)}</td></tr></tfoot></table>}
          {regular ? <p className="vk-rep-note">Deni la michango = mchango wa kawaida ({tsh(g.contributionAmount)} {FREQ[g.contributionFrequency]}) kwa kila kipindi tangu mwanachama alipolipa ada ya usajili, ukijumuisha kipindi cha sasa, ukitoa alichokwisha changia.</p>
            : <p className="vk-rep-note">Kikundi hiki hakina mchango wa kawaida uliopangwa, kwa hiyo deni ni ada ya usajili tu.</p>}</section>}
        {(part === 'all' || part === 'month') && <MonthSection r={d.monthlyReport} members={live} num={part === 'all' ? '4. ' : ''} onMonth={setMonth} />}
        <footer className="vk-rep-foot"><div>Sahihi ya Mwenyekiti: ______________________</div><div>Sahihi ya Mweka hazina: ______________________</div>
          <small>Ripoti hii imetolewa na mfumo wa CoopLink. Takwimu zinatoka kwenye malipo yaliyothibitishwa kwa simu.</small></footer>
      </article>
    </div>
  );
}

const monthName = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
/** Michango ya mwezi: waliolipa (kiasi, tarehe, risiti), ambao hawajalipa, na mwenendo wa miezi 6 */
function MonthSection({ r, members, num, onMonth }: { r: Row; members: Row[]; num: string; onMonth: (m: string) => void }) {
  const exp = r.expected ? Number(r.expected) : null;
  const monthly = r.frequency === 'MONTHLY' && exp;
  const ym = (d: string | null) => (d ? new Date(new Date(d).getTime() + 3 * 3600_000).toISOString().slice(0, 7) : null);
  const cell = (id: string, mo: string) => (r.grid as Row[]).find((g) => g.memberId === id && g.month === mo);
  // waliopaswa kuchangia mwezi huo: wanachama hai waliojiunga kabla ya mwisho wa mwezi
  const due = members.filter((x) => x.status === 'ACTIVE' && (!x.joinedAt || (ym(x.joinedAt) ?? '') <= r.month));
  const paid = due.map((x) => ({ x, c: cell(x.id, r.month) })).filter((p) => p.c);
  const unpaid = due.filter((x) => !cell(x.id, r.month) || (monthly && Number(cell(x.id, r.month)!.amount) < exp!));
  const total = (r.payments as Row[]).reduce((t, p) => t + Number(p.amount), 0);
  return (
    <section>
      <div className="vk-rep-h2row"><h2>{num}Michango ya mwezi — {monthName(r.month)}</h2>
        <label className="no-print">Chagua mwezi <input type="month" className="input" value={r.month} onChange={(e) => e.target.value && onMonth(e.target.value)} /></label></div>
      <div className="vk-rep-kpis">
        <div><span>Waliochangia</span><strong>{paid.length} / {due.length}</strong></div>
        <div><span>Hawajachangia{monthly ? ' / hawajakamilisha' : ''}</span><strong>{unpaid.length}</strong></div>
        <div><span>Kilichokusanywa</span><strong>{tsh(total)}</strong></div>
        {monthly && <div><span>Kilichotarajiwa</span><strong>{tsh(exp! * due.length)}</strong></div>}
      </div>
      <h3>Waliochangia ({(r.payments as Row[]).length} malipo)</h3>
      {(r.payments as Row[]).length === 0 ? <p className="muted">Hakuna mchango uliolipwa mwezi huu.</p> :
      <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Tarehe</th><th>Risiti</th><th>Simu iliyolipa</th><th className="num">Kiasi</th></tr></thead>
        <tbody>{(r.payments as Row[]).map((p, i) => { const x = members.find((y) => y.id === p.memberId); return (
          <tr key={i}><td>{i + 1}</td><td>{x?.memberNo ?? '-'}</td><td>{x?.name ?? '-'}{p.byOther && <small>alilipiwa na {p.payerName}</small>}</td><td>{dateTime(p.paidAt)}</td><td>{p.receiptNo ?? '-'}</td><td>{p.phone}</td><td className="num">{tsh(p.amount)}</td></tr>); })}</tbody>
        <tfoot><tr><td colSpan={6}>Jumla</td><td className="num">{tsh(total)}</td></tr></tfoot></table>}
      <h3>Hawajachangia{monthly ? ' au hawajakamilisha' : ''} ({unpaid.length})</h3>
      {unpaid.length === 0 ? <p className="muted">Wote wamechangia mwezi huu.</p> :
      <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Simu</th><th className="num">Amelipa</th>{monthly && <th className="num">Anadaiwa mwezi huu</th>}</tr></thead>
        <tbody>{unpaid.map((x, i) => { const c = cell(x.id, r.month); const got = c ? Number(c.amount) : 0; return (
          <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{x.phone}</td><td className="num">{got ? tsh(got) : '-'}</td>{monthly && <td className="num"><b>{tsh(exp! - got)}</b></td>}</tr>); })}</tbody></table>}
      <h3>Mwenendo wa michango (miezi 6)</h3>
      <table className="vk-rep-table vk-rep-grid"><thead><tr><th>Jina</th>{(r.months as string[]).map((mo) => <th key={mo} className="num">{MONTHS[Number(mo.slice(5)) - 1].slice(0, 3)} {mo.slice(2, 4)}</th>)}<th className="num">Jumla</th></tr></thead>
        <tbody>{members.filter((x) => x.status === 'ACTIVE').map((x) => {
          let t = 0;
          return <tr key={x.id}><td>{x.name}<small>{x.memberNo}</small></td>{(r.months as string[]).map((mo) => {
            const c = cell(x.id, mo); if (c) t += Number(c.amount);
            const before = x.joinedAt && (ym(x.joinedAt) ?? '') > mo;
            const short = monthly && c && Number(c.amount) < exp!;
            return <td key={mo} className={`num ${c ? (short ? 'vk-g-part' : 'vk-g-ok') : before ? 'vk-g-na' : 'vk-g-no'}`}>{c ? Number(c.amount).toLocaleString('en-US') : before ? '·' : '✗'}</td>;
          })}<td className="num"><b>{t.toLocaleString('en-US')}</b></td></tr>;
        })}</tbody></table>
      <p className="vk-rep-note">Kiasi ni kwa shilingi. ✗ = hakuchangia mwezi huo · = alikuwa bado hajajiunga.{monthly ? ` Rangi ya njano = amechangia chini ya mchango wa kawaida (${tsh(exp!)}).` : ''}</p>
    </section>
  );
}
