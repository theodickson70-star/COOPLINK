// COOPLINK VIKUNDI (v2.11): Owner anafungua kikundi, wanachama wanalipa ada ya usajili na michango kwa simu (TeePay ya kuigiza),
// viongozi wanaomba na kuidhinisha msaada, CoopLink inatuma fedha kwa kumbukumbu ya muamala. Hakuna pesa halisi wala mtandao wa nje.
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
after(async () => { server.close(); mockServer.close(); for (const k of ['TEEPAY_API_KEY', 'TEEPAY_WEBHOOK_SECRET', 'TEEPAY_BASE_URL']) delete process.env[k]; await pool.end(); });

test('Owner anafungua kikundi na viongozi; viongozi wanapata PIN kwa SMS', async () => {
  const bad = await call('POST', '/api/v1/owner/vikundi', owner, { name: 'Familia ya Mzee Juma', type: 'FRIENDS_FAMILY', leaders: { MWENYEKITI: { name: 'Juma', phone: loc(L.MWENYEKITI) }, MWEKA_HAZINA: { name: 'Asha Juma', phone: loc(L.MWEKA_HAZINA) } } });
  assert.equal(bad.status, 400, 'viongozi watatu (Katibu pia) ni lazima');
  const one = await call('POST', '/api/v1/owner/vikundi', owner, { name: 'Familia ya Mzee Juma', type: 'FRIENDS_FAMILY', leaders: { MWENYEKITI: { name: 'Juma', phone: loc(L.MWENYEKITI) }, KATIBU: { name: 'Neema Ali', phone: loc(L.KATIBU) }, MWEKA_HAZINA: { name: 'Asha Juma', phone: loc(L.MWEKA_HAZINA) } } });
  assert.equal(one.status, 400, 'huduma ya majina ikiwa haipo, jina kamili linaandikwa');
  const dup = await call('POST', '/api/v1/owner/vikundi', owner, { name: 'X', type: 'FRIENDS_FAMILY', leaders: { MWENYEKITI: { name: 'Juma Ali', phone: loc(L.MWENYEKITI) }, KATIBU: { name: 'Neema Ali', phone: loc(L.KATIBU) }, MWEKA_HAZINA: { name: 'Asha Juma', phone: loc(L.MWENYEKITI) } } });
  assert.equal(dup.status, 400, 'kila kiongozi na simu yake');
  // mfanyakazi wa CoopLink anayesimamia vikundi (na mmoja asiye na ruhusa hiyo)
  const fin = ph(), tech = ph();
  await db.execute(sql`insert into users (full_name, phone, role, password_hash, must_change_password) values ('Fedha Vikundi', ${fin}, 'FINANCE_MANAGER', ${await hashPassword('Staff12345')}, false)`);
  await db.execute(sql`insert into users (full_name, phone, role, password_hash, must_change_password) values ('Tech Vikundi', ${tech}, 'TECH_SUPPORT', ${await hashPassword('Staff12345')}, false)`);
  const r = await call('POST', '/api/v1/owner/vikundi', owner, {
    name: `Familia ya Mzee Juma ${RUN}`, type: 'FRIENDS_FAMILY', contributionAmount: 10000, contributionFrequency: 'MONTHLY', approvalsRequired: 1,
    leaders: { MWENYEKITI: { name: 'Juma Ali', phone: loc(L.MWENYEKITI) }, KATIBU: { name: 'Neema Ali', phone: loc(L.KATIBU) }, MWEKA_HAZINA: { name: 'Asha Juma', phone: loc(L.MWEKA_HAZINA) } },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  groupId = r.body.group.id;
  assert.match(r.body.group.code, /^VK-\d{4}$/);
  assert.equal(r.body.group.joinFee, '1240.00', 'ada ya usajili kutoka mipangilio (1240)');
  assert.equal(r.body.delivery.length, 3);
  // wafanyakazi wa CoopLink wenye ruhusa ya vikundi wanapata SMS ya kikundi kipya (sender COOPLINK); aliyesajili hapati
  const st = (await db.execute<{ phone: string; message: string; sender_id: string | null }>(sql`select phone, message, sender_id from sms_logs where kind = 'STAFF_ALERT' and reference_id = ${groupId}`)).rows;
  assert.ok(st.some((x) => x.phone === fin), 'Finance Manager anajulishwa');
  assert.ok(!st.some((x) => x.phone === tech), 'asiye na ruhusa ya vikundi hajulishwi');
  assert.ok(!st.some((x) => x.phone === ownerPhone), 'aliyesajili hajulishwi');
  assert.match(st[0].message, /Kikundi kipya VK-\d{4} "Familia ya Mzee Juma .*" kimesajiliwa na Owner\. Mwenyekiti: Juma Ali 07\d{8}\./);
  assert.ok(r.body.delivery.every((d: any) => d.status === 'SENT' && d.pin === null), 'PIN inatumwa kwa SMS tu, Owner haioni');
  const d = await call('GET', `/api/v1/owner/vikundi/${groupId}`, owner);
  assert.equal(d.body.members.length, 3);
  assert.ok(d.body.members.every((m: any) => m.status === 'PENDING_FEE'));
  // PIN haionekani kwenye kumbukumbu za SMS
  const logged = (await db.execute<{ text: string }>(sql`select message as text from sms_logs where phone = ${L.MWENYEKITI} order by created_at desc limit 1`)).rows[0];
  assert.ok(logged, 'SMS imeandikwa kwenye kumbukumbu');
  assert.ok(!/PIN \d{4}/.test(logged.text), 'PIN imefichwa kwenye kumbukumbu');
  assert.ok(logged.text.startsWith(`Familia ya Mzee Juma`), 'SMS inaanza na jina la kikundi');
  assert.match(logged.text, /umesajiliwa mwanachama VK-\d{4}-01/);
  assert.ok(logged.text.length <= 160, `SMS moja (herufi ${logged.text.length})`);
});

test('Kuingia: PIN ya SMS lazima ibadilishwe; PIN dhaifu inakataliwa', async () => {
  const pin = (await smsPin(L.MWENYEKITI))!;
  const w = await call('POST', '/api/v1/vikundi/login', undefined, { phone: loc(L.MWENYEKITI), pin: pin === '9999' ? '9998' : '9999' });
  assert.equal(w.status, 401);
  const l = await call('POST', '/api/v1/vikundi/login', undefined, { phone: loc(L.MWENYEKITI), pin });
  assert.equal(l.status, 200);
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}`, l.body.token)).status, 403, 'PIN_CHANGE_REQUIRED');
  assert.equal((await call('POST', '/api/v1/vikundi/change-pin', l.body.token, { currentPin: pin, newPin: '1234' })).status, 400, 'PIN dhaifu');
  chair = (await call('POST', '/api/v1/vikundi/change-pin', l.body.token, { currentPin: pin, newPin: '2580' })).body.token;
  treasurer = await vkLogin(L.MWEKA_HAZINA, '3691');
  secretary = await vkLogin(L.KATIBU, '7413');
  const me = await call('GET', '/api/v1/vikundi/me', chair);
  assert.equal(me.body.groups.length, 1);
  assert.equal(me.body.groups[0].role, 'MWENYEKITI');
  // token ya kikundi haikubaliwi upande wa watumishi
  assert.equal((await call('GET', '/api/v1/auth/me', chair)).status, 401);
});

test('Ada ya usajili (TSh 1,240) inawasha uanachama; haiingii kwenye salio la kikundi', async () => {
  const early = await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, chair, { kind: 'CONTRIBUTION', amount: 5000 });
  assert.equal(early.status, 400, 'mchango kabla ya ada ya usajili unakataliwa');
  const p = await payAndConfirm(chair, groupId, { kind: 'JOIN_FEE' }, 'webhook');
  assert.equal(p.amount, '1240.00');
  // webhook ileile mara ya pili haiandiki risiti nyingine
  const n = (await db.execute<{ n: number }>(sql`select count(*)::int as n from vikundi_payments where group_id = ${groupId} and status = 'SUCCEEDED'`)).rows[0].n;
  assert.equal(n, 1);
  await payAndConfirm(treasurer, groupId, { kind: 'JOIN_FEE' });
  await payAndConfirm(secretary, groupId, { kind: 'JOIN_FEE' });
  const g = await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair);
  assert.equal(g.body.me.status, 'ACTIVE');
  assert.equal(g.body.balance.balance, '0.00', 'ada ya usajili ni mapato ya CoopLink, si ya kikundi');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, chair, { kind: 'JOIN_FEE' })).status, 409, 'haiwezi kulipwa mara mbili');
  await flushSms();
  assert.ok(dryOutbox.some((x) => x.phone === L.MWENYEKITI && /ada TSh 1,240 imelipwa, risiti VKR-/.test(x.text)), 'risiti ya SMS');
});

test('Kiongozi anaongeza mwanachama; michango inaonekana kwa wote (simu imefichwa kwa wasio viongozi)', async () => {
  const mPhone = ph();
  const add = await call('POST', `/api/v1/vikundi/groups/${groupId}/members`, chair, { name: 'Rehema Juma', phone: loc(mPhone) });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members`, chair, { name: 'Rehema Juma', phone: loc(mPhone) })).status, 409, 'hayupo mara mbili');
  member = await vkLogin(mPhone, '4826');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members`, member, { name: 'Mtu Mwingine', phone: loc(ph()) })).status, 403, 'mwanachama si kiongozi');
  await payAndConfirm(member, groupId, { kind: 'JOIN_FEE' });
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, member, { kind: 'CONTRIBUTION', amount: 300 })).status, 400, 'kiwango cha chini');
  await payAndConfirm(member, groupId, { kind: 'CONTRIBUTION', amount: 10000 });
  await payAndConfirm(chair, groupId, { kind: 'CONTRIBUTION', amount: 5000 }, 'webhook');
  const g = await call('GET', `/api/v1/vikundi/groups/${groupId}`, member);
  assert.equal(g.body.balance.collected, '15000.00');
  assert.equal(g.body.balance.balance, '15000.00');
  const mine = g.body.members.find((x: any) => x.name === 'Rehema Juma');
  assert.equal(mine.total, '10000.00');
  assert.equal(g.body.myStats.month, '10000.00', 'mchango wa mwezi huu');
  assert.equal(g.body.myStats.total, '10000.00', 'jumla tangu ajiunge');
  assert.ok(g.body.me.joinedAt, 'tarehe ya kujiunga');
  assert.ok(g.body.members.every((x: any) => x.phone.includes('•••')), 'mwanachama haoni simu kamili za wengine');
  const asChair = await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair);
  assert.ok(asChair.body.members.some((x: any) => x.phone === loc(mPhone)), 'kiongozi anaona simu');
  // malipo yaliyoshindwa hayarekodiwi
  const f = await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, member, { kind: 'CONTRIBUTION', amount: 2000 });
  finish('200000', 'failed');
  assert.equal((await call('GET', `/api/v1/vikundi/payments/${f.body.payment.id}`, member)).body.payment.status, 'FAILED');
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}`, member)).body.balance.collected, '15000.00');
});

test('Msaada (Friends & Family): Katibu anaomba -> Mweka hazina -> wajumbe wote SMS -> Mwenyekiti -> CoopLink', async () => {
  const body = { category: 'UGONJWA', beneficiaryName: 'Rehema Juma', payoutPhone: '0712000111', amount: 6000, reason: 'Matibabu ya hospitali ya wilaya', pin: '7413' };
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, secretary, { ...body, pin: undefined })).status, 400, 'ombi linathibitishwa kwa PIN');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, secretary, { ...body, pin: '1111' })).status, 400, 'PIN si sahihi');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, member, body)).status, 403, 'mwanachama wa kawaida haombi');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, chair, { ...body, pin: '2580' })).status, 403, 'ombi linaanzishwa na Katibu');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, secretary, { ...body, amount: 20000 })).status, 400, 'haizidi salio');
  const r = await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, secretary, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.expense.id;
  await flushSms();
  const toHz = (await db.execute<{ phone: string }>(sql`select phone from sms_logs where kind = 'VIKUNDI_EXPENSE' and reference_id = ${id} and message like '%linasubiri uamuzi wako%'`)).rows.map((x) => x.phone);
  assert.deepEqual(toHz, [L.MWEKA_HAZINA], 'hatua ya 2: Mweka hazina anajulishwa');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, secretary, { ...body, amount: 10000 })).status, 400, 'maombi yanayosubiri yanahesabiwa');
  assert.equal((await call('POST', `/api/v1/vikundi/expenses/${id}/decide`, secretary, { decision: 'APPROVE', pin: '7413' })).status, 409, 'aliyeomba ameshaidhinisha kwa PIN');
  assert.equal((await call('POST', `/api/v1/vikundi/expenses/${id}/decide`, chair, { decision: 'APPROVE', pin: '2580' })).status, 403, 'Mwenyekiti anasubiri Mweka hazina kwanza');
  assert.equal((await call('POST', `/api/v1/vikundi/expenses/${id}/decide`, treasurer, { decision: 'APPROVE', pin: '0000' })).status, 400, 'PIN si sahihi');
  assert.equal((await call('POST', `/api/v1/vikundi/expenses/${id}/decide`, member, { decision: 'APPROVE', pin: '4826' })).status, 403, 'si kiongozi');
  const a = await call('POST', `/api/v1/vikundi/expenses/${id}/decide`, treasurer, { decision: 'APPROVE', pin: '3691', note: 'Nimeona cheti cha hospitali' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.expense.status, 'PENDING_APPROVAL', 'sasa liko kwa Mwenyekiti');
  await flushSms();
  const step = (await db.execute<{ n: number }>(sql`select count(distinct phone)::int as n from sms_logs where kind = 'VIKUNDI_EXPENSE' and reference_id = ${id} and message like '%Mweka hazina ameidhinisha%Sasa linasubiri Mwenyekiti%'`)).rows[0].n;
  assert.equal(step, 4, 'hatua ya 3: wajumbe wote wanajulishwa');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/expenses/${id}/paid`, owner, { method: 'MOBILE_MONEY', reference: 'QK7X1ABC9', confirmPassword: 'OwnerPass2026' })).status, 409, 'Mwenyekiti bado hajaidhinisha');
  const a3 = await call('POST', `/api/v1/vikundi/expenses/${id}/decide`, chair, { decision: 'APPROVE', pin: '2580' });
  assert.equal(a3.body.expense.status, 'APPROVED', 'hatua ya 4: Mwenyekiti amepitisha');
  const ap = (await db.execute<{ n: number }>(sql`select count(distinct phone)::int as n from sms_logs where kind = 'VIKUNDI_EXPENSE' and message like '%limeidhinishwa na viongozi%' and reference_id = ${id}`)).rows[0].n;
  assert.equal(ap, 4, 'wanachama wote hai wanajulishwa ombi likiidhinishwa');
  let g = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body;
  assert.equal(g.balance.available, '9000.00', 'kiasi kilichoidhinishwa kimehifadhiwa');
  assert.equal(g.balance.balance, '15000.00', 'bado hakijatoka');
  // Owner
  const q = await call('GET', '/api/v1/owner/vikundi/payouts', owner);
  assert.ok(q.body.queue.some((x: any) => x.id === id));
  assert.equal((await call('POST', `/api/v1/owner/vikundi/expenses/${id}/paid`, owner, { method: 'MOBILE_MONEY', reference: '' , confirmPassword: 'OwnerPass2026' })).status, 400, 'kumbukumbu ya muamala ni lazima');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/expenses/${id}/paid`, owner, { method: 'MOBILE_MONEY', reference: 'QK7X1ABC9' })).status, 403, 'nenosiri linahitajika');
  const p = await call('POST', `/api/v1/owner/vikundi/expenses/${id}/paid`, owner, { method: 'MOBILE_MONEY', reference: 'QK7X1ABC9', confirmPassword: 'OwnerPass2026' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal((await call('POST', `/api/v1/owner/vikundi/expenses/${id}/paid`, owner, { method: 'MOBILE_MONEY', reference: 'QK7X1ABC9', confirmPassword: 'OwnerPass2026' })).status, 409, 'halilipwi mara mbili');
  g = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, member)).body;
  assert.equal(g.balance.paid, '6000.00');
  assert.equal(g.balance.balance, '9000.00');
  assert.equal(g.expenses[0].paidRef, 'QK7X1ABC9');
  // makato ya kutuma (TeePay) yakibebwa na kikundi yanapunguza salio la kikundi
  const [po] = (await db.execute<{ id: string }>(sql`insert into vikundi_payouts (group_id, purpose, ref_id, name, phone, amount, fee, total, fee_from, idempotency_key, status)
    values (${groupId}, 'EXPENSE', ${id}, 'Rehema Juma', '255712000111', 6000, 500, 6500, 'GROUP', ${'t_' + RUN}, 'SUCCEEDED') returning id`)).rows;
  const gf = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, member)).body;
  assert.equal(gf.balance.fees, '500.00');
  assert.equal(gf.balance.balance, '8500.00', 'salio linapungua kwa makato');
  assert.equal(gf.expenses.find((x: any) => x.id === id).fee, '500.00', 'wajumbe wanaona makato');
  await db.execute(sql`delete from vikundi_payouts where id = ${po.id}`);
  // (taarifa ya kawaida: inaweza kusubiri saa za utulivu za usiku — inaangaliwa kwenye foleni ya SMS)
  const q2 = (await db.execute<{ n: number }>(sql`select count(distinct phone)::int as n from sms_logs where kind = 'VIKUNDI_EXPENSE' and message like '%zimetolewa kwa Rehema Juma%' and message like '%Salio la kikundi sasa: TSh 9,000%' and length(message) <= 160`)).rows[0].n;
  assert.equal(q2, 4, 'wanachama wote hai (4) wanajulishwa');
  // kukataa
  const r2 = await call('POST', `/api/v1/vikundi/groups/${groupId}/expenses`, secretary, { ...body, amount: 2000, category: 'DHARURA' });
  const k = await call('POST', `/api/v1/vikundi/expenses/${r2.body.expense.id}/decide`, treasurer, { decision: 'REJECT', pin: '3691', note: 'Hakuna ushahidi' });
  assert.equal(k.body.expense.status, 'REJECTED', 'Mweka hazina akikataa, ombi linakufa');
  await flushSms();
  const rj = (await db.execute<{ n: number }>(sql`select count(distinct phone)::int as n from sms_logs where kind = 'VIKUNDI_EXPENSE' and reference_id = ${r2.body.expense.id} and message like '%Mweka hazina amekataa%'`)).rows[0].n;
  assert.equal(rj, 4, 'wajumbe wote wanajulishwa kukataliwa');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/expenses/${r2.body.expense.id}/paid`, owner, { method: 'CASH', reference: 'X12345', confirmPassword: 'OwnerPass2026' })).status, 409, 'lililokataliwa halilipwi');
});

test('Owner: muhtasari, kusimamisha kikundi, ada ya usajili kwenye mipangilio', async () => {
  const l = await call('GET', '/api/v1/owner/vikundi', owner);
  const row = l.body.groups.find((x: any) => x.id === groupId);
  assert.equal(row.active, 4);
  assert.equal(row.collected, '15000.00');
  assert.equal(row.paidOut, '6000.00');
  assert.ok(Number(l.body.totals.joinFees) >= 4960, 'ada za usajili ni mapato ya CoopLink');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/${groupId}/status`, owner, { status: 'SUSPENDED', reason: 'Uchunguzi wa malalamiko' })).status, 200);
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, member, { kind: 'CONTRIBUTION', amount: 1000 })).status, 400, 'kikundi kimesimamishwa');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/${groupId}/status`, owner, { status: 'ACTIVE', reason: 'Uchunguzi umekamilika' })).status, 200);
  assert.equal((await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 300, confirmPassword: 'OwnerPass2026' })).status, 400, 'chini ya TSh 500');
  assert.equal((await call('PUT', '/api/v1/owner/vikundi/settings', owner, { joinFee: 1240, confirmPassword: 'OwnerPass2026' })).status, 200);
  // hali ya SMS ya kuingia inaonekana kwa Owner; PIN mpya kwa SMS au kwenye skrini (kwa nenosiri)
  const det = (await call('GET', `/api/v1/owner/vikundi/${groupId}`, owner)).body;
  const sec = det.members.find((x: any) => x.role === 'KATIBU');
  assert.equal(sec.accessSms?.status, 'SENT', 'hali ya SMS ya uanachama inaonekana');
  const rs = await call('POST', `/api/v1/owner/vikundi/members/${sec.id}/resend`, owner, { mode: 'SMS' });
  assert.equal(rs.status, 200, JSON.stringify(rs.body));
  assert.equal(rs.body.delivery.status, 'SENT');
  assert.equal(rs.body.delivery.pin, null, 'SMS ikitumwa, Owner haoni PIN');
  const newPin = (await smsPin(L.KATIBU))!;
  assert.equal((await call('POST', '/api/v1/vikundi/login', undefined, { phone: loc(L.KATIBU), pin: newPin })).body.mustChange, true, 'PIN mpya inafanya kazi');
  assert.equal((await call('POST', `/api/v1/owner/vikundi/members/${sec.id}/resend`, owner, { mode: 'SCREEN' })).status, 403, 'kuonyesha PIN kunahitaji nenosiri');
  const sc = await call('POST', `/api/v1/owner/vikundi/members/${sec.id}/resend`, owner, { mode: 'SCREEN', confirmPassword: 'OwnerPass2026' });
  assert.match(sc.body.delivery.pin, /^\d{4}$/);
  assert.equal((await call('POST', '/api/v1/vikundi/login', undefined, { phone: loc(L.KATIBU), pin: sc.body.delivery.pin })).status, 200);
  // kiongozi anamtumia mwanachama PIN upya (si yeye mwenyewe)
  const mem = det.members.find((x: any) => x.role === 'MWANACHAMA');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${sec.id}/resend`, member)).status, 403, 'mwanachama wa kawaida hawezi');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${mem.id}/resend`, chair)).body.delivery.status, 'SENT');
  assert.equal((await call('GET', '/api/v1/vikundi/me', member)).status, 401, 'PIN mpya inafuta vikao vya zamani');
  // AstraCall inakataa ujumbe zaidi ya herufi 160: SMS zote za vikundi ni moja moja
  const long = (await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind like 'VIKUNDI_%' and length(message) > 160`)).rows[0].n;
  assert.equal(long, 0, 'SMS zote za vikundi <= herufi 160');
  const parts = splitSms('neno '.repeat(70).trim());
  assert.ok(parts.length === 3 && parts.every((x) => x.length <= 160) && parts[2].endsWith('(3/3)'), 'ujumbe mrefu unagawanywa');
  // PIN mpya kwa SMS (jibu ni lilelile hata namba isipokuwepo)
  const f1 = await call('POST', '/api/v1/vikundi/forgot-pin', undefined, { phone: loc(L.KATIBU) });
  const f2 = await call('POST', '/api/v1/vikundi/forgot-pin', undefined, { phone: loc(ph()) });
  assert.equal(f1.body.message, f2.body.message);
});

test('Mwenyekiti anamlipia mwanachama ada ya usajili na mchango; wengine hawawezi', async () => {
  const p = ph();
  const add = await call('POST', `/api/v1/vikundi/groups/${groupId}/members`, chair, { name: 'Zawadi Hamisi', phone: loc(p) });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const mid = add.body.member.id;
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, treasurer, { kind: 'JOIN_FEE', forMemberId: mid })).status, 403, 'Mwenyekiti tu');
  const fee = await payAndConfirm(chair, groupId, { kind: 'JOIN_FEE', forMemberId: mid });
  assert.equal(fee.kind, 'JOIN_FEE');
  const row = (await db.execute<{ status: string; member_id: string; created_by_member_id: string; payer_name: string }>(sql`select m.status, v.member_id, v.created_by_member_id, v.payer_name from vikundi_payments v join vikundi_members m on m.id = v.member_id where v.id = ${fee.id}`)).rows[0];
  assert.equal(row.status, 'ACTIVE', 'uanachama umewashwa');
  assert.equal(row.member_id, mid, 'malipo ni ya mwanachama');
  assert.notEqual(row.created_by_member_id, mid, 'yameanzishwa na Mwenyekiti');
  const c = await payAndConfirm(chair, groupId, { kind: 'CONTRIBUTION', amount: 3000, forMemberId: mid });
  const g = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body;
  assert.equal(g.members.find((x: any) => x.id === mid).total, '3000.00', 'mchango unahesabiwa kwa mwanachama');
  await flushSms();
  const sms = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_RECEIPT' and reference_id = ${c.id}`)).rows[0];
  assert.match(sms.message, /mchango TSh 3,000 umelipwa na \w+/, 'mwanachama anajulishwa nani amelipa');
  assert.ok(sms.message.length <= 160);
  // viongozi wanajulishwa malipo (isipokuwa Mwenyekiti aliyelipa)
  const al = (await db.execute<{ phone: string; message: string }>(sql`select phone, message from sms_logs where kind = 'VIKUNDI_PAY_ALERT' and reference_id = ${fee.id}`)).rows;
  assert.deepEqual(al.map((x) => x.phone).sort(), [L.KATIBU, L.MWEKA_HAZINA].sort(), 'ada: Katibu na Mweka hazina wanapata SMS');
  assert.match(al[0].message, /Zawadi Hamisi \(VK-\d{4}-\d{2}\) amelipa ada ya usajili TSh 1,240/);
  // mchango: wanachama WOTE hai wanajulishwa (isipokuwa aliyelipiwa na Mwenyekiti aliyelipa); viongozi hawapati SMS ya pili
  const all = (await db.execute<{ phone: string; message: string }>(sql`select phone, message from sms_logs where kind = 'VIKUNDI_CONTRIB_ALL' and reference_id = ${c.id}`)).rows;
  const active = (await db.execute<{ phone: string }>(sql`select p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id where m.group_id = ${groupId} and m.status = 'ACTIVE'`)).rows.map((x) => x.phone);
  assert.deepEqual(all.map((x) => x.phone).sort(), active.filter((x) => x !== p && x !== L.MWENYEKITI).sort(), 'wanachama wote hai');
  assert.match(all[0].message, /Zawadi Hamisi \(VK-\d{4}-\d{2}\) amechangia TSh 3,000 na \w+\. Salio la kikundi sasa/);
  assert.ok(all[0].message.length <= 160);
  assert.equal((await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind = 'VIKUNDI_PAY_ALERT' and reference_id = ${c.id}`)).rows[0].n, 0, 'hakuna SMS mbili kwa viongozi');

  // Ripoti ya Mwenyekiti: waliosajiliwa, waliolipa ada, wanaodaiwa
  const pend = await call('POST', `/api/v1/vikundi/groups/${groupId}/members`, chair, { name: 'Musa Haji', phone: loc(ph()) });
  assert.equal(pend.status, 201);
  // mwanachama mpya: wanachama wote hai wanajulishwa
  const nm = (await db.execute<{ phone: string; message: string }>(sql`select phone, message from sms_logs where kind = 'VIKUNDI_NEW_MEMBER' and reference_id = ${pend.body.member.id}`)).rows;
  assert.equal(nm.length, active.length, 'kila mwanachama hai anapata SMS ya mwanachama mpya');
  assert.match(nm[0].message, /Mwanachama mpya: Musa Haji \(VK-\d{4}-\d{2}\) amesajiliwa/);
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/report`, treasurer)).status, 403, 'Mwenyekiti tu');
  const rep = await call('GET', `/api/v1/vikundi/groups/${groupId}/report`, chair);
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  const z = rep.body.members.find((x: any) => x.id === mid);
  assert.equal(z.feeReceipt, fee.receiptNo, 'risiti ya ada');
  assert.equal(z.contribOwed, '7000.00', 'mwezi huu: 10,000 - 3,000');
  const mu = rep.body.members.find((x: any) => x.id === pend.body.member.id);
  assert.equal(mu.feeOwed, '1240.00', 'hajalipa ada');
  assert.equal(mu.owed, '1240.00', 'hadaiwi michango kabla ya kulipa ada');
  assert.ok(rep.body.summary.feeUnpaid >= 1 && rep.body.summary.registered === rep.body.members.filter((x: any) => x.status !== 'LEFT').length);
  assert.ok(!rep.body.members.some((x: any) => /^255/.test(x.phone)), 'simu kwa muundo wa 07..');
  // michango ya mwezi
  const mr = rep.body.monthlyReport;
  assert.match(mr.month, /^\d{4}-\d{2}$/);
  assert.equal(mr.months.length, 6);
  const zp = mr.payments.find((x: any) => x.memberId === mid);
  assert.equal(zp.amount, '3000.00');
  assert.equal(zp.byOther, true, 'alilipiwa na Mwenyekiti');
  assert.ok(mr.grid.some((x: any) => x.memberId === mid && x.month === mr.month && x.amount === '3000.00'));
  const old = await call('GET', `/api/v1/vikundi/groups/${groupId}/report?month=2020-01`, chair);
  assert.equal(old.body.monthlyReport.payments.length, 0, 'mwezi usio na michango');
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/report?month=2020-13`, chair)).status, 400);
  // Owner anaona hali ya SMS: risiti ya kila malipo na aina zilizozimwa
  const od = (await call('GET', `/api/v1/owner/vikundi/${groupId}`, owner)).body;
  assert.ok(od.payments.find((x: any) => x.id === c.id).receiptSms, 'SMS ya risiti imerekodiwa');
  assert.ok(od.smsHealth.mainSwitch && Array.isArray(od.smsHealth.disabled));
  const off = await call('PUT', '/api/v1/owner/sms/events', owner, { events: { VIKUNDI_CONTRIB_ALL: false }, confirmPassword: 'OwnerPass2026' });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const od2 = (await call('GET', `/api/v1/owner/vikundi/${groupId}`, owner)).body;
  assert.ok(od2.smsHealth.disabled.some((x: any) => x.kind === 'VIKUNDI_CONTRIB_ALL'), 'aina iliyozimwa inaonyeshwa');
  assert.equal((await call('PUT', '/api/v1/owner/sms/events', owner, { events: { VIKUNDI_CONTRIB_ALL: true }, confirmPassword: 'OwnerPass2026' })).status, 200);
  // SMS iliyoshindwa (mf. ndefu kuliko herufi 160 kabla ya marekebisho) inatumwa tena, ikigawanywa
  const longText = `Kikundi: ${'ujumbe mrefu '.repeat(20)}`.trim();
  const [fl] = (await db.execute<{ id: string }>(sql`insert into sms_logs (phone, message, status, kind, error, segments, attempts, reference_type, reference_id)
    values (${L.KATIBU}, ${longText}, 'FAILED', 'VIKUNDI_RECEIPT', 'invalid_message: The message must contain 1 to 160 characters. (HTTP 422)', 2, 2, 'VikundiPayment', ${c.id}) returning id`)).rows;
  const hb = (await call('GET', `/api/v1/owner/vikundi/${groupId}`, owner)).body.smsHealth;
  assert.ok(hb.retryable >= 1 && hb.errors.some((e: any) => /160 characters/.test(e.error)));
  const rt = await call('POST', '/api/v1/owner/vikundi/sms/retry', owner);
  assert.ok(rt.body.requeued >= 1);
  await flushSms();
  const after = (await db.execute<{ status: string }>(sql`select status from sms_logs where id = ${fl.id}`)).rows[0];
  assert.equal(after.status, 'SENT', 'imetumwa tena');
  assert.equal(splitSms(longText).length, 2, 'kwa AstraCall halisi inagawanywa sehemu mbili');
});

test('Faini: Mwenyekiti anaweka kanuni, anawatoza waliochelewa, anafuta; mwanachama analipa faini', async () => {
  const d0 = new Date(Date.now() + 3 * 3600_000); d0.setUTCDate(1); d0.setUTCMonth(d0.getUTCMonth() - 1);
  const prev = d0.toISOString().slice(0, 7);
  // wanachama walijiunga kabla ya mwezi uliopita (ili wahesabiwe kwenye mwezi huo)
  await db.execute(sql`update vikundi_members set joined_at = now() - interval '75 days' where group_id = ${groupId} and status = 'ACTIVE'`);
  assert.equal((await call('PUT', `/api/v1/vikundi/groups/${groupId}/fine-rule`, treasurer, { dueDay: 28, amount: 2000, pin: '3691' })).status, 403, 'Mwenyekiti tu');
  assert.equal((await call('PUT', `/api/v1/vikundi/groups/${groupId}/fine-rule`, chair, { dueDay: 28, amount: 2000, pin: '1111' })).status, 400, 'PIN si sahihi');
  assert.equal((await call('PUT', `/api/v1/vikundi/groups/${groupId}/fine-rule`, chair, { dueDay: 31, amount: 2000, pin: '2580' })).status, 400, 'tarehe 1-28');
  const rule = await call('PUT', `/api/v1/vikundi/groups/${groupId}/fine-rule`, chair, { dueDay: 28, amount: 2000, pin: '2580' });
  assert.equal(rule.status, 200, JSON.stringify(rule.body));
  await flushSms();
  const ann = (await db.execute<{ n: number; m: string }>(sql`select count(*)::int as n, max(message) as m from sms_logs where kind = 'VIKUNDI_FINE' and reference_id = ${groupId}`)).rows[0];
  assert.ok(ann.n >= 3 && /mchango wa kila mwezi ulipwe kufikia tarehe 28/.test(ann.m), 'wanachama wanajulishwa kanuni');

  const lf = await call('GET', `/api/v1/vikundi/groups/${groupId}/fines?period=${prev}`, chair);
  assert.equal(lf.status, 200, JSON.stringify(lf.body));
  assert.equal(lf.body.passed, true);
  const rep = (await call('GET', `/api/v1/vikundi/groups/${groupId}/report`, chair)).body;
  const zaw = rep.members.find((x: any) => x.name === 'Zawadi Hamisi');
  const tre = rep.members.find((x: any) => x.role === 'MWEKA_HAZINA');
  assert.ok(lf.body.late.some((x: any) => x.id === zaw.id), 'aliyechelewa anaonekana');
  const cur = (await call('GET', `/api/v1/vikundi/groups/${groupId}/fines`, chair)).body;
  if (new Date(Date.now() + 3 * 3600_000).getUTCDate() < 28) {
    assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/fines`, chair, { period: cur.period, memberIds: [zaw.id], pin: '2580' })).status, 400, 'tarehe ya mwisho bado (tarehe 28 ya mwezi huu)');
  }

  const im = await call('POST', `/api/v1/vikundi/groups/${groupId}/fines`, chair, { period: prev, memberIds: [zaw.id, tre.id], pin: '2580' });
  assert.equal(im.status, 201, JSON.stringify(im.body));
  assert.equal(im.body.created, 2);
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/fines`, chair, { period: prev, memberIds: [zaw.id], pin: '2580' })).status, 400, 'faini moja kwa mwezi');
  const lf2 = (await call('GET', `/api/v1/vikundi/groups/${groupId}/fines?period=${prev}`, chair)).body;
  const zf = lf2.fines.find((f: any) => f.name === 'Zawadi Hamisi');
  const tf = lf2.fines.find((f: any) => f.memberNo === tre.memberNo);
  assert.equal(zf.amount, '2000.00');
  assert.equal(lf2.totals.unpaid, '4000.00');
  await flushSms();
  const fs = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_FINE' and reference_id = ${zf.id}`)).rows[0];
  assert.match(fs.message, /umetozwa faini TSh 2,000 kwa kuchelewa mchango wa/);
  assert.ok(fs.message.length <= 160);
  // Mweka hazina anaona faini yake kwenye portal
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}`, treasurer)).body.myFines[0].amount, '2000.00');
  // Mwenyekiti anafuta faini ya Mweka hazina; haiwezi kulipwa tena
  assert.equal((await call('POST', `/api/v1/vikundi/fines/${tf.id}/waive`, chair, { reason: 'x', pin: '2580' })).status, 400, 'sababu inahitajika');
  assert.equal((await call('POST', `/api/v1/vikundi/fines/${tf.id}/waive`, chair, { reason: 'Alikuwa hospitali', pin: '2580' })).body.fine.status, 'WAIVED');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, treasurer, { kind: 'FINE', fineId: tf.id })).status, 409, 'faini iliyofutwa');
  // Mwenyekiti anamlipia Zawadi faini; salio la kikundi linaongezeka
  const before = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body.balance;
  const fp = await payAndConfirm(chair, groupId, { kind: 'FINE', forMemberId: zaw.id, fineId: zf.id });
  assert.equal(fp.kind, 'FINE');
  const st = (await db.execute<{ status: string; paid_payment_id: string }>(sql`select status, paid_payment_id from vikundi_fines where id = ${zf.id}`)).rows[0];
  assert.equal(st.status, 'PAID');
  assert.equal(st.paid_payment_id, fp.id);
  const after = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body.balance;
  assert.equal(Number(after.balance) - Number(before.balance), 2000, 'faini ni fedha za kikundi');
  assert.equal(Number(after.fines) - Number(before.fines), 2000);
  await flushSms();
  const rc = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_RECEIPT' and reference_id = ${fp.id}`)).rows[0];
  assert.match(rc.message, /faini TSh 2,000 ya \w+ \d{4} imelipwa na \w+, risiti VKR-/);
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/pay`, chair, { kind: 'FINE', forMemberId: zaw.id, fineId: zf.id })).status, 409, 'imeshalipwa');
});

test('v2.18 Namba ya kikundi: taarifa za umma (bila fedha), ombi la kujiunga, viongozi wanaidhinisha', async () => {
  const g = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body;
  assert.match(g.group.accountNo, /^1148\d{3}$/, 'akaunti namba rahisi: 1148001, 1148002, ...');
  assert.equal(Number(g.group.accountNo) - 1148000, Number(g.group.code.replace(/\D/g, '')));
  const acc = g.group.accountNo.replace(/\s/g, '');
  const pub = await call('GET', `/api/v1/vikundi/public/groups/${acc}`);
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.group.name, g.group.name);
  assert.ok(pub.body.group.members.active >= 3);
  assert.ok(!/balance|collected|phone/i.test(JSON.stringify(pub.body)), 'hakuna fedha wala simu kwa umma');
  assert.equal((await call('GET', `/api/v1/vikundi/public/groups/1148000`)).status, 400, 'namba si sahihi');
  assert.equal((await call('GET', `/api/v1/vikundi/public/groups/1148999`)).status, 404, 'hakuna kikundi');
  // jina linatokea lenyewe (huduma ya majina imezimwa kwenye majaribio -> mwombaji anaandika)
  const nm = await call('GET', `/api/v1/vikundi/public/groups/${acc}/name?phone=0712345678`);
  assert.equal(nm.status, 200, JSON.stringify(nm.body));
  assert.ok(['DISABLED', 'UNAVAILABLE', 'FOUND'].includes(nm.body.status));

  const newPh = ph();
  assert.equal((await call('POST', `/api/v1/vikundi/public/groups/${acc}/join`, undefined, { phone: loc(newPh), name: 'Rehema' })).status, 400, 'jina kamili');
  const j = await call('POST', `/api/v1/vikundi/public/groups/${acc}/join`, undefined, { phone: loc(newPh), name: 'Rehema Juma' });
  assert.equal(j.status, 201, JSON.stringify(j.body));
  assert.equal((await call('POST', `/api/v1/vikundi/public/groups/${acc}/join`, undefined, { phone: loc(newPh), name: 'Rehema Juma' })).status, 200, 'ombi moja tu');
  assert.equal((await call('POST', `/api/v1/vikundi/public/groups/${acc}/join`, undefined, { phone: loc(L.KATIBU), name: 'Neema Ali' })).status, 409, 'tayari ni mwanachama');
  await flushSms();
  assert.ok((await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind = 'VIKUNDI_JOIN_REQUEST'`)).rows[0].n >= 1, 'Mwenyekiti anajulishwa');

  const gc = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body;
  const reqs = gc.joinRequests;
  assert.equal(reqs.length, 1);
  assert.equal(gc.canApproveJoin, true);
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}`, treasurer)).body.canApproveJoin, false, 'Mwenyekiti tu anapitisha');
  assert.equal((await call('POST', `/api/v1/vikundi/join-requests/${reqs[0].id}/decide`, treasurer, { decision: 'APPROVE', pin: '3691' })).status, 403, 'Mweka hazina hawezi kupitisha');
  assert.equal((await call('POST', `/api/v1/vikundi/join-requests/${reqs[0].id}/decide`, chair, { decision: 'APPROVE', pin: '1111' })).status, 400, 'PIN');
  const ok = await call('POST', `/api/v1/vikundi/join-requests/${reqs[0].id}/decide`, chair, { decision: 'APPROVE', pin: '2580' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.member.memberNo);
  assert.equal((await call('POST', `/api/v1/vikundi/join-requests/${reqs[0].id}/decide`, chair, { decision: 'APPROVE', pin: '2580' })).status, 409);
  // mwanachama mpya (si kiongozi) anaingia: haoni maombi wala hawezi kuamua
  member = await vkLogin(newPh, '5937');
  const ph2 = ph();
  assert.equal((await call('POST', `/api/v1/vikundi/public/groups/${acc}/join`, undefined, { phone: loc(ph2), name: 'Baraka Musa' })).status, 201);
  const r2 = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body.joinRequests[0];
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}`, member)).body.joinRequests.length, 0, 'wanachama wa kawaida hawaoni maombi');
  assert.equal((await call('POST', `/api/v1/vikundi/join-requests/${r2.id}/decide`, member, { decision: 'APPROVE', pin: '5937' })).status, 403);
  const rj = await call('POST', `/api/v1/vikundi/join-requests/${r2.id}/decide`, chair, { decision: 'REJECT', pin: '2580', note: 'Hatumjui' });
  assert.equal(rj.status, 200, JSON.stringify(rj.body));
});

test('v2.18 Taarifa (statement) ya kikundi inalingana na salio; taarifa za kina za mwanachama', async () => {
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const g = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body;
  const st = await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${yearAgo}&to=${today}`, chair);
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.equal(st.body.opening, '0.00');
  assert.equal(st.body.closing, g.balance.balance, 'salio la mwisho = salio la kikundi');
  assert.equal((Number(st.body.totalIn) - Number(st.body.totalOut)).toFixed(2), st.body.closing);
  assert.ok(st.body.lines.length > 0 && st.body.lines.every((l: any) => l.type !== 'JOIN_FEE'), 'ada ya usajili si fedha za kikundi');
  assert.equal(st.body.lines[st.body.lines.length - 1].balance, st.body.closing);
  const fut = (await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=2099-01-01&to=2099-01-31`, chair)).body;
  assert.equal(fut.lines.length, 0);
  assert.equal(fut.opening, g.balance.balance);
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${today}&to=${yearAgo}`, chair)).status, 400);
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${yearAgo}&to=${today}`, member)).status, 403, 'mwanachama ambaye hajalipa ada ya usajili');

  const meM = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, member)).body.me;
  const meC = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body.me;
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${yearAgo}&to=${today}&memberId=${meC.memberId}`, member)).status, 403);
  const ms = await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${yearAgo}&to=${today}&memberId=${meM.memberId}`, member);
  assert.equal(ms.status, 200, JSON.stringify(ms.body));
  assert.equal(ms.body.totalPaid, '0.00', 'mwanachama mpya hajalipa bado');
  const cs = (await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${yearAgo}&to=${today}&memberId=${meC.memberId}`, chair)).body;
  assert.ok(Number(cs.totalPaid) > 0 && cs.lines.some((l: any) => l.type === 'JOIN_FEE'));
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${yearAgo}&to=${today}&memberId=${meM.memberId}`, chair)).status, 200, 'kiongozi');

  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/members/${meC.memberId}`, member)).status, 403);
  const dm = await call('GET', `/api/v1/vikundi/groups/${groupId}/members/${meM.memberId}`, chair);
  assert.equal(dm.status, 200, JSON.stringify(dm.body));
  assert.equal(dm.body.member.status, 'PENDING_FEE');
  const det = await call('GET', `/api/v1/vikundi/groups/${groupId}/members/${meC.memberId}`, chair);
  assert.equal(det.body.member.id, meC.memberId);
  assert.ok(det.body.payments.length > 0);
  assert.ok(det.body.totals.kinds.JOIN_FEE);
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/members/${meM.memberId}`, member)).status, 200, 'mwenyewe');
});


test('v2.19 Faini za moja kwa moja zinajiongeza kwenye mchango; Mwenyekiti pekee anaondoa mjumbe kwa kutolipa ada', async () => {
  // kanuni ya faini iliwekwa zamani; wajumbe walikuwa hai tangu zamani -> waliochelewa mwezi uliopita wanatozwa faini wenyewe
  await db.execute(sql`update vikundi_groups set fine_set_at = now() - interval '100 days' where id = ${groupId}`);
  await db.execute(sql`update vikundi_members set joined_at = now() - interval '100 days' where group_id = ${groupId} and status = 'ACTIVE'`);
  const g0 = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body; // inahakiki faini za moja kwa moja
  const auto = (await db.execute<{ id: string; member_id: string; amount: string }>(sql`select id, member_id, amount::text from vikundi_fines
    where group_id = ${groupId} and status = 'UNPAID' and reason like 'Faini ya moja kwa moja%'`)).rows;
  assert.ok(auto.length >= 1, 'faini ya moja kwa moja imewekwa');
  await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair);
  assert.equal((await db.execute<{ n: number }>(sql`select count(*)::int as n from vikundi_fines where group_id = ${groupId} and reason like 'Faini ya moja kwa moja%'`)).rows[0].n, auto.length, 'hairudiwi');
  await flushSms();
  const fsms = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_FINE' and reference_id = ${auto[0].id}`)).rows[0];
  assert.match(fsms.message, /Itaongezwa kwenye mchango wako ujao/);
  const target = g0.members.find((x: any) => x.id === auto[0].member_id);
  const fineSum = auto.filter((f) => f.member_id === target.id).reduce((t, f) => t + Number(f.amount), 0);
  assert.ok(fineSum > 0);

  // Mweka hazina hawezi kuondoa; sababu lazima iwe kutolipa ada
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${target.id}/leave`, treasurer, { reason: 'MONTHLY', pin: '3691' })).status, 403, 'Mwenyekiti pekee');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${target.id}/leave`, chair, { reason: 'Hapendwi', pin: '2580' })).status, 400, 'sababu ni kutolipa ada tu');
  if (target.role === 'MWANACHAMA') assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${target.id}/leave`, chair, { reason: 'JOIN_FEE', pin: '2580' })).status, 400, 'ameshalipa ada ya usajili');

  // Mwenyekiti anamlipia mchango: faini zinajiongeza moja kwa moja
  const before = g0.balance;
  const memBefore = Number(target.total);
  const cp = await payAndConfirm(chair, groupId, { kind: 'CONTRIBUTION', amount: 10000, forMemberId: target.id });
  assert.equal(Number(cp.amount), 10000 + fineSum, 'jumla = mchango + faini');
  const g1 = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body;
  assert.equal(Number(g1.balance.balance) - Number(before.balance), 10000 + fineSum);
  assert.equal(Number(g1.balance.fines) - Number(before.fines), fineSum, 'faini zinahesabiwa kama faini');
  assert.equal(Number(g1.balance.collected) - Number(before.collected), 10000, 'michango ni mchango tu');
  assert.equal(Number(g1.members.find((x: any) => x.id === target.id).total) - memBefore, 10000);
  assert.equal((await db.execute<{ n: number }>(sql`select count(*)::int as n from vikundi_fines where member_id = ${target.id} and status = 'UNPAID'`)).rows[0].n, 0, 'faini zimelipwa pamoja na mchango');
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const stt = (await call('GET', `/api/v1/vikundi/groups/${groupId}/statement?from=${yearAgo}&to=${today}`, chair)).body;
  assert.equal(stt.closing, g1.balance.balance, 'taarifa bado inalingana na salio');
  assert.ok(stt.lines.some((l: any) => l.type === 'FINE' && l.detail === 'pamoja na mchango'));
  await flushSms();
  const rc = (await db.execute<{ message: string }>(sql`select message from sms_logs where kind = 'VIKUNDI_RECEIPT' and reference_id = ${cp.id}`)).rows[0];
  assert.match(rc.message, /mchango TSh 10,000 na faini TSh [\d,]+ umelipwa/);
  assert.ok(rc.message.length <= 160);

  // mjumbe ambaye hajalipa ada ya usajili anaondolewa na Mwenyekiti (PIN), anajulishwa kwa SMS; kumbukumbu zinabaki
  const pend = g1.members.find((x: any) => x.status === 'PENDING_FEE' && x.role === 'MWANACHAMA');
  assert.ok(pend, 'kuna mjumbe asiyelipa ada');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${pend.id}/leave`, chair, { reason: 'MONTHLY', pin: '2580' })).status, 400, 'sababu sahihi ni ada ya usajili');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${pend.id}/leave`, chair, { reason: 'JOIN_FEE', pin: '1111' })).status, 400, 'PIN');
  const rm = await call('POST', `/api/v1/vikundi/groups/${groupId}/members/${pend.id}/leave`, chair, { reason: 'JOIN_FEE', pin: '2580' });
  assert.equal(rm.status, 200, JSON.stringify(rm.body));
  assert.match(rm.body.message, /kutolipa ada ya usajili/);
  assert.equal((await db.execute<{ status: string }>(sql`select status from vikundi_members where id = ${pend.id}`)).rows[0].status, 'LEFT');
  await flushSms();
  assert.equal((await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind = 'VIKUNDI_MEMBER_REMOVED' and reference_id = ${pend.id}`)).rows[0].n, 1);
});

test('v2.20 Msaada kwa vikundi: viongozi wanaomba (mf. kubadilisha namba), CoopLink inatatua; afya, zana na historia', async () => {
  const g0 = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, chair)).body;
  const target = g0.members.find((x: any) => x.id === (g0.members.find((y: any) => y.role === 'MWANACHAMA' && y.status === 'ACTIVE') ?? {}).id);
  const mem = (await call('GET', `/api/v1/vikundi/groups/${groupId}`, member)).body.me;
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}/help`, member)).status, 403, 'viongozi pekee');
  const newPh = ph();
  const body = { category: 'CHANGE_PHONE', details: 'Mjumbe amepoteza simu, anatumia namba mpya sasa', targetMemberId: mem.memberId, newPhone: loc(newPh) };
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/help`, chair, { ...body, pin: '1111' })).status, 400, 'PIN');
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/help`, chair, { ...body, newPhone: loc(L.KATIBU), pin: '2580' })).status, 409, 'namba inatumiwa');
  const hr = await call('POST', `/api/v1/vikundi/groups/${groupId}/help`, chair, { ...body, pin: '2580' });
  assert.equal(hr.status, 201, JSON.stringify(hr.body));
  assert.ok(hr.body.request.requestNo >= 1001);
  assert.equal((await call('POST', `/api/v1/vikundi/groups/${groupId}/help`, chair, { ...body, pin: '2580' })).status, 409, 'ombi moja kwa mjumbe');
  await flushSms();
  assert.ok((await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind = 'STAFF_ALERT' and reference_id = ${hr.body.request.id}`)).rows[0].n >= 1, 'wafanyakazi wanajulishwa');

  const list = (await call('GET', '/api/v1/owner/vikundi/help', owner)).body;
  const it = list.requests.find((x: any) => x.id === hr.body.request.id);
  assert.equal(it.newPhone, loc(newPh));
  assert.equal(it.groupId, groupId);
  const rp = await call('POST', `/api/v1/owner/vikundi/help/${it.id}/reply`, owner, { text: 'Tumepokea, tunashughulikia sasa' });
  assert.equal(rp.body.status, 'IN_PROGRESS');
  await flushSms();
  assert.equal((await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind = 'VIKUNDI_SUPPORT' and reference_id = ${it.id}`)).rows[0].n, 1, 'aliyeomba anajulishwa');
  assert.equal((await call('POST', `/api/v1/vikundi/help/${it.id}/reply`, chair, { text: 'Asanteni sana' })).status, 200);

  assert.equal((await call('POST', `/api/v1/owner/vikundi/help/${it.id}/apply-phone`, owner, {})).status, 403, 'nenosiri');
  const ap = await call('POST', `/api/v1/owner/vikundi/help/${it.id}/apply-phone`, owner, { confirmPassword: 'OwnerPass2026' });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.equal((await call('GET', `/api/v1/vikundi/groups/${groupId}`, member)).status, 401, 'vikao vya zamani vimefungwa');
  const lg = await call('POST', '/api/v1/vikundi/login', undefined, { phone: loc(newPh), pin: '5937' });
  assert.equal(lg.status, 200, 'anaingia kwa namba mpya na PIN ileile');
  member = lg.body.token;
  await flushSms();
  assert.ok([...dryOutbox].some((x) => x.phone === newPh && /namba yako imebadilishwa/.test(x.text)), 'namba mpya inajulishwa');
  const h1 = (await call('GET', `/api/v1/vikundi/groups/${groupId}/help`, chair)).body.requests.find((x: any) => x.id === it.id);
  assert.equal(h1.status, 'RESOLVED');
  assert.ok(h1.messages.length >= 4);

  // afya ya kikundi
  const ol = (await call('GET', '/api/v1/owner/vikundi', owner)).body;
  assert.ok(Array.isArray(ol.groups.find((x: any) => x.id === groupId).issues));
  const det = (await call('GET', `/api/v1/owner/vikundi/${groupId}`, owner)).body;
  assert.ok(Array.isArray(det.health));
  // kubadilisha kiongozi (Katibu) kwa mjumbe hai
  const newKatibu = det.members.find((x: any) => x.role === 'MWANACHAMA' && x.status === 'ACTIVE' && x.id !== mem.memberId);
  assert.equal((await call('POST', `/api/v1/owner/vikundi/${groupId}/leader`, owner, { role: 'KATIBU', memberId: newKatibu.id })).status, 403, 'nenosiri');
  const sl = await call('POST', `/api/v1/owner/vikundi/${groupId}/leader`, owner, { role: 'KATIBU', memberId: newKatibu.id, confirmPassword: 'OwnerPass2026' });
  assert.equal(sl.status, 200, JSON.stringify(sl.body));
  const det2 = (await call('GET', `/api/v1/owner/vikundi/${groupId}`, owner)).body;
  assert.equal(det2.members.filter((x: any) => x.role === 'KATIBU' && x.status !== 'LEFT').length, 1);
  assert.equal(det2.members.find((x: any) => x.id === newKatibu.id).role, 'KATIBU');
  // kurejesha mjumbe aliyeondolewa
  const gone = det2.members.find((x: any) => x.status === 'LEFT');
  if (gone) assert.equal((await call('POST', `/api/v1/owner/vikundi/members/${gone.id}/restore`, owner, { confirmPassword: 'OwnerPass2026' })).body.status, 'PENDING_FEE');
  // SMS kwa viongozi
  const sm = await call('POST', `/api/v1/owner/vikundi/${groupId}/sms`, owner, { to: 'LEADERS', text: 'Mkutano wa viongozi Jumamosi saa 4', confirmPassword: 'OwnerPass2026' });
  assert.equal(sm.status, 200, JSON.stringify(sm.body));
  assert.equal(sm.body.count, 3);
  // historia
  const hist = (await call('GET', `/api/v1/owner/vikundi/${groupId}/history`, owner)).body.history;
  for (const a of ['VIKUNDI_PHONE_CHANGED', 'VIKUNDI_LEADER_CHANGED', 'VIKUNDI_HELP_CREATED', 'VIKUNDI_GROUP_SMS']) assert.ok(hist.some((h: any) => h.action === a), a);
  void target;
});
