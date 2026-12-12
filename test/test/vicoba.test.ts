// COOPLINK VIKUNDI — VICOBA TWIGA (v2.15): hisa, mfuko wa jamii, mikopo na mgao (TeePay ya kuigiza, hakuna pesa halisi)
process.env.SMS_DRY_RUN = 'true';
process.env.SMS_DRY_RUN = 'true';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { createApp } from '../src/app';
import { db, pool } from '../src/db';
import { hashPassword } from '../src/lib/security';
import { splitSms, dryOutbox, flushSms } from '../src/lib/sms';
import { setSetting } from '../src/lib/settings';

let base = '';
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
const RUN = Date.now().toString(36).toUpperCase().slice(-5);
const SECRET = 'whsec_vk_' + RUN;
const ph = () => '2557' + String(Date.now() + Math.floor(Math.random() * 1e6)).slice(-8);
const loc = (p: string) => '0' + p.slice(3);

// TeePay ya kuigiza
const cols = new Map<string, { id: string; ref: string; amount_minor: string; status: string; body: string }>();
const byKey = new Map<string, string>();
let mockServer: http.Server;
const quotes = new Map<string, { amount: number; phone: string; name: string }>();
const payouts = new Map<string, { ref: string; status: string; amount: number; phone: string; name: string }>();
const payoutCalls: string[] = [];
let payoutMode: 'succeed' | 'pending' | 'unauthorized' = 'succeed';
const ab = { balance: 1000, mode: 'ok' as 'ok' | 'lost' | 'error500', calls: [] as { key: string; body: any }[], txns: [] as { id: string; status: string; reference: string; amount: number; recipient: string }[] };
function startMock() {
  mockServer = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (s: number, j: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.method === 'POST' && req.url === '/v1/collections') {
        const key = String(req.headers['idempotency-key']);
        const j = JSON.parse(body);
        if (!j.customer?.email || String(j.customer.name).split(' ').length < 2) return send(422, { error: { code: 'invalid_request', message: 'customer' } });
        const ref = byKey.get(key) ?? 'TP' + crypto.randomBytes(4).toString('hex').toUpperCase();
        byKey.set(key, ref);
        if (!cols.has(ref)) cols.set(ref, { id: crypto.randomUUID(), ref, amount_minor: j.money.amount_minor, status: 'pending', body });
        const c = cols.get(ref)!;
        return send(202, { id: c.id, public_reference: c.ref, status: c.status, money: { amount_minor: c.amount_minor, currency: 'TZS' } });
      }
      const m = req.url?.match(/^\/v1\/collections\/([^/]+)$/);
      if (req.method === 'GET' && m) {
        const c = cols.get(decodeURIComponent(m[1]));
        if (!c) return send(404, { error: { code: 'not_found', message: 'nf' } });
        return send(200, { id: c.id, public_reference: c.ref, status: c.status, money: { amount_minor: c.amount_minor, currency: 'TZS' }, fee: { amount_minor: '5000', currency: 'TZS' }, channel: 'MPESA' });
      }
      // ---- kutuma pesa (disbursements) ----
      if (req.method === 'GET' && req.url === '/v1/capabilities') return send(200, { environment: 'live', release_stage: 'owned_payouts', features: { payouts: true, disbursement_create: true } });
      if (req.method === 'POST' && req.url === '/v1/disbursements/quote') {
        const j = JSON.parse(body);
        if (!/^255\d{9}$/.test(j.destination?.phone ?? '') || !j.destination?.name) return send(422, { error: { code: 'invalid_request', message: 'destination' } });
        const id = 'q_' + crypto.randomBytes(4).toString('hex');
        quotes.set(id, { amount: j.money.amount, phone: j.destination.phone, name: j.destination.name });
        return send(200, { id, expires_at: new Date(Date.now() + 120e3).toISOString(), currency: 'TZS', amount_minor: String(j.money.amount), merchant_fee_minor: '100000', provider_fee_minor: '0', total_minor: String(j.money.amount + 100000) });
      }
      if (req.method === 'POST' && req.url === '/v1/disbursements') {
        const j = JSON.parse(body);
        if (payoutMode === 'unauthorized') return send(403, { error: { code: 'payout_not_authorized', message: 'Payouts not enabled' } });
        const q = quotes.get(j.quote_id);
        if (!q) return send(409, { error: { code: 'payout_quote_expired_or_changed', message: 'quote' } });
        let p = payouts.get(j.idempotency_key);
        if (!p) { p = { ref: 'PO' + crypto.randomBytes(4).toString('hex').toUpperCase(), status: payoutMode === 'pending' ? 'processing' : 'succeeded', ...q }; payouts.set(j.idempotency_key, p); payoutCalls.push(j.idempotency_key); }
        return send(201, { id: p.ref, public_reference: p.ref, status: p.status, money: { amount_minor: q.amount, currency: 'TZS' }, fee_minor: '100000', total_minor: String(q.amount + 100000) });
      }
      const dm = req.url?.match(/^\/v1\/disbursements\/([^/]+)$/);
      if (req.method === 'GET' && dm) {
        const p = [...payouts.values()].find((x) => x.ref === decodeURIComponent(dm[1]));
        if (!p) return send(404, { error: { code: 'not_found', message: 'nf' } });
        return send(200, { id: p.ref, public_reference: p.ref, status: p.status, money: { amount_minor: p.amount, currency: 'TZS' } });
      }
      // ---- Abliner ya kuigiza (kutuma pesa) ----
      if (req.url?.startsWith('/ab/')) {
        const u = new URL(req.url, 'http://x');
        const path = u.pathname.slice(3);
        if (req.headers.authorization !== 'Bearer tsl_test_mock') return send(401, { status: 'error', code: 'unauthorized', message: 'key' });
        if (req.method === 'GET' && path === '/balance') return send(200, { status: 'success', data: { balance: ab.balance, currency: 'TZS', balances: { TZS: ab.balance, USD: 0 } } });
        if (req.method === 'GET' && path === '/withdrawals/preview') {
          const amt = Number(u.searchParams.get('amount'));
          const fee = Math.ceil(amt * 0.02);
          return send(200, { status: 'success', data: { amount_tzs: amt, fee_tzs: fee, total_debited_tzs: amt + fee } });
        }
        if (req.method === 'POST' && path === '/withdrawals') {
          const j = JSON.parse(body);
          ab.calls.push({ key: String(req.headers['idempotency-key']), body: j });
          if (ab.mode === 'lost') return send(502, { status: 'error', code: 'provider_error', message: 'Gateway timeout', retryable: true });
          const t = { id: 'AB' + crypto.randomBytes(4).toString('hex').toUpperCase(), type: 'withdrawal', method: 'mobile', amount: j.amount, status: 'pending', reference: j.reference, recipient: j.recipient };
          ab.txns.push(t);
          if (ab.mode === 'error500') return send(500, { status: 'error', code: 'internal_error', message: 'oops', retryable: true });
          return send(201, { status: 'success', data: t });
        }
        if (req.method === 'GET' && path === '/transactions') {
          const id = u.searchParams.get('id'), key = u.searchParams.get('idempotency_key'), cr = u.searchParams.get('customer_reference');
          // Abliner ya kuigiza inapuuza vichujio na kurudisha miamala ya karibuni (mfumo lazima uchague muamala wake hasa)
          void id; void key; void cr;
          return send(200, { status: 'success', data: [{ id: 'ABOTHER', type: 'withdrawal', status: 'completed', reference: 'mtu-mwingine' }, ...ab.txns.slice().reverse()] });
        }
        return send(404, { status: 'error', code: 'not_found', message: path });
      }
      send(404, { error: { code: 'not_found', message: String(req.url) } });
    });
  }).listen(0);
  return `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
}
const finish = (amountMinor: string, status: 'succeeded' | 'failed') => {
  const c = [...cols.values()].reverse().find((x) => x.status === 'pending' && x.amount_minor === amountMinor)!;
  c.status = status; return c.ref;
};
async function webhook(ref: string, eventId = crypto.randomUUID()) {
  const raw = JSON.stringify({ id: eventId, type: 'payment.completed', data: { reference: ref } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = 'v1=' + crypto.createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex');
  const r = await fetch(base + '/api/v1/public/teepay/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-teepay-event-id': eventId, 'x-teepay-timestamp': ts, 'x-teepay-signature': sig }, body: raw });
  return r.status;
}

async function call(method: string, path: string, token?: string, body?: unknown) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let json: any = text; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, body: json };
}
async function smsPin(phone: string) {
  await flushSms();
  const m = [...dryOutbox].reverse().find((x) => x.phone === phone && /PIN (yako mpya ni )?\d{4}/.test(x.text));
  return m ? /PIN (?:yako mpya ni )?(\d{4})/.exec(m.text)![1] : null;
}
async function vkLogin(phone: string, newPin = '2580') {
  const pin = await smsPin(phone);
  assert.ok(pin, 'PIN imetumwa kwa SMS');
  const l = await call('POST', '/api/v1/vikundi/login', undefined, { phone: loc(phone), pin });
  assert.equal(l.status, 200, JSON.stringify(l.body));
  assert.equal(l.body.mustChange, true);
  const c = await call('POST', '/api/v1/vikundi/change-pin', l.body.token, { currentPin: pin, newPin });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  return c.body.token as string;
}
async function payAndConfirm(token: string, groupId: string, body: Record<string, unknown>, how: 'webhook' | 'poll' = 'poll') {
  const r = await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, token, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.payment.status, 'PENDING');
  const minor = String(Math.round(Number(r.body.payment.amount) * 100));
  const ref = finish(minor, 'succeeded');
  if (how === 'webhook') assert.equal(await webhook(ref), 200);
  const s = await call('GET', `/api/v1/vikundi/payments/${r.body.payment.id}`, token);
  assert.equal(s.body.payment.status, 'SUCCEEDED');
  assert.match(s.body.payment.receiptNo, /^VKR-\d{6}$/);
  return s.body.payment;
}

let owner: string, ownerPhone: string;
const L = { MWENYEKITI: ph(), KATIBU: ph(), MWEKA_HAZINA: ph() };
const MEMBER = ph();
let groupId = '';
let chair = '', treasurer = '', secretary = '', member = '';

before(async () => {
  process.env.TEEPAY_API_KEY = 'tp_test_mock.secret';
  process.env.TEEPAY_WEBHOOK_SECRET = SECRET;
  process.env.TEEPAY_BASE_URL = startMock();
  delete process.env.ABLINER_API_KEY;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ownerPhone = ph();
  await db.execute(sql`insert into users (full_name, phone, role, password_hash, must_change_password) values ('Owner Vikundi', ${ownerPhone}, 'SUPER_ADMIN', ${await hashPassword('OwnerPass2026')}, false)`);
  owner = (await call('POST', '/api/v1/auth/login', undefined, { phone: ownerPhone, password: 'OwnerPass2026' })).body.token;
  // SMS za risiti na matumizi zinawashwa (chaguo-msingi zimefungwa mpaka Owner aziwashe)
  const ev = (await db.execute<{ value: Record<string, boolean> }>(sql`select value from platform_settings where key = 'sms.events'`)).rows[0]?.value ?? {};
  await setSetting(db, 'sms.events', { ...ev, VIKUNDI_RECEIPT: true, VIKUNDI_EXPENSE: true } as never);
});
after(async () => { server.close(); mockServer.close(); for (const k of ['TEEPAY_API_KEY', 'TEEPAY_WEBHOOK_SECRET', 'TEEPAY_BASE_URL', 'ABLINER_API_KEY', 'ABLINER_WEBHOOK_SECRET', 'ABLINER_BASE_URL']) delete process.env[k]; await pool.end(); });


const G = (path = '') => `/api/v1/vikundi/groups/${groupId}${path}`;
const funds = async (t: string) => (await call('GET', G(), t)).body.vicoba;

test('VICOBA: Owner anasajili kikundi cha hisa; aina mbili tu za vikundi', async () => {
  const leaders = { MWENYEKITI: { name: 'Twiga Mwenyekiti', phone: loc(L.MWENYEKITI) }, KATIBU: { name: 'Twiga Katibu', phone: loc(L.KATIBU) }, MWEKA_HAZINA: { name: 'Twiga Hazina', phone: loc(L.MWEKA_HAZINA) } };
  assert.equal((await call('POST', '/api/v1/owner/vikundi', owner, { name: 'Twiga X', type: 'FAMILIA', leaders })).status, 400, 'aina za zamani hazikubaliki');
  assert.equal((await call('POST', '/api/v1/owner/vikundi', owner, { name: 'Twiga X', type: 'VICOBA', loanInterestPct: 10, leaders })).status, 400, 'bei ya hisa inahitajika');
  const r = await call('POST', '/api/v1/owner/vikundi', owner, { name: `VICOBA Twiga ${RUN}`, type: 'VICOBA', sharePrice: 2000, maxSharesWeek: 5, socialFundAmount: 1000,
    loanInterestPct: 10, loanMultiplier: 3, loanMaxMonths: 3, leaders });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  groupId = r.body.group.id;
  assert.equal(r.body.group.type, 'VICOBA');
  assert.equal(r.body.group.sharePrice, '2000.00');
  chair = await vkLogin(L.MWENYEKITI); secretary = await vkLogin(L.KATIBU, '7413'); treasurer = await vkLogin(L.MWEKA_HAZINA, '3691');
  for (const t of [chair, secretary, treasurer]) await payAndConfirm(t, groupId, { kind: 'JOIN_FEE' });
  const add = await call('POST', G('/members'), chair, { name: 'Mwanachama Twiga', phone: loc(MEMBER) });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  member = await vkLogin(MEMBER, '8520');
  await payAndConfirm(member, groupId, { kind: 'JOIN_FEE' });
  const d = await call('GET', G(), member);
  assert.equal(d.body.vicoba.settings.sharePrice, '2000.00');
  assert.equal(d.body.vicoba.me.weekLeft, 5);
});

test('VICOBA: hisa 1-5 kwa wiki, mfuko wa jamii; michango ya kawaida haikubaliki', async () => {
  assert.equal((await call('POST', G('/pay'), member, { kind: 'CONTRIBUTION', amount: 5000 })).status, 400, 'VICOBA inanunua hisa');
  assert.equal((await call('POST', G('/pay'), member, { kind: 'SHARES', shares: 6 })).status, 400, 'hisa 1-5');
  const p = await payAndConfirm(member, groupId, { kind: 'SHARES', shares: 5 });
  assert.equal(p.amount, '10000.00');
  assert.equal((await call('POST', G('/pay'), member, { kind: 'SHARES', shares: 1 })).status, 400, 'kikomo cha wiki');
  await payAndConfirm(chair, groupId, { kind: 'SHARES', shares: 3 });
  await payAndConfirm(secretary, groupId, { kind: 'SHARES', shares: 2 });
  await payAndConfirm(member, groupId, { kind: 'SOCIAL' });
  const v = await funds(member);
  assert.equal(v.me.shares, 5);
  assert.equal(v.me.value, '10000.00');
  assert.equal(v.me.maxLoan, '30000.00', 'mara 3 ya akiba');
  assert.equal(v.funds.cycleShares, 10);
  assert.equal(v.funds.loanFund, '20000.00');
  assert.equal(v.funds.socialFund, '1000.00');
  await flushSms();
  const rc = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_RECEIPT' and reference_id = ${p.id}`)).rows[0];
  assert.match(rc.message, /hisa 5 \(TSh 10,000\) zimenunuliwa, risiti VKR-\d+\. Hisa zako mzunguko huu: 5 \(TSh 10,000\)/);
  const bal = (await call('GET', G(), member)).body.balance;
  assert.equal(bal.balance, '21000.00', 'salio = mfuko wa mikopo + mfuko wa jamii');
  assert.equal(bal.available, '1000.00', 'msaada unatoka mfuko wa jamii');
});

let loanId = '';
test('VICOBA: mkopo hadi mara 3 ya hisa; viongozi 3 wanaidhinisha; CoopLink inatuma; marejesho', async () => {
  const body = { amount: 20000, months: 2, reason: 'Mtaji wa biashara ndogo', pin: '8520' };
  assert.equal((await call('POST', G('/loans'), member, { ...body, amount: 40000 })).status, 400, 'zaidi ya mara 3 ya hisa');
  assert.equal((await call('POST', G('/loans'), member, { ...body, months: 4 })).status, 400, 'muda wa juu miezi 3');
  assert.equal((await call('POST', G('/loans'), member, { ...body, pin: '1111' })).status, 400, 'PIN');
  const r = await call('POST', G('/loans'), member, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  loanId = r.body.loan.id;
  assert.equal(r.body.loan.interest, '4000.00', '10% x miezi 2');
  assert.equal(r.body.loan.totalDue, '24000.00');
  assert.equal((await call('POST', G('/loans'), member, body)).status, 409, 'mkopo mmoja kwa wakati');
  assert.equal((await call('POST', `/api/v1/vikundi/loans/${loanId}/decide`, member, { decision: 'APPROVE', pin: '8520' })).status, 403, 'si kiongozi');
  assert.equal((await call('POST', `/api/v1/vikundi/loans/${loanId}/decide`, chair, { decision: 'APPROVE', pin: '2580' })).body.loan.status, 'PENDING_APPROVAL');
  assert.equal((await call('POST', `/api/v1/vikundi/loans/${loanId}/decide`, chair, { decision: 'APPROVE', pin: '2580' })).status, 409, 'mara moja tu');
  assert.equal((await call('POST', `/api/v1/vikundi/loans/${loanId}/decide`, secretary, { decision: 'APPROVE', pin: '7413' })).body.loan.status, 'PENDING_APPROVAL');
  const a3 = await call('POST', `/api/v1/vikundi/loans/${loanId}/decide`, treasurer, { decision: 'APPROVE', pin: '3691' });
  assert.equal(a3.body.loan.status, 'APPROVED', 'viongozi watatu');
  // mgao hauwezi mkopo ukiwa haujakamilika
  assert.equal((await call('POST', G('/shareouts'), chair, { pin: '2580' })).status, 409);
  // CoopLink inatuma mkopo (kumbukumbu halisi + nenosiri)
  const desk = (await call('GET', '/api/v1/owner/vikundi/payouts', owner)).body;
  assert.ok(desk.loans.some((l: any) => l.id === loanId), 'mkopo uko dawati la malipo');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/loans/${loanId}/disbursed`, owner, { method: 'MOBILE_MONEY', reference: 'QL7X1ABC9' })).status, 403, 'nenosiri');
  const ds = await call('POST', `/api/v1/owner/vikundi/loans/${loanId}/disbursed`, owner, { method: 'MOBILE_MONEY', reference: 'QL7X1ABC9', confirmPassword: 'OwnerPass2026' });
  assert.equal(ds.status, 200, JSON.stringify(ds.body));
  assert.equal(ds.body.loan.status, 'DISBURSED');
  let v = await funds(member);
  assert.equal(v.funds.loanFund, '0.00', 'mfuko wa mikopo umetoa 20,000');
  assert.equal(v.funds.loansOut, '24000.00');
  // marejesho kwa simu
  assert.equal((await call('POST', G('/pay'), member, { kind: 'LOAN_REPAY', loanId, amount: 30000 })).status, 400, 'zaidi ya deni');
  await payAndConfirm(member, groupId, { kind: 'LOAN_REPAY', loanId, amount: 10000 });
  v = await funds(member);
  assert.equal(v.me.loan.outstanding, '14000.00');
  await payAndConfirm(member, groupId, { kind: 'LOAN_REPAY', loanId, amount: 14000 });
  v = await funds(member);
  assert.equal(v.me.loan, null, 'mkopo umekamilika');
  assert.equal(v.loans.find((l: any) => l.id === loanId).status, 'REPAID');
  assert.equal(v.funds.loanFund, '24000.00', 'hisa 20,000 + riba 4,000');
  await flushSms();
  const sm = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_LOAN' and reference_id = ${loanId} and phone = ${MEMBER} order by created_at`)).rows.map((x) => x.message);
  assert.ok(sm.some((x) => /umeidhinishwa na viongozi/.test(x)) && sm.some((x) => /umetumwa, kumb\. QL7X1ABC9\. Rejesha TSh 24,000/.test(x)));
});

test('VICOBA: mgao kwa uwiano wa hisa; viongozi 3 wanaidhinisha; mzunguko mpya; CoopLink inalipa', async () => {
  const pv = (await call('GET', G('/shareout/preview'), chair)).body;
  assert.equal(pv.totalShares, 10);
  assert.equal(pv.distributed, '24000.00');
  const r = await call('POST', G('/shareouts'), chair, { pin: '2580' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.shareout.id;
  assert.equal((await call('POST', G('/loans'), member, { amount: 5000, months: 1, reason: 'Ada ya shule', pin: '8520' })).status, 409, 'mikopo inasimama mgao ukisubiri');
  assert.equal((await call('POST', `/api/v1/vikundi/shareouts/${id}/decide`, secretary, { decision: 'APPROVE', pin: '7413' })).body.shareout.status, 'PENDING_APPROVAL');
  const a = await call('POST', `/api/v1/vikundi/shareouts/${id}/decide`, treasurer, { decision: 'APPROVE', pin: '3691' });
  assert.equal(a.body.shareout.status, 'APPROVED', JSON.stringify(a.body));
  const lines = a.body.shareout.lines as any[];
  const mine = lines.find((l) => l.phone === loc(MEMBER));
  assert.equal(mine.payout, '12000.00', '24,000 x 5/10');
  assert.equal(mine.profit, '2000.00');
  assert.equal(lines.find((l) => l.phone === loc(L.MWENYEKITI)).payout, '7200.00');
  const v = await funds(member);
  assert.equal(v.settings.cycleNo, 2, 'mzunguko mpya');
  assert.equal(v.me.shares, 0, 'hisa za mzunguko mpya');
  assert.equal(v.funds.loanFund, '0.00', 'mfuko umegawanywa');
  await flushSms();
  const so = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_LOAN' and reference_id = ${id} and phone = ${MEMBER}`)).rows[0];
  assert.match(so.message, /mgao wa mzunguko 1: utapokea TSh 12,000 \(hisa 5, akiba TSh 10,000, faida TSh 2,000\)/);
  // CoopLink inalipa kila mwanachama
  const desk = (await call('GET', '/api/v1/owner/vikundi/payouts', owner)).body;
  const mineDesk = desk.shareouts.filter((x: any) => x.shareoutId === id);
  assert.equal(mineDesk.length, 3);
  for (const l of mineDesk) {
    const p = await call('POST', `/api/v1/owner/vikundi/shareouts/${id}/lines/${l.memberId}/paid`, owner, { method: 'MOBILE_MONEY', reference: 'SO' + l.memberNo, confirmPassword: 'OwnerPass2026' });
    assert.equal(p.status, 200, JSON.stringify(p.body));
  }
  const s = (await db.execute<{ status: string }>(sql`select status from vikundi_shareouts where id = ${id}`)).rows[0];
  assert.equal(s.status, 'PAID');
  // Katibu (hisa 2 wiki hii) ananunua hisa 1 zaidi: zinaingia mzunguko wa 2
  await payAndConfirm(secretary, groupId, { kind: 'SHARES', shares: 1 });
  const v2 = await funds(secretary);
  assert.equal(v2.me.shares, 1);
  assert.equal(v2.funds.loanFund, '2000.00');
});

async function payoutWebhook(ref: string) {
  const raw = JSON.stringify({ id: crypto.randomUUID(), type: 'payout.completed', data: { reference: ref, status: 'succeeded' } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = 'v1=' + crypto.createHmac('sha256', SECRET).update(`${ts}.${raw}`).digest('hex');
  const r = await fetch(base + '/api/v1/public/teepay/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-teepay-timestamp': ts, 'x-teepay-signature': sig }, body: raw });
  return r.status;
}
const waitFor = async <T>(fn: () => Promise<T | null | undefined>, ms = 4000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('muda umeisha'); await new Promise((r) => setTimeout(r, 100)); }
};
const payoutOf = async (refId: string) => (await db.execute<{ id: string; status: string; reference: string | null; last_error: string | null; amount: string; fee: string | null; phone: string }>(sql`
  select id, status, reference, last_error, amount, fee, phone from vikundi_payouts where ref_id = ${refId} order by created_at desc limit 1`)).rows[0];

test('Kutoa pesa kupitia TeePay: mfumo unatuma baada ya idhini; ukishindwa, Fedha wanatuma kwa kitufe; hakuna kulipa mara mbili', async () => {
  const chk = (await call('GET', '/api/v1/owner/vikundi/payout-check?provider=TEEPAY', owner)).body;
  assert.equal(chk.payouts, true, JSON.stringify(chk));
  const set = await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, autoPayout: true, autoPayoutMax: 500000, payoutFeeFrom: 'COOPLINK', payoutProvider: 'TEEPAY', confirmPassword: 'OwnerPass2026' });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  // 1) msaada kutoka mfuko wa jamii (TSh 1,000): TeePay inakataa (akaunti haina ruhusa) -> ombi linabaki kwenye dawati
  payoutMode = 'unauthorized';
  const ex = await call('POST', G('/expenses'), chair, { category: 'DHARURA', beneficiaryName: 'Mwanachama Twiga', payoutPhone: loc(MEMBER), amount: 1000, reason: 'Dharura ya familia yake', pin: '2580' });
  assert.equal(ex.status, 201, JSON.stringify(ex.body));
  const eid = ex.body.expense.id;
  await call('POST', `/api/v1/vikundi/expenses/${eid}/decide`, secretary, { decision: 'APPROVE', pin: '7413' });
  const ap = await call('POST', `/api/v1/vikundi/expenses/${eid}/decide`, treasurer, { decision: 'APPROVE', pin: '3691' });
  assert.equal(ap.body.expense.status, 'APPROVED');
  const failed = await waitFor(async () => { const p = await payoutOf(eid); return p?.status === 'FAILED' ? p : null; });
  assert.match(failed.last_error ?? '', /payout_not_authorized/);
  assert.equal((await db.execute<{ status: string }>(sql`select status from vikundi_expenses where id = ${eid}`)).rows[0].status, 'APPROVED', 'halijawekwa limelipwa');
  await flushSms();
  assert.ok((await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind = 'STAFF_ALERT' and reference_id = ${failed.id}`)).rows[0].n >= 1, 'wafanyakazi wa Fedha wanajulishwa');
  // 2) Fedha wanabonyeza "Tuma kwa TeePay" (nenosiri) -> imefanikiwa -> limelipwa kwa kumbukumbu ya TeePay
  payoutMode = 'succeed';
  assert.equal((await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'EXPENSE', refId: eid })).status, 403, 'nenosiri');
  const sd = await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'EXPENSE', refId: eid, confirmPassword: 'OwnerPass2026' });
  assert.equal(sd.status, 200, JSON.stringify(sd.body));
  assert.equal(sd.body.payout.status, 'SUCCEEDED');
  assert.equal(sd.body.payout.amount, '1000.00', 'CoopLink inabeba ada');
  assert.equal(sd.body.payout.fee, '1000.00');
  assert.equal(sd.body.payout.phone, MEMBER);
  const e2 = (await db.execute<{ status: string; paid_ref: string }>(sql`select status, paid_ref from vikundi_expenses where id = ${eid}`)).rows[0];
  assert.equal(e2.status, 'PAID');
  assert.match(e2.paid_ref, /^TEEPAY PO/);
  assert.equal((await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'EXPENSE', refId: eid, confirmPassword: 'OwnerPass2026' })).status, 409, 'haitumwi mara mbili');

  // 3) mkopo juu ya kikomo cha "auto": unasubiri Fedha; TeePay inachelewa (processing); webhook inakamilisha
  await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, autoPayout: true, autoPayoutMax: 1000, payoutFeeFrom: 'COOPLINK', payoutProvider: 'TEEPAY', confirmPassword: 'OwnerPass2026' });
  const ln = await call('POST', G('/loans'), secretary, { amount: 1500, months: 1, reason: 'Dharura ndogo', pin: '7413' });
  assert.equal(ln.status, 201, JSON.stringify(ln.body));
  const lid = ln.body.loan.id;
  await call('POST', `/api/v1/vikundi/loans/${lid}/decide`, chair, { decision: 'APPROVE', pin: '2580' });
  assert.equal((await call('POST', `/api/v1/vikundi/loans/${lid}/decide`, treasurer, { decision: 'APPROVE', pin: '3691' })).body.loan.status, 'APPROVED', 'mkopaji ni kiongozi: wawili wanatosha');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await payoutOf(lid), undefined, 'juu ya kikomo: hakitumwi chenyewe');
  // makato yanabebwa na kikundi: mfuko wa mikopo (2,000 − 1,500 = 500) hautoshi ada ya 1,000 -> haitumwi
  await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, autoPayout: true, autoPayoutMax: 1000, payoutFeeFrom: 'GROUP', payoutProvider: 'TEEPAY', confirmPassword: 'OwnerPass2026' });
  const grp = await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'LOAN', refId: lid, confirmPassword: 'OwnerPass2026' });
  assert.equal(grp.body.payout.status, 'FAILED', JSON.stringify(grp.body));
  assert.match(grp.body.payout.lastError, /Fedha za kikundi hazitoshi kulipa makato/);
  assert.equal(payoutCalls.length, 1, 'hakuna pesa iliyotumwa');
  await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, autoPayout: true, autoPayoutMax: 1000, payoutFeeFrom: 'COOPLINK', payoutProvider: 'TEEPAY', confirmPassword: 'OwnerPass2026' });
  payoutMode = 'pending';
  const ls = await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'LOAN', refId: lid, confirmPassword: 'OwnerPass2026' });
  assert.equal(ls.body.payout.status, 'PENDING', JSON.stringify(ls.body));
  assert.equal((await call('POST', `/api/v1/owner/vikundi/loans/${lid}/disbursed`, owner, { method: 'MOBILE_MONEY', reference: 'MANUAL123', confirmPassword: 'OwnerPass2026' })).status, 409, 'kulipa kwa mkono kunazuiwa wakati mfumo unatuma');
  const desk = (await call('GET', '/api/v1/owner/vikundi/payouts', owner)).body;
  assert.equal(desk.loans.find((x: any) => x.id === lid).payout.status, 'PENDING', 'dawati linaonyesha hali ya TeePay');
  const ref = ls.body.payout.reference;
  [...payouts.values()].find((x) => x.ref === ref)!.status = 'succeeded';
  assert.equal(await payoutWebhook(ref), 200);
  const l2 = (await db.execute<{ status: string; disbursed_ref: string }>(sql`select status, disbursed_ref from vikundi_loans where id = ${lid}`)).rows[0];
  assert.equal(l2.status, 'DISBURSED');
  assert.equal(l2.disbursed_ref, `TEEPAY ${ref}`);
  assert.equal(payoutCalls.filter((k) => k === payoutCalls[payoutCalls.length - 1]).length, 1);
  await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, autoPayout: false, autoPayoutMax: 500000, payoutFeeFrom: 'COOPLINK', payoutProvider: 'TEEPAY', confirmPassword: 'OwnerPass2026' });
});

test('Kutoa pesa kupitia ABLINER (salio la michango): ukaguzi wa salio, matokeo yasiyojulikana hayarudiwi, uthibitisho wa mfanyakazi, webhook', async () => {
  // Katibu ana mkopo; Mweka hazina ananunua hisa 5 (TSh 10,000) kupitia njia ya kawaida, kisha anaomba mkopo wa TSh 6,000
  await payAndConfirm(treasurer, groupId, { kind: 'SHARES', shares: 5 });
  const before = (await funds(treasurer)).funds.loanFund;
  const ln = await call('POST', G('/loans'), treasurer, { amount: 6000, months: 1, reason: 'Mbegu za msimu', pin: '3691' });
  assert.equal(ln.status, 201, JSON.stringify(ln.body));
  const lid = ln.body.loan.id;
  // Abliner inawashwa sasa (malipo ya michango hapo juu yalipita njia ya kawaida ya jaribio)
  const AB_SECRET = 'whsec_ab_' + RUN;
  process.env.ABLINER_API_KEY = 'tsl_test_mock';
  process.env.ABLINER_WEBHOOK_SECRET = AB_SECRET;
  process.env.ABLINER_BASE_URL = new URL('/ab', process.env.TEEPAY_BASE_URL!).toString();
  const chk = (await call('GET', '/api/v1/owner/vikundi/payout-check?provider=ABLINER', owner)).body;
  assert.equal(chk.payouts, true, JSON.stringify(chk));
  assert.equal(chk.balance, 1000, 'salio la Abliner linaonekana kwa Owner tu');
  const set = await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, autoPayout: true, autoPayoutMax: 500000, payoutFeeFrom: 'GROUP', payoutProvider: 'ABLINER', confirmPassword: 'OwnerPass2026' });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  // kikundi hakioni salio la akaunti ya Abliner
  const portal = JSON.stringify((await call('GET', G(), treasurer)).body);
  assert.ok(!/payout-check|"balances"/.test(portal));

  // 1) salio la Abliner (1,000) halitoshi -> haitumwi, Fedha wanajulishwa
  await call('POST', `/api/v1/vikundi/loans/${lid}/decide`, chair, { decision: 'APPROVE', pin: '2580' });
  assert.equal((await call('POST', `/api/v1/vikundi/loans/${lid}/decide`, secretary, { decision: 'APPROVE', pin: '7413' })).body.loan.status, 'APPROVED');
  const f1 = await waitFor(async () => { const p = await payoutOf(lid); return p?.status === 'FAILED' ? p : null; });
  assert.match(f1.last_error ?? '', /Salio la akaunti ya Abliner halitoshi/);
  assert.equal(ab.calls.length, 0, 'hakuna ombi la kutuma lililotumwa');

  // 2) Abliner haijibu (502) -> UNKNOWN; haitumwi tena wala kulipwa kwa mkono; baada ya dakika 15 mfanyakazi anathibitisha "haikutumwa"
  ab.balance = 1_000_000; ab.mode = 'lost';
  const s2 = await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'LOAN', refId: lid, confirmPassword: 'OwnerPass2026' });
  assert.equal(s2.body.payout.status, 'UNKNOWN', JSON.stringify(s2.body));
  assert.equal(s2.body.payout.provider, 'ABLINER');
  assert.equal(s2.body.payout.fee, '120.00', 'ada ya Abliner (2%)');
  assert.equal(ab.calls.length, 1);
  assert.deepEqual(ab.calls[0].body, { amount: 6000, method: 'mobile', currency: 'TZS', recipient: L.MWEKA_HAZINA, reference: ab.calls[0].key }, 'kiasi kamili, shilingi kamili, kwa namba ya mkopaji');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/loans/${lid}/disbursed`, owner, { method: 'MOBILE_MONEY', reference: 'MAN1', confirmPassword: 'OwnerPass2026' })).status, 409, 'kulipa kwa mkono kunazuiwa');
  assert.equal((await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'LOAN', refId: lid, confirmPassword: 'OwnerPass2026' })).status, 409, 'haitumwi mara mbili');
  const pid = s2.body.payout.id;
  assert.equal((await call('POST', `/api/v1/owner/vikundi/payouts/${pid}/resolve`, owner, { outcome: 'FAILED', note: 'Hakuna muamala', confirmPassword: 'OwnerPass2026' })).status, 409, 'subiri dakika 15');
  await db.execute(sql`update vikundi_payouts set updated_at = now() - interval '20 minutes', created_at = now() - interval '20 minutes' where id = ${pid}`);
  const sy = await call('POST', `/api/v1/owner/vikundi/payouts/${pid}/sync`, owner);
  assert.equal(sy.body.payout.status, 'UNKNOWN', 'muamala wa mtu mwingine haukuchukuliwa');
  assert.match(sy.body.payout.lastError, /Haijapatikana Abliner/);
  assert.equal(ab.calls.length, 1, 'HAIRUDIWI kiotomatiki');
  await flushSms();
  assert.ok((await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind = 'STAFF_ALERT' and reference_id = ${pid}`)).rows[0].n >= 1);
  assert.equal((await call('POST', `/api/v1/owner/vikundi/payouts/${pid}/resolve`, owner, { outcome: 'FAILED', note: 'Hakuna muamala' })).status, 403, 'nenosiri');
  const rs = await call('POST', `/api/v1/owner/vikundi/payouts/${pid}/resolve`, owner, { outcome: 'FAILED', note: 'Hakuna muamala kwenye dashboard', confirmPassword: 'OwnerPass2026' });
  assert.equal(rs.status, 200, JSON.stringify(rs.body));
  assert.equal(rs.body.payout.status, 'FAILED');
  assert.equal((await db.execute<{ status: string }>(sql`select status from vikundi_loans where id = ${lid}`)).rows[0].status, 'APPROVED', 'mkopo umerudi dawatini');

  // 3) Abliner inapokea lakini inajibu 500 -> UNKNOWN; ukaguzi unaupata muamala wake (si wa mtu mwingine); webhook inakamilisha
  ab.mode = 'error500';
  const s3 = await call('POST', '/api/v1/owner/vikundi/payouts/send', owner, { purpose: 'LOAN', refId: lid, confirmPassword: 'OwnerPass2026' });
  assert.equal(s3.body.payout.status, 'UNKNOWN', JSON.stringify(s3.body));
  const p3 = await call('POST', `/api/v1/owner/vikundi/payouts/${s3.body.payout.id}/sync`, owner);
  assert.equal(p3.body.payout.status, 'PENDING');
  const t = ab.txns[ab.txns.length - 1];
  assert.equal(p3.body.payout.reference, t.id);
  t.status = 'completed';
  const raw = JSON.stringify({ id: 'evt_' + crypto.randomUUID(), event: 'withdrawal.completed', data: { id: t.id, type: 'withdrawal', status: 'completed', reference: t.reference } });
  const ts = String(Math.floor(Date.now() / 1000));
  const bad = await fetch(base + '/api/v1/public/abliner/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': 'deadbeef' }, body: raw });
  assert.equal(bad.status, 401, 'saini lazima');
  const wh = await fetch(base + '/api/v1/public/abliner/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-timestamp': ts,
    'x-webhook-signature': crypto.createHmac('sha256', AB_SECRET).update(`${ts}.${raw}`).digest('hex') }, body: raw });
  assert.equal(wh.status, 200);
  const l = (await db.execute<{ status: string; disbursed_ref: string }>(sql`select status, disbursed_ref from vikundi_loans where id = ${lid}`)).rows[0];
  assert.equal(l.status, 'DISBURSED');
  assert.equal(l.disbursed_ref, `ABLINER ${t.id}`);
  assert.equal(ab.calls.length, 2, 'jumla ya maombi 2 tu (moja lililopotea + moja lililofika)');
  // makato (TSh 120) yamebebwa na mfuko wa mikopo wa kikundi
  const after = (await funds(treasurer)).funds.loanFund;
  assert.equal(after, (Number(before) - 6000 - 120).toFixed(2));
  await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, autoPayout: false, autoPayoutMax: 500000, payoutFeeFrom: 'GROUP', payoutProvider: 'ABLINER', confirmPassword: 'OwnerPass2026' });
  for (const k of ['ABLINER_API_KEY', 'ABLINER_WEBHOOK_SECRET', 'ABLINER_BASE_URL']) delete process.env[k];
});

test('v2.18 Taarifa ya VICOBA: salio la mwisho = mfuko wa mikopo + mfuko wa jamii', async () => {
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const from = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const g = (await call('GET', G(), treasurer)).body;
  const st = await call('GET', `${G('/statement')}?from=${from}&to=${today}`, treasurer);
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.equal(st.body.closing, g.balance.balance);
  const types = new Set(st.body.lines.map((l: any) => l.type));
  for (const t of ['SHARES', 'LOAN', 'SHAREOUT', 'FEE']) assert.ok(types.has(t), `mstari wa ${t}`);
});
