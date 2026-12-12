// =====================================================================
//  COOPLINK VIKUNDI — upande wa Owner (v2.11)
//  Kufungua vikundi na viongozi, kuona michango/matumizi, kusimamisha, na dawati la kutuma fedha za msaada
//  ulioidhinishwa na viongozi wa kikundi. Fedha zinawekwa "zimelipwa" TU kwa kumbukumbu ya muamala halisi.
// =====================================================================
import { Router } from 'express';
import { enqueue, scheduleFlush } from '../../lib/sms';
import { staffWith } from '../../lib/reminders';
import { PROVIDER_LABEL, providerReady, resolvePayout, startPayout, syncPayout, type PayoutProvider } from '../../lib/vikundi-payout';
import { ABLINER_MIN_PAYOUT, ablinerBalance, ablinerConfig } from '../../lib/abliner';
import { accountNo, fmtAccount } from '../../lib/vikundi-account';
import { changePersonPhone, groupHealth, groupHistory, HELP_CATEGORIES, HELP_STATUS, restoreMember, setLeader } from '../../lib/vikundi-support';
import { getCapabilities, teepayConfig } from '../../lib/teepay';
import { isVicoba, markLoanDisbursed, markShareoutLinePaid, vicobaState } from '../../lib/vicoba';
import { z } from 'zod';
import { desc, eq, sql } from 'drizzle-orm';
import { db, schema } from '../../db';
import { ah, phoneSchema, uuidParam } from '../../lib/http';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { requirePermission, requireReauth } from '../../middleware/auth';
import { audit } from '../../lib/audit';
import { getSetting, setSetting } from '../../lib/settings';
import { fmt2 } from '../../lib/money';
import { addMember, local, smsVk, vkText, markExpensePaid, retryFailedVikundiSms, vikundiSmsHealth, lastAccessSms, resendAccess, smsNewMember, sendWelcome, groupBalance, memberTotals, smsExpensePaid, syncVikundiPayment, vkName, vkNext, VK_APPROVALS, VK_CATEGORIES, VK_ROLES, VK_TYPES } from '../../lib/vikundi';

export const ownerVikundiRouter = Router();
const G = schema.vikundiGroups;
const X = schema.vikundiExpenses;

ownerVikundiRouter.get('/', requirePermission('vikundi.read'), ah(async (_req, res) => {
  const rows = (await db.execute<Record<string, unknown>>(sql`
    select g.id, g.code, g.name, g.type, g.status, g.region, g.district, g.join_fee as "joinFee", g.created_at as "createdAt",
      (select count(*) from vikundi_members m where m.group_id = g.id and m.status = 'ACTIVE')::int as "active",
      (select count(*) from vikundi_members m where m.group_id = g.id and m.status = 'PENDING_FEE')::int as "pendingFee",
      coalesce((select sum(amount - coalesce(fines_amount, 0)) from vikundi_payments v where v.group_id = g.id and v.kind in ('CONTRIBUTION', 'SHARES', 'SOCIAL') and v.status = 'SUCCEEDED'), 0)::text as "collected",
      (select count(*) from vikundi_loans l where l.group_id = g.id and l.status = 'APPROVED')::int as "loansToSend",
      coalesce((select sum(amount) from vikundi_expenses x where x.group_id = g.id and x.status = 'PAID'), 0)::text as "paidOut",
      (select count(*) from vikundi_expenses x where x.group_id = g.id and x.status = 'APPROVED')::int as "toPay"
    from vikundi_groups g order by g.created_at desc`)).rows;
  const [t] = (await db.execute<Record<string, string | number>>(sql`
    select coalesce(sum(amount) filter (where kind = 'JOIN_FEE'), 0)::text as "joinFees",
      coalesce(sum(amount - coalesce(fines_amount, 0)) filter (where kind in ('CONTRIBUTION', 'SHARES', 'SOCIAL')), 0)::text as "contributions",
      count(*) filter (where kind = 'JOIN_FEE')::int as "joinCount"
    from vikundi_payments where status = 'SUCCEEDED'`)).rows;
  // dawati la malipo: msaada ulioidhinishwa + mikopo ya VICOBA ya kutuma + mgao ambao haujalipwa
  const [q] = (await db.execute<{ n: number; total: string }>(sql`select (a.n + b.n + c.n)::int as n, (a.t + b.t + c.t)::text as total from
    (select count(*) as n, coalesce(sum(amount), 0) as t from vikundi_expenses where status = 'APPROVED') a,
    (select count(*) as n, coalesce(sum(principal), 0) as t from vikundi_loans where status = 'APPROVED') b,
    (select count(*) as n, coalesce(sum((l->>'payout')::numeric), 0) as t from vikundi_shareouts s, jsonb_array_elements(coalesce(s.lines, '[]'::jsonb)) l
      where s.status = 'APPROVED' and l->>'paidAt' is null and (l->>'payout')::numeric > 0) c`)).rows;
  const health = await groupHealth();
  const [hq] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from vikundi_help_requests where status in ('OPEN', 'IN_PROGRESS')`)).rows;
  res.json({ helpOpen: hq.n, groups: rows.map((r) => ({ ...r, accountNo: fmtAccount(accountNo(String(r.code))), issues: health[String(r.id)] ?? [] })), totals: { ...t, payoutQueue: q.n, payoutTotal: q.total }, types: VK_TYPES, joinFee: (await getSetting('vikundi')).joinFee, smsHealth: await vikundiSmsHealth() });
}));

const leader = z.object({ name: z.string().trim().max(80).optional(), phone: phoneSchema });
ownerVikundiRouter.post('/', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(3, 'Weka jina la kikundi').max(80),
    type: z.enum(Object.keys(VK_TYPES) as [keyof typeof VK_TYPES]),
    description: z.string().trim().max(300).optional(),
    region: z.string().trim().max(60).optional(), district: z.string().trim().max(60).optional(),
    contributionAmount: z.coerce.number().int().min(0).max(5_000_000).optional(),
    contributionFrequency: z.enum(['WEEKLY', 'MONTHLY', 'ANY']).default('MONTHLY'),
    // VICOBA TWIGA: hisa, mfuko wa jamii na mikopo
    sharePrice: z.coerce.number().int().min(100, 'Bei ya hisa isipungue TSh 100').max(1_000_000).optional(),
    maxSharesWeek: z.coerce.number().int().min(1).max(20).default(5),
    socialFundAmount: z.coerce.number().int().min(0).max(1_000_000).optional(),
    loanInterestPct: z.coerce.number().min(0).max(50).optional(),
    loanMultiplier: z.coerce.number().int().min(1).max(5).default(3),
    loanMaxMonths: z.coerce.number().int().min(1).max(12).default(3),
    // viongozi watatu ni lazima: fedha zinatolewa TU wote watatu wakiidhinisha
    leaders: z.object({ MWENYEKITI: leader, KATIBU: leader, MWEKA_HAZINA: leader }),
  }).parse(req.body);
  const vic = b.type === 'VICOBA';
  if (vic && !b.sharePrice) throw badRequest('Weka bei ya hisa moja ya VICOBA');
  if (vic && b.loanInterestPct == null) throw badRequest('Weka riba ya mikopo kwa mwezi (%) — weka 0 kama hakuna riba');
  const phones = Object.values(b.leaders).map((l) => l.phone);
  if (new Set(phones).size !== phones.length) throw badRequest('Kila kiongozi awe na namba yake ya simu');
  // majina yanatoka usajili wa mobile money (kabla ya muamala wa DB)
  const names = {} as Record<'MWENYEKITI' | 'KATIBU' | 'MWEKA_HAZINA', { name: string; verified: boolean }>;
  for (const role of ['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'] as const) names[role] = await vkName(b.leaders[role].phone, b.leaders[role].name, `Simu ya ${VK_ROLES[role]}`);
  const joinFee = (await getSetting('vikundi')).joinFee;
  const added: Awaited<ReturnType<typeof addMember>>[] = [];
  const out = await db.transaction(async (tx) => {
    const code = `VK-${String(await vkNext(tx, 'GROUP')).padStart(4, '0')}`;
    const [g] = await tx.insert(G).values({
      code, name: b.name, type: b.type, description: b.description || null, region: b.region || null, district: b.district || null,
      contributionAmount: !vic && b.contributionAmount ? fmt2(b.contributionAmount) : null, contributionFrequency: vic ? 'WEEKLY' : b.contributionFrequency,
      ...(vic ? { sharePrice: fmt2(b.sharePrice!), maxSharesWeek: b.maxSharesWeek, socialFundAmount: b.socialFundAmount ? fmt2(b.socialFundAmount) : null,
        loanInterestPct: fmt2(b.loanInterestPct!), loanMultiplier: b.loanMultiplier, loanMaxMonths: b.loanMaxMonths, cycleStartedAt: new Date() } : {}),
      approvalsRequired: VK_APPROVALS, joinFee: fmt2(joinFee), createdById: req.auth!.userId,
    }).returning();
    for (const role of ['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'] as const) {
      added.push(await addMember(tx, { groupId: g.id, name: names[role].name, phone: b.leaders[role].phone, role, byUserId: req.auth!.userId, verified: names[role].verified }));
    }
    await audit(tx, req, { action: 'VIKUNDI_GROUP_CREATE', entity: 'VikundiGroup', entityId: g.id, after: { code, name: g.name, type: g.type, joinFee: g.joinFee, leaders: phones.length } });
    // wafanyakazi wa CoopLink wanaosimamia vikundi (ruhusa vikundi.read) wanajulishwa — isipokuwa aliyesajili
    const staff = (await staffWith('vikundi.read')).filter((u) => u.id !== req.auth!.userId);
    if (staff.length) {
      const by = (await tx.query.users.findFirst({ where: eq(schema.users.id, req.auth!.userId), columns: { fullName: true } }))?.fullName.split(' ')[0] ?? 'CoopLink';
      const chair = added.find((a) => a.member.role === 'MWENYEKITI')!;
      const place = [g.district, g.region].filter(Boolean).join(', ');
      const text = `CoopLink Vikundi: Kikundi kipya ${code} "${g.name.slice(0, 40)}"${place ? ` (${place})` : ''} kimesajiliwa na ${by}. Mwenyekiti: ${chair.person.name} ${local(chair.person.phone)}.`;
      await enqueue(tx, staff.map((u) => ({ kind: 'STAFF_ALERT' as const, phone: u.phone, userId: u.id, text, referenceType: 'VikundiGroup', referenceId: g.id })));
    }
    return g;
  });
  scheduleFlush(300); // SMS kwa wafanyakazi wa CoopLink baada ya commit
  const delivery = [];
  for (const a of added) { const d = await sendWelcome(a); delivery.push({ role: a.member.role, phone: a.person.phone, status: d.status, pin: d.pin }); }
  res.status(201).json({ group: out, delivery });
}));

ownerVikundiRouter.get('/payouts', requirePermission('vikundi.read'), ah(async (_req, res) => {
  const rows = (await db.execute<Record<string, unknown>>(sql`
    select x.*, g.name as "groupName", g.code as "groupCode" from vikundi_expenses x join vikundi_groups g on g.id = x.group_id
    where x.status in ('APPROVED') order by x.approved_at asc`)).rows;
  const recent = (await db.execute<Record<string, unknown>>(sql`
    select x.*, g.name as "groupName", g.code as "groupCode" from vikundi_expenses x join vikundi_groups g on g.id = x.group_id
    where x.status = 'PAID' order by x.paid_at desc limit 30`)).rows;
  // VICOBA: mikopo iliyoidhinishwa (ya kutuma) na mgao uliodhinishwa (kila mwanachama)
  const loans = (await db.execute<Record<string, unknown>>(sql`
    select l.id, l.loan_no as "loanNo", l.principal, l.total_due as "totalDue", l.months, l.payout_phone as "payoutPhone", l.approved_at as "approvedAt", l.reason,
      p.name, m.member_no as "memberNo", g.name as "groupName", g.code as "groupCode", g.id as "groupId"
    from vikundi_loans l join vikundi_members m on m.id = l.member_id join vikundi_people p on p.id = m.person_id join vikundi_groups g on g.id = l.group_id
    where l.status = 'APPROVED' order by l.approved_at asc`)).rows.map((r) => ({ ...r, payoutPhone: local(r.payoutPhone as string) }));
  const so = await db.execute<{ id: string; cycleNo: number; lines: { memberId: string; name: string; memberNo: string; phone: string; shares: number; payout: string; paidAt: string | null }[]; groupName: string; groupCode: string; approvedAt: string }>(sql`
    select s.id, s.cycle_no as "cycleNo", s.lines, s.approved_at as "approvedAt", g.name as "groupName", g.code as "groupCode" from vikundi_shareouts s join vikundi_groups g on g.id = s.group_id
    where s.status = 'APPROVED' order by s.approved_at asc`);
  const shareouts = so.rows.flatMap((s) => (s.lines ?? []).filter((l) => !l.paidAt && Number(l.payout) > 0)
    .map((l) => ({ shareoutId: s.id, cycleNo: s.cycleNo, groupName: s.groupName, groupCode: s.groupCode, approvedAt: s.approvedAt, ...l })));
  // hali ya malipo ya TeePay ya kila kitu (inatumwa / imeshindwa na sababu)
  const pos = await db.select().from(schema.vikundiPayouts).orderBy(sql`${schema.vikundiPayouts.createdAt} desc`).limit(300);
  const last = (purpose: string, refId: string, line?: string) => pos.find((p) => p.purpose === purpose && p.refId === refId && (p.lineMemberId ?? undefined) === line) ?? null;
  const view = (p: typeof pos[number] | null) => p && { id: p.id, status: p.status, statusDetail: p.statusDetail, lastError: p.lastError, reference: p.reference, fee: p.fee, amount: p.amount, trigger: p.trigger, provider: p.provider, total: p.total, createdAt: p.createdAt, updatedAt: p.updatedAt };
  res.json({
    queue: (rows as { id: string }[]).map((x) => ({ ...x, payout: view(last('EXPENSE', x.id)) })), recent, categories: VK_CATEGORIES,
    loans: loans.map((x) => ({ ...x, payout: view(last('LOAN', (x as unknown as { id: string }).id)) })),
    shareouts: shareouts.map((x) => ({ ...x, payout: view(last('SHAREOUT', x.shareoutId, x.memberId)) })),
    payouts: pos.slice(0, 30).map(view),
    ...(await (async () => {
      const settings = await getSetting('vikundi');
      const provider: PayoutProvider = settings.payoutProvider === 'TEEPAY' ? 'TEEPAY' : 'ABLINER';
      return { provider, providerLabel: PROVIDER_LABEL[provider], providerReady: providerReady(provider), teepay: providerReady(provider), settings };
    })()),
  });
}));

ownerVikundiRouter.get('/settings', requirePermission('vikundi.read'), ah(async (_req, res) => res.json(await getSetting('vikundi', { fresh: true }))));
ownerVikundiRouter.put('/settings', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const b = z.object({
    joinFee: z.coerce.number().int().min(500, 'Kiwango cha chini cha malipo ya simu ni TSh 500').max(100_000),
    autoPayout: z.boolean().default(false),
    autoPayoutMax: z.coerce.number().int().min(1000).max(5_000_000).default(500_000),
    payoutFeeFrom: z.enum(['GROUP', 'COOPLINK']).default('GROUP'),
    groupDailyMax: z.coerce.number().int().min(1000).max(50_000_000).default(1_000_000),
    payoutProvider: z.enum(['ABLINER', 'TEEPAY']).default('ABLINER'),
  }).parse(req.body);
  await requireReauth(req);
  const before = await getSetting('vikundi', { fresh: true });
  await db.transaction(async (tx) => {
    await setSetting(tx, 'vikundi', b, req.auth!.userId);
    await audit(tx, req, { action: 'VIKUNDI_SETTINGS', entity: 'PlatformSetting', entityId: null, before, after: b });
  });
  res.json(b);
}));

/**
 * Je, akaunti iliyochaguliwa inaweza kutuma pesa? Inasomwa moja kwa moja kutoka kwa mtoa huduma.
 * Salio la akaunti ya Abliner linaonyeshwa kwa wafanyakazi wa CoopLink TU (vikundi havilioni kamwe).
 */
ownerVikundiRouter.get('/payout-check', requirePermission('vikundi.read'), ah(async (req, res) => {
  const cfg = await getSetting('vikundi', { fresh: true });
  const provider: PayoutProvider = req.query.provider === 'TEEPAY' ? 'TEEPAY' : req.query.provider === 'ABLINER' ? 'ABLINER' : (cfg.payoutProvider === 'TEEPAY' ? 'TEEPAY' : 'ABLINER');
  if (provider === 'ABLINER') {
    if (!ablinerConfig().enabled) return res.json({ provider, configured: false, payouts: false, message: 'ABLINER_API_KEY / ABLINER_WEBHOOK_SECRET hazipo kwenye Railway' });
    try {
      const balance = await ablinerBalance();
      return res.json({ provider, configured: true, payouts: true, balance, minPayout: ABLINER_MIN_PAYOUT,
        message: `Abliner imeunganishwa. Pesa za vikundi zitatoka kwenye salio la Abliner (kiwango cha chini cha kutuma TSh ${ABLINER_MIN_PAYOUT.toLocaleString('en-US')})` });
    } catch (e) {
      return res.json({ provider, configured: true, payouts: false, message: `Imeshindikana kuwasiliana na Abliner: ${(e as Error).message}` });
    }
  }
  if (!teepayConfig().enabled) return res.json({ provider, configured: false, payouts: false, message: 'TEEPAY_API_KEY haipo kwenye Railway' });
  try {
    const c = (await getCapabilities()).data;
    const ok = !!(c.features?.payouts || c.features?.disbursement_create);
    res.json({ provider, configured: true, payouts: ok, environment: c.environment, releaseStage: c.release_stage ?? null,
      message: ok ? 'Ufunguo wa TeePay una ruhusa ya kutuma pesa' : 'Ufunguo wa TeePay HAUNA ruhusa ya kutuma pesa (disbursement:create) — omba TeePay waiwashe' });
  } catch (e) {
    res.json({ provider, configured: true, payouts: false, message: `Imeshindikana kuwasiliana na TeePay: ${(e as Error).message}` });
  }
}));

/** Mfanyakazi wa Fedha: tuma kupitia TeePay sasa (nenosiri linahitajika). Hakuna kikomo cha "auto" hapa. */
ownerVikundiRouter.post('/payouts/send', requirePermission('vikundi.payout'), ah(async (req, res) => {
  const b = z.object({ purpose: z.enum(['EXPENSE', 'LOAN', 'SHAREOUT']), refId: z.string().uuid(), lineMemberId: z.string().uuid().optional(),
    confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  await requireReauth(req);
  const r = await startPayout(b.purpose, b.refId, { trigger: 'USER', userId: req.auth!.userId, lineMemberId: b.lineMemberId });
  await audit(db, req, { action: 'VIKUNDI_PAYOUT_REQUESTED', entity: 'VikundiPayout', entityId: 'payout' in r && r.payout ? r.payout.id : null, after: { purpose: b.purpose, refId: b.refId, lineMemberId: b.lineMemberId ?? null } });
  res.json(r);
}));
ownerVikundiRouter.post('/payouts/:id/sync', requirePermission('vikundi.payout'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  res.json({ payout: await syncPayout(id) });
}));
/** Thibitisha matokeo ya malipo ambayo mtoa huduma hajathibitisha (baada ya kukagua dashboard yake). Nenosiri + sababu. */
ownerVikundiRouter.post('/payouts/:id/resolve', requirePermission('vikundi.payout'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ outcome: z.enum(['SUCCEEDED', 'FAILED']), reference: z.string().trim().max(120).optional(),
    note: z.string().trim().min(5, 'Eleza ulichoona kwenye dashboard').max(300), confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  await requireReauth(req);
  const payout = await resolvePayout(id, { outcome: b.outcome, reference: b.reference, note: b.note, userId: req.auth!.userId });
  await audit(db, req, { action: 'VIKUNDI_PAYOUT_RESOLVED', entity: 'VikundiPayout', entityId: id, after: { outcome: b.outcome, reference: b.reference ?? null, note: b.note, result: payout.status } });
  res.json({ payout });
}));

/** SMS za vikundi zilizoshindwa (risiti, taarifa) zinatumwa tena */
ownerVikundiRouter.post('/sms/retry', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const n = await retryFailedVikundiSms();
  await audit(db, req, { action: 'VIKUNDI_SMS_RETRY', entity: 'SmsLog', after: { requeued: n } });
  res.json({ requeued: n });
}));

// ------------------------------ VICOBA: kutuma mikopo na kulipa mgao ------------------------------
const payoutBody = z.object({
  method: z.enum(['MOBILE_MONEY', 'BANK', 'CASH']),
  reference: z.string().trim().min(4, 'Weka kumbukumbu ya muamala (mf. namba ya muamala wa M-Pesa)').max(80),
  confirmPassword: z.string().optional(), confirmCode: z.string().optional(),
});
ownerVikundiRouter.post('/loans/:id/disbursed', requirePermission('vikundi.payout'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = payoutBody.parse(req.body);
  await requireReauth(req);
  const r = await markLoanDisbursed(id, { method: b.method, reference: b.reference, userId: req.auth!.userId });
  await audit(db, req, { action: 'VIKUNDI_LOAN_DISBURSED', entity: 'VikundiLoan', entityId: id, after: { loanNo: r.loan.loanNo, amount: r.loan.principal, method: b.method, reference: b.reference, group: r.group.code } });
  scheduleFlush(300);
  res.json({ loan: r.loan });
}));
ownerVikundiRouter.post('/shareouts/:id/lines/:memberId/paid', requirePermission('vikundi.payout'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const { memberId } = z.object({ memberId: z.string().uuid() }).parse(req.params);
  const b = payoutBody.parse(req.body);
  await requireReauth(req);
  const r = await markShareoutLinePaid(id, memberId, { method: b.method, reference: b.reference });
  await audit(db, req, { action: 'VIKUNDI_SHAREOUT_PAID', entity: 'VikundiShareout', entityId: id, after: { memberId, amount: r.line.payout, method: b.method, reference: b.reference, group: r.group.code } });
  scheduleFlush(300);
  res.json({ shareout: r.shareout });
}));

// ------------------------------ v2.20: MSAADA KWA VIKUNDI ------------------------------
const HR = schema.vikundiHelpRequests;
/** Maombi ya msaada ya vikundi vyote (yaliyo wazi kwanza) */
ownerVikundiRouter.get('/help', requirePermission('vikundi.read'), ah(async (req, res) => {
  const all = req.query.status === 'all';
  const rows = (await db.execute<Record<string, unknown>>(sql`
    select h.id, h.request_no as "requestNo", h.category, h.details, h.status, h.messages, h.new_phone as "newPhone", h.new_phone_name as "newPhoneName",
      h.target_member_id as "targetMemberId", h.created_at as "createdAt", h.updated_at as "updatedAt", h.resolved_at as "resolvedAt",
      g.id as "groupId", g.name as "groupName", g.code as "groupCode",
      cp.name as "byName", cm.role as "byRole", cp.phone as "byPhone",
      tp.name as "targetName", tm.member_no as "targetNo", tp.phone as "targetPhone"
    from vikundi_help_requests h join vikundi_groups g on g.id = h.group_id
    join vikundi_members cm on cm.id = h.created_by_member_id join vikundi_people cp on cp.id = cm.person_id
    left join vikundi_members tm on tm.id = h.target_member_id left join vikundi_people tp on tp.id = tm.person_id
    ${all ? sql`` : sql`where h.status in ('OPEN', 'IN_PROGRESS')`}
    order by (h.status in ('OPEN', 'IN_PROGRESS')) desc, h.created_at desc limit 300`)).rows;
  res.json({ requests: rows.map((r) => ({ ...r, byPhone: local(r.byPhone as string), targetPhone: r.targetPhone ? local(r.targetPhone as string) : null, newPhone: r.newPhone ? local(r.newPhone as string) : null })),
    categories: HELP_CATEGORIES, statuses: HELP_STATUS });
}));
/** Kujibu ombi la msaada / kubadilisha hali yake. Kiongozi aliyeomba anajulishwa kwa SMS. */
ownerVikundiRouter.post('/help/:id/reply', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ text: z.string().trim().min(2, 'Andika jibu').max(1000), status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED']).optional() }).parse(req.body);
  const h = await db.query.vikundiHelpRequests.findFirst({ where: eq(HR.id, id) });
  if (!h) throw notFound('Ombi');
  const me = await db.query.users.findFirst({ where: eq(schema.users.id, req.auth!.userId) });
  const status = b.status ?? (h.status === 'OPEN' ? 'IN_PROGRESS' : h.status);
  const msgs = [...(h.messages ?? []), { from: 'COOPLINK' as const, name: me?.fullName?.split(' ')[0] ?? 'CoopLink', text: b.text, at: new Date().toISOString() }];
  const g = (await db.query.vikundiGroups.findFirst({ where: eq(G.id, h.groupId) }))!;
  const by = (await db.execute<{ phone: string; name: string }>(sql`select p.phone, p.name from vikundi_members m join vikundi_people p on p.id = m.person_id where m.id = ${h.createdByMemberId}`)).rows[0];
  await db.transaction(async (tx) => {
    await tx.update(HR).set({ messages: msgs, status, handledById: req.auth!.userId, resolvedAt: ['RESOLVED', 'REJECTED'].includes(status) ? new Date() : null, updatedAt: new Date() }).where(eq(HR.id, id));
    await audit(tx, req, { action: 'VIKUNDI_HELP_UPDATED', entity: 'VikundiHelpRequest', entityId: id, after: { groupId: h.groupId, requestNo: h.requestNo, status } });
    if (by) await smsVk(tx, 'VIKUNDI_SUPPORT', by.phone, vkText(g.name, `Ombi la msaada #${h.requestNo}: ${HELP_STATUS[status as keyof typeof HELP_STATUS].toLowerCase()}. Soma jibu la CoopLink kwenye cooplink.site/vikundi`), id);
  });
  scheduleFlush(300);
  res.json({ ok: true, status });
}));
/** Ombi la kubadilisha namba: wafanyakazi wanalitekeleza (nenosiri) — taarifa zote zinakwenda namba mpya */
ownerVikundiRouter.post('/help/:id/apply-phone', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  z.object({ confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  await requireReauth(req);
  const h = await db.query.vikundiHelpRequests.findFirst({ where: eq(HR.id, id) });
  if (!h) throw notFound('Ombi');
  if (h.category !== 'CHANGE_PHONE' || !h.newPhone || !h.targetMemberId) throw badRequest('Ombi hili si la kubadilisha namba');
  if (!['OPEN', 'IN_PROGRESS'].includes(h.status)) throw conflict('Ombi hili tayari limefungwa');
  const t = await db.query.vikundiMembers.findFirst({ where: eq(schema.vikundiMembers.id, h.targetMemberId) });
  if (!t) throw notFound('Mjumbe');
  const r = await changePersonPhone(t.personId, h.newPhone, { by: req.auth!.userId, reason: `Ombi la msaada #${h.requestNo}` });
  const me = await db.query.users.findFirst({ where: eq(schema.users.id, req.auth!.userId) });
  await db.update(HR).set({ status: 'RESOLVED', resolvedAt: new Date(), handledById: req.auth!.userId, updatedAt: new Date(),
    messages: [...(h.messages ?? []), { from: 'COOPLINK', name: me?.fullName?.split(' ')[0] ?? 'CoopLink', text: `Namba imebadilishwa kuwa ${local(r.phone)}. SMS na kuingia sasa vinatumia namba mpya.`, at: new Date().toISOString() }] }).where(eq(HR.id, id));
  res.json({ ok: true, phone: local(r.phone) });
}));

// ------------------------------ ZANA ZA KUTATUA (nenosiri kila moja) ------------------------------
ownerVikundiRouter.post('/members/:id/phone', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ phone: phoneSchema, reason: z.string().trim().min(5, 'Eleza sababu').max(200), confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  await requireReauth(req);
  const t = await db.query.vikundiMembers.findFirst({ where: eq(schema.vikundiMembers.id, id) });
  if (!t) throw notFound('Mjumbe');
  const r = await changePersonPhone(t.personId, b.phone, { by: req.auth!.userId, reason: b.reason });
  res.json({ ok: true, phone: local(r.phone) });
}));
ownerVikundiRouter.post('/:id/leader', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ role: z.enum(['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA']), memberId: z.string().uuid(), confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  await requireReauth(req);
  res.json(await setLeader(id, b.role, b.memberId, req.auth!.userId));
}));
ownerVikundiRouter.post('/members/:id/restore', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  z.object({ confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  await requireReauth(req);
  res.json(await restoreMember(id, req.auth!.userId));
}));
/** SMS kutoka CoopLink kwa wajumbe wote hai au viongozi wa kikundi */
ownerVikundiRouter.post('/:id/sms', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ to: z.enum(['ALL', 'LEADERS']), text: z.string().trim().min(5).max(130), confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  await requireReauth(req);
  const g = await db.query.vikundiGroups.findFirst({ where: eq(G.id, id) });
  if (!g) throw notFound('Kikundi');
  const phones = (await db.execute<{ phone: string }>(sql`select p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id
    where m.group_id = ${id} and m.status ${b.to === 'ALL' ? sql`in ('ACTIVE', 'PENDING_FEE')` : sql`in ('ACTIVE', 'PENDING_FEE') and m.role <> 'MWANACHAMA'`}`)).rows.map((r) => r.phone);
  if (!phones.length) throw badRequest('Hakuna wa kutumiwa');
  await db.transaction(async (tx) => {
    await smsVk(tx, 'VIKUNDI_SUPPORT', phones, vkText(g.name, `CoopLink: ${b.text}`), id);
    await audit(tx, req, { action: 'VIKUNDI_GROUP_SMS', entity: 'VikundiGroup', entityId: id, after: { groupId: id, to: b.to, count: phones.length, text: b.text } });
  });
  scheduleFlush(300);
  res.json({ ok: true, count: phones.length });
}));
ownerVikundiRouter.get('/:id/history', requirePermission('vikundi.read'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  res.json({ history: await groupHistory(id) });
}));

ownerVikundiRouter.get('/:id', requirePermission('vikundi.read'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const g = await db.query.vikundiGroups.findFirst({ where: eq(G.id, id) });
  if (!g) throw notFound('Kikundi');
  const [members, balance, payments, expenses] = await Promise.all([
    memberTotals(db, g.id), groupBalance(db, g.id),
    db.execute(sql`select v.id, v.kind, v.amount, v.shares, v.status, v.provider, v.phone, v.receipt_no as "receiptNo", v.reference, v.paid_at as "paidAt", v.created_at as "createdAt",
      v.status_detail as "statusDetail", v.last_error as "lastError", m.member_no as "memberNo", p.name
      from vikundi_payments v join vikundi_members m on m.id = v.member_id join vikundi_people p on p.id = m.person_id
      where v.group_id = ${g.id} order by v.created_at desc limit 200`),
    db.select().from(X).where(eq(X.groupId, g.id)).orderBy(desc(X.createdAt)),
  ]);
  // hali ya SMS ya kuingia (uanachama / PIN) ya kila mwanachama: imefika / imeshindwa na sababu
  const sms = await lastAccessSms(members.map((m) => m.phone));
  // SMS ya risiti ya kila malipo (imefika / imeshindwa / haikutumwa)
  const ids = (payments.rows as { id: string }[]).map((p) => p.id);
  const rsms = ids.length ? Object.fromEntries((await db.execute<{ ref: string; status: string; error: string | null }>(sql`
    select distinct on (reference_id) reference_id as ref, status::text as status, error from sms_logs
    where kind = 'VIKUNDI_RECEIPT' and reference_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) order by reference_id, created_at desc`)).rows.map((r) => [r.ref, r])) : {};
  const health = (await groupHealth(g.id))[g.id] ?? [];
  res.json({ health, group: { ...g, accountNo: fmtAccount(accountNo(g.code)) }, members: members.map((m) => ({ ...m, accessSms: sms[m.phone] ?? null })), balance,
    payments: (payments.rows as { id: string }[]).map((p) => ({ ...p, receiptSms: rsms[p.id] ?? null })), expenses, smsHealth: await vikundiSmsHealth(g.id), vicoba: isVicoba(g) ? await vicobaState(g) : null, roles: VK_ROLES, categories: VK_CATEGORIES, types: VK_TYPES });
}));

ownerVikundiRouter.post('/:id/members', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ name: z.string().trim().max(80).optional(), phone: phoneSchema, role: z.enum(['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA', 'MWANACHAMA']).default('MWANACHAMA') }).parse(req.body);
  const who = await vkName(b.phone, b.name);
  const r = await db.transaction(async (tx) => {
    const r = await addMember(tx, { groupId: id, name: who.name, phone: b.phone, role: b.role, byUserId: req.auth!.userId, verified: who.verified });
    await smsNewMember(tx, r);
    await audit(tx, req, { action: 'VIKUNDI_MEMBER_ADD', entity: 'VikundiMember', entityId: r.member.id, after: { groupId: id, memberNo: r.member.memberNo, role: b.role } });
    return r;
  });
  scheduleFlush(300); // SMS ya mwanachama mpya kwa wanachama wote (foleni) baada ya commit
  const d = await sendWelcome(r);
  res.status(201).json({ member: r.member, delivery: { status: d.status, error: d.error, pin: d.pin } });
}));

/**
 * PIN mpya kwa mwanachama ambaye SMS haikumfikia. mode SMS: inatumwa kwa SMS (PIN inaonekana hapa TU SMS ikishindwa).
 * mode SCREEN: haitumwi kwa SMS — inaonyeshwa kwa Owner baada ya kuthibitisha nenosiri; kumbukumbu ya ukaguzi inaandikwa.
 */
ownerVikundiRouter.post('/members/:id/resend', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ mode: z.enum(['SMS', 'SCREEN']).default('SMS'), confirmPassword: z.string().optional(), confirmCode: z.string().optional() }).parse(req.body);
  if (b.mode === 'SCREEN') await requireReauth(req);
  const r = await resendAccess(id, { screen: b.mode === 'SCREEN' });
  await audit(db, req, { action: b.mode === 'SCREEN' ? 'VIKUNDI_PIN_SHOWN' : 'VIKUNDI_PIN_RESENT', entity: 'VikundiMember', entityId: id, after: { memberNo: r.member.memberNo, sms: r.status } });
  res.json({ delivery: { status: r.status, error: r.error, pin: r.pin } });
}));

ownerVikundiRouter.post('/:id/status', requirePermission('vikundi.manage'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']), reason: z.string().trim().min(5, 'Eleza sababu').max(300) }).parse(req.body);
  const g = await db.query.vikundiGroups.findFirst({ where: eq(G.id, id) });
  if (!g) throw notFound('Kikundi');
  if (g.status === b.status) throw conflict('Kikundi tayari kiko katika hali hiyo');
  await db.transaction(async (tx) => {
    await tx.update(G).set({ status: b.status, statusReason: b.reason }).where(eq(G.id, id));
    await audit(tx, req, { action: 'VIKUNDI_GROUP_STATUS', entity: 'VikundiGroup', entityId: id, before: { status: g.status }, after: b });
  });
  res.json({ ok: true });
}));

/** Kuhakiki malipo ya simu yaliyokwama (yanasomwa tena kwa mtoa huduma) */
ownerVikundiRouter.post('/payments/:id/sync', requirePermission('vikundi.read'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const p = await syncVikundiPayment(id);
  res.json({ payment: { id: p.id, status: p.status, receiptNo: p.receiptNo } });
}));

/** Fedha za msaada zimetumwa: kumbukumbu ya muamala halisi ni LAZIMA. */
ownerVikundiRouter.post('/expenses/:id/paid', requirePermission('vikundi.payout'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const b = z.object({
    method: z.enum(['MOBILE_MONEY', 'BANK', 'CASH']),
    reference: z.string().trim().min(4, 'Weka kumbukumbu ya muamala (mf. namba ya muamala wa M-Pesa)').max(80),
    note: z.string().trim().max(300).optional(),
    confirmPassword: z.string().optional(), confirmCode: z.string().optional(),
  }).parse(req.body);
  await requireReauth(req);
  const out = await db.transaction(async (tx) => {
    const r = await markExpensePaid(tx, id, { method: b.method, reference: b.reference, note: b.note, userId: req.auth!.userId });
    await audit(tx, req, { action: 'VIKUNDI_EXPENSE_PAID', entity: 'VikundiExpense', entityId: id, before: { status: r.before.status }, after: { amount: r.expense.amount, method: b.method, reference: b.reference, group: r.group.code } });
    return r.expense;
  });
  res.json({ expense: out });
}));
