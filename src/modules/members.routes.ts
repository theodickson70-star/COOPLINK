import { Router, type Request } from 'express';
import { villagesOf } from '../lib/locations';
import { z } from 'zod';
import { and, asc, count, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { db, schema } from '../db';
import { ah, decimalSchema, paged, paginationQuery, phoneSchema, uuidParam } from '../lib/http';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { maskPhone, normPhone, sendNow, smsConfigured, smsEnabled } from '../lib/sms';
import { getSetting } from '../lib/settings';
import { issueOtp, subjectUuid, verifiedSet, verifyOtp } from '../lib/otp';
import { farmerPhone, smsMemberApplication, smsMemberRegistered, smsMemberStatus, smsPhoneChanged } from '../lib/sms-events';
import { requireAmcosPerm, requireReauth } from '../middleware/auth';
import { checkRows, MAX_IMPORT_ROWS } from '../lib/member-import';
import { activeGroups } from '../lib/groups';
import { canAmcos } from '../lib/amcos-permissions';
import { createApproval } from '../lib/approvals';
import { lookupNameOrNull, resolvePhoneName, splitName } from '../lib/name-lookup';
import { amcosScope, readAmcosId, resolveWriteAmcosId } from '../middleware/tenant';
import { nextNumber, pad } from '../lib/counter';
import { audit } from '../lib/audit';
import { memberBalance } from '../lib/ledger';
import { D, fmt2 } from '../lib/money';
import crypto from 'crypto';
import { hashPassword } from '../lib/security';
import { PORTAL_STATUSES, weakPin } from './farmer.routes';

export const membersRouter = Router();

const m = schema.members;
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarehe iwe YYYY-MM-DD');
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullable().optional();

/** v2.10: chama kinatumia hisa za wanachama? (vingine havina) */
async function sharesOn(amcosId: string) {
  const a = await db.query.amcos.findFirst({ where: eq(schema.amcos.id, amcosId), columns: { useShares: true } });
  return a?.useShares !== false;
}

const memberBody = z.object({
  firstName: z.string().trim().min(2),
  middleName: opt(z.string().trim()),
  lastName: z.string().trim().min(2),
  gender: z.enum(schema.genderEnum.enumValues),
  maritalStatus: opt(z.enum(schema.maritalStatusEnum.enumValues)),
  dateOfBirth: opt(dateStr),
  // Namba ya uanachama aliyopewa na chama zamani. Ikiachwa wazi, mfumo unaitoa (mf. USOKE-000001).
  memberNo: opt(z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/.\- ]{0,29}$/, 'Namba ya uanachama iwe herufi/namba (inaweza kuwa na / au -), hadi herufi 30')),
  nidaNumber: opt(z.string().trim().regex(/^\d{20}$/, 'Namba ya NIDA iwe tarakimu 20')),
  voterIdNumber: opt(z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9\- ]{5,24}$/, 'Namba ya kadi ya mpiga kura si sahihi')),
  phone: opt(phoneSchema),
  village: opt(z.string().trim()),
  hamlet: opt(z.string().trim()),
  photoUrl: opt(z.string().url()),
  joinedAt: dateStr.optional(),
  mobileMoneyNumber: opt(phoneSchema),
  mobileMoneyProvider: opt(z.enum(schema.mobileMoneyProviderEnum.enumValues)),
  mobileMoneyName: opt(z.string().trim()),
  bankName: opt(z.string().trim()),
  bankAccountName: opt(z.string().trim()),
  bankAccountNumber: opt(z.string().trim()),
  preferredPayment: z.enum(schema.paymentMethodEnum.enumValues).optional(),
  sharesCount: z.number().int().min(0).optional(),
  nextOfKinName: opt(z.string().trim()),
  nextOfKinPhone: opt(phoneSchema),
  nextOfKinRelation: opt(z.string().trim()),
  entryFee: opt(decimalSchema({ min: 0 })),
  // "Alishalipa kabla ya CoopLink" — inahitaji namba ya risiti ya zamani. Malipo mapya yanarekodiwa na Mhasibu.
  entryFeePaid: z.boolean().optional(),
  entryFeePaidAt: opt(dateStr),
  entryFeeReference: opt(z.string().trim().max(60)),
  guarantorName: opt(z.string().trim().min(3, 'Jina la mzamini angalau herufi 3')),
  guarantorPhone: opt(phoneSchema),
  // Namba si ya mkulima mwenyewe (mf. ni ya mke): jina lake linaandikwa kwa sababu maalum na linaidhinishwa na Meneja
  nameOverrideReason: opt(z.string().trim().min(5, 'Eleza sababu ya jina kuwa tofauti na mwenye namba').max(300)),
});

type MemberNames = Partial<Pick<z.infer<typeof memberBody>, 'firstName' | 'middleName' | 'lastName' | 'phone' | 'guarantorName' | 'guarantorPhone' | 'nextOfKinName' | 'nextOfKinPhone' | 'mobileMoneyNumber' | 'mobileMoneyName' | 'nameOverrideReason'>>
  & { phoneOwnerName?: string | null; nameOverrideById?: string | null; nameOverrideAt?: Date | null };
type MemberBefore = { status: string; phone: string | null; firstName: string; middleName: string | null; lastName: string; nameOverrideReason: string | null; nameOverrideById: string | null };
const norm = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
const fullOf = (x: { firstName?: string | null; middleName?: string | null; lastName?: string | null }) => [x.firstName, x.middleName, x.lastName].filter(Boolean).join(' ');
const local0 = (p: string) => (p.startsWith('255') ? '0' + p.slice(3) : p);

/**
 * Majina yanatoka kwenye usajili wa mobile money wa namba husika (Abliner Name Lookup) — hayaandikwi kwa mkono.
 * ISIPOKUWA: namba si ya mkulima mwenyewe (mf. ni ya mke/mzazi) au haijasajiliwa kwenye mobile money — hapo jina lake
 * linaandikwa pamoja na SABABU, na linaidhinishwa na Meneja (Meneja akisajili/akihariri mwenyewe, ndiye anaidhinisha).
 * Mkulima asiye na simu: jina lake linaandikwa (hakuna namba ya kuthibitisha).
 */
async function verifyMemberNames(req: Request, body: MemberNames, before?: MemberBefore) {
  const confirmer = canAmcos(req.auth!, 'members.approve');
  const ph = body.phone !== undefined ? body.phone : before?.phone;
  const touchesName = body.phone !== undefined || body.firstName !== undefined || body.middleName !== undefined || body.lastName !== undefined || body.nameOverrideReason !== undefined;
  const reason = body.nameOverrideReason !== undefined ? body.nameOverrideReason : before?.nameOverrideReason ?? null;
  const typed = fullOf({ firstName: body.firstName ?? before?.firstName, middleName: body.middleName !== undefined ? body.middleName : before?.middleName, lastName: body.lastName ?? before?.lastName });
  // Jina tofauti lililokwisha idhinishwa, na halijaguswa -> libaki kama lilivyo (mf. Storekeeper anabadilisha kijiji tu)
  const unchanged = !!before?.nameOverrideById && ph === before.phone && reason === before.nameOverrideReason && norm(typed) === norm(fullOf(before));
  if (ph && touchesName && !unchanged) {
    const r = await resolvePhoneName(ph);
    const differs = r.status === 'NOT_FOUND' || (r.status === 'FOUND' && norm(typed) !== norm(r.name));
    if (reason && differs) {
      if (!confirmer && before && before.status !== 'PENDING') throw forbidden('Jina la mkulima tofauti na la mwenye namba linaidhinishwa na Meneja. Mwombe Meneja afanye mabadiliko haya.');
      body.nameOverrideReason = reason;
      body.phoneOwnerName = r.status === 'FOUND' ? r.name : null;
      body.nameOverrideById = confirmer ? req.auth!.userId : null; // Storekeeper akisajili: Meneja anaidhinisha pamoja na usajili
      body.nameOverrideAt = confirmer ? new Date() : null;
    } else if (r.status === 'NOT_FOUND') {
      throw badRequest(`Simu ya mkulima ${local0(r.phone)} haijasajiliwa kwenye mobile money, kwa hiyo jina haliwezi kuthibitishwa. Hakikisha namba ni sahihi, au chagua "Namba si ya mkulima" na ueleze sababu (Meneja ataidhinisha).`);
    } else {
      if (r.status === 'FOUND') Object.assign(body, splitName(r.name));
      Object.assign(body, { nameOverrideReason: null, phoneOwnerName: null, nameOverrideById: null, nameOverrideAt: null });
    }
  } else if (!ph && touchesName) {
    Object.assign(body, { nameOverrideReason: null, phoneOwnerName: null, nameOverrideById: null, nameOverrideAt: null });
  }
  const pairs = [['guarantorPhone', 'guarantorName', 'Simu ya mzamini'], ['nextOfKinPhone', 'nextOfKinName', 'Simu ya mrithi'], ['mobileMoneyNumber', 'mobileMoneyName', 'Namba ya malipo ya simu']] as const;
  for (const [pk, nk, label] of pairs) {
    const v = body[pk];
    if (v) { const n = await lookupNameOrNull(v, label); if (n) body[nk] = n; }
  }
}

function checkEntryFee(b: { entryFeePaid?: boolean; entryFeeReference?: string | null }, before?: { entryFeeReference: string | null }) {
  if (b.entryFeePaid && !(b.entryFeeReference ?? before?.entryFeeReference)) throw badRequest('Weka namba ya risiti ya kiingilio');
}

/** Namba za uanachama na vitambulisho visijirudie ndani ya chama — ujumbe unaoeleweka. */
async function assertUnique(amcosId: string, b: { memberNo?: string | null; nidaNumber?: string | null; voterIdNumber?: string | null }, exceptId?: string) {
  const checks: [keyof typeof b, string][] = [['memberNo', 'Namba ya uanachama'], ['nidaNumber', 'Namba ya NIDA'], ['voterIdNumber', 'Namba ya kadi ya mpiga kura']];
  for (const [k, label] of checks) {
    const v = b[k];
    if (!v) continue;
    const [dup] = await db.select({ id: m.id, memberNo: m.memberNo, firstName: m.firstName, lastName: m.lastName }).from(m)
      .where(and(eq(m.amcosId, amcosId), eq(m[k], v), exceptId ? ne(m.id, exceptId) : undefined));
    if (dup) throw conflict(`${label} ${v} tayari ni ya ${dup.firstName} ${dup.lastName} (${dup.memberNo})`);
  }
}

/** Pata mwanachama NDANI ya wigo wa mtumiaji tu (vinginevyo 404). */
export async function findMemberScoped(req: Request, id: string) {
  const [row] = await db.select().from(m).where(and(eq(m.id, id), amcosScope(req, m.amcosId)));
  if (!row) throw notFound('Mwanachama');
  return row;
}

// ---------------------------------------------------------------------
//  PORTAL YA MKULIMA (upande wa ofisi): Mhasibu na Storekeeper wanatoa/kufuta PIN; Meneja anaona tu na kuwasha portal.
// ---------------------------------------------------------------------
async function portalAmcos(req: Request) {
  const amcosId = await readAmcosId(req);
  const a = await db.query.amcos.findFirst({ where: eq(schema.amcos.id, amcosId), columns: { id: true, name: true, farmerPortal: true } });
  if (!a) throw notFound('Chama');
  return a;
}
const portalState = (x: typeof m.$inferSelect) => ({
  hasPin: !!x.portalPinHash, mustChange: x.portalMustChange, issuedAt: x.portalPinIssuedAt, lastLoginAt: x.portalLastLoginAt,
  locked: !!(x.portalLockedUntil && x.portalLockedUntil > new Date()), eligible: (PORTAL_STATUSES as readonly string[]).includes(x.status),
});

membersRouter.get('/portal/summary', requireAmcosPerm('members.portal', 'members.read'), ah(async (req, res) => {
  const a = await portalAmcos(req);
  const [r] = await db.select({
    active: sql<number>`count(*) filter (where ${m.status} in ('ACTIVE', 'SUSPENDED'))::int`,
    withPin: sql<number>`count(*) filter (where ${m.portalPinHash} is not null and ${m.status} in ('ACTIVE', 'SUSPENDED'))::int`,
    loggedIn: sql<number>`count(*) filter (where ${m.portalLastLoginAt} is not null and ${m.portalPinHash} is not null and ${m.status} in ('ACTIVE', 'SUSPENDED'))::int`,
    last7: sql<number>`count(*) filter (where ${m.portalLastLoginAt} > now() - interval '7 days' and ${m.portalPinHash} is not null)::int`,
  }).from(m).where(eq(m.amcosId, a.id));
  res.json({ enabled: a.farmerPortal, ...r, canIssue: canAmcos(req.auth!, 'members.portal'), canToggle: ['AMCOS_ADMIN', 'SUPER_ADMIN'].includes(req.auth!.role) });
}));

membersRouter.get('/:id/portal', requireAmcosPerm('members.portal', 'members.read'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const a = await portalAmcos(req);
  const row = await findMemberScoped(req, id);
  if (row.amcosId !== a.id) throw notFound('Mwanachama');
  let issuedBy: string | null = null;
  if (row.portalPinIssuedById) issuedBy = (await db.query.users.findFirst({ where: eq(schema.users.id, row.portalPinIssuedById), columns: { fullName: true } }))?.fullName ?? null;
  res.json({ enabled: a.farmerPortal, ...portalState(row), issuedBy, canIssue: canAmcos(req.auth!, 'members.portal') });
}));

/** PIN mpya ya tarakimu 6 (inaonyeshwa MARA MOJA tu; inahifadhiwa kama hash). Inafuta sessions zote za zamani za mkulima. */
membersRouter.post('/:id/portal/pin', requireAmcosPerm('members.portal'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const a = await portalAmcos(req);
  if (!a.farmerPortal) throw badRequest('Portal ya wakulima bado haijawashwa na Meneja');
  const row = await findMemberScoped(req, id);
  if (row.amcosId !== a.id) throw notFound('Mwanachama');
  if (!(PORTAL_STATUSES as readonly string[]).includes(row.status)) throw badRequest('PIN inatolewa kwa mkulima aliye hai tu (si anayesubiri uthibitisho, aliyetoka au marehemu)');
  let pin = '';
  do { pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); } while (weakPin(pin));
  const hash = await hashPassword(pin);
  await db.transaction(async (tx) => {
    await tx.update(m).set({ portalPinHash: hash, portalMustChange: true, portalTokenVersion: row.portalTokenVersion + 1, portalFailed: 0, portalLockedUntil: null,
      portalPinIssuedAt: new Date(), portalPinIssuedById: req.auth!.userId }).where(eq(m.id, id));
    await audit(tx, req, { action: row.portalPinHash ? 'FARMER_PORTAL_PIN_RESET' : 'FARMER_PORTAL_PIN_ISSUE', entity: 'Member', entityId: id, amcosId: row.amcosId, after: { memberNo: row.memberNo } });
  });
  // v0.40: PIN inatumwa moja kwa moja kwa simu ya mkulima — mtumishi haioni. SMS ikishindwa / imezimwa: inaonyeshwa mara moja kama zamani.
  const phone = normPhone(farmerPhone(row));
  if (phone && smsConfigured() && (await smsEnabled('FARMER_PORTAL_PIN'))) {
    const site = (await getSetting('business.profile')).website || 'cooplink';
    const head = `${a.name}: ${row.firstName}, PIN yako ya kuingia kwenye portal ya mkulima ni`;
    const tail = `Ingia: ${site}/mkulima kwa namba ${row.memberNo}. Utaweka PIN yako mpya. Usimpe mtu yeyote, hata mtumishi wa chama.`;
    const r = await sendNow({ kind: 'FARMER_PORTAL_PIN', phone, amcosId: row.amcosId, memberId: row.id, referenceType: 'Member', referenceId: row.id,
      text: `${head} ${pin}. ${tail}`, logText: `${head} ******. ${tail}` });
    if (r.status === 'SENT') return res.status(201).json({ pin: null, memberNo: row.memberNo, delivery: { status: 'SENT', phoneMasked: maskPhone(phone) } });
    return res.status(201).json({ pin, memberNo: row.memberNo, delivery: { status: 'FAILED', error: r.error ?? r.status } });
  }
  res.status(201).json({ pin, memberNo: row.memberNo, delivery: { status: 'OFF' } });
}));

membersRouter.delete('/:id/portal/pin', requireAmcosPerm('members.portal'), ah(async (req, res) => {
  const { id } = uuidParam.parse(req.params);
  const a = await portalAmcos(req);
  const row = await findMemberScoped(req, id);
  if (row.amcosId !== a.id) throw notFound('Mwanachama');
  await db.transaction(async (tx) => {
    await tx.update(m).set({ portalPinHash: null, portalTokenVersion: row.portalTokenVersion + 1, portalFailed: 0, portalLockedUntil: null }).where(eq(m.id, id));
    await audit(tx, req, { action: 'FARMER_PORTAL_PIN_REVOKE', entity: 'Member', entityId: id, amcosId: row.amcosId, after: { memberNo: row.memberNo } });
  });
  res.json({ ok: true });
}));

/** Kutafuta mkulima kwa malipo (Mhasibu): jina, namba na kijiji tu — hakuna taarifa binafsi. */
membersRouter.get(
  '/lookup',
  requireAmcosPerm('members.lookup'),
  ah(async (req, res) => {
    const q = paginationQuery.extend({ search: z.string().trim().optional(), status: z.enum(schema.memberStatusEnum.enumValues).optional() }).parse(req.query);
    const s = q.search ? `%${q.search}%` : null;
    const where = and(amcosScope(req, m.amcosId), q.status ? eq(m.status, q.status) : undefined,
      s ? or(ilike(m.firstName, s), ilike(m.lastName, s), ilike(m.memberNo, s), ilike(m.phone, s)) : undefined);
    const cols = { id: m.id, memberNo: m.memberNo, firstName: m.firstName, lastName: m.lastName, village: m.village, status: m.status };
    const [rows, [{ total }]] = await Promise.all([
      db.select(cols).from(m).where(where).orderBy(asc(m.lastName), asc(m.firstName)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      db.select({ total: count() }).from(m).where(where),
    ]);
    res.json(paged(rows, total, q.page, q.pageSize));
  }),
);

/** v2.9: mapendekezo ya kijiji — vijiji vya kata ya chama + vijiji vilivyokwisha andikwa kwa wakulima wa chama */
membersRouter.get('/villages', requireAmcosPerm('members.read'), ah(async (req, res) => {
  const amcosId = await resolveWriteAmcosId(req);
  const a = await db.query.amcos.findFirst({ where: eq(schema.amcos.id, amcosId), columns: { region: true, district: true, ward: true, village: true } });
  const used = await db.execute<{ v: string; n: number }>(sql`select village as v, count(*)::int as n from members where amcos_id = ${amcosId} and village is not null and village <> '' group by village order by n desc limit 200`);
  const list = new Map<string, string>();
  for (const v of [...used.rows.map((x) => x.v), ...(a?.village ? [a.village] : []), ...villagesOf(a?.region, a?.district, a?.ward)]) {
    const k = v.trim().toLowerCase(); if (k && !list.has(k)) list.set(k, v.trim());
  }
  res.json({ villages: [...list.values()], ward: a?.ward ?? null });
}));

membersRouter.get(
  '/',
  requireAmcosPerm('members.read'),
  ah(async (req, res) => {
    const q = paginationQuery
      .extend({
        search: z.string().trim().optional(),
        status: z.enum(schema.memberStatusEnum.enumValues).optional(),
        village: z.string().trim().optional(),
      })
      .parse(req.query);
    const s = q.search ? `%${q.search}%` : null;
    const where = and(
      amcosScope(req, m.amcosId),
      q.status ? eq(m.status, q.status) : undefined,
      q.village ? ilike(m.village, q.village) : undefined,
      s ? or(ilike(m.firstName, s), ilike(m.lastName, s), ilike(m.memberNo, s), ilike(m.phone, s), ilike(m.nidaNumber, s), ilike(m.voterIdNumber, s)) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.select().from(m).where(where).orderBy(asc(m.lastName), asc(m.firstName))
        .limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      db.select({ total: count() }).from(m).where(where),
    ]);
    res.json(paged(rows, total, q.page, q.pageSize));
  }),
);

// ---------------------------------------------------------------------
//  KUPAKIA WAKULIMA WENGI (CSV kutoka daftari/Excel la chama) — Meneja pekee
//   dryRun=true: hakiki tu (hakuna kinachohifadhiwa). Kuhifadhi: nenosiri la Meneja + mistari yote sahihi
//   (au skipInvalid=true kuhifadhi sahihi tu). Wakulima wanakuwa hai moja kwa moja (Meneja ndiye ameidhinisha).
// ---------------------------------------------------------------------
membersRouter.post(
  '/import',
  requireAmcosPerm('members.approve'),
  ah(async (req, res) => {
    const body = z.object({
      rows: z.array(z.record(z.string(), z.unknown())).min(1, 'Faili halina wakulima').max(MAX_IMPORT_ROWS, `Pakia wakulima ${MAX_IMPORT_ROWS} au chini kwa mara moja`),
      dryRun: z.boolean().default(true),
      skipInvalid: z.boolean().default(false),
    }).parse(req.body);
    const amcosId = await resolveWriteAmcosId(req);
    if (!(await sharesOn(amcosId))) for (const r of body.rows) delete r.sharesCount; // v2.10: chama kisicho na hisa
    const checked = await checkRows(amcosId, body.rows);
    const good = checked.filter((c) => c.ok);
    const summary = { total: checked.length, ok: good.length, errors: checked.length - good.length, warnings: checked.filter((c) => c.warnings.length).length };
    if (body.dryRun) return res.json({ summary, rows: checked.map(({ data: _d, ...c }) => c) });
    await requireReauth(req);
    if (summary.errors && !body.skipInvalid) throw badRequest(`Mistari ${summary.errors} ina makosa — rekebisha faili, au chagua kuhifadhi mistari sahihi tu`);
    if (!good.length) throw badRequest('Hakuna mstari sahihi wa kuhifadhi');
    const amcos = (await db.query.amcos.findFirst({ where: eq(schema.amcos.id, amcosId) }))!;
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'member-import:' + amcosId}))`);
      // hakiki tena ndani ya muamala (mtu mwingine asiwe amesajili namba ileile wakati huohuo)
      const again = await checkRows(amcosId, good.map((g) => body.rows[g.row - 2]));
      const bad = again.filter((c) => !c.ok);
      if (bad.length) throw conflict(`Mistari ${bad.length} imebadilika tangu uhakiki (mf. ${bad[0].errors[0]}). Hakiki tena.`);
      const out: { id: string; memberNo: string }[] = [];
      for (const c of again) {
        const d = c.data!;
        let memberNo = d.memberNo ?? '';
        while (!memberNo) {
          const candidate = `${amcos.code}-${pad(await nextNumber(tx, amcosId, 'member'))}`;
          const taken = await tx.select({ id: m.id }).from(m).where(and(eq(m.amcosId, amcosId), eq(m.memberNo, candidate)));
          if (!taken.length) memberNo = candidate;
        }
        const [row] = await tx.insert(m).values({ ...d, memberNo, amcosId, createdById: req.auth!.userId, status: 'ACTIVE' }).returning({ id: m.id, memberNo: m.memberNo });
        out.push(row);
      }
      await audit(tx, req, { action: 'MEMBER_IMPORT', entity: 'Member', entityId: null, amcosId, after: { count: out.length, skipped: summary.errors, memberNos: out.map((o) => o.memberNo) } });
      return out;
    });
    res.status(201).json({ summary: { ...summary, created: created.length }, created });
  }),
);

// ------------------------------ OTP YA NAMBA WAKATI WA USAJILI (v0.40) ------------------------------
const regSubject = (amcosId: string, phone: string) => subjectUuid(`member-register:${amcosId}:${phone}`);
membersRouter.post(
  '/register-otp',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const b = z.object({ phone: phoneSchema, name: z.string().trim().min(2).max(80), amcosId: z.string().uuid().optional() }).parse(req.body);
    const amcosId = await resolveWriteAmcosId(req, b.amcosId);
    if (!smsConfigured() || !(await smsEnabled('MEMBER_PHONE_OTP'))) throw badRequest('OTP ya namba ya mkulima haijawashwa');
    const amcos = await db.query.amcos.findFirst({ where: eq(schema.amcos.id, amcosId), columns: { name: true } });
    const o = await issueOtp({ purpose: 'MEMBER_REGISTER', kind: 'MEMBER_PHONE_OTP', subjectId: regSubject(amcosId, b.phone), phone: b.phone, payload: { phone: b.phone }, amcosId, createdById: req.auth!.userId, ip: req.ip ?? null,
      text: (c) => `${amcos?.name ?? 'Chama'}: namba ${c} inathibitisha kwamba simu hii ni ya ${b.name}, anayesajiliwa kama mwanachama. Mpe mtumishi wa chama tu kama ni wewe.` });
    res.json(o);
  }),
);
membersRouter.post(
  '/register-otp/verify',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const b = z.object({ phone: phoneSchema, code: z.string().trim().min(4).max(10), amcosId: z.string().uuid().optional() }).parse(req.body);
    const amcosId = await resolveWriteAmcosId(req, b.amcosId);
    await verifyOtp('MEMBER_REGISTER', regSubject(amcosId, b.phone), b.code);
    res.json({ verified: true, phone: b.phone });
  }),
);

// Mtumishi anasajili -> mkulima "anasubiri uthibitisho" hadi Meneja athibitishe. Meneja akisajili mwenyewe, anakuwa hai moja kwa moja.
membersRouter.post(
  '/',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const body = memberBody.extend({ amcosId: z.string().uuid().optional() }).parse(req.body);
    const amcosId = await resolveWriteAmcosId(req, body.amcosId);
    const amcos = (await db.query.amcos.findFirst({ where: eq(schema.amcos.id, amcosId) }))!;
    if (!amcos.useShares) delete body.sharesCount; // v2.10: chama kisicho na hisa
    // v2.9: kutoka foleni ya offline — ikitumwa mara ya pili, rekodi ileile inarudishwa (haisajiliwi mara mbili)
    const offRef = z.object({ clientRef: z.string().trim().min(8).max(64).optional() }).parse(req.body).clientRef;
    if (offRef) {
      const dup = await db.query.members.findFirst({ where: and(eq(m.amcosId, amcosId), eq(m.clientRef, offRef)) });
      if (dup) return res.status(200).json({ member: dup, duplicate: true });
    }
    checkEntryFee(body);
    await verifyMemberNames(req, body);
    await assertUnique(amcosId, body);
    // v0.40: namba ya simu na ya malipo zinathibitishwa kwa OTP (mtumishi asiweke namba yake). Bila OTP: Meneja tu, kwa sababu.
    const extra = z.object({ phoneOtpOverride: z.string().trim().min(10, 'Eleza sababu ya kutothibitisha kwa OTP (herufi 10+)').optional(),
    }).parse(req.body);
    const phones = [...new Set([body.phone, body.mobileMoneyNumber].filter((x): x is string => !!x))];
    let phoneVerifiedAt: Date | null = null;
    if (phones.length && smsConfigured() && (await smsEnabled('MEMBER_PHONE_OTP'))) {
      if (extra.phoneOtpOverride) {
        if (!canAmcos(req.auth!, 'members.approve')) throw badRequest('Meneja pekee ndiye anaweza kusajili bila kuthibitisha namba kwa OTP');
      } else {
        const ok = await verifiedSet('MEMBER_REGISTER', phones.map((ph) => regSubject(amcosId, ph)), 60);
        const missing = phones.filter((ph) => !ok.has(regSubject(amcosId, ph)));
        if (missing.length) throw new AppError(400, 'PHONE_OTP_REQUIRED', `Thibitisha namba ${missing.map((x) => '0' + x.slice(3)).join(', ')} kwa OTP kwanza — mkulima ataje namba aliyotumiwa`);
        if (body.phone) phoneVerifiedAt = new Date();
      }
    }
    const { memberNo: givenNo, amcosId: _ignored, ...data } = body;

    const member = await db.transaction(async (tx) => {
      // Namba iliyopo (ya zamani) au mpya kutoka mfumo — mpya inaruka namba zilizokwisha chukuliwa
      let memberNo = givenNo ?? '';
      while (!memberNo) {
        const candidate = `${amcos.code}-${pad(await nextNumber(tx, amcosId, 'member'))}`;
        const taken = await tx.select({ id: m.id }).from(m).where(and(eq(m.amcosId, amcosId), eq(m.memberNo, candidate)));
        if (!taken.length) memberNo = candidate;
      }
      const confirmer = canAmcos(req.auth!, 'members.approve');
      const [row] = await tx
        .insert(m)
        .values({ ...data, amcosId, memberNo, createdById: req.auth!.userId, status: confirmer ? 'ACTIVE' : 'PENDING', clientRef: offRef ?? null, ...(phoneVerifiedAt ? { phoneVerifiedAt } : {}) })
        .returning();
      await audit(tx, req, { action: 'MEMBER_CREATE', entity: 'Member', entityId: row.id, amcosId, after: row });
      if (extra.phoneOtpOverride && phones.length) await audit(tx, req, { action: 'MEMBER_PHONE_OTP_OVERRIDE', entity: 'Member', entityId: row.id, amcosId, after: { phones, reason: extra.phoneOtpOverride, at: 'REGISTER' } });
      // SMS: Meneja akisajili -> karibu (amekuwa hai); mtumishi -> ombi limepokelewa
      if (confirmer) await smsMemberRegistered(tx, row); else await smsMemberApplication(tx, row, 'RECEIVED');
      if (!confirmer) {
        await createApproval(tx, req, {
          amcosId, type: 'MEMBER_REGISTRATION', entityType: 'Member', entityId: row.id,
          title: `Usajili: ${row.firstName} ${row.lastName} (${row.memberNo})${row.village ? ` · ${row.village}` : ''}${row.nameOverrideReason ? ' · jina tofauti na mwenye namba' : ''}`,
          payload: row.nameOverrideReason ? { nameOverride: { name: fullOf(row), phoneOwnerName: row.phoneOwnerName, phone: row.phone, reason: row.nameOverrideReason } } : undefined,
        });
      }
      return row;
    });
    res.status(201).json({ member });
  }),
);

/** v0.40: OTP zipi zinahitajika kwa mkulima (fomu zinaonyesha hatua ya OTP kulingana na hizi) */
membersRouter.get('/otp-config', ah(async (_req, res) => {
  const on = smsConfigured();
  const [phone, cash, group, pin, handover] = await Promise.all(['MEMBER_PHONE_OTP', 'CASH_PAYOUT_OTP', 'GROUP_CONSENT_OTP', 'FARMER_PORTAL_PIN', 'ISSUE_HANDOVER_OTP'].map((k) => smsEnabled(k as never)));
  res.json({ phone: on && phone, cash: on && cash, group: on && group, pinBySms: on && pin, handover: on && handover });
}));

membersRouter.get(
  '/:id',
  requireAmcosPerm('members.read'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const member = await findMemberScoped(req, id);
    const farms = await db.select().from(schema.farms).where(eq(schema.farms.memberId, id)).orderBy(asc(schema.farms.createdAt));
    // Storekeeper haoni taarifa za fedha za mkulima
    const balance = canAmcos(req.auth!, 'ledger.read') ? await memberBalance(db, member.amcosId, id) : null;
    const [photo] = await db.select({ updatedAt: schema.memberPhotos.updatedAt }).from(schema.memberPhotos).where(eq(schema.memberPhotos.memberId, id));
    const group = (await activeGroups(db, [member.id])).get(member.id) ?? null;
    res.json({ member, farms, balance, group, photo: photo ? { updatedAt: photo.updatedAt } : null });
  }),
);

membersRouter.patch(
  '/:id',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const body = memberBody.partial().parse(req.body);
    const before = await findMemberScoped(req, id);
    if (body.sharesCount !== undefined && !(await sharesOn(before.amcosId))) delete body.sharesCount; // v2.10
    if (!Object.values(body).some((v) => v !== undefined)) return res.json({ member: before, unchanged: true }); // hakuna cha kubadilisha
    if (body.memberNo !== undefined && body.memberNo !== before.memberNo) {
      // Namba ya uanachama inabadilishwa na Meneja tu (inatumika kwenye risiti na ripoti)
      if (!canAmcos(req.auth!, 'members.approve')) throw badRequest('Namba ya uanachama inabadilishwa na Meneja tu');
      if (!body.memberNo) throw badRequest('Namba ya uanachama haiwezi kuwa tupu');
    }
    checkEntryFee(body, before);
    await verifyMemberNames(req, body, before);
    await assertUnique(before.amcosId, body, id);
    // Namba ya simu / ya malipo ikibadilika: namba mpya lazima ithibitishwe kwa OTP (Storekeeper hawezi kuweka namba yake)
    const extra = z.object({ phoneOtpOverride: z.string().trim().min(10, 'Eleza sababu ya kutothibitisha kwa OTP (herufi 10+)').optional() }).parse(req.body);
    const changed = [...new Set([body.phone !== undefined && body.phone !== before.phone ? body.phone : null, body.mobileMoneyNumber !== undefined && body.mobileMoneyNumber !== before.mobileMoneyNumber ? body.mobileMoneyNumber : null]
      .filter((x): x is string => !!x))];
    let phoneVerifiedAt: Date | undefined;
    if (changed.length && smsConfigured() && (await smsEnabled('MEMBER_PHONE_OTP'))) {
      if (extra.phoneOtpOverride) {
        if (!canAmcos(req.auth!, 'members.approve')) throw badRequest('Meneja pekee ndiye anaweza kubadilisha namba bila OTP');
      } else {
        const ok = await db.select({ payload: schema.otpCodes.payload }).from(schema.otpCodes).where(and(eq(schema.otpCodes.purpose, 'PHONE_CHANGE'), eq(schema.otpCodes.subjectId, id),
          sql`${schema.otpCodes.verifiedAt} > now() - interval '30 minutes'`));
        const verified = new Set(ok.map((r) => (r.payload as { phone?: string } | null)?.phone).filter(Boolean));
        const missing = changed.filter((ph) => !verified.has(ph));
        if (missing.length) throw new AppError(400, 'PHONE_OTP_REQUIRED', `Namba mpya ${missing.map((x) => '0' + x.slice(3)).join(', ')} haijathibitishwa — tuma namba ya uthibitisho (OTP) kwa simu hiyo kwanza`);
        if (body.phone && verified.has(body.phone)) phoneVerifiedAt = new Date();
      }
    }
    const member = await db.transaction(async (tx) => {
      const [row] = await tx.update(m).set({ ...body, memberNo: body.memberNo ?? undefined, ...(phoneVerifiedAt ? { phoneVerifiedAt } : body.phone !== undefined && body.phone !== before.phone ? { phoneVerifiedAt: null } : {}) }).where(eq(m.id, id)).returning();
      if (extra.phoneOtpOverride && changed.length) await audit(tx, req, { action: 'MEMBER_PHONE_OTP_OVERRIDE', entity: 'Member', entityId: id, amcosId: before.amcosId, after: { phones: changed, reason: extra.phoneOtpOverride } });
      // Tahadhari kwa namba ya ZAMANI (kama si mkulima aliyeomba, ataripoti)
      const phoneCh = body.phone !== undefined && body.phone !== before.phone;
      const payCh = body.mobileMoneyNumber !== undefined && body.mobileMoneyNumber !== before.mobileMoneyNumber;
      const olds = [...new Set([phoneCh ? before.phone : null, payCh ? before.mobileMoneyNumber : null].filter((x): x is string => !!x))].filter((ph) => ph !== row.phone && ph !== row.mobileMoneyNumber);
      if (olds.length) await smsPhoneChanged(tx, row, olds, phoneCh && payCh ? 'simu na malipo' : phoneCh ? 'simu' : 'malipo');
      await audit(tx, req, { action: 'MEMBER_UPDATE', entity: 'Member', entityId: id, amcosId: before.amcosId, before, after: row });
      return row;
    });
    res.json({ member });
  }),
);

// ------------------------------ OTP YA NAMBA MPYA YA SIMU YA MKULIMA ------------------------------
membersRouter.post(
  '/:id/phone-otp',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const { phone } = z.object({ phone: phoneSchema }).parse(req.body);
    const mem = await findMemberScoped(req, id);
    if (!smsConfigured() || !(await smsEnabled('MEMBER_PHONE_OTP'))) throw badRequest('OTP ya namba ya mkulima haijawashwa');
    const amcos = await db.query.amcos.findFirst({ where: eq(schema.amcos.id, mem.amcosId), columns: { name: true } });
    const o = await issueOtp({ purpose: 'PHONE_CHANGE', kind: 'MEMBER_PHONE_OTP', subjectId: id, phone, payload: { phone }, amcosId: mem.amcosId, memberId: id, createdById: req.auth!.userId, ip: req.ip ?? null,
      text: (c) => `${amcos?.name ?? 'Chama'}: namba ${c} inathibitisha simu hii kuwa ya ${mem.firstName} ${mem.lastName} (${mem.memberNo}). Mpe mtumishi wa chama tu kama ni wewe.` });
    res.json(o);
  }),
);
membersRouter.post(
  '/:id/phone-otp/verify',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const b = z.object({ phone: phoneSchema, code: z.string().trim().min(4).max(10) }).parse(req.body);
    await findMemberScoped(req, id);
    const row = await verifyOtp('PHONE_CHANGE', id, b.code);
    if ((row.payload as { phone?: string } | null)?.phone !== b.phone) throw new AppError(400, 'OTP_INVALID', 'Namba hii ya uthibitisho si ya simu hiyo');
    res.json({ verified: true, phone: b.phone });
  }),
);

// Hali ya uanachama (hakuna kufuta mwanachama — historia ya fedha lazima ibaki)
membersRouter.patch(
  '/:id/status',
  requireAmcosPerm('members.approve'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const body = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'EXITED', 'DECEASED']), reason: z.string().trim().min(3) }).parse(req.body);
    const before = await findMemberScoped(req, id);
    if (before.status === 'PENDING') throw badRequest('Mkulima huyu anasubiri uthibitisho — tumia ukurasa wa Idhini');
    if (before.status === body.status) throw badRequest('Hali tayari ni hiyo');
    const member = await db.transaction(async (tx) => {
      const [row] = await tx.update(m).set({ status: body.status }).where(eq(m.id, id)).returning();
      await audit(tx, req, {
        action: 'MEMBER_STATUS_CHANGE', entity: 'Member', entityId: id, amcosId: before.amcosId,
        before: { status: before.status }, after: { status: row.status, reason: body.reason },
      });
      await smsMemberStatus(tx, row, body.reason);
      return row;
    });
    res.json({ member });
  }),
);

// ------------------------------ MASHAMBA ------------------------------
const farmBody = z.object({
  name: opt(z.string().trim()),
  village: opt(z.string().trim()),
  acres: decimalSchema({ min: 0.01 }),
  latitude: opt(decimalSchema({ allowNegative: true })),
  longitude: opt(decimalSchema({ allowNegative: true })),
});

membersRouter.post(
  '/:id/farms',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const member = await findMemberScoped(req, id);
    const body = farmBody.parse(req.body);
    const farm = await db.transaction(async (tx) => {
      const [row] = await tx.insert(schema.farms).values({ ...body, amcosId: member.amcosId, memberId: id }).returning();
      await audit(tx, req, { action: 'FARM_CREATE', entity: 'Farm', entityId: row.id, amcosId: member.amcosId, after: row });
      return row;
    });
    res.status(201).json({ farm });
  }),
);

membersRouter.patch(
  '/:id/farms/:farmId',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const { id, farmId } = z.object({ id: z.string().uuid(), farmId: z.string().uuid() }).parse(req.params);
    const member = await findMemberScoped(req, id);
    const body = farmBody.partial().extend({ isActive: z.boolean().optional() }).parse(req.body);
    const before = await db.query.farms.findFirst({ where: and(eq(schema.farms.id, farmId), eq(schema.farms.memberId, id)) });
    if (!before) throw notFound('Shamba');
    const farm = await db.transaction(async (tx) => {
      const [row] = await tx.update(schema.farms).set(body).where(eq(schema.farms.id, farmId)).returning();
      await audit(tx, req, { action: 'FARM_UPDATE', entity: 'Farm', entityId: farmId, amcosId: member.amcosId, before, after: row });
      return row;
    });
    res.json({ farm });
  }),
);

// ------------------------------ TAARIFA YA FEDHA (STATEMENT) ------------------------------
membersRouter.get(
  '/:id/statement',
  requireAmcosPerm('ledger.read'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const { seasonId } = z.object({ seasonId: z.string().uuid().optional() }).parse(req.query);
    const member = await findMemberScoped(req, id);
    const l = schema.memberLedgerEntries;
    const entries = await db
      .select()
      .from(l)
      .where(and(eq(l.amcosId, member.amcosId), eq(l.memberId, id), seasonId ? eq(l.seasonId, seasonId) : undefined))
      .orderBy(asc(l.createdAt), asc(l.id));

    let running = D(0);
    const lines = entries.map((e) => {
      running = running.plus(e.credit).minus(e.debit);
      return { ...e, runningBalance: fmt2(running) };
    });
    res.json({
      member: { id: member.id, memberNo: member.memberNo, name: `${member.firstName} ${member.lastName}` },
      entries: lines,
      summary: await memberBalance(db, member.amcosId, id, seasonId),
    });
  }),
);

// Rekodi za karibuni za mwanachama (kwa ukurasa wa mwanachama)
membersRouter.get(
  '/:id/activity',
  requireAmcosPerm('members.read'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const member = await findMemberScoped(req, id);
    const a = schema.auditLogs;
    const rows = await db.select().from(a)
      .where(and(eq(a.amcosId, member.amcosId), eq(a.entity, 'Member'), eq(a.entityId, id)))
      .orderBy(desc(a.createdAt)).limit(50);
    res.json({ data: rows });
  }),
);

// ------------------------------ PICHA YA MKULIMA (hiari) ------------------------------
const P = schema.memberPhotos;
const MAX_PHOTO = 400 * 1024; // baada ya kupunguzwa kwenye kifaa, picha ni ~30-80KB

membersRouter.get(
  '/:id/photo',
  requireAmcosPerm('members.read'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    await findMemberScoped(req, id);
    const [p] = await db.select().from(P).where(eq(P.memberId, id));
    if (!p) throw notFound('Picha');
    res.setHeader('Content-Type', p.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(Buffer.from(p.data, 'base64'));
  }),
);

membersRouter.put(
  '/:id/photo',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const body = z.object({
      mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
      data: z.string().min(100).regex(/^[A-Za-z0-9+/=]+$/, 'Picha si sahihi'),
    }).parse(req.body);
    const member = await findMemberScoped(req, id);
    const size = Buffer.byteLength(body.data, 'base64');
    if (size > MAX_PHOTO) throw badRequest('Picha ni kubwa mno (zaidi ya 400KB)');
    await db.transaction(async (tx) => {
      await tx.insert(P).values({ memberId: id, mimeType: body.mimeType, data: body.data, sizeBytes: size, uploadedById: req.auth!.userId })
        .onConflictDoUpdate({ target: P.memberId, set: { mimeType: body.mimeType, data: body.data, sizeBytes: size, uploadedById: req.auth!.userId, updatedAt: sql`now()` } });
      await audit(tx, req, { action: 'MEMBER_PHOTO_SET', entity: 'Member', entityId: id, amcosId: member.amcosId, after: { sizeBytes: size, mimeType: body.mimeType } });
    });
    res.json({ ok: true, sizeBytes: size });
  }),
);

membersRouter.delete(
  '/:id/photo',
  requireAmcosPerm('members.write'),
  ah(async (req, res) => {
    const { id } = uuidParam.parse(req.params);
    const member = await findMemberScoped(req, id);
    await db.transaction(async (tx) => {
      await tx.delete(P).where(eq(P.memberId, id));
      await audit(tx, req, { action: 'MEMBER_PHOTO_REMOVE', entity: 'Member', entityId: id, amcosId: member.amcosId });
    });
    res.json({ ok: true });
  }),
);
