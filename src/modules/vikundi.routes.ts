// =====================================================================
//  COOPLINK VIKUNDI — portal ya wanachama na viongozi (v2.11)  /api/v1/vikundi
//   - Wanaingia kwa namba ya simu + PIN (tarakimu 4–6). PIN ya kwanza inatumwa kwa SMS; lazima waibadilishe.
//   - Token ina typ:'vikundi' — haikubaliwi na API ya watumishi wala ya mkulima.
//   - Kila mwanachama anaona kikundi chake: salio, michango ya kila mmoja na matumizi yote (uwazi).
//   - Viongozi (Mwenyekiti, Katibu, Mweka hazina): kuongeza wanachama, kuomba na kuidhinisha matumizi.
//     Fedha zinatolewa TU viongozi wote watatu wakiidhinisha kwa PIN zao (aliyeomba anathibitisha ombi kwa PIN yake).
// =====================================================================
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db, schema } from '../db';
import { env } from '../config/env';
import { ah, phoneSchema, uuidParam } from '../lib/http';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { scheduleFlush, sendNow } from '../lib/sms';
import { D, fmt2 } from '../lib/money';
import { lockMinutes, weakPin } from './farmer.routes';
import {
  abandonVikundiPayment, addMember, applyAutoFines, leadersOf, smsVk, vkText, eatMonth, ffNextRole, smsExpenseStep, smsExpenseToRole, fineDeadline, lateMembers, monthLabel, resendAccess, smsFine, smsNewMember, unpaidFines, sendWelcome, groupBalance, isLeader, local, memberTotals, myStats, newPin, requestVikundiPayment, smsExpenseApproved,
  smsExpenseRejected, smsExpenseRequested, syncVikundiPayment, tsh, vkName, vkNext, VK_APPROVALS, VK_CATEGORIES, VK_ROLES, VK_TYPES,
} from '../lib/vikundi';
import { TeePayError } from '../lib/teepay';
import { autoPayout } from '../lib/vikundi-payout';
import { computeShareout, decideLoan, decideShareout, isVicoba, loanView, requestLoan, requestShareout, vicobaState } from '../lib/vicoba';
import { lookupEnabled, resolvePhoneName } from '../lib/name-lookup';
import { alertStaffHelp, HELP_CATEGORIES, HELP_STATUS, type HelpCategory } from '../lib/vikundi-support';
import { accountNo, codeFromAccount, fmtAccount, groupStatement, memberDetail, memberStatement } from '../lib/vikundi-account';

export const vikundiRouter = Router();
const PE = schema.vikundiPeople;
const M = schema.vikundiMembers;
const G = schema.vikundiGroups;
const VP = schema.vikundiPayments;
const X = schema.vikundiExpenses;
const FN = schema.vikundiFines;
type Person = typeof PE.$inferSelect;

const WRONG = () => new AppError(401, 'BAD_CREDENTIALS', 'Namba ya simu au PIN si sahihi');
const INVALID = () => new AppError(401, 'TOKEN_INVALID', 'Muda wa kuingia umeisha, tafadhali ingia tena');
const sign = (p: Person) => jwt.sign({ sub: p.id, tv: p.tokenVersion, typ: 'vikundi' }, env.JWT_SECRET, { expiresIn: '7d' });
const DUMMY = bcrypt.hashSync('dummy-pin-000000', 10);
const limiter = (limit: number) => rateLimit({ windowMs: 15 * 60 * 1000, limit, skipSuccessfulRequests: true, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Majaribio mengi. Subiri dakika 15.' } } });
const payFail = (e: unknown) => (e instanceof TeePayError ? new AppError(502, 'PAYMENT_PROVIDER_ERROR', `Malipo: ${e.message}. Jaribu tena baada ya muda mfupi.`) : e);
const log = (req: Request, action: string, entityId: string, after?: unknown) =>
  db.insert(schema.auditLogs).values({ action, entity: 'VikundiPerson', entityId, after: after ?? null, ip: req.ip ?? null, userAgent: req.headers['user-agent']?.slice(0, 300) ?? null });

vikundiRouter.post('/login', limiter(20), ah(async (req, res) => {
  const b = z.object({ phone: phoneSchema, pin: z.string().regex(/^\d{4,6}$/, 'PIN ni tarakimu 4 hadi 6') }).parse(req.body);
  const p = await db.query.vikundiPeople.findFirst({ where: eq(PE.phone, b.phone) });
  if (!p) { await bcrypt.compare(b.pin, DUMMY); throw WRONG(); }
  if (p.lockedUntil && p.lockedUntil > new Date()) throw new AppError(429, 'PORTAL_LOCKED', `PIN imekosewa mara nyingi. Jaribu tena baada ya dakika ${Math.ceil((p.lockedUntil.getTime() - Date.now()) / 60_000)}.`);
  if (!(await bcrypt.compare(b.pin, p.pinHash))) {
    const failed = p.failedPins + 1;
    const lock = failed % 5 === 0 ? new Date(Date.now() + lockMinutes(failed) * 60_000) : null;
    await db.update(PE).set({ failedPins: failed, ...(lock ? { lockedUntil: lock } : {}) }).where(eq(PE.id, p.id));
    if (lock) throw new AppError(429, 'PORTAL_LOCKED', `PIN imekosewa mara nyingi. Jaribu tena baada ya dakika ${lockMinutes(failed)}.`);
    throw WRONG();
  }
  const [u] = await db.update(PE).set({ failedPins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(PE.id, p.id)).returning();
  await log(req, 'VIKUNDI_LOGIN', p.id);
  res.json({ token: sign(u), mustChange: u.pinMustChange });
}));

/** PIN mpya kwa SMS kwenye namba iliyosajiliwa (jibu ni lilelile namba ikiwepo au isipokuwepo). */
vikundiRouter.post('/forgot-pin', limiter(5), ah(async (req, res) => {
  const { phone } = z.object({ phone: phoneSchema }).parse(req.body);
  const p = await db.query.vikundiPeople.findFirst({ where: eq(PE.phone, phone) });
  if (p) {
    const pin = newPin();
    await db.update(PE).set({ pinHash: await bcrypt.hash(pin, 10), pinMustChange: true, tokenVersion: p.tokenVersion + 1, failedPins: 0, lockedUntil: null }).where(eq(PE.id, p.id));
    const text = `CoopLink Vikundi: PIN yako mpya ni ${pin}. Ingia cooplink.site/vikundi kwa simu ${local(phone)} na uibadilishe. Kama hukuomba, puuza.`;
    await sendNow({ kind: 'VIKUNDI_ACCESS', phone, text, logText: text.replace(pin, '****'), referenceType: 'VikundiPerson', referenceId: p.id });
    await log(req, 'VIKUNDI_PIN_RESET', p.id);
  }
  res.json({ ok: true, message: 'Kama namba hii imesajiliwa, PIN mpya imetumwa kwa SMS.' });
}));

// ------------------------------ NAMBA YA KIKUNDI (wazi kwa umma) ------------------------------
//  Taarifa za jumla TU (jina, aina, eneo, idadi ya wanachama, viongozi) — hakuna fedha, hakuna namba za simu.
const JR = schema.vikundiJoinRequests;
const publicLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Maombi mengi. Subiri dakika 15.' } } });
const joinLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Maombi mengi ya kujiunga. Subiri saa moja.' } } });
async function groupByAccount(acc: string) {
  const code = codeFromAccount(acc);
  if (!code) throw badRequest('Namba ya kikundi si sahihi (mfano 1148001) — angalia tena.');
  const g = await db.query.vikundiGroups.findFirst({ where: eq(G.code, code) });
  if (!g) throw notFound('Kikundi chenye namba hii');
  return g;
}
vikundiRouter.get('/public/groups/:acc', publicLimiter, ah(async (req, res) => {
  const g = await groupByAccount(String(req.params.acc));
  const [c] = (await db.execute<{ active: number; pending: number }>(sql`select count(*) filter (where status = 'ACTIVE')::int as active,
    count(*) filter (where status = 'PENDING_FEE')::int as pending from vikundi_members where group_id = ${g.id}`)).rows;
  const leaders = (await leadersOf(db, g.id)).map((l) => ({ role: l.role, name: l.name }));
  res.json({ group: {
    accountNo: accountNo(g.code), accountNoText: fmtAccount(accountNo(g.code)), code: g.code, name: g.name, type: g.type, typeLabel: VK_TYPES[g.type as keyof typeof VK_TYPES] ?? g.type,
    region: g.region, district: g.district, status: g.status, createdAt: g.createdAt, joinFee: g.joinFee,
    contributionAmount: g.contributionAmount, contributionFrequency: g.contributionFrequency, sharePrice: g.sharePrice,
    members: { active: c.active, pending: c.pending, total: c.active + c.pending }, leaders,
  } });
}));
/**
 * v2.19: jina la mwenye namba linatokea mwenyewe akiandika simu (kama kiongozi anaposajili). Inahitaji namba sahihi ya kikundi
 * na ina kikomo kikali cha maombi ili huduma isitumike kuchunguza majina ya watu.
 */
const nameLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Maombi mengi. Subiri dakika 15.' } } });
vikundiRouter.get('/public/groups/:acc/name', nameLimiter, ah(async (req, res) => {
  const { phone } = z.object({ phone: z.string().trim().min(9).max(20) }).parse(req.query);
  const g = await groupByAccount(String(req.params.acc));
  if (g.status !== 'ACTIVE') throw badRequest('Kikundi hiki hakipokei wanachama kwa sasa');
  const r = await resolvePhoneName(phone);
  const ph = local(r.phone);
  if (r.status === 'FOUND') return res.json({ enabled: true, status: r.status, phone: ph, name: r.name, network: r.network });
  res.json({ enabled: lookupEnabled() && r.status !== 'DISABLED', status: r.status, phone: ph });
}));

/**
 * Kuomba kujiunga kwa namba ya kikundi. Jina linachukuliwa kutoka usajili wa mobile money (halirudishwi kwa muombaji);
 * viongozi wanapata SMS na wanaidhinisha au kukataa kwenye portal kwa PIN zao.
 */
vikundiRouter.post('/public/groups/:acc/join', joinLimiter, ah(async (req, res) => {
  const b = z.object({ phone: phoneSchema, name: z.string().trim().max(80).optional(), note: z.string().trim().max(200).optional() }).parse(req.body);
  const g = await groupByAccount(String(req.params.acc));
  if (g.status !== 'ACTIVE') throw badRequest('Kikundi hiki hakipokei wanachama kwa sasa');
  const existing = (await db.execute<{ status: string }>(sql`select m.status from vikundi_members m join vikundi_people p on p.id = m.person_id
    where m.group_id = ${g.id} and p.phone = ${b.phone} and m.status <> 'LEFT' limit 1`)).rows[0];
  if (existing) throw conflict('Namba hii tayari ni mwanachama wa kikundi hiki. Ingia kwa namba yako na PIN.');
  const pend = await db.query.vikundiJoinRequests.findFirst({ where: and(eq(JR.groupId, g.id), eq(JR.phone, b.phone), eq(JR.status, 'PENDING')) });
  if (pend) return res.status(200).json({ ok: true, message: 'Ombi lako tayari limetumwa — linasubiri viongozi wa kikundi.' });
  const [{ n }] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from vikundi_join_requests where group_id = ${g.id} and status = 'PENDING'`)).rows;
  if (n >= 30) throw new AppError(429, 'TOO_MANY_REQUESTS', 'Kikundi kina maombi mengi yanayosubiri. Jaribu tena baadaye.');
  const who = await vkName(b.phone, b.name);
  if (!who.verified && who.name.split(' ').length < 2) throw badRequest('Weka jina kamili (jina la kwanza na la mwisho)');
  const row = await db.transaction(async (tx) => {
    const [r] = await tx.insert(JR).values({ groupId: g.id, phone: b.phone, name: who.name, nameVerified: who.verified, note: b.note || null, ip: req.ip ?? null })
      .onConflictDoNothing().returning();
    if (!r) return null;
    // Mwenyekiti ndiye anayepitisha: yeye anajulishwa
    const phones = (await leadersOf(tx, g.id)).filter((l) => l.role === 'MWENYEKITI').map((l) => l.phone);
    await smsVk(tx, 'VIKUNDI_JOIN_REQUEST', phones, vkText(g.name, `${who.name} (${local(b.phone)}) ameomba kujiunga. Kubali au kataa kwenye cooplink.site/vikundi`), r.id);
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_JOIN_REQUEST', entity: 'VikundiJoinRequest', entityId: r.id, after: { groupId: g.id, verified: who.verified }, ip: req.ip ?? null });
    return r;
  });
  if (row) scheduleFlush(300);
  res.status(201).json({ ok: true, message: 'Ombi lako limetumwa kwa viongozi wa kikundi. Wakikubali, utapata SMS yenye PIN ya kuingia.' });
}));

async function vkAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) throw INVALID();
    let t: jwt.JwtPayload;
    try { t = jwt.verify(h.slice(7), env.JWT_SECRET) as jwt.JwtPayload; } catch { throw INVALID(); }
    if (t.typ !== 'vikundi' || typeof t.sub !== 'string') throw INVALID();
    const p = await db.query.vikundiPeople.findFirst({ where: eq(PE.id, t.sub) });
    if (!p || p.tokenVersion !== t.tv) throw INVALID();
    req.vkPerson = p;
    next();
  } catch (e) { next(e); }
}
vikundiRouter.use(vkAuth);
const pinChanged = (req: Request, _res: Response, next: NextFunction) =>
  req.vkPerson!.pinMustChange ? next(new AppError(403, 'PIN_CHANGE_REQUIRED', 'Badilisha PIN uliyotumiwa kwa SMS kwanza')) : next();

/** Kiongozi anaweka namba ya simu ya mwanachama mpya -> jina linatoka usajili wa mobile money (Abliner). Viongozi tu; maombi 30 kwa dakika. */
const lookupLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: (req) => req.vkPerson?.id ?? 'anon',
  message: { error: { code: 'TOO_MANY_LOOKUPS', message: 'Maombi mengi ya kutafuta majina. Subiri dakika moja.' } } });
vikundiRouter.get('/lookup-name', pinChanged, lookupLimiter, ah(async (req, res) => {
  const { phone } = z.object({ phone: z.string().trim().min(9).max(20) }).parse(req.query);
  const lead = await db.query.vikundiMembers.findFirst({ where: and(eq(M.personId, req.vkPerson!.id), eq(M.status, 'ACTIVE'), inArray(M.role, ['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'])) });
  if (!lead) throw forbidden('Kazi hii ni ya viongozi wa kikundi');
  const r = await resolvePhoneName(phone);
  const ph = local(r.phone);
  if (r.status === 'FOUND') return res.json({ enabled: true, status: r.status, phone: ph, name: r.name, network: r.network });
  res.json({ enabled: lookupEnabled() && r.status !== 'DISABLED', status: r.status, phone: ph });
}));

vikundiRouter.post('/change-pin', ah(async (req, res) => {
  const b = z.object({ currentPin: z.string().regex(/^\d{4,6}$/), newPin: z.string().regex(/^\d{4,6}$/, 'PIN mpya iwe tarakimu 4 hadi 6') }).parse(req.body);
  const p = req.vkPerson!;
  if (!(await bcrypt.compare(b.currentPin, p.pinHash))) throw new AppError(400, 'BAD_PIN', 'PIN ya sasa si sahihi');
  if (b.newPin === b.currentPin) throw new AppError(400, 'SAME_PIN', 'PIN mpya isiwe sawa na ya zamani');
  if (weakPin(b.newPin)) throw new AppError(400, 'WEAK_PIN', 'PIN hii ni rahisi kubahatisha (mf. 1111 au 1234). Chagua nyingine.');
  const [u] = await db.update(PE).set({ pinHash: await bcrypt.hash(b.newPin, 12), pinMustChange: false, tokenVersion: p.tokenVersion + 1 }).where(eq(PE.id, p.id)).returning();
  await log(req, 'VIKUNDI_PIN_CHANGE', p.id);
  res.json({ token: sign(u) });
}));

vikundiRouter.get('/me', ah(async (req, res) => {
  const p = req.vkPerson!;
  const groups = (await db.execute<Record<string, unknown>>(sql`
    select g.id, g.code, g.name, g.type, g.status, g.join_fee as "joinFee", m.id as "memberId", m.member_no as "memberNo", m.role, m.status as "memberStatus"
    from vikundi_members m join vikundi_groups g on g.id = m.group_id
    where m.person_id = ${p.id} and m.status <> 'LEFT' order by g.name`)).rows;
  res.json({ person: { name: p.name, phone: local(p.phone), mustChange: p.pinMustChange }, groups: groups.map((g) => ({ ...g, accountNo: fmtAccount(accountNo(String(g.code))) })), types: VK_TYPES, roles: VK_ROLES });
}));

/** Mwanachama wa kikundi hiki (aliye hai au anayesubiri ada) — anayetumia ombi */
async function myMembership(req: Request, groupId: string) {
  const m = await db.query.vikundiMembers.findFirst({ where: and(eq(M.groupId, groupId), eq(M.personId, req.vkPerson!.id), inArray(M.status, ['ACTIVE', 'PENDING_FEE'])) });
  if (!m) throw forbidden('Wewe si mwanachama wa kikundi hiki');
  const g = (await db.query.vikundiGroups.findFirst({ where: eq(G.id, groupId) }))!;
  return { m, g };
}
const leaderOnly = (m: { role: string; status: string }) => {
  if (!isLeader(m.role)) throw forbidden('Kazi hii ni ya viongozi wa kikundi (Mwenyekiti, Katibu, Mweka hazina)');
  if (m.status !== 'ACTIVE') throw forbidden('Lipa kwanza ada ya usajili ili uanze kazi za kiongozi');
};

vikundiRouter.get('/groups/:id', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const { m, g } = await myMembership(req, id);
  // faini za moja kwa moja zinahakikiwa kila kikundi kinapofunguliwa (pamoja na kazi ya kila dakika 30)
  await applyAutoFines(g.id).catch((e) => console.warn('[vikundi] faini:', (e as Error).message));
  const [balance, members, expenses, mine, stats] = await Promise.all([
    groupBalance(db, g.id), memberTotals(db, g.id),
    db.execute(sql`select x.id, x.expense_no as "expenseNo", x.category, x.beneficiary_name as "beneficiaryName", x.amount, x.reason, x.status, x.decisions,
      x.requested_by_member_id as "requestedByMemberId", x.created_at as "createdAt", x.approved_at as "approvedAt", x.paid_at as "paidAt", x.paid_ref as "paidRef",
      x.payout_phone as "payoutPhone", x.payout_name as "payoutName", p.name as "requestedBy",
      (select po.fee from vikundi_payouts po where po.purpose = 'EXPENSE' and po.ref_id = x.id and po.status = 'SUCCEEDED' and po.fee_from = 'GROUP' limit 1) as "fee"
      from vikundi_expenses x join vikundi_members rm on rm.id = x.requested_by_member_id join vikundi_people p on p.id = rm.person_id
      where x.group_id = ${g.id} order by x.created_at desc limit 100`),
    db.select({ id: VP.id, kind: VP.kind, amount: VP.amount, shares: VP.shares, status: VP.status, receiptNo: VP.receiptNo, paidAt: VP.paidAt, createdAt: VP.createdAt, phone: VP.phone, abandonedAt: VP.abandonedAt })
      .from(VP).where(eq(VP.memberId, m.id)).orderBy(desc(VP.createdAt)).limit(50),
    myStats(db, m.id),
  ]);
  const leader = isLeader(m.role) && m.status === 'ACTIVE';
  res.json({
    group: { id: g.id, code: g.code, accountNo: fmtAccount(accountNo(g.code)), name: g.name, region: g.region, district: g.district, createdAt: g.createdAt, type: g.type, status: g.status, description: g.description, joinFee: g.joinFee,
      contributionAmount: g.contributionAmount, contributionFrequency: g.contributionFrequency, approvalsRequired: VK_APPROVALS },
    me: { memberId: m.id, memberNo: m.memberNo, role: m.role, status: m.status, leader, joinedAt: m.joinedAt },
    // mwanachama: mchango wa mwezi huu, jumla yake tangu ajiunge; kikundi: salio (balance)
    myStats: stats,
    // faini: kanuni ya kikundi na faini zangu ambazo hazijalipwa
    fineRule: g.fineDueDay ? { dueDay: g.fineDueDay, amount: g.fineAmount } : null,
    myFines: await unpaidFines(m.id),
    balance,
    // uwazi: kila mtu anaona jumla ya michango ya kila mwanachama; simu kamili inaonekana kwa viongozi tu
    members: members.map((x) => ({ ...x, phone: leader ? local(x.phone) : `${local(x.phone).slice(0, 4)}•••${local(x.phone).slice(-2)}` })),
    expenses: expenses.rows, myPayments: mine, categories: VK_CATEGORIES, roles: VK_ROLES,
    // maombi ya kujiunga kwa namba ya kikundi (viongozi tu)
    canApproveJoin: m.role === 'MWENYEKITI' && m.status === 'ACTIVE',
    joinRequests: leader ? (await db.select({ id: JR.id, name: JR.name, phone: JR.phone, nameVerified: JR.nameVerified, note: JR.note, createdAt: JR.createdAt })
      .from(JR).where(and(eq(JR.groupId, g.id), eq(JR.status, 'PENDING'))).orderBy(JR.createdAt).limit(30)).map((r) => ({ ...r, phone: local(r.phone) })) : [],
    // VICOBA: mifuko, hisa zangu, mikopo (simu ya kupokea mkopo inaonekana kwa viongozi na mkopaji tu) na mgao
    vicoba: isVicoba(g) ? await (async () => {
      const v = await vicobaState(g, m.id);
      return { ...v, loans: v.loans.map((l) => ({ ...l, payoutPhone: leader || l.memberId === m.id ? l.payoutPhone : null })) };
    })() : null,
  });
}));

// ------------------------------ VICOBA: mikopo na mgao ------------------------------
const vkPin = z.string().regex(/^\d{4,6}$/, 'Weka PIN yako kuthibitisha');
async function checkPin(req: Request, pin: string) {
  if (!(await bcrypt.compare(pin, req.vkPerson!.pinHash))) throw new AppError(400, 'BAD_PIN', 'PIN si sahihi');
}

/** Mwanachama anaomba mkopo (hadi mara 3 ya akiba ya hisa zake) */
vikundiRouter.post('/groups/:id/loans', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ amount: z.coerce.number().int('Kiasi kiwe shilingi kamili'), months: z.coerce.number().int(), reason: z.string().trim().min(5, 'Eleza matumizi ya mkopo kwa ufupi').max(300),
    payoutPhone: phoneSchema.optional(), pin: vkPin }).parse(req.body);
  const { m, g } = await myMembership(req, id);
  await checkPin(req, b.pin);
  const l = await requestLoan(m, g, { amount: b.amount, months: b.months, reason: b.reason, payoutPhone: b.payoutPhone ?? req.vkPerson!.phone });
  scheduleFlush(300);
  await log(req, 'VIKUNDI_LOAN_REQUESTED', l.id, { loanNo: l.loanNo, amount: l.principal, months: l.months });
  res.status(201).json({ loan: loanView(l) });
}));

/** Viongozi (isipokuwa mkopaji) wanaidhinisha au kukataa mkopo kwa PIN */
vikundiRouter.post('/loans/:id/decide', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), pin: vkPin, note: z.string().trim().max(200).optional() }).parse(req.body);
  const l = await db.query.vikundiLoans.findFirst({ where: eq(schema.vikundiLoans.id, id) });
  if (!l) throw notFound('Mkopo');
  const { m } = await myMembership(req, l.groupId);
  await checkPin(req, b.pin);
  const u = await decideLoan(m, req.vkPerson!.name, id, b.decision, b.note);
  scheduleFlush(300);
  if (u.status === 'APPROVED') autoPayout('LOAN', u.id); // mfumo unatuma kupitia akaunti iliyochaguliwa (Abliner/TeePay) kama Owner amewasha
  await log(req, `VIKUNDI_LOAN_${b.decision}`, id, { loanNo: l.loanNo, status: u.status });
  res.json({ loan: loanView(u) });
}));

/** Mkopaji anaghairi ombi lake kabla halijaamuliwa */
vikundiRouter.post('/loans/:id/cancel', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const l = await db.query.vikundiLoans.findFirst({ where: eq(schema.vikundiLoans.id, id) });
  if (!l) throw notFound('Mkopo');
  const { m } = await myMembership(req, l.groupId);
  if (l.memberId !== m.id) throw forbidden('Si mkopo wako');
  const [u] = await db.update(schema.vikundiLoans).set({ status: 'CANCELLED' }).where(and(eq(schema.vikundiLoans.id, id), eq(schema.vikundiLoans.status, 'PENDING_APPROVAL'))).returning();
  if (!u) throw conflict('Mkopo huu hauwezi kughairiwa tena');
  await log(req, 'VIKUNDI_LOAN_CANCELLED', id, { loanNo: l.loanNo });
  res.json({ loan: loanView(u) });
}));

/** Mwenyekiti: hesabu ya mgao kabla ya kuanzisha */
vikundiRouter.get('/groups/:id/shareout/preview', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const { m, g } = await myMembership(req, id);
  if (!isVicoba(g)) throw badRequest('Mgao ni wa vikundi vya VICOBA tu');
  if (!isLeader(m.role) || m.status !== 'ACTIVE') throw forbidden('Viongozi tu');
  res.json(await computeShareout(db, g));
}));

/** Mwenyekiti anaanzisha mgao (idhini ya kwanza); Katibu na Mweka hazina wanaidhinisha */
vikundiRouter.post('/groups/:id/shareouts', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ pin: vkPin }).parse(req.body);
  const { m, g } = await myMembership(req, id);
  await checkPin(req, b.pin);
  const r = await requestShareout(m, req.vkPerson!.name, g);
  scheduleFlush(300);
  await log(req, 'VIKUNDI_SHAREOUT_REQUESTED', r.shareout.id, { cycleNo: g.cycleNo, distributed: r.preview.distributed, shares: r.preview.totalShares });
  res.status(201).json(r);
}));

vikundiRouter.post('/shareouts/:id/decide', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), pin: vkPin }).parse(req.body);
  const s = await db.query.vikundiShareouts.findFirst({ where: eq(schema.vikundiShareouts.id, id) });
  if (!s) throw notFound('Mgao');
  const { m } = await myMembership(req, s.groupId);
  await checkPin(req, b.pin);
  const u = await decideShareout(m, req.vkPerson!.name, id, b.decision);
  scheduleFlush(300);
  if (u.status === 'APPROVED') {
    const lines = ((u.lines as { memberId: string; payout: string }[]) ?? []).filter((l) => Number(l.payout) > 0);
    void (async () => { for (const l of lines) autoPayout('SHAREOUT', u.id, l.memberId); })();
  }
  await log(req, `VIKUNDI_SHAREOUT_${b.decision}`, id, { cycleNo: s.cycleNo, status: u.status });
  res.json({ shareout: u });
}));

/** Kulipa: ada ya usajili au mchango (ombi la PIN kwenye simu) */
vikundiRouter.post('/groups/:id/pay', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ kind: z.enum(['JOIN_FEE', 'CONTRIBUTION', 'FINE', 'SHARES', 'SOCIAL', 'LOAN_REPAY']), amount: z.coerce.number().optional(), phone: phoneSchema.optional(), note: z.string().trim().max(200).optional(),
    forMemberId: z.string().uuid().optional(), fineId: z.string().uuid().optional(), shares: z.coerce.number().int().optional(), loanId: z.string().uuid().optional() }).parse(req.body);
  const { m } = await myMembership(req, id);
  // Mwenyekiti anaweza kumlipia mwanachama ada ya usajili au mchango (kwa simu yake); malipo yanahesabiwa kwa mwanachama huyo
  let target = m.id;
  if (b.forMemberId && b.forMemberId !== m.id) {
    if (m.role !== 'MWENYEKITI' || m.status !== 'ACTIVE') throw forbidden('Ni Mwenyekiti tu anayeweza kumlipia mwanachama');
    const t = await db.query.vikundiMembers.findFirst({ where: and(eq(M.id, b.forMemberId), eq(M.groupId, id), inArray(M.status, ['ACTIVE', 'PENDING_FEE'])) });
    if (!t) throw notFound('Mwanachama');
    target = t.id;
  }
  const p = await requestVikundiPayment({ memberId: target, kind: b.kind, amount: b.amount != null ? String(b.amount) : undefined, phone: b.phone ?? req.vkPerson!.phone, byMemberId: m.id, note: b.note,
    payerName: target !== m.id ? req.vkPerson!.name : undefined, fineId: b.fineId, shares: b.shares, loanId: b.loanId })
    .catch((e) => { throw payFail(e); });
  res.status(201).json({ payment: { id: p.id, status: p.status, amount: p.amount, phone: local(p.phone), provider: p.provider, error: p.status === 'FAILED' ? (p.statusDetail ?? 'Ombi limekataliwa na mtoa huduma') : null } });
}));

// ------------------------------ FAINI ZA KUCHELEWA (Mwenyekiti) ------------------------------
async function chairWithPin(req: Request, id: string, pin: string) {
  const r = await myMembership(req, id);
  if (r.m.role !== 'MWENYEKITI' || r.m.status !== 'ACTIVE') throw forbidden('Faini zinasimamiwa na Mwenyekiti wa kikundi');
  if (!(await bcrypt.compare(pin, req.vkPerson!.pinHash))) throw new AppError(400, 'BAD_PIN', 'PIN si sahihi');
  return r;
}
const pinField = z.string().regex(/^\d{4,6}$/, 'Weka PIN yako kuthibitisha');

/** Kanuni ya faini iliyokubaliwa na wanachama: mchango wa mwezi ulipwe kufikia tarehe X; faini TSh Y. Wanachama wote wanajulishwa. */
vikundiRouter.put('/groups/:id/fine-rule', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ dueDay: z.coerce.number().int().min(1, 'Tarehe iwe 1 hadi 28').max(28, 'Tarehe iwe 1 hadi 28'),
    amount: z.coerce.number().int('Faini iwe shilingi kamili').min(500, 'Faini isipungue TSh 500').max(1_000_000), pin: pinField }).parse(req.body);
  const { m, g } = await chairWithPin(req, id, b.pin);
  const [u] = await db.transaction(async (tx) => {
    const r = await tx.update(G).set({ fineDueDay: b.dueDay, fineAmount: fmt2(b.amount), fineSetAt: new Date(), fineSetByMemberId: m.id, updatedAt: new Date() }).where(eq(G.id, g.id)).returning();
    const phones = (await tx.execute<{ phone: string }>(sql`select p.phone from vikundi_members x join vikundi_people p on p.id = x.person_id where x.group_id = ${g.id} and x.status = 'ACTIVE'`)).rows.map((x) => x.phone);
    await smsFine(tx, phones, g.name, `Kanuni ya faini: mchango wa kila mwezi ulipwe kufikia tarehe ${b.dueDay}. Atakayechelewa atatozwa faini ${tsh(b.amount)}.`, g.id);
    return r;
  });
  scheduleFlush(300);
  await log(req, 'VIKUNDI_FINE_RULE_SET', g.id, { dueDay: b.dueDay, amount: b.amount, before: { dueDay: g.fineDueDay, amount: g.fineAmount } });
  res.json({ fineRule: { dueDay: u.fineDueDay, amount: u.fineAmount } });
}));

/** Waliochelewa mchango wa mwezi + faini zote za kikundi */
vikundiRouter.get('/groups/:id/fines', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const { period } = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }).parse(req.query);
  const { m } = await myMembership(req, id);
  if (m.role !== 'MWENYEKITI' || m.status !== 'ACTIVE') throw forbidden('Faini zinasimamiwa na Mwenyekiti wa kikundi');
  const late = await lateMembers(id, period ?? eatMonth());
  const fines = (await db.execute(sql`select f.id, f.member_id as "memberId", f.period, f.amount, f.status, f.reason, f.created_at as "createdAt", f.paid_at as "paidAt", f.waive_reason as "waiveReason",
      m.member_no as "memberNo", p.name from vikundi_fines f join vikundi_members m on m.id = f.member_id join vikundi_people p on p.id = m.person_id
      where f.group_id = ${id} order by f.created_at desc limit 300`)).rows as Record<string, string>[];
  const t = (st: string) => fmt2(fines.filter((f) => f.status === st).reduce((a, f) => a.plus(f.amount), D(0)));
  res.json({ ...late, fines: fines.map((f) => ({ ...f, amount: fmt2(f.amount), label: monthLabel(f.period) })), totals: { unpaid: t('UNPAID'), paid: t('PAID'), waived: t('WAIVED') } });
}));

/** Mwenyekiti anaweka faini kwa waliochelewa (baada ya tarehe ya mwisho kupita). Kila mmoja anajulishwa kwa SMS. */
vikundiRouter.post('/groups/:id/fines', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), memberIds: z.array(z.string().uuid()).min(1).max(500),
    amount: z.coerce.number().int().min(500).max(1_000_000).optional(), reason: z.string().trim().max(200).optional(), pin: pinField }).parse(req.body);
  const { m, g } = await chairWithPin(req, id, b.pin);
  if (!g.fineDueDay || !g.fineAmount) throw badRequest('Weka kwanza kanuni ya faini (tarehe ya mwisho na kiasi)');
  if (Date.now() < fineDeadline(b.period, g.fineDueDay).getTime()) throw badRequest(`Tarehe ya mwisho ya ${monthLabel(b.period)} (tarehe ${g.fineDueDay}) bado haijapita`);
  const late = await lateMembers(id, b.period);
  if (!late.configured) throw badRequest('Weka kwanza kanuni ya faini');
  const amount = fmt2(b.amount ?? g.fineAmount);
  const pick = late.late.filter((x) => b.memberIds.includes(x.id) && !x.fine);
  if (!pick.length) throw badRequest('Hakuna mwanachama aliyechaguliwa anayestahili faini (huenda hakuchelewa au tayari ana faini ya mwezi huu)');
  const created = await db.transaction(async (tx) => {
    const out = [];
    for (const x of pick) {
      const [f] = await tx.insert(FN).values({ groupId: id, memberId: x.id, period: b.period, amount, reason: b.reason ?? null, imposedByMemberId: m.id })
        .onConflictDoNothing().returning();
      if (!f) continue;
      out.push(f);
      const phone = (await tx.execute<{ phone: string }>(sql`select p.phone from vikundi_members x join vikundi_people p on p.id = x.person_id where x.id = ${x.id}`)).rows[0].phone;
      await smsFine(tx, phone, g.name, `${x.name.split(' ')[0]}, umetozwa faini ${tsh(amount)} kwa kuchelewa mchango wa ${monthLabel(b.period)}. Lipa kwenye cooplink.site/vikundi`, f.id);
    }
    return out;
  });
  scheduleFlush(300);
  await log(req, 'VIKUNDI_FINES_IMPOSED', id, { period: b.period, amount, count: created.length, members: pick.map((x) => x.memberNo) });
  res.status(201).json({ created: created.length, skipped: b.memberIds.length - created.length });
}));

/** Mwenyekiti anafuta faini ambayo haijalipwa (kwa sababu) */
vikundiRouter.post('/fines/:id/waive', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ reason: z.string().trim().min(3, 'Eleza sababu ya kufuta faini').max(200), pin: pinField }).parse(req.body);
  const f = await db.query.vikundiFines.findFirst({ where: eq(FN.id, id) });
  if (!f) throw notFound('Faini');
  const { m, g } = await chairWithPin(req, f.groupId, b.pin);
  if (f.status !== 'UNPAID') throw conflict(f.status === 'PAID' ? 'Faini hii imeshalipwa — haiwezi kufutwa' : 'Faini hii tayari imefutwa');
  const open = await db.query.vikundiPayments.findFirst({ where: and(eq(VP.fineId, f.id), inArray(VP.status, ['SENDING', 'PENDING'])) });
  if (open) throw conflict('Malipo ya faini hii yanaendelea kwa sasa — subiri yakamilike');
  const u = await db.transaction(async (tx) => {
    const [u] = await tx.update(FN).set({ status: 'WAIVED', waivedByMemberId: m.id, waivedAt: new Date(), waiveReason: b.reason }).where(and(eq(FN.id, f.id), eq(FN.status, 'UNPAID'))).returning();
    if (!u) throw conflict('Faini hii imebadilika — fungua upya');
    const phone = (await tx.execute<{ phone: string; name: string }>(sql`select p.phone, p.name from vikundi_members x join vikundi_people p on p.id = x.person_id where x.id = ${f.memberId}`)).rows[0];
    await smsFine(tx, phone.phone, g.name, `${phone.name.split(' ')[0]}, faini yako ${tsh(f.amount)} ya ${monthLabel(f.period)} imefutwa na Mwenyekiti.`, f.id);
    return u;
  });
  scheduleFlush(300);
  await log(req, 'VIKUNDI_FINE_WAIVED', f.id, { reason: b.reason, amount: f.amount, period: f.period });
  res.json({ fine: { id: u.id, status: u.status } });
}));

/** Malipo ni yangu (mimi ndiye mwanachama) au nimeyaanzisha (Mwenyekiti alimlipia mwanachama) */
async function mineOrPaidByMe(req: Request, id: string) {
  const mine = db.select({ id: M.id }).from(M).where(eq(M.personId, req.vkPerson!.id));
  return db.select({ id: VP.id }).from(VP).where(and(eq(VP.id, id), or(inArray(VP.memberId, mine), inArray(VP.createdByMemberId, mine))));
}

vikundiRouter.get('/payments/:id', ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const own = await mineOrPaidByMe(req, id);
  if (!own.length) throw notFound('Malipo');
  let p = (await db.select().from(VP).where(eq(VP.id, id)))[0];
  if (['SENDING', 'PENDING'].includes(p.status)) { try { p = await syncVikundiPayment(id); } catch { /* bado inasubiri */ } }
  res.json({ payment: { id: p.id, status: p.status, amount: p.amount, receiptNo: p.receiptNo, kind: p.kind, detail: p.statusDetail } });
}));

vikundiRouter.post('/payments/:id/abandon', ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const own = await mineOrPaidByMe(req, id);
  if (!own.length) throw notFound('Malipo');
  const p = await abandonVikundiPayment(id);
  res.json({ payment: { id: p.id, status: p.status, abandoned: !!p.abandonedAt } });
}));

/**
 * Ripoti ya Mwenyekiti: waliosajiliwa, waliolipa ada ya usajili, na wanaodaiwa (ada + michango ya kawaida iliyopita).
 * Deni la michango = (vipindi tangu ajiunge x mchango wa kawaida) - alichochangia; kikundi bila mchango wa kawaida hakina deni la michango.
 */
vikundiRouter.get('/groups/:id/report', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const { month: qMonth } = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }).parse(req.query);
  const { m, g } = await myMembership(req, id);
  if (m.role !== 'MWENYEKITI' || m.status !== 'ACTIVE') throw forbidden('Ripoti hii ni ya Mwenyekiti wa kikundi');
  const rows = (await db.execute<{ id: string; memberNo: string; name: string; phone: string; role: string; status: string; createdAt: string; joinedAt: string | null;
    feeReceipt: string | null; feePaidAt: string | null; total: string; count: number; last: string | null }>(sql`
    select m.id, m.member_no as "memberNo", p.name, p.phone, m.role, m.status, m.created_at as "createdAt", m.joined_at as "joinedAt",
      (select receipt_no from vikundi_payments f where f.member_id = m.id and f.kind = 'JOIN_FEE' and f.status = 'SUCCEEDED' order by f.paid_at limit 1) as "feeReceipt",
      (select paid_at from vikundi_payments f where f.member_id = m.id and f.kind = 'JOIN_FEE' and f.status = 'SUCCEEDED' order by f.paid_at limit 1) as "feePaidAt",
      coalesce(sum(v.amount - coalesce(v.fines_amount, 0)) filter (where v.kind = 'CONTRIBUTION' and v.status = 'SUCCEEDED'), 0)::text as total,
      count(v.id) filter (where v.kind = 'CONTRIBUTION' and v.status = 'SUCCEEDED')::int as count,
      max(v.paid_at) filter (where v.kind = 'CONTRIBUTION' and v.status = 'SUCCEEDED') as last
    from vikundi_members m join vikundi_people p on p.id = m.person_id
    left join vikundi_payments v on v.member_id = m.id
    where m.group_id = ${id}
    group by m.id, p.name, p.phone order by m.member_no`)).rows;
  const per = g.contributionAmount && g.contributionFrequency !== 'ANY' ? D(g.contributionAmount) : null;
  const now = new Date();
  // vipindi (miezi / wiki) tangu ajiunge hadi leo, ikijumuisha kipindi cha sasa — kwa saa za Afrika Mashariki
  const eat = (d: Date) => new Date(d.getTime() + 3 * 3600_000);
  const periods = (from: Date) => {
    const a = eat(from), b = eat(now);
    if (g.contributionFrequency === 'WEEKLY') return Math.floor((b.getTime() - a.getTime()) / (7 * 86400_000)) + 1;
    return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + 1;
  };
  const fineRows = (await db.execute<{ memberId: string; t: string }>(sql`select member_id as "memberId", sum(amount)::text as t from vikundi_fines where group_id = ${id} and status = 'UNPAID' group by 1`)).rows;
  // VICOBA: hisa za mzunguko huu na madeni ya mikopo iliyotolewa
  const vic = isVicoba(g);
  const shareRows = vic ? (await db.execute<{ memberId: string; shares: number; value: string }>(sql`select member_id as "memberId", coalesce(sum(shares), 0)::int as shares, coalesce(sum(amount), 0)::text as value
    from vikundi_payments where group_id = ${id} and kind = 'SHARES' and status = 'SUCCEEDED' and cycle_no = ${g.cycleNo} group by 1`)).rows : [];
  const loanRows = vic ? (await db.execute<{ memberId: string; t: string }>(sql`select member_id as "memberId", sum(total_due - paid)::text as t from vikundi_loans where group_id = ${id} and status = 'DISBURSED' group by 1`)).rows : [];
  const members = rows.map((r) => {
    const feeOwed = r.status === 'PENDING_FEE' ? D(g.joinFee) : D(0);
    const fineOwed = D(fineRows.find((f) => f.memberId === r.id)?.t ?? 0);
    const loanOwed = D(loanRows.find((f) => f.memberId === r.id)?.t ?? 0);
    const sh = shareRows.find((f) => f.memberId === r.id);
    const n = per && r.status === 'ACTIVE' && r.joinedAt ? Math.max(0, periods(new Date(r.joinedAt))) : 0;
    const expected = per ? per.mul(n) : D(0);
    const diff = expected.minus(r.total);
    const contribOwed = diff.gt(0) ? diff : D(0);
    return { ...r, phone: local(r.phone), periods: n, expected: fmt2(expected), contribOwed: fmt2(contribOwed), feeOwed: fmt2(feeOwed), fineOwed: fmt2(fineOwed), loanOwed: fmt2(loanOwed), shares: sh?.shares ?? 0, sharesValue: fmt2(sh?.value ?? 0),
      owed: fmt2(feeOwed.plus(contribOwed).plus(fineOwed).plus(loanOwed)) };
  });
  const live = members.filter((x) => x.status !== 'LEFT');
  // michango ya kila mwezi (saa za Afrika Mashariki): miezi 6 iliyopita + mwezi uliochaguliwa
  const nowMonth = eat(now).toISOString().slice(0, 7);
  const month = qMonth ?? nowMonth;
  const monthly = (await db.execute<{ memberId: string; month: string; amount: string; count: number }>(sql`
    select member_id as "memberId", to_char(paid_at at time zone 'Africa/Dar_es_Salaam', 'YYYY-MM') as month, sum(amount - coalesce(fines_amount, 0))::text as amount, count(*)::int as count
    from vikundi_payments where group_id = ${id} and kind in ('CONTRIBUTION', 'SHARES') and status = 'SUCCEEDED'
      and paid_at >= (date_trunc('month', now() at time zone 'Africa/Dar_es_Salaam') - interval '5 months') at time zone 'Africa/Dar_es_Salaam'
       or (group_id = ${id} and kind in ('CONTRIBUTION', 'SHARES') and status = 'SUCCEEDED' and to_char(paid_at at time zone 'Africa/Dar_es_Salaam', 'YYYY-MM') = ${month})
    group by 1, 2`)).rows;
  const payments = (await db.execute<{ memberId: string; amount: string; paidAt: string; receiptNo: string | null; phone: string; payerName: string | null; byOther: boolean }>(sql`
    select member_id as "memberId", (amount - coalesce(fines_amount, 0))::text as amount, paid_at as "paidAt", receipt_no as "receiptNo", phone, payer_name as "payerName",
      (created_by_member_id is not null and created_by_member_id <> member_id) as "byOther"
    from vikundi_payments where group_id = ${id} and kind in ('CONTRIBUTION', 'SHARES') and status = 'SUCCEEDED'
      and to_char(paid_at at time zone 'Africa/Dar_es_Salaam', 'YYYY-MM') = ${month} order by paid_at`)).rows;
  const months: string[] = [];
  for (let i = 5; i >= 0; i--) { const d = eat(now); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); months.push(d.toISOString().slice(0, 7)); }
  const sum = (k: 'total' | 'owed' | 'feeOwed' | 'contribOwed' | 'fineOwed' | 'loanOwed' | 'sharesValue') => fmt2(live.reduce((t, x) => t.plus(x[k]), D(0)));
  res.json({
    group: { id: g.id, code: g.code, name: g.name, type: g.type, region: g.region, district: g.district, joinFee: g.joinFee, contributionAmount: g.contributionAmount, contributionFrequency: g.contributionFrequency,
      sharePrice: g.sharePrice, cycleNo: g.cycleNo },
    generatedAt: now, by: { name: req.vkPerson!.name, memberNo: m.memberNo },
    balance: await groupBalance(db, g.id),
    summary: {
      registered: live.length, feePaid: live.filter((x) => x.status === 'ACTIVE').length, feeUnpaid: live.filter((x) => x.status === 'PENDING_FEE').length,
      owing: live.filter((x) => D(x.owed).gt(0)).length, contributions: sum('total'), owed: sum('owed'), feeOwed: sum('feeOwed'), contribOwed: sum('contribOwed'), fineOwed: sum('fineOwed'), loanOwed: sum('loanOwed'), sharesValue: sum('sharesValue'), left: members.length - live.length,
    },
    members,
    monthlyReport: {
      month, months, expected: per ? fmt2(per) : null, frequency: g.contributionFrequency,
      grid: monthly.map((r) => ({ memberId: r.memberId, month: r.month, amount: fmt2(r.amount), count: r.count })),
      payments: payments.map((p) => ({ ...p, amount: fmt2(p.amount), phone: local(p.phone) })),
    },
  });
}));

/** Kiongozi anaongeza mwanachama */
// ------------------------------ v2.20: OMBA MSAADA (viongozi pekee) ------------------------------
const HR = schema.vikundiHelpRequests;
async function leaderOf(req: Request, groupId: string) {
  const { m, g } = await myMembership(req, groupId);
  if (!isLeader(m.role) || m.status !== 'ACTIVE') throw forbidden('Maombi ya msaada kwa CoopLink yanatumwa na viongozi wa kikundi');
  return { m, g };
}
vikundiRouter.get('/groups/:id/help', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  await leaderOf(req, id);
  const rows = (await db.execute<Record<string, unknown>>(sql`select h.id, h.request_no as "requestNo", h.category, h.details, h.status, h.messages, h.new_phone as "newPhone",
      h.new_phone_name as "newPhoneName", h.created_at as "createdAt", h.updated_at as "updatedAt", cp.name as "byName", tp.name as "targetName"
    from vikundi_help_requests h join vikundi_members cm on cm.id = h.created_by_member_id join vikundi_people cp on cp.id = cm.person_id
    left join vikundi_members tm on tm.id = h.target_member_id left join vikundi_people tp on tp.id = tm.person_id
    where h.group_id = ${id} order by h.created_at desc limit 50`)).rows;
  res.json({ requests: rows.map((r) => ({ ...r, newPhone: r.newPhone ? local(r.newPhone as string) : null })), categories: HELP_CATEGORIES, statuses: HELP_STATUS });
}));
vikundiRouter.post('/groups/:id/help', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ category: z.enum(Object.keys(HELP_CATEGORIES) as [HelpCategory]), details: z.string().trim().min(10, 'Eleza changamoto kwa ufupi (angalau herufi 10)').max(1000),
    targetMemberId: z.string().uuid().optional(), newPhone: phoneSchema.optional(), pin: vkPin }).parse(req.body);
  const { m, g } = await leaderOf(req, id);
  await checkPin(req, b.pin);
  let target: typeof schema.vikundiMembers.$inferSelect | undefined, newName: string | null = null;
  if (b.targetMemberId) {
    target = await db.query.vikundiMembers.findFirst({ where: and(eq(M.id, b.targetMemberId), eq(M.groupId, id)) });
    if (!target || target.status === 'LEFT') throw notFound('Mjumbe');
  }
  if (b.category === 'CHANGE_PHONE') {
    if (!target || !b.newPhone) throw badRequest('Chagua mjumbe na uweke namba yake mpya');
    const p = (await db.query.vikundiPeople.findFirst({ where: eq(schema.vikundiPeople.id, target.personId) }))!;
    if (p.phone === b.newPhone) throw badRequest('Namba mpya ni ileile ya zamani');
    const taken = await db.query.vikundiPeople.findFirst({ where: eq(schema.vikundiPeople.phone, b.newPhone) });
    if (taken) throw conflict(`Namba ${local(b.newPhone)} tayari inatumiwa kwenye CoopLink Vikundi`);
    const open = await db.query.vikundiHelpRequests.findFirst({ where: and(eq(HR.targetMemberId, target.id), eq(HR.category, 'CHANGE_PHONE'), inArray(HR.status, ['OPEN', 'IN_PROGRESS'])) });
    if (open) throw conflict(`Tayari kuna ombi #${open.requestNo} la kubadilisha namba ya mjumbe huyu`);
    const r = await resolvePhoneName(b.newPhone);
    if (r.status === 'NOT_FOUND') throw badRequest(`Namba ${local(b.newPhone)} haijasajiliwa kwenye mobile money. Hakikisha ni sahihi.`);
    newName = r.status === 'FOUND' ? r.name : null;
  }
  const [{ n }] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from vikundi_help_requests where group_id = ${id} and status in ('OPEN', 'IN_PROGRESS')`)).rows;
  if (n >= 10) throw new AppError(429, 'TOO_MANY_REQUESTS', 'Kikundi kina maombi 10 yanayoshughulikiwa. Subiri yajibiwe kwanza.');
  const by = (await db.query.vikundiPeople.findFirst({ where: eq(schema.vikundiPeople.id, m.personId) }))!;
  const [h] = await db.transaction(async (tx) => {
    const r = await tx.insert(HR).values({ groupId: id, createdByMemberId: m.id, category: b.category, details: b.details, targetMemberId: target?.id ?? null,
      newPhone: b.category === 'CHANGE_PHONE' ? b.newPhone! : null, newPhoneName: newName,
      messages: [{ from: 'GROUP', name: by.name, text: b.details, at: new Date().toISOString() }] }).returning();
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_HELP_CREATED', entity: 'VikundiHelpRequest', entityId: r[0].id, after: { groupId: id, category: b.category, byMember: m.memberNo, requestNo: r[0].requestNo }, ip: req.ip ?? null });
    return r;
  });
  await alertStaffHelp(h, g.name);
  res.status(201).json({ request: { id: h.id, requestNo: h.requestNo, status: h.status }, message: `Ombi #${h.requestNo} limetumwa kwa CoopLink. Utajulishwa kwa SMS likijibiwa.` });
}));
vikundiRouter.post('/help/:id/reply', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ text: z.string().trim().min(2).max(1000) }).parse(req.body);
  const h = await db.query.vikundiHelpRequests.findFirst({ where: eq(HR.id, id) });
  if (!h) throw notFound('Ombi');
  const { m } = await leaderOf(req, h.groupId);
  if (['RESOLVED', 'REJECTED'].includes(h.status) && h.resolvedAt && Date.now() - h.resolvedAt.getTime() > 7 * 86_400_000) throw conflict('Ombi hili lilifungwa zamani — tuma ombi jipya');
  const by = (await db.query.vikundiPeople.findFirst({ where: eq(schema.vikundiPeople.id, m.personId) }))!;
  await db.update(HR).set({ messages: [...(h.messages ?? []), { from: 'GROUP', name: by.name, text: b.text, at: new Date().toISOString() }],
    status: ['RESOLVED', 'REJECTED'].includes(h.status) ? 'OPEN' : h.status, resolvedAt: null, updatedAt: new Date() }).where(eq(HR.id, id));
  res.json({ ok: true });
}));

// ------------------------------ MAOMBI YA KUJIUNGA ------------------------------
vikundiRouter.post('/join-requests/:id/decide', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), pin: vkPin, note: z.string().trim().max(200).optional() }).parse(req.body);
  const jr = await db.query.vikundiJoinRequests.findFirst({ where: eq(JR.id, id) });
  if (!jr) throw notFound('Ombi');
  const { m, g } = await myMembership(req, jr.groupId);
  if (m.role !== 'MWENYEKITI' || m.status !== 'ACTIVE') throw forbidden('Maombi ya kujiunga yanapitishwa na Mwenyekiti wa kikundi');
  await checkPin(req, b.pin);
  if (jr.status !== 'PENDING') throw conflict('Ombi hili tayari limeamuliwa');
  if (b.decision === 'REJECT') {
    const [u] = await db.update(JR).set({ status: 'REJECTED', decidedByMemberId: m.id, decidedAt: new Date(), decisionNote: b.note ?? null })
      .where(and(eq(JR.id, id), eq(JR.status, 'PENDING'))).returning();
    if (!u) throw conflict('Ombi hili tayari limeamuliwa');
    await smsVk(db, 'VIKUNDI_JOIN_REQUEST', jr.phone, vkText(g.name, `Ombi lako la kujiunga na kikundi halikukubaliwa na viongozi.${b.note ? ` Sababu: ${b.note}` : ''}`), id);
    scheduleFlush(300);
    await log(req, 'VIKUNDI_JOIN_REJECT', id, { groupId: g.id, by: m.memberNo });
    return res.json({ ok: true, message: 'Ombi limekataliwa' });
  }
  const r = await db.transaction(async (tx) => {
    const [u] = await tx.update(JR).set({ status: 'APPROVED', decidedByMemberId: m.id, decidedAt: new Date(), decisionNote: b.note ?? null })
      .where(and(eq(JR.id, id), eq(JR.status, 'PENDING'))).returning();
    if (!u) throw conflict('Ombi hili tayari limeamuliwa');
    const r = await addMember(tx, { groupId: g.id, name: jr.name, phone: jr.phone, role: 'MWANACHAMA', byMemberId: m.id, verified: true });
    await tx.update(JR).set({ memberId: r.member.id }).where(eq(JR.id, id));
    await smsNewMember(tx, r);
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_MEMBER_ADD', entity: 'VikundiMember', entityId: r.member.id, after: { groupId: g.id, memberNo: r.member.memberNo, byMember: m.memberNo, joinRequestId: id }, ip: req.ip ?? null });
    return r;
  });
  scheduleFlush(300);
  const d = await sendWelcome(r);
  res.json({ ok: true, message: `${jr.name} amesajiliwa (${r.member.memberNo})`, member: { id: r.member.id, memberNo: r.member.memberNo }, delivery: { status: d.status, error: d.error, pin: d.pin } });
}));

// ------------------------------ TAARIFA (STATEMENTS) NA MWANACHAMA ------------------------------
const periodQ = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarehe ya mwanzo'), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarehe ya mwisho'),
  memberId: z.string().uuid().optional() });
/** Taarifa ya kikundi (wanachama wote hai — uwazi) au ya mwanachama (mwenyewe au kiongozi) kwa kipindi */
vikundiRouter.get('/groups/:id/statement', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const q = periodQ.parse(req.query);
  if (q.from > q.to) throw badRequest('Tarehe ya mwanzo iko baada ya tarehe ya mwisho');
  if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > 3 * 366) throw badRequest('Kipindi kisizidi miaka 3');
  const { m, g } = await myMembership(req, id);
  const leader = isLeader(m.role) && m.status === 'ACTIVE';
  const head = { group: { name: g.name, code: g.code, accountNo: fmtAccount(accountNo(g.code)), type: g.type }, generatedAt: new Date() };
  if (q.memberId) {
    if (q.memberId !== m.id && !leader) throw forbidden('Unaweza kuona taarifa yako mwenyewe tu');
    const det = await memberDetail(db, g.id, q.memberId, true);
    if (!det) throw notFound('Mwanachama');
    return res.json({ ...head, scope: 'MEMBER', member: det.member, ...(await memberStatement(db, g.id, q.memberId, q.from, q.to)) });
  }
  if (m.status !== 'ACTIVE') throw forbidden('Lipa kwanza ada ya usajili ili uone taarifa ya kikundi');
  res.json({ ...head, scope: 'GROUP', ...(await groupStatement(db, g, q.from, q.to)) });
}));
/** Taarifa za kina za mwanachama: kiongozi (yeyote) au mwanachama mwenyewe */
vikundiRouter.get('/groups/:id/members/:mid', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const mid = z.string().uuid().parse(req.params.mid);
  const { m } = await myMembership(req, id);
  const leader = isLeader(m.role) && m.status === 'ACTIVE';
  if (mid !== m.id && !leader) throw forbidden('Taarifa za kina za mwanachama mwingine zinaonekana kwa viongozi tu');
  const det = await memberDetail(db, id, mid, true);
  if (!det) throw notFound('Mwanachama');
  res.json(det);
}));

vikundiRouter.post('/groups/:id/members', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ name: z.string().trim().max(80).optional(), phone: phoneSchema }).parse(req.body);
  const { m } = await myMembership(req, id);
  leaderOnly(m);
  const who = await vkName(b.phone, b.name);
  const r = await db.transaction(async (tx) => {
    const r = await addMember(tx, { groupId: id, name: who.name, phone: b.phone, role: 'MWANACHAMA', byMemberId: m.id, verified: who.verified });
    await smsNewMember(tx, r);
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_MEMBER_ADD', entity: 'VikundiMember', entityId: r.member.id, after: { groupId: id, memberNo: r.member.memberNo, byMember: m.memberNo }, ip: req.ip ?? null });
    return r;
  });
  scheduleFlush(300); // SMS ya mwanachama mpya kwa wanachama wote (foleni) baada ya commit
  const d = await sendWelcome(r);
  res.status(201).json({ member: { id: r.member.id, memberNo: r.member.memberNo, status: r.member.status }, delivery: { status: d.status, error: d.error, pin: d.pin } });
}));

/** Kiongozi anamtumia mwanachama PIN mpya kwa SMS (PIN inaonekana hapa TU SMS ikishindwa kutumwa) */
vikundiRouter.post('/groups/:id/members/:mid/resend', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const { mid } = z.object({ mid: z.string().uuid() }).parse(req.params);
  const { m } = await myMembership(req, id);
  leaderOnly(m);
  const t = await db.query.vikundiMembers.findFirst({ where: and(eq(M.id, mid), eq(M.groupId, id)) });
  if (!t || t.status === 'LEFT') throw notFound('Mwanachama');
  if (t.id === m.id) throw badRequest('Kwa PIN yako mwenyewe tumia "Badilisha PIN" au "Umesahau PIN?"');
  const r = await resendAccess(t.id);
  await log(req, 'VIKUNDI_PIN_RESENT', t.id, { byMember: m.memberNo, sms: r.status });
  res.json({ delivery: { status: r.status, error: r.error, pin: r.pin } });
}));

/**
 * v2.19: MWENYEKITI PEKEE anaondoa mjumbe, na kwa sababu moja tu: KUTOLIPA ADA.
 *  - JOIN_FEE: hajalipa ada ya usajili (bado hajawa mjumbe hai);
 *  - MONTHLY: hajalipa mchango wa mwezi (amechelewa mwezi uliopita au mwezi huu baada ya tarehe ya mwisho), au ana faini ambazo hazijalipwa.
 * Hafutwi: anakuwa LEFT (michango yake inabaki kwenye kumbukumbu za kikundi). Anajulishwa kwa SMS. PIN ya Mwenyekiti inahitajika.
 */
vikundiRouter.post('/groups/:id/members/:mid/leave', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const { mid } = z.object({ mid: z.string().uuid() }).parse(req.params);
  const b = z.object({ reason: z.enum(['JOIN_FEE', 'MONTHLY']), note: z.string().trim().max(200).optional(), pin: pinField }).parse(req.body);
  const { m, g } = await chairWithPin(req, id, b.pin);
  const t = await db.query.vikundiMembers.findFirst({ where: and(eq(M.id, mid), eq(M.groupId, id)) });
  if (!t || t.status === 'LEFT') throw notFound('Mjumbe');
  if (t.id === m.id) throw badRequest('Huwezi kujiondoa mwenyewe');
  if (isLeader(t.role)) throw badRequest('Kiongozi anaondolewa na CoopLink (Owner)');
  const why = await nonPayment(g, t);
  if (b.reason === 'JOIN_FEE' && !why.joinFee) throw badRequest('Mjumbe huyu ameshalipa ada ya usajili');
  if (b.reason === 'MONTHLY' && !why.monthly) throw badRequest('Mjumbe huyu hana deni la ada ya mwezi wala faini — hawezi kuondolewa kwa sababu hii');
  const open = await db.query.vikundiLoans.findFirst({ where: and(eq(schema.vikundiLoans.memberId, t.id), inArray(schema.vikundiLoans.status, ['PENDING', 'APPROVED', 'DISBURSED'])) });
  if (open) throw conflict('Mjumbe huyu ana mkopo unaoendelea — hawezi kuondolewa mpaka umalizike');
  const label = b.reason === 'JOIN_FEE' ? 'kutolipa ada ya usajili' : `kutolipa ada ya mwezi${why.detail ? ` (${why.detail})` : ''}`;
  const person = (await db.execute<{ phone: string; name: string }>(sql`select p.phone, p.name from vikundi_people p where p.id = ${t.personId}`)).rows[0];
  await db.transaction(async (tx) => {
    const [u] = await tx.update(M).set({ status: 'LEFT', leftAt: new Date() }).where(and(eq(M.id, t.id), sql`${M.status} <> 'LEFT'`)).returning();
    if (!u) throw conflict('Mjumbe huyu tayari ameondolewa');
    await smsVk(tx, 'VIKUNDI_MEMBER_REMOVED', person.phone, vkText(g.name, `${person.name.split(' ')[0]}, umeondolewa kwenye kikundi kwa ${label}. Wasiliana na Mwenyekiti.`), t.id);
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_MEMBER_LEFT', entity: 'VikundiMember', entityId: t.id, after: { reason: b.reason, label, note: b.note ?? null, byMember: m.memberNo }, ip: req.ip ?? null });
  });
  scheduleFlush(300);
  res.json({ ok: true, message: `${person.name} ameondolewa kwa ${label}` });
}));

/** Je, mjumbe ana deni la ada? (sharti pekee la kumwondoa) */
async function nonPayment(g: typeof schema.vikundiGroups.$inferSelect, t: typeof schema.vikundiMembers.$inferSelect) {
  if (t.status === 'PENDING_FEE') return { joinFee: true, monthly: false, detail: null as string | null };
  const fines = await unpaidFines(t.id);
  const periods: string[] = [];
  if (g.fineDueDay) {
    const cur = eatMonth();
    const [y, mo] = cur.split('-').map(Number);
    for (const p of [new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7), cur]) {
      const late = await lateMembers(g.id, p);
      if (late.configured && late.passed && late.late.some((x) => x.id === t.id && D(x.after).plus(x.byDue).lt(late.expected ?? '0.01'))) periods.push(monthLabel(p));
    }
  }
  else {
    // kikundi bila kanuni ya faini: mwezi uliopita mzima — kama alikuwa mjumbe hai mwezi wote na hakulipa mchango wa kawaida
    const cur = eatMonth();
    const [y, mo] = cur.split('-').map(Number);
    const prev = new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7);
    const start = new Date(Date.UTC(y, mo - 2, 1, -3)), end = new Date(Date.UTC(y, mo - 1, 1, -3));
    if (t.joinedAt && t.joinedAt < start) {
      const [r] = (await db.execute<{ paid: string }>(sql`select coalesce(sum(amount - coalesce(fines_amount, 0)), 0)::text as paid from vikundi_payments
        where member_id = ${t.id} and kind in ('CONTRIBUTION', 'SHARES') and status = 'SUCCEEDED' and paid_at >= ${start} and paid_at < ${end}`)).rows;
      const need = g.contributionAmount && g.contributionFrequency === 'MONTHLY' ? D(g.contributionAmount) : D('0.01');
      if (D(r.paid).lt(need)) periods.push(monthLabel(prev));
    }
  }
  const detail = [periods.length ? `mchango wa ${periods.join(', ')}` : '', fines.length ? `faini ${fines.length}` : ''].filter(Boolean).join(', ');
  return { joinFee: false, monthly: periods.length > 0 || fines.length > 0, detail: detail || null };
}

/** Kiongozi anaomba matumizi / msaada */
vikundiRouter.post('/groups/:id/expenses', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({
    category: z.enum(Object.keys(VK_CATEGORIES) as [keyof typeof VK_CATEGORIES]),
    beneficiaryMemberId: z.string().uuid().optional(),
    beneficiaryName: z.string().trim().min(3, 'Weka jina la anayepokea').max(80),
    payoutPhone: phoneSchema,
    amount: z.coerce.number().int('Kiasi kiwe shilingi kamili').min(1000, 'Kiasi cha chini ni TSh 1,000'),
    reason: z.string().trim().min(10, 'Eleza sababu kwa ufupi (angalau herufi 10)').max(400),
    pin: z.string().regex(/^\d{4,6}$/, 'Weka PIN yako kuthibitisha ombi'),
  }).parse(req.body);
  const { m, g } = await myMembership(req, id);
  leaderOnly(m);
  // Friends & Family: ombi la kutoa pesa linaanzishwa na Katibu tu
  const ff = !isVicoba(g);
  if (ff && m.role !== 'KATIBU') throw forbidden('Ombi la kutoa pesa linaanzishwa na Katibu wa kikundi');
  if (!(await bcrypt.compare(b.pin, req.vkPerson!.pinHash))) throw new AppError(400, 'BAD_PIN', 'PIN si sahihi');
  if (g.status !== 'ACTIVE') throw badRequest('Kikundi kimesimamishwa');
  // ulinzi: namba ya kupokea lazima iwe imesajiliwa kwenye mobile money; jina lake linaonyeshwa kwa viongozi kabla ya kuidhinisha
  const look = await resolvePhoneName(b.payoutPhone);
  if (look.status === 'NOT_FOUND') throw badRequest(`Namba ${local(b.payoutPhone)} haijasajiliwa kwenye mobile money — pesa haiwezi kutumwa huko`);
  const payoutName = look.status === 'FOUND' ? look.name : null;
  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_groups where id = ${g.id} for update`);
    if (b.beneficiaryMemberId && !(await tx.query.vikundiMembers.findFirst({ where: and(eq(M.id, b.beneficiaryMemberId), eq(M.groupId, g.id)) }))) throw badRequest('Mnufaika si mwanachama wa kikundi hiki');
    const bal = await groupBalance(tx, g.id);
    const pending = (await tx.execute<{ t: string }>(sql`select coalesce(sum(amount),0)::text as t from vikundi_expenses where group_id = ${g.id} and status = 'PENDING_APPROVAL'`)).rows[0].t;
    if (D(b.amount).gt(bal.available)) throw badRequest(`Kiasi kinazidi salio linalopatikana (${tsh(bal.available)})`);
    if (D(b.amount).plus(pending).gt(bal.available)) throw badRequest(`Kuna maombi mengine yanayosubiri (${tsh(pending)}). Salio halitoshi kwa yote — subirini yaamuliwe kwanza.`);
    const [e] = await tx.insert(X).values({
      groupId: g.id, expenseNo: `VKM-${String(await vkNext(tx, 'EXPENSE')).padStart(6, '0')}`, category: b.category, beneficiaryMemberId: b.beneficiaryMemberId ?? null,
      beneficiaryName: b.beneficiaryName, payoutPhone: b.payoutPhone, payoutName, amount: fmt2(b.amount), reason: b.reason, requestedByMemberId: m.id,
      // aliyeomba amethibitisha kwa PIN yake: idhini ya kwanza kati ya tatu
      decisions: [{ memberId: m.id, name: req.vkPerson!.name, role: m.role, decision: 'APPROVE', note: 'Ameomba', at: new Date().toISOString() }],
    }).returning();
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_EXPENSE_REQUEST', entity: 'VikundiExpense', entityId: e.id, after: { group: g.code, amount: e.amount, by: m.memberNo }, ip: req.ip ?? null });
    if (ff) await smsExpenseToRole(tx, e, g, 'MWEKA_HAZINA'); // hatua ya 2: Mweka hazina anakagua
    else await smsExpenseRequested(tx, e, g, req.vkPerson!.name);
    return e;
  });
  res.status(201).json({ expense: out });
}));

/** Kiongozi mwingine anaidhinisha au kukataa (kwa PIN yake) */
vikundiRouter.post('/expenses/:id/decide', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(300).optional(), pin: z.string().regex(/^\d{4,6}$/, 'Weka PIN yako kuthibitisha') }).parse(req.body);
  if (!(await bcrypt.compare(b.pin, req.vkPerson!.pinHash))) throw new AppError(400, 'BAD_PIN', 'PIN si sahihi');
  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_expenses where id = ${id} for update`);
    const e = await tx.query.vikundiExpenses.findFirst({ where: eq(X.id, id) });
    if (!e) throw notFound('Ombi');
    const m = await tx.query.vikundiMembers.findFirst({ where: and(eq(M.groupId, e.groupId), eq(M.personId, req.vkPerson!.id), eq(M.status, 'ACTIVE')) });
    if (!m) throw forbidden('Wewe si mwanachama hai wa kikundi hiki');
    leaderOnly(m);
    if (e.status !== 'PENDING_APPROVAL') throw conflict('Ombi hili tayari limeamuliwa');
    const decisions = (e.decisions as { memberId: string; decision: string }[]) ?? [];
    if (e.requestedByMemberId === m.id || decisions.some((d) => d.memberId === m.id)) throw conflict('Tayari umetoa uamuzi wako kwa ombi hili');
    const g = (await tx.query.vikundiGroups.findFirst({ where: eq(G.id, e.groupId) }))!;
    // Friends & Family: hatua kwa mpangilio — Mweka hazina kwanza, kisha Mwenyekiti
    const ff = !isVicoba(g);
    const turn = ff ? ffNextRole(decisions as { role?: string; decision: string }[]) : null;
    if (ff && turn && m.role !== turn) throw forbidden(`Ombi hili liko kwa ${VK_ROLES[turn]} sasa`);
    const next = [...decisions, { memberId: m.id, name: req.vkPerson!.name, role: m.role, decision: b.decision, note: b.note ?? null, at: new Date().toISOString() }];
    const approvals = next.filter((d) => d.decision === 'APPROVE').length;
    let status = e.status;
    if (b.decision === 'REJECT') status = 'REJECTED';
    else if (ff ? ffNextRole(next) === null : approvals >= VK_APPROVALS) {
      const bal = await groupBalance(tx, g.id);
      if (D(e.amount).gt(bal.available)) throw badRequest(`Salio linalopatikana (${tsh(bal.available)}) halitoshi kuidhinisha ombi hili`);
      status = 'APPROVED';
    }
    const [u] = await tx.update(X).set({ decisions: next, status, approvedAt: status === 'APPROVED' ? new Date() : null }).where(eq(X.id, id)).returning();
    await tx.insert(schema.auditLogs).values({ action: `VIKUNDI_EXPENSE_${b.decision}`, entity: 'VikundiExpense', entityId: id, after: { by: m.memberNo, status }, ip: req.ip ?? null });
    if (ff && m.role === 'MWEKA_HAZINA') {
      // hatua ya 3: wajumbe wote wanajulishwa uamuzi wa Mweka hazina; hatua ya 4: Mwenyekiti anaombwa kuamua
      await smsExpenseStep(tx, u, g, b.decision === 'APPROVE');
      if (status === 'PENDING_APPROVAL') await smsExpenseToRole(tx, u, g, 'MWENYEKITI');
    } else if (status === 'REJECTED') await smsExpenseRejected(tx, u, g, req.vkPerson!.name, ff);
    if (status === 'APPROVED') await smsExpenseApproved(tx, u, g); // hatua ya 5: kwa wajumbe wote; ombi linakwenda CoopLink
    return u;
  });
  if (out.status === 'APPROVED') autoPayout('EXPENSE', out.id); // mfumo unatuma kupitia akaunti iliyochaguliwa (Abliner/TeePay) kama Owner amewasha
  res.json({ expense: out });
}));

/** Aliyeomba anaweza kuondoa ombi kabla halijaamuliwa */
vikundiRouter.post('/expenses/:id/cancel', pinChanged, ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const e = await db.query.vikundiExpenses.findFirst({ where: eq(X.id, id) });
  if (!e) throw notFound('Ombi');
  const m = await db.query.vikundiMembers.findFirst({ where: and(eq(M.id, e.requestedByMemberId), eq(M.personId, req.vkPerson!.id)) });
  if (!m) throw forbidden('Ni aliyeomba tu anayeweza kuondoa ombi');
  if (e.status !== 'PENDING_APPROVAL') throw conflict('Ombi hili tayari limeamuliwa');
  await db.update(X).set({ status: 'CANCELLED' }).where(eq(X.id, id));
  res.json({ ok: true });
}));
