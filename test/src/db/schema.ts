// =====================================================================
//  COOPLINK — Mfumo wa Kusimamia Vyama vya Msingi (AMCOS) — Tumbaku
//  Muundo wa database wa mfumo MZIMA (Awamu 1, 2 na 3).
//  Awamu 1 ina API tayari; meza za Awamu 2 (soko, makato, malipo)
//  zimewekwa sasa ili msingi usibadilike baadaye.
//
//  Kanuni za msingi:
//   - Kila rekodi ya chama ina amcosId (multi-tenant).
//   - Pesa ni numeric (si float) — hakuna makosa ya hesabu.
//   - member_ledger_entries, stock_movements na audit_logs HAZIBADILISHWI
//     wala kufutwa (trigger kwenye database). Kosa husahihishwa kwa
//     rekodi ya REVERSAL.
//   - Hakuna kufuta wanachama — hali (status) hubadilishwa tu.
//  Majina ya columns kwenye DB ni snake_case (casing: 'snake_case').
// =====================================================================
import {
  pgTable, pgEnum, uuid, text, boolean, integer, numeric, timestamp, date,
  jsonb, uniqueIndex, index, primaryKey, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

// ---------------------------------------------------------------------
//  ENUMS
// ---------------------------------------------------------------------
export const roleEnum = pgEnum('role', [
  'SUPER_ADMIN',  // Msimamizi wa mfumo
  'UNION_ADMIN',  // Msimamizi wa Chama Kikuu
  'UNION_VIEWER', // Mtazamaji wa Chama Kikuu
  'AMCOS_ADMIN',  // Mwenyekiti / Katibu / Meneja
  'ACCOUNTANT',   // Mhasibu
  'CLERK',        // Karani
  'AMCOS_VIEWER', // Mjumbe wa bodi / mkaguzi (kusoma tu)
  'COOP_OFFICER', // v0.43: Afisa Ushirika wa Wilaya / mkaguzi wa serikali — vyama vyote vya wilaya yake
  // Wafanyakazi wa DUKALANGU SOLUTION / CoopLink (jukwaa) — HAWANA access ya data za vyama
  'FINANCE_MANAGER',
  'TECH_SUPPORT',
  'CUSTOMER_SUPPORT',
  'MARKETING_MANAGER',
]);
export const amcosStatusEnum = pgEnum('amcos_status', ['PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED']);
export const genderEnum = pgEnum('gender', ['MALE', 'FEMALE']);
/** Hali ya ndoa: MARRIED = ameoa (mwanaume) / ameolewa (mwanamke); SINGLE = hajaoa / hajaolewa */
export const maritalStatusEnum = pgEnum('marital_status', ['MARRIED', 'SINGLE']);
export const memberStatusEnum = pgEnum('member_status', ['ACTIVE', 'SUSPENDED', 'EXITED', 'DECEASED', 'PENDING']); // PENDING = anasubiri uthibitisho wa Meneja
export const mobileMoneyProviderEnum = pgEnum('mobile_money_provider', ['MPESA', 'AIRTEL_MONEY', 'MIXX_BY_YAS', 'HALOPESA', 'TPESA']);
export const seasonStatusEnum = pgEnum('season_status', ['PLANNING', 'ACTIVE', 'MARKETING', 'CLOSED']);
export const estimateStatusEnum = pgEnum('estimate_status', ['DRAFT', 'APPROVED', 'REJECTED']);
export const inputCategoryEnum = pgEnum('input_category', ['FERTILIZER', 'SEED', 'CHEMICAL', 'PACKAGING', 'EQUIPMENT', 'OTHER']);
export const inputUnitEnum = pgEnum('input_unit', ['BAG', 'KG', 'LITRE', 'ROLL', 'PIECE', 'PACKET', 'BOTTLE', 'SPOOL', 'METRE']);
export const stockMovementTypeEnum = pgEnum('stock_movement_type', ['RECEIPT', 'ISSUE', 'RETURN', 'ADJUSTMENT', 'DAMAGE', 'EXPIRY']);
export const inputIssueStatusEnum = pgEnum('input_issue_status', ['ISSUED', 'CANCELLED', 'PENDING_APPROVAL', 'REJECTED']);
export const ledgerEntryTypeEnum = pgEnum('ledger_entry_type', [
  'INPUT_LOAN',      // Deni la pembejeo (debit)
  'CASH_LOAN',       // Mkopo wa fedha (debit)
  'TOBACCO_SALE',    // Mauzo ya tumbaku (credit)
  'DEDUCTION',       // Makato (debit)
  'PAYMENT',         // Malipo aliyopokea mkulima (debit)
  'ADJUSTMENT',
  'REVERSAL',
  'OPENING_BALANCE',
  'REPAYMENT',       // Mkulima amerejesha deni kwa fedha taslimu (credit)
  'GROUP_GUARANTEE', // Deni limelipwa na wanakikundi wenzake (credit kwa mdaiwa)
  'LOAN_INTEREST',   // Riba ya pesa ya kuni (debit)
  'FX_ADJUSTMENT',   // Deni la pembejeo la dola limebadilishwa kwa kiwango cha siku ya kulipa (debit au credit)
]);
export const marketStatusEnum = pgEnum('market_status', ['SCHEDULED', 'OPEN', 'CLOSED', 'CANCELLED']);
export const baleStatusEnum = pgEnum('bale_status', ['REGISTERED', 'GRADED', 'SOLD', 'REJECTED']);
export const deductionBasisEnum = pgEnum('deduction_basis', ['PERCENT_OF_GROSS', 'PER_KG', 'FIXED', 'OUTSTANDING_LOAN']);
export const currencyEnum = pgEnum('currency', ['TZS', 'USD']);
/** Aina za mikopo ya fedha kwa wakulima: kuni (kukaushia tumbaku), grading (madaraja na mabelo), miti (kupanda miti shambani) */
export const loanTypeEnum = pgEnum('loan_type', ['KUNI', 'GRADING', 'TREES']);
export const settlementStatusEnum = pgEnum('settlement_status', ['DRAFT', 'APPROVED', 'PAID', 'CANCELLED']);
export const paymentMethodEnum = pgEnum('payment_method', ['MOBILE_MONEY', 'BANK', 'CASH']);
export const paymentStatusEnum = pgEnum('payment_status', ['PENDING', 'PROCESSING', 'SUCCESS', 'FAILED', 'CANCELLED']);
export const paymentBatchStatusEnum = pgEnum('payment_batch_status', ['DRAFT', 'APPROVED', 'PROCESSING', 'COMPLETED', 'PARTIAL', 'CANCELLED']);
export const smsStatusEnum = pgEnum('sms_status', ['QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED']);

const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date());
const money = () => numeric({ precision: 18, scale: 2 });

// ---------------------------------------------------------------------
//  TENANTS: Chama Kikuu (Union) -> Chama cha Msingi (AMCOS)
// ---------------------------------------------------------------------
export const unions = pgTable('unions', {
  id: id(),
  name: text().notNull(),
  code: text().notNull().unique(), // mf. WETCU
  regNumber: text(),
  region: text(),
  district: text(),
  phone: text(),
  email: text(),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const amcos = pgTable('amcos', {
  id: id(),
  unionId: uuid().references(() => unions.id),
  name: text().notNull(),
  code: text().notNull().unique(), // mf. URM01 — hutumika kwenye namba za wanachama
  regNumber: text(),               // Namba ya usajili ya Mrajis
  region: text(),
  district: text(),
  ward: text(),
  village: text(),
  phone: text(),
  email: text(),
  isActive: boolean().notNull().default(true), // access ya watumiaji wa chama (inafuata status)
  farmerPortal: boolean().notNull().default(false), // Meneja anawasha portal ya wakulima (bure ndani ya ada ya chama)
  // Sarafu ya pembejeo: USD = bei, mikopo ya pembejeo na manunuzi kwa dola (vitabu bado ni TSh kwa kiwango cha siku husika)
  inputCurrency: currencyEnum().notNull().default('TZS'),
  /** v2.3: utaratibu wa mikopo ya pembejeo — GROUP (dhamana ya kikundi) au INDIVIDUAL (deni la mkulima binafsi) */
  creditMode: text().notNull().default('GROUP'),
  useShares: boolean().notNull().default(true), // v2.10: chama kina hisa za wanachama? (vingine havina)
  kgPerAcre: numeric({ precision: 10, scale: 2 }).notNull().default('560'), // makisio: kilo za tumbaku kwa ekari (mf. @560)
  postalAddress: text(),                                                      // mf. S.L.P 149 Urambo (kwa fomu zilizochapishwa)
  // Profaili ya chama (Mipangilio → Profaili; Meneja). Jina, code na namba ya usajili ni za Owner tu.
  tin: text(),                       // TIN ya TRA
  regDate: date(),                   // tarehe ya usajili
  leaders: jsonb().$type<{ role: string; name: string; phone: string | null }[]>(), // viongozi wa bodi
  logo: text(),                      // nembo ndogo (data URL ya picha, imebanwa ukubwa) — kwa nyaraka
  // Fedha (Mhasibu): akaunti kuu ya benki ya chama — inaonekana kwenye nyaraka (kama imeruhusiwa)
  mainAccountId: uuid(),
  // Nyaraka (risiti, vocha, taarifa)
  docFooter: text(),
  docShowBank: boolean().notNull().default(false),
  docTheme: text().notNull().default('KIJANI'), // v2.7: muundo wa risiti — KIJANI | SAFI | RASMI
  // Chama cha mafunzo: Owner anaweza kufuta data yote ya mafunzo mara moja (watumishi wanabaki); kisha kinakuwa hai
  training: boolean().notNull().default(false),
  trainingResetAt: timestamp({ withTimezone: true }),
  trainingResetById: uuid(),
  // Biashara ya CoopLink (Owner)
  status: amcosStatusEnum().notNull().default('ACTIVE'),
  statusReason: text(),
  contactName: text(),
  contactPhone: text(),
  registeredById: uuid(),
  approvedById: uuid(),
  approvedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.unionId), index().on(t.status)]);

// ---------------------------------------------------------------------
//  WATUMIAJI
// ---------------------------------------------------------------------
export const users = pgTable('users', {
  id: id(),
  fullName: text().notNull(),
  // v0.37.3: namba/email ni ya kipekee kati ya akaunti ZILIZO HAI tu — mtu aliyezimwa (mf. Mhasibu wa zamani)
  // anaweza kupewa akaunti mpya kwa namba ile ile; akaunti ya zamani inabaki na historia yake.
  phone: text().notNull(), // 2557XXXXXXXX
  email: text(),
  passwordHash: text().notNull(),
  role: roleEnum().notNull(),
  unionId: uuid().references(() => unions.id),
  amcosId: uuid().references(() => amcos.id),
  isActive: boolean().notNull().default(true),
  tokenVersion: integer().notNull().default(0), // ikiongezwa, tokens zote za zamani zinakufa
  mustChangePassword: boolean().notNull().default(true),
  tempPasswordExpiresAt: timestamp({ withTimezone: true }), // v0.37: nenosiri la muda lililotumwa kwa SMS linaisha (mf. saa 72)
  lastLoginAt: timestamp({ withTimezone: true }),
  /** Toleo la Masharti ya Huduma na Sera ya Faragha alilokubali mtumiaji, na lini */
  termsVersion: text(),
  termsAcceptedAt: timestamp({ withTimezone: true }),
  jobTitle: text(),                 // wafanyakazi wa jukwaa; Afisa Ushirika (cheo chake)
  jurisdictionRegion: text(),       // v0.43: Afisa Ushirika — mkoa
  jurisdictionDistrict: text(),     // v0.43: Afisa Ushirika — wilaya anayosimamia
  permissions: text().array(),      // null = ruhusa za kawaida za role
  totpSecret: text(),               // 2FA (imesimbwa kwa AES-256-GCM)
  totpEnabled: boolean().notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index().on(t.amcosId), index().on(t.unionId), index().on(t.role), index('users_phone_idx').on(t.phone),
  uniqueIndex('users_phone_active_unique').on(t.phone).where(sql`is_active`),
  uniqueIndex('users_email_active_unique').on(t.email).where(sql`is_active and email is not null`),
  // Kila AMCOS: Meneja mmoja, Mhasibu mmoja, Storekeeper mmoja (walio hai)
  uniqueIndex('users_one_staff_per_role').on(t.amcosId, t.role)
    .where(sql`is_active and role in ('AMCOS_ADMIN', 'ACCOUNTANT', 'CLERK')`),
]);

// ---------------------------------------------------------------------
//  MISIMU NA WANUNUZI (vya mfumo mzima)
// ---------------------------------------------------------------------
export const seasons = pgTable('seasons', {
  id: id(),
  name: text().notNull().unique(), // mf. 2026/2027
  startDate: date().notNull(),
  endDate: date().notNull(),
  status: seasonStatusEnum().notNull().default('PLANNING'),
  isCurrent: boolean().notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const buyers = pgTable('buyers', {
  id: id(),
  name: text().notNull(),
  code: text().notNull().unique(),
  phone: text(),
  email: text(),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------
//  WANACHAMA NA MASHAMBA
// ---------------------------------------------------------------------
export const members = pgTable('members', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  memberNo: text().notNull(), // mf. URM01-000123
  firstName: text().notNull(),
  middleName: text(),
  lastName: text().notNull(),
  gender: genderEnum().notNull(),
  maritalStatus: maritalStatusEnum(),
  dateOfBirth: date(),
  nidaNumber: text(),
  voterIdNumber: text(), // Kadi ya mpiga kura (kwa wasio na NIDA)
  phone: text(),
  village: text(),
  hamlet: text(), // Kitongoji
  photoUrl: text(),
  status: memberStatusEnum().notNull().default('ACTIVE'),
  joinedAt: date().notNull().defaultNow(),
  // Malipo
  mobileMoneyNumber: text(),
  mobileMoneyProvider: mobileMoneyProviderEnum(),
  mobileMoneyName: text(),
  bankName: text(),
  bankAccountName: text(),
  bankAccountNumber: text(),
  preferredPayment: paymentMethodEnum().notNull().default('MOBILE_MONEY'),
  // Hisa
  sharesCount: integer().notNull().default(0),
  // Mrithi / ndugu wa karibu
  nextOfKinName: text(),
  nextOfKinPhone: text(),
  nextOfKinRelation: text(),
  // Kiingilio cha uanachama. Fedha halisi inaingizwa na Mhasibu (Mapato -> Ada za uanachama) na inaweka "imelipwa" hapa.
  entryFee: numeric({ precision: 14, scale: 2 }),
  entryFeePaid: boolean().notNull().default(false),
  entryFeePaidAt: date(),
  entryFeeReference: text(), // namba ya muamala wa CoopLink au risiti ya zamani
  // Mzamini wa mkulima
  guarantorName: text(),
  guarantorPhone: text(),
  // Jina la mkulima tofauti na jina la mobile money la namba yake (mf. namba ni ya mke) — linaidhinishwa na Meneja
  phoneOwnerName: text(),             // jina lililosajiliwa kwenye mobile money la namba hii
  phoneVerifiedAt: timestamp({ withTimezone: true }), // namba ya simu imethibitishwa kwa OTP
  nameOverrideReason: text(),
  nameOverrideById: uuid(),           // Meneja aliyeidhinisha (null = linasubiri idhini)
  nameOverrideAt: timestamp({ withTimezone: true }),
  // Portal ya mkulima: anaingia kwa namba ya uanachama + PIN (bcrypt). PIN inatolewa ofisini na Mhasibu au Storekeeper.
  portalPinHash: text(),
  portalMustChange: boolean().notNull().default(true),   // PIN ya ofisi lazima ibadilishwe akiingia mara ya kwanza
  portalTokenVersion: integer().notNull().default(0),    // inaongezeka PIN ikitolewa upya au kufutwa -> sessions za zamani zinakufa
  portalFailed: integer().notNull().default(0),
  portalLockedUntil: timestamp({ withTimezone: true }),
  portalPinIssuedAt: timestamp({ withTimezone: true }),
  portalPinIssuedById: uuid(),
  portalLastLoginAt: timestamp({ withTimezone: true }),
  clientRef: text(),                  // v2.9: usajili kutoka foleni ya offline (kuzuia nakala mbili)
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex().on(t.amcosId, t.memberNo),
  uniqueIndex('members_amcos_client_ref_unique').on(t.amcosId, t.clientRef),
  uniqueIndex().on(t.amcosId, t.nidaNumber),
  uniqueIndex().on(t.amcosId, t.voterIdNumber),
  index().on(t.amcosId, t.lastName),
  index().on(t.amcosId, t.phone),
  index().on(t.amcosId, t.status),
]);

/** Picha ya mkulima (JPEG iliyopunguzwa ukubwa, ~50KB). Iko kwenye database kwa sababu diski ya Railway hufutika kila deploy. */
export const memberPhotos = pgTable('member_photos', {
  memberId: uuid().primaryKey().references(() => members.id),
  mimeType: text().notNull(),
  data: text().notNull(), // base64
  sizeBytes: integer().notNull(),
  uploadedById: uuid(),
  updatedAt: updatedAt(),
});

export const farms = pgTable('farms', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  memberId: uuid().notNull().references(() => members.id),
  name: text(),
  village: text(),
  acres: numeric({ precision: 10, scale: 2 }).notNull(),
  latitude: numeric({ precision: 10, scale: 7 }),
  longitude: numeric({ precision: 10, scale: 7 }),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.amcosId, t.memberId)]);

// Makisio ya uzalishaji kwa msimu
export const estimates = pgTable('estimates', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  memberId: uuid().notNull().references(() => members.id),
  farmId: uuid().references(() => farms.id),
  buyerId: uuid().references(() => buyers.id),
  acresPlanted: numeric({ precision: 10, scale: 2 }).notNull(),
  estimatedKg: numeric({ precision: 12, scale: 2 }).notNull(),
  // Fomu ya makisio ya chama (kama ya NSANJO): TTB, mabani, mahindi, miti, kuni na grading
  ttbNo: text(),                                            // namba ya TTB ya msimu huu
  barnsExisting: integer(),                                 // mabani yaliyopo
  barnsNew: integer(),                                      // mabani yanayoongezeka
  maizeAcres: numeric({ precision: 10, scale: 2 }),
  treeAcres: numeric({ precision: 10, scale: 2 }),          // kikomo cha mkopo wa miti
  kuniTrips: numeric({ precision: 10, scale: 2 }),          // kikomo cha mkopo wa kuni (trip x bei ya trip)
  gradingUsd: numeric({ precision: 14, scale: 2 }),         // kikomo cha mkopo wa grading
  status: estimateStatusEnum().notNull().default('DRAFT'),
  notes: text(),
  approvedById: uuid(),
  approvedAt: timestamp({ withTimezone: true }),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.seasonId, t.memberId), index().on(t.amcosId, t.seasonId)]);

// ---------------------------------------------------------------------
//  PEMBEJEO: aina, bei kwa msimu, stoo, na utoaji kwa mkopo
// ---------------------------------------------------------------------
export const inputItems = pgTable('input_items', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  name: text().notNull(), // mf. NPK 10:18:24 (50kg)
  category: inputCategoryEnum().notNull(),
  unit: inputUnitEnum().notNull(),
  reorderLevel: numeric({ precision: 14, scale: 2 }), // stoo ikishuka chini ya hapa = "stock ndogo"
  // Mfuko unaogawanywa kwa kilo (mf. mbolea ya vitalu): kilo ngapi kwa mfuko mmoja; bei ya kilo = bei ya mfuko / packKg
  packKg: numeric({ precision: 10, scale: 2 }),
  looseKg: boolean().notNull().default(false),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.name)]);

export const inputPrices = pgTable('input_prices', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  inputItemId: uuid().notNull().references(() => inputItems.id),
  unitPrice: money().notNull(), // TZS (kwa chama cha USD: thamani ya TSh siku bei ilipowekwa — kwa taarifa tu)
  unitPriceUsd: numeric({ precision: 12, scale: 4 }), // bei ya kumkopesha mkulima kwa dola (chama cha USD)
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.seasonId, t.inputItemId), index().on(t.amcosId, t.seasonId)]);

export const inputIssues = pgTable('input_issues', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  memberId: uuid().notNull().references(() => members.id),
  issueNo: text().notNull(), // mf. URM01-P-000045
  issuedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  totalAmount: money().notNull(),
  status: inputIssueStatusEnum().notNull().default('ISSUED'),
  notes: text(),
  issuedById: uuid(),
  cancelledById: uuid(),
  cancelledAt: timestamp({ withTimezone: true }),
  cancelReason: text(),
  clientRef: text(), // kitambulisho kutoka app ya offline (kuzuia nakala mbili)
  approvalId: uuid(),
  approvedById: uuid(),
  approvedAt: timestamp({ withTimezone: true }),
  groupId: uuid(), // kikundi cha dhamana cha mkulima wakati wa ugawaji
  // Makabidhiano: mkulima amepokea mzigo (OTP kwenye simu yake, au bila OTP kwa sababu iliyoandikwa)
  handedOverAt: timestamp({ withTimezone: true }),
  handedOverById: uuid(),
  handoverMethod: text(),              // OTP | MANUAL
  handoverPhone: text(),
  handoverNote: text(),
  currency: currencyEnum().notNull().default('TZS'),         // USD: deni ni la dola (totalUsd), totalAmount = TSh kwa fxRate
  fxRate: numeric({ precision: 12, scale: 4 }),
  totalUsd: numeric({ precision: 14, scale: 2 }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex().on(t.amcosId, t.issueNo),
  uniqueIndex().on(t.amcosId, t.clientRef),
  index().on(t.amcosId, t.seasonId, t.memberId),
]);

export const inputIssueLines = pgTable('input_issue_lines', {
  id: id(),
  inputIssueId: uuid().notNull().references(() => inputIssues.id),
  inputItemId: uuid().notNull().references(() => inputItems.id),
  quantity: numeric({ precision: 16, scale: 4 }).notNull(), // mifuko (kilo 3 za mfuko wa kilo 50 = 0.06)
  unitPrice: money().notNull(),
  amount: money().notNull(),
  kg: numeric({ precision: 12, scale: 2 }),               // ugawaji kwa kilo: kilo zilizopimwa (quantity = kg / packKg)
  unitPriceUsd: numeric({ precision: 12, scale: 4 }),
  amountUsd: numeric({ precision: 14, scale: 2 }),
}, (t) => [index().on(t.inputIssueId)]);

// Kila mabadiliko ya stoo ni rekodi. Salio = jumla ya quantity (+ ndani, - nje).
export const stockMovements = pgTable('stock_movements', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  inputItemId: uuid().notNull().references(() => inputItems.id),
  type: stockMovementTypeEnum().notNull(),
  quantity: numeric({ precision: 16, scale: 4 }).notNull(), // desimali 4: mifuko iliyogawiwa kwa kilo
  reference: text(),
  inputIssueId: uuid().references(() => inputIssues.id),
  notes: text(),
  approvalId: uuid(),                 // idhini ya Meneja (marekebisho / ugawaji)
  purchaseRequestId: uuid(),          // mzigo uliopokelewa dhidi ya ombi la manunuzi
  supplierId: uuid(),
  batchNo: text(),
  expiryDate: date(),
  unitCost: money(),
  unitCostUsd: numeric({ precision: 12, scale: 4 }), // gharama kwa dola (chama cha USD); unitCost = TSh kwa kiwango cha siku hiyo
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.amcosId, t.seasonId, t.inputItemId), index().on(t.amcosId, t.expiryDate)]);

// ---------------------------------------------------------------------
//  LEDGER YA MWANACHAMA — moyo wa uwazi
//  debit  = mwanachama anadaiwa (pembejeo, makato, malipo aliyopokea)
//  credit = chama kinamdai mwanachama (mauzo ya tumbaku)
//  Salio  = credit - debit  (chanya: chama kinamdai; hasi: ana deni)
// ---------------------------------------------------------------------
export const memberLedgerEntries = pgTable('member_ledger_entries', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().references(() => seasons.id),
  memberId: uuid().notNull().references(() => members.id),
  type: ledgerEntryTypeEnum().notNull(),
  debit: money().notNull().default('0'),
  credit: money().notNull().default('0'),
  description: text().notNull(),
  referenceType: text(), // mf. INPUT_ISSUE, SETTLEMENT, PAYMENT
  referenceId: uuid(),
  reversalOfId: uuid().unique().references((): AnyPgColumn => memberLedgerEntries.id),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [
  index().on(t.amcosId, t.memberId, t.createdAt),
  index().on(t.amcosId, t.seasonId),
  index().on(t.referenceType, t.referenceId),
]);

// ---------------------------------------------------------------------
//  AWAMU 2: SOKO, MABELO, MAKATO, MALIPO (muundo tayari, API baadaye)
// ---------------------------------------------------------------------
export const markets = pgTable('markets', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  buyerId: uuid().references(() => buyers.id),
  marketNo: text().notNull(),
  marketDate: date().notNull(),
  location: text(),
  status: marketStatusEnum().notNull().default('SCHEDULED'),
  buyerName: text(),                                             // kampuni ya ununuzi (mf. TLTC, Alliance One)
  exchangeRate: numeric({ precision: 12, scale: 4 }),            // USD -> TZS siku ya soko
  buyerDueDate: date(),                                          // tarehe mnunuzi aliyokubali kulipa (isipowekwa: siku 30 baada ya soko)
  approvalId: uuid(),                                            // idhini ya mauzo (TOBACCO_SALE)
  notes: text(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.marketNo)]);

export const bales = pgTable('bales', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  marketId: uuid().notNull().references(() => markets.id),
  memberId: uuid().notNull().references(() => members.id),
  baleNo: text().notNull(), // namba ya tiketi / barcode
  grossKg: numeric({ precision: 10, scale: 2 }).notNull(),
  netKg: numeric({ precision: 10, scale: 2 }),
  grade: text(),
  priceUsd: numeric({ precision: 10, scale: 4 }), // bei kwa kilo
  listPriceUsd: numeric({ precision: 10, scale: 4 }), // bei ya daraja kwenye orodha ya msimu (TTB) siku ya kuandika
  priceNote: text(),                                  // sababu ya bei ya juu kuliko orodha
  valueUsd: numeric({ precision: 14, scale: 2 }),
  status: baleStatusEnum().notNull().default('REGISTERED'),
  rejectReason: text(),
  clientRef: text(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex().on(t.amcosId, t.baleNo),
  uniqueIndex().on(t.amcosId, t.clientRef),
  index().on(t.marketId),
  index().on(t.amcosId, t.memberId),
]);

/** Kiwango cha dola cha chama (Mhasibu anaweka). Kiwango cha sasa = cha karibuni. Historia haifutwi. */
export const fxRates = pgTable('fx_rates', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  usdToTzs: numeric({ precision: 12, scale: 4 }).notNull(),
  note: text(),
  setById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.amcosId, t.createdAt)]);

/**
 * Deni la pembejeo la DOLA la mkulima (sub-ledger). usd/tzs ni chanya = deni linaongezeka.
 *  ISSUE (+usd, +tzs kwa kiwango cha ugawaji) · CANCEL (kinyume) · REVALUE (0 usd, tofauti ya kiwango) · REPAY (-usd, -tzs)
 *  Deni la dola = jumla ya usd; thamani yake kwenye vitabu (TSh) = jumla ya tzs.
 */
export const memberUsdLedger = pgTable('member_usd_ledger', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  memberId: uuid().notNull().references(() => members.id),
  seasonId: uuid(),
  kind: text().notNull(),
  usd: numeric({ precision: 14, scale: 2 }).notNull(),
  tzs: numeric({ precision: 14, scale: 2 }).notNull(),
  rate: numeric({ precision: 12, scale: 4 }),
  description: text().notNull(),
  referenceType: text(),
  referenceId: uuid(),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.amcosId, t.memberId), index().on(t.referenceType, t.referenceId)]);

export const exchangeRates = pgTable('exchange_rates', {
  id: id(),
  rateDate: date().notNull().unique(),
  usdToTzs: numeric({ precision: 12, scale: 4 }).notNull(),
  source: text(), // mf. BoT
  createdAt: createdAt(),
});

// Kanuni za makato — zinawekwa na chama kwa kila msimu (si hard-coded)
/**
 * Bei za madaraja ya tumbaku za msimu (USD kwa kilo) — kila msimu Halmashauri ya Tumbaku (TTB) inatoa orodha mpya.
 * Kila chama kinaingiza orodha yake; belo likiandikwa kwa daraja, bei inatoka hapa.
 */
export const gradePrices = pgTable('grade_prices', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  grade: text().notNull(),                                   // mf. L1OF, X2L, C3O
  priceUsd: numeric({ precision: 10, scale: 4 }).notNull(),
  sortOrder: integer().notNull().default(0),                 // mpangilio kama wa karatasi ya TTB (X, C, M, L, B)
  updatedById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.seasonId, t.grade)]);

export const deductionRules = pgTable('deduction_rules', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  name: text().notNull(), // mf. Ushuru wa Halmashauri
  code: text().notNull(), // mf. LGA_LEVY
  basis: deductionBasisEnum().notNull(),
  rate: numeric({ precision: 14, scale: 4 }).notNull(),
  currency: currencyEnum().notNull().default('TZS'),
  priority: integer().notNull().default(100),
  glAccountCode: text(), // akaunti ya daftari kuu makato yanapoenda (mf. 2310 ushuru wa halmashauri)
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.seasonId, t.code)]);

export const settlements = pgTable('settlements', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  memberId: uuid().notNull().references(() => members.id),
  settlementNo: text().notNull(),
  marketId: uuid(),
  approvalId: uuid(),
  totalKg: numeric({ precision: 12, scale: 2 }).notNull(),
  grossUsd: numeric({ precision: 14, scale: 2 }).notNull(),
  exchangeRate: numeric({ precision: 12, scale: 4 }).notNull(),
  grossTzs: money().notNull(),
  totalDeductions: money().notNull(),
  netTzs: money().notNull(),
  status: settlementStatusEnum().notNull().default('DRAFT'),
  approvedById: uuid(),
  approvedAt: timestamp({ withTimezone: true }),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.settlementNo), index().on(t.amcosId, t.seasonId, t.memberId)]);

export const settlementLines = pgTable('settlement_lines', {
  id: id(),
  settlementId: uuid().notNull().references(() => settlements.id),
  deductionRuleId: uuid().references(() => deductionRules.id),
  description: text().notNull(),
  amount: money().notNull(),
  kind: text().notNull().default('RULE'),   // RULE | GROUP_GUARANTEE
  beneficiaryMemberId: uuid(),              // GROUP_GUARANTEE: mwanakikundi ambaye deni lake linalipwa
}, (t) => [index().on(t.settlementId)]);

export const paymentBatches = pgTable('payment_batches', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  batchNo: text().notNull(),
  totalAmount: money().notNull(),
  status: paymentBatchStatusEnum().notNull().default('DRAFT'),
  marketId: uuid(),
  approvalId: uuid(),
  accountId: uuid(),
  approvedById: uuid(),
  approvedAt: timestamp({ withTimezone: true }),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.batchNo)]);

export const payments = pgTable('payments', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  batchId: uuid().references(() => paymentBatches.id),
  settlementId: uuid().references(() => settlements.id),
  memberId: uuid().notNull().references(() => members.id),
  amount: money().notNull(),
  method: paymentMethodEnum().notNull(),
  destination: text().notNull(),
  provider: text(),
  status: paymentStatusEnum().notNull().default('PENDING'),
  providerRef: text(),
  failureReason: text(),
  financeTxnId: uuid(),
  idempotencyKey: text().notNull().unique(),
  paidAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.amcosId, t.memberId), index().on(t.batchId)]);

// ---------------------------------------------------------------------
//  HUDUMA ZA MFUMO
// ---------------------------------------------------------------------
export const smsLogs = pgTable('sms_logs', {
  id: id(),
  amcosId: uuid().references(() => amcos.id),
  phone: text().notNull(),
  message: text().notNull(),
  status: smsStatusEnum().notNull().default('QUEUED'),
  provider: text(),
  providerRef: text(),
  error: text(),
  kind: text(),                 // aina ya SMS (mf. ISSUE_HANDOVER_OTP, MEMBER_REGISTERED) — Owner anaiwasha/kuizima
  memberId: uuid(),
  userId: uuid(),
  segments: integer().notNull().default(1), // SMS ngapi (herufi 160 kila moja)
  referenceType: text(),
  referenceId: uuid(),
  sendAfter: timestamp({ withTimezone: true }), // taarifa za usiku zinasubiri asubuhi
  attempts: integer().notNull().default(0),
  sentAt: timestamp({ withTimezone: true }),
  senderId: text(),             // v0.41: Sender ID iliyotumika (MKULIMA / COOPLINK)
  deliveredAt: timestamp({ withTimezone: true }), // v0.41: ripoti ya kufika (webhook ya AstraCall)
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.amcosId, t.createdAt), index().on(t.status, t.createdAt), index().on(t.kind, t.createdAt), index().on(t.providerRef)]);

/**
 * Namba za uthibitisho (OTP) zinazotumwa kwa SMS. Namba yenyewe haihifadhiwi — hash yake tu.
 *  purpose: LOGIN · PASSWORD_RESET · PHONE_CHANGE · ISSUE_HANDOVER
 */
export const otpCodes = pgTable('otp_codes', {
  id: id(),
  purpose: text().notNull(),
  subjectId: uuid().notNull(),         // mtumiaji / mkulima / ugawaji
  amcosId: uuid(),
  phone: text().notNull(),
  codeHash: text().notNull(),
  payload: jsonb(),                    // mf. namba mpya ya simu inayothibitishwa
  attempts: integer().notNull().default(0),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  consumedAt: timestamp({ withTimezone: true }),   // imetumika AU imefutwa (namba mpya imetumwa)
  verifiedAt: timestamp({ withTimezone: true }),   // imethibitishwa kwa namba sahihi
  createdById: uuid(),
  ip: text(),
  createdAt: createdAt(),
}, (t) => [index().on(t.purpose, t.subjectId, t.createdAt)]);

/** Vifaa vinavyoaminika (OTP ya kuingia haiulizwi tena kwa siku 30). Token yenyewe haihifadhiwi — hash yake tu. */
export const trustedDevices = pgTable('trusted_devices', {
  id: id(),
  userId: uuid().notNull().references(() => users.id),
  tokenHash: text().notNull().unique(),
  label: text(),
  lastUsedAt: timestamp({ withTimezone: true }),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.userId)]);

/** Matangazo na taarifa za vikao kwa wakulima kwa SMS (Meneja) */
export const smsBroadcasts = pgTable('sms_broadcasts', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  kind: text().notNull(),              // MEETING | ANNOUNCEMENT
  message: text().notNull(),
  audience: jsonb().notNull(),         // { type: 'ALL' | 'VILLAGE' | 'GROUP', village?, groupId? }
  recipients: integer().notNull().default(0),
  segments: integer().notNull().default(1),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.amcosId, t.createdAt)]);

// Namba zinazofuatana — salama hata watumiaji wengi wakiandika kwa wakati mmoja
export const counters = pgTable('counters', {
  amcosId: uuid().notNull().references(() => amcos.id),
  key: text().notNull(),
  value: integer().notNull().default(0),
}, (t) => [primaryKey({ columns: [t.amcosId, t.key] })]);

// Kumbukumbu ya kila kitendo muhimu — nani, nini, lini, kabla na baada
export const auditLogs = pgTable('audit_logs', {
  id: id(),
  amcosId: uuid(),
  unionId: uuid(),
  userId: uuid(),
  userRole: text(),
  action: text().notNull(), // mf. MEMBER_CREATE
  entity: text().notNull(),
  entityId: text(),
  before: jsonb(),
  after: jsonb(),
  ip: text(),
  userAgent: text(),
  createdAt: createdAt(),
}, (t) => [
  index().on(t.amcosId, t.createdAt),
  index().on(t.entity, t.entityId),
  index().on(t.userId, t.createdAt),
]);


// =====================================================================
//  WATUMISHI WA AMCOS: Meneja (AMCOS_ADMIN), Mhasibu (ACCOUNTANT), Storekeeper (CLERK)
//  Idhini, fedha za chama na manunuzi. Fedha za chama HAZICHANGANYWI na za CoopLink.
// =====================================================================
export const approvalTypeEnum = pgEnum('approval_type', [
  'MEMBER_REGISTRATION', 'EXPENSE', 'FARMER_PAYMENT', 'SUPPLIER_PAYMENT', 'PURCHASE', 'STOCK_ADJUSTMENT', 'INPUT_ISSUE', 'REVERSAL',
  'JOURNAL', 'TOBACCO_SALE', 'PAYMENT_BATCH', 'TRANSFER', 'PAYROLL', 'ASSET_DISPOSAL',
  'OPENING_BALANCE', 'PERIOD_CLOSE', 'YEAR_END_CLOSE',
  'STOCK_RECEIPT',
  'GROUP_REGISTRATION', 'GROUP_CHANGE',
  'KUNI_BATCH',
]);
export const approvalStatusEnum = pgEnum('approval_status', ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']);
export const financeAccountKindEnum = pgEnum('finance_account_kind', ['CASH', 'BANK', 'MOBILE_MONEY']);
export const financeTxnKindEnum = pgEnum('finance_txn_kind', ['INCOME', 'EXPENSE', 'FARMER_PAYMENT', 'SUPPLIER_PAYMENT', 'REVERSAL', 'TRANSFER']);
export const financeDirectionEnum = pgEnum('finance_direction', ['IN', 'OUT']);
export const financeTxnStatusEnum = pgEnum('finance_txn_status', ['PENDING_APPROVAL', 'APPROVED', 'POSTED', 'REJECTED', 'CANCELLED']);
export const purchaseStatusEnum = pgEnum('purchase_status', ['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED']);

/** Kila ombi linalohitaji idhini ya Meneja. Uamuzi ukishafanyika haubadilishwi (trigger). */
export const approvalRequests = pgTable('approval_requests', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  requestNo: text().notNull(),
  type: approvalTypeEnum().notNull(),
  status: approvalStatusEnum().notNull().default('PENDING'),
  title: text().notNull(),
  amount: money(),
  entityType: text(),
  entityId: uuid(),
  payload: jsonb(),
  reason: text(),
  requestedById: uuid().notNull(),
  requestedRole: text().notNull(),
  decidedById: uuid(),
  decidedRole: text(),
  decidedAt: timestamp({ withTimezone: true }),
  decisionNote: text(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex().on(t.amcosId, t.requestNo),
  index().on(t.amcosId, t.status, t.createdAt),
  index().on(t.entityType, t.entityId),
]);

export const financeAccounts = pgTable('finance_accounts', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  name: text().notNull(),
  kind: financeAccountKindEnum().notNull(),
  bankName: text(),
  accountNumber: text(),
  openingBalance: money().notNull().default('0'),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.name)]);

/** Miamala ya fedha ya chama. POSTED = imekamilika: haibadilishwi wala kufutwa; inasahihishwa kwa REVERSAL. */
export const financeTransactions = pgTable('finance_transactions', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().references(() => seasons.id),
  txnNo: text().notNull(),
  kind: financeTxnKindEnum().notNull(),
  direction: financeDirectionEnum().notNull(),
  category: text().notNull(),
  accountId: uuid().references(() => financeAccounts.id),
  amount: money().notNull(),
  txnDate: date().notNull(),
  description: text().notNull(),
  reference: text(),
  payee: text(),
  memberId: uuid().references(() => members.id),
  supplierId: uuid(),
  purchaseRequestId: uuid(),
  status: financeTxnStatusEnum().notNull(),
  approvalId: uuid(),
  reversalOfId: uuid().unique().references((): AnyPgColumn => financeTransactions.id),
  contraGlAccountId: uuid(),   // akaunti ya daftari kuu upande wa pili (hiari; vinginevyo kwa kundi)
  transferGroupId: uuid(),     // uhamisho kati ya akaunti: miamala miwili yenye kundi moja
  marketId: uuid(),            // malipo ya mnunuzi wa tumbaku kwa soko husika
  amountUsd: numeric({ precision: 14, scale: 2 }), // malipo ya mzabuni kwa ombi la manunuzi la dola: dola zilizolipwa
  fxRate: numeric({ precision: 12, scale: 4 }),     // kiwango kilichotumika (amount = amountUsd x fxRate)
  // v0.42 — hati rasmi: namba ya Stakabadhi (R-…) au Hati ya Malipo (PV-…) kwa mfululizo usio na pengo
  docNo: text(),
  bookRef: text(),               // namba ya kitabu cha karatasi (kipindi cha mpito)
  createdById: uuid().notNull(),
  postedById: uuid(),
  postedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex().on(t.amcosId, t.txnNo),
  uniqueIndex('finance_transactions_doc_no_unique').on(t.amcosId, t.docNo).where(sql`doc_no is not null`),
  index().on(t.amcosId, t.status, t.txnDate),
  index().on(t.amcosId, t.accountId),
  index().on(t.purchaseRequestId),
]);

/** v0.42: mistari ya hati (Maelezo + kiasi) na MGAO — akaunti ya daftari kuu na kituo cha gharama kwa kila mstari */
export const financeTxnLines = pgTable('finance_txn_lines', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  txnId: uuid().notNull().references(() => financeTransactions.id),
  lineNo: integer().notNull(),
  description: text().notNull(),
  amount: money().notNull(),
  glAccountId: uuid(),            // MGAO: akaunti ya matumizi/mapato (hiari — vinginevyo ya kundi)
  costCenter: text(),             // mf. "Ofisi Kuu", "Ghala la Usoke"
  createdAt: createdAt(),
}, (t) => [uniqueIndex().on(t.txnId, t.lineNo), index().on(t.amcosId, t.glAccountId)]);

/**
 * v0.42: hati iliyochapishwa — kwa uhakiki wa QR na historia ya kuchapisha (ASILI kisha NAKALA 1, 2…).
 * Ziko kwenye meza tofauti kwa sababu muamala uliokamilika haubadilishwi kamwe (trigger ya ulinzi).
 */
export const financeDocuments = pgTable('finance_documents', {
  txnId: uuid().primaryKey().references(() => financeTransactions.id),
  amcosId: uuid().notNull().references(() => amcos.id),
  verifyToken: text().notNull().unique(),
  createdAt: createdAt(),
});
export const financeDocPrints = pgTable('finance_doc_prints', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  txnId: uuid().notNull().references(() => financeTransactions.id),
  copyNo: integer().notNull(),    // 0 = ASILI (original), 1.. = NAKALA
  printedById: uuid().notNull(),
  printedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex().on(t.txnId, t.copyNo)]);

// ---------------------------------------------------------------------
//  USIMAMIZI WA SERIKALI (v0.43): Afisa Ushirika wa Wilaya — ukaguzi, hoja, maagizo, zuio la malipo
// ---------------------------------------------------------------------
export const oversightInspections = pgTable('oversight_inspections', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  inspNo: text().notNull(),
  title: text().notNull(),
  kind: text().notNull(),               // ROUTINE | SPECIAL | INVESTIGATION | FOLLOW_UP
  periodFrom: date(),
  periodTo: date(),
  status: text().notNull().default('DRAFT'), // DRAFT | ISSUED | CLOSED
  summary: text(),
  conclusion: text(),
  createdById: uuid().notNull(),
  issuedAt: timestamp({ withTimezone: true }),
  issuedById: uuid(),
  closedAt: timestamp({ withTimezone: true }),
  closedById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.inspNo), index().on(t.status)]);

export const oversightFindings = pgTable('oversight_findings', {
  id: id(),
  inspectionId: uuid().notNull().references(() => oversightInspections.id),
  amcosId: uuid().notNull().references(() => amcos.id),
  findingNo: integer().notNull(),
  area: text().notNull(),               // FINANCE | MEMBERS | SALES | INPUTS | GOVERNANCE | STORE | OTHER
  title: text().notNull(),
  detail: text().notNull(),
  severity: text().notNull(),           // LOW | MEDIUM | HIGH | CRITICAL
  recommendation: text(),
  dueDate: date(),
  status: text().notNull().default('OPEN'), // OPEN | RESPONDED | RESOLVED | REOPENED
  response: text(),
  respondedById: uuid(),
  respondedAt: timestamp({ withTimezone: true }),
  resolutionNote: text(),
  resolvedById: uuid(),
  resolvedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.inspectionId, t.findingNo), index().on(t.amcosId, t.status)]);

export const oversightDirectives = pgTable('oversight_directives', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  dirNo: text().notNull(),
  subject: text().notNull(),
  body: text().notNull(),
  priority: text().notNull().default('NORMAL'), // NORMAL | URGENT
  dueDate: date(),
  status: text().notNull().default('SENT'),    // SENT | ACKNOWLEDGED | COMPLIED | CLOSED | WITHDRAWN
  issuedById: uuid().notNull(),
  ackById: uuid(),
  ackAt: timestamp({ withTimezone: true }),
  complianceNote: text(),
  compliedById: uuid(),
  compliedAt: timestamp({ withTimezone: true }),
  closedById: uuid(),
  closedAt: timestamp({ withTimezone: true }),
  closeNote: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.dirNo), index().on(t.status)]);

/** Zuio la malipo: likiwa hai, hakuna fedha inayotoka kwenye chama (malipo, mikopo, mishahara, uhamisho). */
export const paymentHolds = pgTable('payment_holds', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  reason: text().notNull(),
  placedById: uuid().notNull(),
  placedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  liftedById: uuid(),
  liftedAt: timestamp({ withTimezone: true }),
  liftReason: text(),
}, (t) => [uniqueIndex('payment_holds_active_unique').on(t.amcosId).where(sql`lifted_at is null`)]);

export const financeBudgets = pgTable('finance_budgets', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  category: text().notNull(),
  amount: money().notNull(),
  notes: text(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.seasonId, t.category)]);

export const suppliers = pgTable('suppliers', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  name: text().notNull(),
  phone: text(),
  email: text(),
  tin: text(),
  address: text(),
  notes: text(),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.name)]);

export const purchaseRequests = pgTable('purchase_requests', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  prNo: text().notNull(),
  supplierId: uuid().references(() => suppliers.id),
  status: purchaseStatusEnum().notNull().default('PENDING_APPROVAL'),
  totalAmount: money().notNull(),
  currency: currencyEnum().notNull().default('TZS'),   // USD: deni kwa mzabuni ni la dola (totalUsd)
  fxRate: numeric({ precision: 12, scale: 4 }),
  totalUsd: numeric({ precision: 14, scale: 2 }),
  neededBy: date(),
  notes: text(),
  approvalId: uuid(),
  requestedById: uuid().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.prNo), index().on(t.amcosId, t.status)]);

export const purchaseRequestLines = pgTable('purchase_request_lines', {
  id: id(),
  purchaseRequestId: uuid().notNull().references(() => purchaseRequests.id),
  inputItemId: uuid().notNull().references(() => inputItems.id),
  quantity: numeric({ precision: 14, scale: 2 }).notNull(),
  unitCost: money().notNull(),
  amount: money().notNull(),
  unitCostUsd: numeric({ precision: 12, scale: 4 }),
  amountUsd: numeric({ precision: 14, scale: 2 }),
  receivedQty: numeric({ precision: 14, scale: 2 }).notNull().default('0'),
}, (t) => [index().on(t.purchaseRequestId)]);


// =====================================================================
//  OWNER CONTROL PANEL — biashara ya CoopLink (DUKALANGU SOLUTION)
//  Fedha za kampuni HAZICHANGANYWI na fedha za vyama wala za wakulima.
// =====================================================================
export const billingCycleEnum = pgEnum('billing_cycle', ['TRIAL', 'MONTHLY', 'ANNUAL']);
export const subscriptionStatusEnum = pgEnum('subscription_status', ['TRIAL', 'ACTIVE', 'PAST_DUE', 'EXPIRED', 'CANCELLED']);
export const platformPaymentStatusEnum = pgEnum('platform_payment_status', ['PENDING', 'VERIFIED', 'FAILED', 'REFUNDED']);
export const platformPaymentCategoryEnum = pgEnum('platform_payment_category', ['SUBSCRIPTION', 'SETUP', 'TRAINING', 'OTHER']);
export const expenseCategoryEnum = pgEnum('expense_category', ['SERVER', 'SMS', 'SALARY', 'MARKETING', 'OFFICE', 'TRANSPORT', 'OTHER']);
export const announcementKindEnum = pgEnum('announcement_kind', ['ANNOUNCEMENT', 'SYSTEM_UPDATE', 'EXPIRY_REMINDER', 'MARKETING']);
export const deliveryStatusEnum = pgEnum('delivery_status', ['QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED']);
export const backupStatusEnum = pgEnum('backup_status', ['RUNNING', 'SUCCESS', 'FAILED']);
export const restoreStatusEnum = pgEnum('restore_status', ['REQUESTED', 'APPROVED', 'REJECTED', 'COMPLETED']);

export const subscriptionPlans = pgTable('subscription_plans', {
  id: id(),
  name: text().notNull(),
  code: text().notNull().unique(),
  description: text(),
  monthlyPrice: money().notNull(),
  annualPrice: money().notNull(),
  currency: currencyEnum().notNull().default('TZS'),
  trialDays: integer().notNull().default(14),
  graceDays: integer().notNull().default(7),
  maxMembers: integer(),
  features: jsonb().$type<string[]>(),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const subscriptions = pgTable('subscriptions', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  planId: uuid().notNull().references(() => subscriptionPlans.id),
  cycle: billingCycleEnum().notNull(),
  status: subscriptionStatusEnum().notNull(),
  startDate: date().notNull(),
  endDate: date().notNull(),          // imelipiwa / trial hadi tarehe hii
  graceDays: integer().notNull(),
  discountPercent: numeric({ precision: 5, scale: 2 }).notNull().default('0'),
  price: money().notNull(),           // bei kwa kipindi kimoja baada ya punguzo
  notes: text(),
  createdById: uuid(),
  cancelledAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index().on(t.amcosId),
  index().on(t.status, t.endDate),
  uniqueIndex('subscriptions_one_current').on(t.amcosId).where(sql`status in ('TRIAL', 'ACTIVE', 'PAST_DUE')`),
]);

export const platformPayments = pgTable('platform_payments', {
  id: id(),
  invoiceNo: text().notNull().unique(),
  amcosId: uuid().references(() => amcos.id),
  subscriptionId: uuid().references(() => subscriptions.id),
  category: platformPaymentCategoryEnum().notNull(),
  amount: money().notNull(),
  currency: currencyEnum().notNull().default('TZS'),
  method: paymentMethodEnum().notNull(),
  providerRef: text().unique(),       // namba ya muamala — huzuia malipo kurekodiwa mara mbili
  periods: integer().notNull().default(1),
  cycle: billingCycleEnum(),
  status: platformPaymentStatusEnum().notNull().default('PENDING'),
  paidAt: timestamp({ withTimezone: true }).notNull(),
  verifiedById: uuid(),
  verifiedAt: timestamp({ withTimezone: true }),
  failureReason: text(),
  refundedAt: timestamp({ withTimezone: true }),
  refundReason: text(),
  notes: text(),
  feeId: uuid(),                      // ada ya CoopLink (kingilio/msimu) iliyolipiwa
  controlNumberId: uuid(),            // control number ya TeePay iliyotumika
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.amcosId), index().on(t.status, t.paidAt), index().on(t.feeId)]);

// ---------------------------------------------------------------------
//  ADA ZA COOPLINK: kingilio (mara moja) + ada ya msimu (kila mwaka, mwisho 15/10)
//  Zinalipwa kwa control number ya TeePay TU. Chama kinafungwa ada ikipita tarehe bila kulipwa,
//  na kinafunguka papo hapo malipo yakithibitishwa na TeePay.
// ---------------------------------------------------------------------
export const platformFeeKindEnum = pgEnum('platform_fee_kind', ['ENTRANCE', 'SEASON']);
export const platformFeeStatusEnum = pgEnum('platform_fee_status', ['UNPAID', 'PARTIAL', 'PAID', 'WAIVED']);
export const controlNumberStatusEnum = pgEnum('control_number_status', ['ISSUING', 'ISSUED', 'PAID', 'FAILED']);

export const platformFees = pgTable('platform_fees', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  kind: platformFeeKindEnum().notNull(),
  label: text().notNull(),            // mf. "Ada ya kingilio" / "Ada ya msimu 2026/2027"
  amount: money().notNull(),
  installments: integer().notNull().default(1),
  paid: money().notNull().default('0'),
  dueDate: date().notNull(),          // chama kinafungwa baada ya tarehe hii kama haijalipwa yote
  status: platformFeeStatusEnum().notNull().default('UNPAID'),
  paidAt: timestamp({ withTimezone: true }),
  waivedById: uuid(),
  waivedReason: text(),
  testAmount: money(),                // Owner: kiasi cha majaribio (mf. 500); likifanikiwa, linaondoka na ada halisi haipungui
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index().on(t.amcosId, t.status),
  uniqueIndex('platform_fees_one_entrance').on(t.amcosId).where(sql`kind = 'ENTRANCE'`),
  uniqueIndex('platform_fees_one_season').on(t.amcosId, t.dueDate).where(sql`kind = 'SEASON'`),
]);

export const platformControlNumbers = pgTable('platform_control_numbers', {
  id: id(),
  feeId: uuid().notNull().references(() => platformFees.id),
  amcosId: uuid().notNull().references(() => amcos.id),
  amount: money().notNull(),
  amountMinor: text().notNull(),
  idempotencyKey: text().notNull().unique(),
  request: jsonb().notNull(),         // ombi lililotumwa TeePay — linarudiwa NENO KWA NENO na Idempotency-Key ileile
  teepayId: text().unique(),
  number: text(),
  status: controlNumberStatusEnum().notNull().default('ISSUING'),
  collectedMinor: text().notNull().default('0'),
  lastError: text(),
  lastSyncedAt: timestamp({ withTimezone: true }),
  paidAt: timestamp({ withTimezone: true }),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.feeId), index().on(t.status)]);

// Malipo ya ada kwa mitandao ya simu (TeePay mobile money push): Meneja anaweka namba, anapokea ombi la PIN kwenye simu
export const mobilePaymentStatusEnum = pgEnum('mobile_payment_status', ['SENDING', 'PENDING', 'SUCCEEDED', 'FAILED']);
export const platformMobilePayments = pgTable('platform_mobile_payments', {
  id: id(),
  feeId: uuid().notNull().references(() => platformFees.id),
  amcosId: uuid().notNull().references(() => amcos.id),
  amount: money().notNull(),
  provider: text().notNull().default('TEEPAY'),   // TEEPAY | ABLINER — njia mbili; moja ikishindwa, nyingine inajaribiwa
  amountMinor: text().notNull(),
  phone: text().notNull(),
  payerName: text().notNull(),
  idempotencyKey: text().notNull().unique(),
  request: jsonb().notNull(),         // ombi lililotumwa TeePay — linarudiwa NENO KWA NENO na Idempotency-Key ileile
  teepayId: text(),                   // id ya muamala kwa mtoa huduma (TeePay au Abliner)
  reference: text().unique(),         // reference ya mtoa huduma (TeePay public_reference / Abliner reference)
  status: mobilePaymentStatusEnum().notNull().default('SENDING'),
  statusDetail: text(),               // cancelled / expired
  channel: text(),
  lastError: text(),
  lastSyncedAt: timestamp({ withTimezone: true }),
  paidAt: timestamp({ withTimezone: true }),
  platformPaymentId: uuid(),
  isTest: boolean().notNull().default(false),   // malipo ya majaribio (hayapunguzi ada)
  abandonedAt: timestamp({ withTimezone: true }), // Meneja ameghairi (push haikufika) — bado yanahakikiwa TeePay
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.feeId), index().on(t.status)]);

// Majina yaliyosajiliwa kwenye mobile money (Abliner Name Lookup) — akiba ili kupunguza gharama na kuongeza kasi
export const phoneNameLookups = pgTable('phone_name_lookups', {
  phone: text().primaryKey(),         // 2557XXXXXXXX
  status: text().notNull(),           // FOUND | NOT_FOUND
  name: text(),                       // jina kama lilivyosajiliwa (mf. "JOHN JUMA DOE")
  network: text(),
  checkedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// Kila tukio la webhook ya TeePay linaandikwa mara moja tu (X-TeePay-Event-ID)
export const teepayEvents = pgTable('teepay_events', {
  id: text().primaryKey(),
  type: text().notNull(),
  payload: jsonb().notNull(),
  receivedAt: createdAt(),
});

// v0.36: matumizi yaliyorekodiwa na mfanyakazi yanasubiri idhini ya mtu wa pili (maker-checker).
// Ya zamani na ya Owner ni APPROVED. Ripoti zinahesabu APPROVED pekee.
export const expenseStatusEnum = pgEnum('expense_status', ['PENDING', 'APPROVED', 'REJECTED']);
export const platformExpenses = pgTable('platform_expenses', {
  id: id(),
  category: expenseCategoryEnum().notNull(),
  amount: money().notNull(),
  description: text().notNull(),
  vendor: text(),
  spentAt: date().notNull(),
  status: expenseStatusEnum().notNull().default('APPROVED'),
  method: paymentMethodEnum(),
  reference: text(),                  // namba ya muamala / risiti ya mtoa huduma
  approvedById: uuid(),
  approvedAt: timestamp({ withTimezone: true }),
  rejectReason: text(),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.spentAt), index().on(t.status)]);

/** Bajeti ya matumizi ya kampuni kwa mwezi na aina (Finance Manager). */
export const platformBudgets = pgTable('platform_budgets', {
  id: id(),
  period: text().notNull(),           // YYYY-MM
  category: expenseCategoryEnum().notNull(),
  amount: money().notNull(),
  updatedById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.period, t.category)]);

export const businessTargets = pgTable('business_targets', {
  id: id(),
  period: text().notNull(),           // YYYY au YYYY-MM
  metric: text().notNull(),           // REVENUE | NEW_AMCOS | ACTIVE_SUBSCRIPTIONS
  targetValue: numeric({ precision: 18, scale: 2 }).notNull(),
  notes: text(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.period, t.metric)]);

export const platformSettings = pgTable('platform_settings', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedById: uuid(),
  updatedAt: updatedAt(),
});

export const announcements = pgTable('announcements', {
  id: id(),
  kind: announcementKindEnum().notNull(),
  title: text().notNull(),
  body: text().notNull(),
  audience: text().notNull(),         // ALL | SELECTED
  amcosIds: uuid().array(),
  channels: text().array().notNull(), // IN_APP, SMS, EMAIL
  sentAt: timestamp({ withTimezone: true }),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.createdAt)]);

/** v2.2: nani amesoma tangazo lipi (kengele ya arifa) — kwa mtumiaji, si kwa kivinjari */
export const announcementReads = pgTable('announcement_reads', {
  id: id(),
  announcementId: uuid().notNull().references(() => announcements.id, { onDelete: 'cascade' }),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  readAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('announcement_reads_unique').on(t.announcementId, t.userId), index().on(t.userId)]);

/** v2.9: hali ya mwisho ya stoo iliyotumwa kwa SMS (kila bidhaa) — SMS inatumwa tu hali ikiwa mbaya zaidi */
export const stockAlertStates = pgTable('stock_alert_states', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  inputItemId: uuid().notNull().references(() => inputItems.id),
  status: text().notNull(),           // OUT | LOW | SOON
  notifiedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('stock_alert_states_item_unique').on(t.inputItemId)]);

/** v2.7: "imesomwa" kwa arifa zisizo matangazo (mf. risiti za ada ya CoopLink) — kwa kila mtumiaji */
export const notificationReads = pgTable('notification_reads', {
  id: id(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text().notNull(),     // FEE_RECEIPT
  refId: uuid().notNull(),
  readAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('notification_reads_unique').on(t.userId, t.kind, t.refId)]);

/**
 * v2.4: kiungo salama cha taarifa ya mkulima kwa SMS (bila kuingia). Token haihifadhiwi — hash yake tu (sha256).
 * Kinaisha muda (siku 90) na kinaweza kusitishwa. Kinaonyesha rekodi zilizoidhinishwa tu.
 */
export const farmerStatementLinks = pgTable('farmer_statement_links', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  memberId: uuid().notNull().references(() => members.id),
  seasonId: uuid().references(() => seasons.id),
  tokenHash: text().notNull().unique(),
  source: text().notNull(),       // SALE_SETTLED | STAFF
  createdById: uuid(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  revokedAt: timestamp({ withTimezone: true }),
  views: integer().notNull().default(0),
  lastViewedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index().on(t.memberId), index().on(t.amcosId)]);

export const announcementDeliveries = pgTable('announcement_deliveries', {
  id: id(),
  announcementId: uuid().notNull().references(() => announcements.id),
  amcosId: uuid().references(() => amcos.id),
  channel: text().notNull(),
  recipient: text(),
  status: deliveryStatusEnum().notNull().default('QUEUED'),
  providerRef: text(),
  error: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.announcementId), index().on(t.amcosId)]);

export const loginEvents = pgTable('login_events', {
  id: id(),
  userId: uuid(),
  phone: text(),
  success: boolean().notNull(),
  reason: text(),                     // OK, UNKNOWN_PHONE, BAD_PASSWORD, INACTIVE, AMCOS_SUSPENDED, BAD_2FA, 2FA_REQUIRED
  suspicious: boolean().notNull().default(false),
  ip: text(),
  userAgent: text(),
  createdAt: createdAt(),
}, (t) => [index().on(t.userId, t.createdAt), index().on(t.createdAt), index().on(t.phone, t.createdAt)]);

export const userSessions = pgTable('user_sessions', {
  id: id(),
  userId: uuid().notNull().references(() => users.id),
  ip: text(),
  userAgent: text(),
  createdAt: createdAt(),
  lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  revokedAt: timestamp({ withTimezone: true }),
  revokedById: uuid(),
}, (t) => [index().on(t.userId, t.revokedAt)]);

export const systemErrors = pgTable('system_errors', {
  id: id(),
  method: text(),
  path: text(),
  status: integer(),
  message: text(),
  stack: text(),
  userId: uuid(),
  createdAt: createdAt(),
  // Owner akibonyeza "Limerekebishwa": kosa la aina hii linawekwa kando mpaka litokee tena
  resolvedAt: timestamp({ withTimezone: true }),
  resolvedById: uuid(),
}, (t) => [index().on(t.createdAt)]);

/** Uptime: mfumo unajikagua kila dakika 5. Kipindi kisicho na rekodi = mfumo haukuwa hewani. */
export const systemUptime = pgTable('system_uptime', {
  bucket: timestamp({ withTimezone: true }).primaryKey(), // mwanzo wa dakika 5
  ok: boolean().notNull(),
  dbMs: integer(),
  version: text(),
  checkedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/** Tahadhari kwa Owner. Tahadhari moja iliyo wazi kwa kila `key` (zinazojirudia zinaongeza count). */
export const systemAlerts = pgTable('system_alerts', {
  id: id(),
  key: text().notNull(),               // mf. JOB_FAILED:fees.sweep
  kind: text().notNull(),              // ERROR_SPIKE | JOB_FAILED | JOB_STALE | PAYMENT_STUCK | DB_SLOW | DOWNTIME
  severity: text().notNull(),          // CRITICAL | WARNING
  title: text().notNull(),
  body: text(),
  count: integer().notNull().default(1),
  firstAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  lastAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp({ withTimezone: true }),
  autoResolved: boolean().notNull().default(false),
  ackAt: timestamp({ withTimezone: true }),
  ackById: uuid(),
  notifiedAt: timestamp({ withTimezone: true }),  // SMS imetumwa (tahadhari mpya ya CRITICAL tu)
}, (t) => [uniqueIndex('system_alerts_open_key').on(t.key).where(sql`resolved_at is null`), index().on(t.lastAt)]);

export const jobRuns = pgTable('job_runs', {
  id: id(),
  name: text().notNull(),
  status: text().notNull(),           // RUNNING | SUCCESS | FAILED | SKIPPED
  details: jsonb(),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp({ withTimezone: true }),
}, (t) => [index().on(t.name, t.startedAt)]);

export const backupRecords = pgTable('backup_records', {
  id: id(),
  kind: text().notNull(),             // RAILWAY | EXPORT | OTHER
  status: backupStatusEnum().notNull(),
  sizeBytes: integer(),
  location: text(),
  notes: text(),
  takenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.takenAt)]);

export const restoreRequests = pgTable('restore_requests', {
  id: id(),
  backupId: uuid().references(() => backupRecords.id),
  reason: text().notNull(),
  status: restoreStatusEnum().notNull().default('REQUESTED'),
  requestedById: uuid(),
  decidedById: uuid(),
  decidedAt: timestamp({ withTimezone: true }),
  decisionNotes: text(),
  createdAt: createdAt(),
});

// =====================================================================
//  UHASIBU KAMILI WA CHAMA (Mhasibu) — daftari kuu la double-entry
//   - Kila muamala wa chama unakuwa "journal" yenye debit = credit (trigger inakagua)
//   - Journal haibadilishwi wala kufutwa: inasahihishwa kwa journal ya kinyume (reversalOfId)
//   - Fedha za chama HAZICHANGANYWI na za CoopLink
// =====================================================================
export const glAccountTypeEnum = pgEnum('gl_account_type', ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']);
export const payrollStatusEnum = pgEnum('payroll_status', ['PENDING_APPROVAL', 'APPROVED', 'PAID', 'REJECTED', 'CANCELLED']);
export const assetStatusEnum = pgEnum('asset_status', ['ACTIVE', 'DISPOSAL_PENDING', 'DISPOSED']);

/** Chati ya akaunti (chart of accounts) ya kila chama. */
export const glAccounts = pgTable('gl_accounts', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  code: text().notNull(),
  name: text().notNull(),
  type: glAccountTypeEnum().notNull(),
  subtype: text(),                       // CASH, RECEIVABLE, PAYABLE, FIXED_ASSET ... (kwa ripoti)
  isSystem: boolean().notNull().default(false),
  isActive: boolean().notNull().default(true),
  financeAccountId: uuid().unique(),     // akaunti ya fedha (taslimu/benki/simu) inayowakilishwa
  description: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.code)]);

export const journalEntries = pgTable('journal_entries', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  entryNo: text().notNull(),
  entryDate: date().notNull(),
  description: text().notNull(),
  source: text().notNull(),              // FINANCE_TXN, INPUT_ISSUE, TOBACCO_SALE, PAYROLL, DEPRECIATION, MANUAL ...
  sourceId: uuid(),
  reference: text(),
  approvalId: uuid(),
  reversalOfId: uuid().unique().references((): AnyPgColumn => journalEntries.id),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex().on(t.amcosId, t.entryNo),
  uniqueIndex().on(t.amcosId, t.source, t.sourceId),
  index().on(t.amcosId, t.entryDate),
]);

export const journalLines = pgTable('journal_lines', {
  id: id(),
  journalEntryId: uuid().notNull().references(() => journalEntries.id),
  amcosId: uuid().notNull().references(() => amcos.id),
  glAccountId: uuid().notNull().references(() => glAccounts.id),
  debit: money().notNull().default('0'),
  credit: money().notNull().default('0'),
  memo: text(),
  memberId: uuid(),
  supplierId: uuid(),
  lineNo: integer().notNull().default(1),
}, (t) => [index().on(t.journalEntryId), index().on(t.amcosId, t.glAccountId)]);

/** Vipindi vilivyofungwa: hakuna journal wala muamala unaoandikwa kwa tarehe hii au kabla yake (trigger ya DB). */
export const periodLocks = pgTable('period_locks', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  lockedThrough: date().notNull(),
  kind: text().notNull(),               // PERIOD | YEAR_END
  note: text(),
  approvalId: uuid(),
  journalEntryId: uuid(),               // journal ya kufunga mwaka (YEAR_END)
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.amcosId, t.lockedThrough)]);

// ------------------------------ MISHAHARA ------------------------------
export const employees = pgTable('employees', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  employeeNo: text().notNull(),
  fullName: text().notNull(),
  position: text().notNull(),
  phone: text(),
  basicSalary: money().notNull(),
  allowances: money().notNull().default('0'),
  otherDeductions: money().notNull().default('0'),   // mf. marejesho ya mkopo wa mshahara
  nssfNo: text(),
  tin: text(),
  paymentMethod: paymentMethodEnum().notNull().default('BANK'),
  bankName: text(),
  accountNumber: text(),
  startDate: date(),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.employeeNo)]);

export const payrollRuns = pgTable('payroll_runs', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  runNo: text().notNull(),
  period: text().notNull(),               // YYYY-MM
  status: payrollStatusEnum().notNull().default('PENDING_APPROVAL'),
  totalGross: money().notNull(),
  totalPaye: money().notNull(),
  totalNssfEmployee: money().notNull(),
  totalNssfEmployer: money().notNull(),
  totalWcf: money().notNull(),
  totalSdl: money().notNull(),
  totalOtherDeductions: money().notNull(),
  totalNet: money().notNull(),
  approvalId: uuid(),
  paidTxnId: uuid(),
  notes: text(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex().on(t.amcosId, t.runNo),
  uniqueIndex('payroll_runs_one_per_period').on(t.amcosId, t.period).where(sql`status in ('PENDING_APPROVAL', 'APPROVED', 'PAID')`),
]);

export const payrollLines = pgTable('payroll_lines', {
  id: id(),
  payrollRunId: uuid().notNull().references(() => payrollRuns.id),
  employeeId: uuid().notNull().references(() => employees.id),
  basicSalary: money().notNull(),
  allowances: money().notNull(),
  gross: money().notNull(),
  nssfEmployee: money().notNull(),
  taxable: money().notNull(),
  paye: money().notNull(),
  otherDeductions: money().notNull(),
  net: money().notNull(),
  nssfEmployer: money().notNull(),
  wcf: money().notNull(),
  sdl: money().notNull(),
}, (t) => [uniqueIndex().on(t.payrollRunId, t.employeeId)]);

// ------------------------------ MALI ZA CHAMA ------------------------------
export const fixedAssets = pgTable('fixed_assets', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  assetNo: text().notNull(),
  name: text().notNull(),
  category: text().notNull(),             // BUILDING, VEHICLE, EQUIPMENT, FURNITURE, COMPUTER, LAND, OTHER
  acquisitionDate: date().notNull(),
  cost: money().notNull(),
  residualValue: money().notNull().default('0'),
  usefulLifeMonths: integer().notNull(),  // 0 = haichakai (mf. ardhi)
  location: text(),
  serialNo: text(),
  fundingTxnId: uuid(),                   // muamala uliolipia (kama haipo: ni mali iliyokuwepo -> salio la kuanzia)
  status: assetStatusEnum().notNull().default('ACTIVE'),
  disposedAt: date(),
  disposalNote: text(),
  disposalApprovalId: uuid(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.assetNo)]);

export const depreciationRuns = pgTable('depreciation_runs', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  period: text().notNull(),               // YYYY-MM
  total: money().notNull(),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.period)]);

export const depreciationLines = pgTable('depreciation_lines', {
  id: id(),
  runId: uuid().notNull().references(() => depreciationRuns.id),
  assetId: uuid().notNull().references(() => fixedAssets.id),
  amount: money().notNull(),
}, (t) => [uniqueIndex().on(t.runId, t.assetId), index().on(t.assetId)]);

// ------------------------------ USULUHISHO WA BENKI ------------------------------
export const bankReconciliations = pgTable('bank_reconciliations', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  accountId: uuid().notNull().references(() => financeAccounts.id),
  statementDate: date().notNull(),
  statementBalance: money().notNull(),
  bookBalance: money().notNull(),
  clearedBalance: money().notNull(),
  unclearedIn: money().notNull(),
  unclearedOut: money().notNull(),
  notes: text(),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.amcosId, t.accountId, t.statementDate)]);

export const bankReconciliationItems = pgTable('bank_reconciliation_items', {
  id: id(),
  reconciliationId: uuid().notNull().references(() => bankReconciliations.id),
  financeTxnId: uuid().notNull().unique().references(() => financeTransactions.id), // muamala unasuluhishwa mara moja tu
});

// =====================================================================
//  VIKUNDI VYA WAKULIMA (dhamana ya pamoja)
//  Kila mkulima ana deni lake la pembejeo; kikundi kizima kinadhamini. Mwanachama akishindwa kumaliza
//  deni lake kwenye mauzo, salio linakatwa kwa wenzake wa kikundi (kwa uwiano wa malipo yao).
// =====================================================================
export const groupStatusEnum = pgEnum('group_status', ['PENDING', 'ACTIVE', 'REJECTED', 'INACTIVE']);

export const memberGroups = pgTable('member_groups', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  groupNo: text().notNull(),
  name: text().notNull(),
  village: text(),
  leaderMemberId: uuid(),
  status: groupStatusEnum().notNull().default('PENDING'),
  approvalId: uuid(),
  notes: text(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.groupNo), uniqueIndex().on(t.amcosId, t.name)]);

export const memberGroupMembers = pgTable('member_group_members', {
  id: id(),
  groupId: uuid().notNull().references(() => memberGroups.id),
  memberId: uuid().notNull().references(() => members.id),
  joinedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  leftAt: timestamp({ withTimezone: true }),
  addedById: uuid(),
  removedById: uuid(),
  removeReason: text(),
}, (t) => [
  index().on(t.groupId),
  // mkulima mmoja yuko kwenye kikundi kimoja tu kwa wakati mmoja
  uniqueIndex('member_one_active_group').on(t.memberId).where(sql`left_at is null`),
]);

// =====================================================================
//  PESA YA KUNI — mikopo ya fedha kwa wakulima (kuandaa kuni za kukaushia tumbaku)
//  Kikomo: ekari za makisio yaliyoidhinishwa x kiasi kwa ekari. Riba: asilimia moja kwa msimu.
//  Mhasibu anaandaa orodha -> Meneja anaidhinisha -> pesa zinatumwa kwenye akaunti za wakulima
//  -> Mhasibu anathibitisha waliolipwa. Deni (mkopo + riba) linakatwa kwenye mauzo pamoja na pembejeo.
// =====================================================================
/** Pembejeo zilizokisiwa kwa mkulima (makisio ya msimu). quantity = mifuko/vipimo vya bidhaa; kg = kama imekisiwa kwa kilo (vitalu). */
export const estimateInputs = pgTable('estimate_inputs', {
  id: id(),
  estimateId: uuid().notNull().references(() => estimates.id),
  inputItemId: uuid().notNull().references(() => inputItems.id),
  quantity: numeric({ precision: 16, scale: 4 }).notNull(),
  kg: numeric({ precision: 12, scale: 2 }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex().on(t.estimateId, t.inputItemId), index().on(t.inputItemId)]);

export const kuniSettings = pgTable('kuni_settings', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  loanType: loanTypeEnum().notNull().default('KUNI'),
  interestRate: numeric({ precision: 6, scale: 3 }).notNull().default('0'), // % kwa msimu
  amountPerAcre: money().notNull().default('0'),                           // (zamani) kikomo: TZS kwa ekari
  amountPerAcreUsd: numeric({ precision: 14, scale: 2 }),                  // kikomo: USD kwa ekari
  // Mkopo wa miti: idadi ya miti kwa eneo (hekta au ekari) x gharama ya mti mmoja
  areaUnit: text().notNull().default('HECTARE'),                           // 'HECTARE' | 'ACRE'
  // Kikomo cha kuni/grading: 'ACRE' (dola kwa ekari) | 'TRIP' (kuni: trip za makisio x bei ya trip) | 'ESTIMATE' (grading: kiasi cha makisio)
  limitBasis: text().notNull().default('ACRE'),
  pricePerTripUsd: numeric({ precision: 14, scale: 2 }),
  treesPerArea: integer(),
  costPerTreeUsd: numeric({ precision: 12, scale: 4 }),
  isOpen: boolean().notNull().default(true),
  updatedById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('kuni_settings_amcos_season_type_idx').on(t.amcosId, t.seasonId, t.loanType)]);

export const kuniBatches = pgTable('kuni_batches', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  batchNo: text().notNull(),
  loanType: loanTypeEnum().notNull().default('KUNI'),
  status: paymentBatchStatusEnum().notNull().default('DRAFT'),
  interestRate: numeric({ precision: 6, scale: 3 }).notNull(),
  totalAmount: money().notNull(),
  totalInterest: money().notNull(),
  currency: currencyEnum().notNull().default('TZS'),       // USD: mkopo ni wa dola; TSh = dola x fxRate (kiwango cha siku ya kuandaa)
  fxRate: numeric({ precision: 12, scale: 4 }),
  totalUsd: numeric({ precision: 14, scale: 2 }),
  totalInterestUsd: numeric({ precision: 14, scale: 2 }),
  totalTrees: integer(),
  approvalId: uuid(),
  notes: text(),
  createdById: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.amcosId, t.batchNo)]);

export const kuniLoans = pgTable('kuni_loans', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  batchId: uuid().notNull().references(() => kuniBatches.id),
  seasonId: uuid().notNull().references(() => seasons.id),
  memberId: uuid().notNull().references(() => members.id),
  loanType: loanTypeEnum().notNull().default('KUNI'),
  amount: money().notNull(),     // mkopo (principal) kwa TSh
  interest: money().notNull(),   // riba (inaongezwa kwenye deni pesa zikitumwa)
  amountUsd: numeric({ precision: 14, scale: 2 }),
  interestUsd: numeric({ precision: 14, scale: 2 }),
  trees: integer(),               // mkopo wa miti: idadi ya miti
  method: paymentMethodEnum().notNull(),
  provider: text(),
  destination: text().notNull(),
  status: paymentStatusEnum().notNull().default('PENDING'),
  financeTxnId: uuid(),
  providerRef: text(),
  paidAt: timestamp({ withTimezone: true }),
  failureReason: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.batchId), index().on(t.amcosId, t.seasonId, t.memberId)]);

// ---------------------------------------------------------------------
//  RELATIONS (kwa db.query.*)
// ---------------------------------------------------------------------
export const amcosRelations = relations(amcos, ({ one }) => ({
  union: one(unions, { fields: [amcos.unionId], references: [unions.id] }),
}));
export const membersRelations = relations(members, ({ one, many }) => ({
  amcos: one(amcos, { fields: [members.amcosId], references: [amcos.id] }),
  farms: many(farms),
}));
export const farmsRelations = relations(farms, ({ one }) => ({
  member: one(members, { fields: [farms.memberId], references: [members.id] }),
}));
export const inputIssuesRelations = relations(inputIssues, ({ one, many }) => ({
  member: one(members, { fields: [inputIssues.memberId], references: [members.id] }),
  lines: many(inputIssueLines),
}));
export const purchaseRequestsRelations = relations(purchaseRequests, ({ one, many }) => ({
  supplier: one(suppliers, { fields: [purchaseRequests.supplierId], references: [suppliers.id] }),
  lines: many(purchaseRequestLines),
}));
export const purchaseRequestLinesRelations = relations(purchaseRequestLines, ({ one }) => ({
  purchaseRequest: one(purchaseRequests, { fields: [purchaseRequestLines.purchaseRequestId], references: [purchaseRequests.id] }),
  inputItem: one(inputItems, { fields: [purchaseRequestLines.inputItemId], references: [inputItems.id] }),
}));
export const inputIssueLinesRelations = relations(inputIssueLines, ({ one }) => ({
  inputIssue: one(inputIssues, { fields: [inputIssueLines.inputIssueId], references: [inputIssues.id] }),
  inputItem: one(inputItems, { fields: [inputIssueLines.inputItemId], references: [inputItems.id] }),
}));

// ---------------------------------------------------------------------
//  TIKETI ZA MSAADA — watumishi wa chama wanaomba msaada; timu ya DUKALANGU inajibu.
//  Muda wa jibu la kwanza (SLA, Mkataba Kifungu 9.4): Dharura saa 2, Kubwa saa 8, Kawaida siku 2.
// ---------------------------------------------------------------------
export const ticketCategoryEnum = pgEnum('ticket_category', ['PAYMENT', 'BUG', 'TRAINING', 'FEATURE', 'OTHER']);
export const ticketPriorityEnum = pgEnum('ticket_priority', ['URGENT', 'HIGH', 'NORMAL']);
export const ticketStatusEnum = pgEnum('ticket_status', ['OPEN', 'IN_PROGRESS', 'ANSWERED', 'CLOSED']);

export const supportTickets = pgTable('support_tickets', {
  id: id(),
  ticketNo: integer().generatedAlwaysAsIdentity({ startWith: 1001 }),
  amcosId: uuid().notNull().references(() => amcos.id),
  createdById: uuid().notNull().references(() => users.id),
  category: ticketCategoryEnum().notNull(),
  priority: ticketPriorityEnum().notNull().default('NORMAL'),
  status: ticketStatusEnum().notNull().default('OPEN'),
  subject: text().notNull(),
  context: jsonb(),                                  // ukurasa, toleo la mfumo, kivinjari
  assignedToId: uuid().references(() => users.id),   // mfanyakazi wa DUKALANGU
  dueAt: timestamp({ withTimezone: true }).notNull(), // mwisho wa jibu la kwanza
  firstResponseAt: timestamp({ withTimezone: true }),
  lastAmcosAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  lastPlatformAt: timestamp({ withTimezone: true }),
  amcosSeenAt: timestamp({ withTimezone: true }),
  closedAt: timestamp({ withTimezone: true }),
  closedById: uuid(),
  // v0.38: maoni ya mteja baada ya tiketi kufungwa (1 = ameridhika, -1 = hajaridhika)
  rating: integer(),
  ratingComment: text(),
  ratedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.ticketNo), index().on(t.amcosId, t.status), index().on(t.status, t.dueAt), index().on(t.assignedToId)]);

export const supportMessages = pgTable('support_messages', {
  id: id(),
  ticketId: uuid().notNull().references(() => supportTickets.id),
  authorId: uuid().notNull().references(() => users.id),
  side: text().notNull(),                            // AMCOS | PLATFORM
  internal: boolean().notNull().default(false),      // maelezo ya ndani ya timu ya DUKALANGU (chama hakioni)
  body: text().notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.ticketId, t.createdAt)]);

/** Picha za skrini (JPEG iliyopunguzwa) — kwenye database kwa sababu diski ya Railway hufutika kila deploy. */
export const supportAttachments = pgTable('support_attachments', {
  id: id(),
  ticketId: uuid().notNull().references(() => supportTickets.id),
  messageId: uuid().notNull().references(() => supportMessages.id),
  mimeType: text().notNull(),
  data: text().notNull(),                            // base64
  sizeBytes: integer().notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.messageId)]);

export const leadStageEnum = pgEnum('lead_stage', ['NEW', 'CONTACTED', 'DEMO_SCHEDULED', 'DEMO_DONE', 'NEGOTIATION', 'WON', 'LOST']);
export const leadSourceEnum = pgEnum('lead_source', ['WEBSITE', 'PHONE', 'REFERRAL', 'FIELD_VISIT', 'EVENT', 'SOCIAL', 'OTHER']);
// Maombi ya maonyesho kutoka tovuti ya umma (vyama vinavyotaka kujiunga na COOPLINK) — tangu v0.36 ni leads za CRM
export const demoRequests = pgTable('demo_requests', {
  id: id(),
  name: text().notNull(),
  phone: text().notNull(),
  amcosName: text().notNull(),
  region: text(),
  message: text(),
  status: text().notNull().default('NEW'),          // NEW | CONTACTED | CLOSED
  note: text(),
  ip: text(),
  handledById: uuid().references(() => users.id),
  handledAt: timestamp({ withTimezone: true }),
  // v0.36 — CRM (Huduma kwa Wateja na Masoko). `status` ya zamani inafuatana na `stage`.
  stage: leadStageEnum().notNull().default('NEW'),
  source: leadSourceEnum().notNull().default('WEBSITE'),
  email: text(),
  district: text(),
  members: integer(),                 // makadirio ya idadi ya wakulima wa chama
  assignedToId: uuid().references(() => users.id),
  nextFollowUpAt: timestamp({ withTimezone: true }),
  lostReason: text(),
  amcosId: uuid().references(() => amcos.id),   // chama kilichosajiliwa kutokana na lead hii
  wonAt: timestamp({ withTimezone: true }),
  createdById: uuid(),                // null = kutoka tovuti
  updatedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index().on(t.status, t.createdAt), index().on(t.stage), index().on(t.assignedToId)]);

export const leadActivityKindEnum = pgEnum('lead_activity_kind', ['NOTE', 'CALL', 'SMS', 'MEETING', 'STAGE', 'ASSIGN']);
/** Historia ya kila lead: simu, vikao, SMS, mabadiliko ya hatua — haifutwi. */
export const leadActivities = pgTable('lead_activities', {
  id: id(),
  leadId: uuid().notNull().references(() => demoRequests.id),
  kind: leadActivityKindEnum().notNull(),
  body: text().notNull(),
  meta: jsonb(),
  createdById: uuid(),
  createdAt: createdAt(),
}, (t) => [index().on(t.leadId, t.createdAt)]);

/** Maelezo ya ndani ya timu kuhusu mteja (chama) — yanaonekana kwa wafanyakazi wa CoopLink tu, hayafutwi. */
export const amcosNotes = pgTable('amcos_notes', {
  id: id(),
  amcosId: uuid().notNull().references(() => amcos.id),
  body: text().notNull(),
  pinned: boolean().notNull().default(false),
  createdById: uuid().notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.amcosId, t.createdAt)]);

// ---------------------------------------------------------------------
//  v0.38 — MAOMBI YA NDANI: wafanyakazi wa CoopLink -> Owner (kazi zinazohitaji Owner)
// ---------------------------------------------------------------------
export const internalRequestCategoryEnum = pgEnum('internal_request_category', ['ACCOUNT_SIGNOUT', 'FEE_WAIVER', 'REFUND', 'AMCOS_APPROVAL', 'TECHNICAL', 'ACCESS', 'OTHER']);
export const internalRequestStatusEnum = pgEnum('internal_request_status', ['OPEN', 'IN_PROGRESS', 'DONE', 'DECLINED']);
export const internalRequests = pgTable('internal_requests', {
  id: id(),
  requestNo: integer().generatedAlwaysAsIdentity({ startWith: 101 }),
  createdById: uuid().notNull().references(() => users.id),
  category: internalRequestCategoryEnum().notNull(),
  priority: ticketPriorityEnum().notNull().default('NORMAL'),
  status: internalRequestStatusEnum().notNull().default('OPEN'),
  subject: text().notNull(),
  amcosId: uuid().references(() => amcos.id),        // chama kinachohusika (hiari)
  targetUserId: uuid().references(() => users.id),   // mtumishi wa chama anayehusika (mf. kumtoa kwenye vifaa)
  resolution: text(),
  resolvedById: uuid(),
  resolvedAt: timestamp({ withTimezone: true }),
  creatorSeenAt: timestamp({ withTimezone: true }),  // mara ya mwisho mwombaji aliangalia (arifa za majibu)
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.status, t.createdAt), index().on(t.createdById)]);

export const internalRequestMessages = pgTable('internal_request_messages', {
  id: id(),
  requestId: uuid().notNull().references(() => internalRequests.id),
  authorId: uuid().notNull().references(() => users.id),
  body: text().notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.requestId, t.createdAt)]);

/** Arifa za SMS kwa wafanyakazi zilizokwisha tumwa (zisitumwe mara mbili). */
export const staffAlerts = pgTable('staff_alerts', {
  key: text().primaryKey(),           // mf. "pay-pending:<paymentId>:<userId>"
  userId: uuid(),
  sentAt: createdAt(),
});

// =====================================================================
//  v2.11: COOPLINK VIKUNDI — vikundi vya kijamii (familia, msiba, ugonjwa, maendeleo, marafiki, dharura)
//  Ni huduma tofauti na AMCOS: hakuna amcosId. Fedha za kila kikundi zina kumbukumbu zake (michango na matumizi),
//  hazichanganywi na fedha za CoopLink (ada ya usajili ya mwanachama ni mapato ya CoopLink, inahifadhiwa kama JOIN_FEE).
// =====================================================================
export const vikundiCounters = pgTable('vikundi_counters', {
  key: text().primaryKey(),           // GROUP | RECEIPT | EXPENSE
  value: integer().notNull().default(0),
});

export const vikundiGroups = pgTable('vikundi_groups', {
  id: id(),
  code: text().notNull().unique(),    // VK-0001
  name: text().notNull(),
  type: text().notNull(),             // FAMILIA | MSIBA | UGONJWA | MAENDELEO | MARAFIKI | DHARURA
  description: text(),
  region: text(),
  district: text(),
  contributionAmount: money(),        // mchango wa kawaida unaopendekezwa (si lazima)
  contributionFrequency: text().notNull().default('MONTHLY'), // WEEKLY | MONTHLY | ANY
  approvalsRequired: integer().notNull().default(1), // viongozi wangapi (zaidi ya aliyeomba) waidhinishe matumizi
  joinFee: money().notNull(),         // ada ya usajili ya kila mwanachama wakati kikundi kinafunguliwa (mf. 1240)
  // ---- VICOBA TWIGA (type = VICOBA): hisa, mfuko wa jamii, mikopo na mgao ----
  sharePrice: money(),                // bei ya hisa moja (TSh)
  maxSharesWeek: integer().notNull().default(5), // hisa za juu kwa wiki kwa mwanachama
  socialFundAmount: money(),          // mchango wa mfuko wa jamii kwa wiki (hiari)
  loanMultiplier: integer().notNull().default(3), // mkopo hadi mara hii ya akiba ya hisa
  loanInterestPct: money(),           // riba kwa mwezi (%), mf. 10
  loanMaxMonths: integer().notNull().default(3),
  cycleNo: integer().notNull().default(1), // mzunguko wa sasa (unaongezeka mgao ukiidhinishwa)
  cycleStartedAt: timestamp({ withTimezone: true }),
  fineDueDay: integer(),              // kanuni ya faini: mchango wa mwezi ulipwe kufikia tarehe hii (1-28) ya kila mwezi
  fineAmount: money(),                // kiasi cha faini kwa kuchelewa (kimekubaliwa na wanachama, kinawekwa na Mwenyekiti)
  fineSetAt: timestamp({ withTimezone: true }),
  fineSetByMemberId: uuid(),
  status: text().notNull().default('ACTIVE'), // ACTIVE | SUSPENDED
  statusReason: text(),
  createdById: uuid().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.status)]);

/** Mtu mmoja (kwa simu yake) anaweza kuwa kwenye vikundi kadhaa — PIN moja kwa vikundi vyote. */
export const vikundiPeople = pgTable('vikundi_people', {
  id: id(),
  phone: text().notNull().unique(),   // 2557XXXXXXXX
  name: text().notNull(),
  pinHash: text().notNull(),
  pinMustChange: boolean().notNull().default(true),
  failedPins: integer().notNull().default(0),
  lockedUntil: timestamp({ withTimezone: true }),
  tokenVersion: integer().notNull().default(0),
  lastLoginAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
});

export const vikundiMembers = pgTable('vikundi_members', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  personId: uuid().notNull().references(() => vikundiPeople.id),
  memberNo: text().notNull(),         // VK-0001-03
  role: text().notNull().default('MWANACHAMA'), // MWENYEKITI | KATIBU | MWEKA_HAZINA | MWANACHAMA
  status: text().notNull().default('PENDING_FEE'), // PENDING_FEE | ACTIVE | LEFT
  joinedAt: timestamp({ withTimezone: true }), // ada ya usajili ilipolipwa
  leftAt: timestamp({ withTimezone: true }),
  addedByUserId: uuid(),              // Owner / mfanyakazi wa CoopLink
  addedByMemberId: uuid(),            // kiongozi wa kikundi
  createdAt: createdAt(),
}, (t) => [uniqueIndex().on(t.groupId, t.personId), uniqueIndex().on(t.memberNo), index().on(t.groupId)]);

/** Malipo ya simu (mobile money push) ya wanachama: ada ya usajili (mapato ya CoopLink) au mchango (fedha za kikundi). */
export const vikundiPayments = pgTable('vikundi_payments', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  memberId: uuid().notNull().references(() => vikundiMembers.id),
  kind: text().notNull(),             // JOIN_FEE | CONTRIBUTION
  amount: money().notNull(),
  provider: text().notNull(),         // TEEPAY | ABLINER
  phone: text().notNull(),
  payerName: text().notNull(),
  idempotencyKey: text().notNull().unique(),
  request: jsonb().notNull(),
  teepayId: text(),
  reference: text().unique(),
  status: text().notNull().default('SENDING'), // SENDING | PENDING | SUCCEEDED | FAILED
  statusDetail: text(),
  channel: text(),
  providerFee: money(),
  lastError: text(),
  lastSyncedAt: timestamp({ withTimezone: true }),
  abandonedAt: timestamp({ withTimezone: true }),
  paidAt: timestamp({ withTimezone: true }),
  receiptNo: text().unique(),         // VKR-000001 — inatolewa malipo yakifanikiwa tu
  note: text(),
  createdByMemberId: uuid(),
  fineId: uuid(),                     // kind = FINE: faini inayolipwa
  shares: integer(),                  // kind = SHARES: idadi ya hisa
  loanId: uuid(),                     // kind = LOAN_REPAY: mkopo unaorejeshwa
  cycleNo: integer(),                 // VICOBA: mzunguko ambao malipo yalifanyika
  /** v2.19: kind = CONTRIBUTION — sehemu ya kiasi iliyolipa faini ambazo hazikuwa zimelipwa (zinajiongeza moja kwa moja) */
  finesAmount: money(),
  fineIds: jsonb().$type<string[]>(),
  createdAt: createdAt(),
}, (t) => [index().on(t.groupId, t.status), index().on(t.memberId)]);

/** Faini za kuchelewa kulipa mchango wa mwezi: Mwenyekiti anaziweka; mwanachama analipa kwa simu (fedha za kikundi). */
export const vikundiFines = pgTable('vikundi_fines', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  memberId: uuid().notNull().references(() => vikundiMembers.id),
  period: text().notNull(),           // YYYY-MM: mwezi ambao mchango ulichelewa
  amount: money().notNull(),
  reason: text(),
  status: text().notNull().default('UNPAID'), // UNPAID | PAID | WAIVED
  imposedByMemberId: uuid().notNull(),
  paidPaymentId: uuid(),
  paidAt: timestamp({ withTimezone: true }),
  waivedByMemberId: uuid(),
  waivedAt: timestamp({ withTimezone: true }),
  waiveReason: text(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex().on(t.memberId, t.period), index().on(t.groupId, t.status)]);

/** VICOBA: mikopo ya wanachama — viongozi wanaidhinisha, CoopLink inatuma fedha, mwanachama anarejesha kwa simu. Riba ni ya kawaida (flat) kwa mwezi. */
export const vikundiLoans = pgTable('vikundi_loans', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  memberId: uuid().notNull().references(() => vikundiMembers.id),
  loanNo: text().notNull().unique(),  // VKL-000001
  cycleNo: integer().notNull(),
  principal: money().notNull(),
  interestPct: money().notNull(),     // % kwa mwezi wakati wa kuomba
  months: integer().notNull(),
  interest: money().notNull(),        // principal * pct * months / 100
  totalDue: money().notNull(),
  paid: money().notNull().default('0'),
  reason: text().notNull(),
  payoutPhone: text().notNull(),
  status: text().notNull().default('PENDING_APPROVAL'), // PENDING_APPROVAL | APPROVED | DISBURSED | REPAID | REJECTED | CANCELLED
  decisions: jsonb().notNull().default([]),
  approvedAt: timestamp({ withTimezone: true }),
  disbursedAt: timestamp({ withTimezone: true }),
  disbursedRef: text(),
  disbursedMethod: text(),
  disbursedByUserId: uuid(),
  dueDate: timestamp({ withTimezone: true }),
  repaidAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index().on(t.groupId, t.status), index().on(t.memberId)]);

/**
 * Malipo yanayotumwa na mfumo wenyewe kupitia TeePay (disbursements) baada ya viongozi kuidhinisha:
 * msaada (EXPENSE), mkopo wa VICOBA (LOAN) au mgao wa mwanachama (SHAREOUT). Yanawekwa "Imelipwa" TU TeePay ikithibitisha.
 */
export const vikundiPayouts = pgTable('vikundi_payouts', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  purpose: text().notNull(),          // EXPENSE | LOAN | SHAREOUT
  refId: uuid().notNull(),            // expense / loan / shareout id
  lineMemberId: uuid(),               // SHAREOUT: mwanachama wa mstari huo
  name: text().notNull(),
  phone: text().notNull(),
  amount: money().notNull(),          // kinachomfikia mpokeaji
  fee: money(),                       // ada ya TeePay (kutoka kwenye quote)
  total: money(),                     // kinachotoka kwenye salio la TeePay
  feeFrom: text().notNull().default('COOPLINK'), // COOPLINK | BENEFICIARY
  provider: text().notNull().default('TEEPAY'),
  quoteId: text(),
  idempotencyKey: text().notNull().unique(),
  reference: text(),                  // public_reference ya TeePay
  status: text().notNull().default('QUOTING'), // QUOTING | SENDING | PENDING | UNKNOWN | SUCCEEDED | FAILED
  statusDetail: text(),
  lastError: text(),
  trigger: text().notNull().default('AUTO'), // AUTO | USER
  userId: uuid(),
  lastSyncedAt: timestamp({ withTimezone: true }),
  completedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [index().on(t.status), index().on(t.purpose, t.refId),
  // malipo mamoja tu yanayoendelea/yaliyofanikiwa kwa kitu kimoja (hakuna kutuma mara mbili)
  uniqueIndex('vikundi_payouts_one_live').on(t.purpose, t.refId, sql`coalesce(${t.lineMemberId}, '00000000-0000-0000-0000-000000000000'::uuid)`).where(sql`status <> 'FAILED'`)]);

/** VICOBA: mgao wa mwisho wa mzunguko — Mwenyekiti anaanzisha, viongozi wanaidhinisha, CoopLink inalipa kila mwanachama. */
/**
 * v2.20: MAOMBI YA MSAADA kutoka kwa viongozi wa kikundi kwenda CoopLink (kubadilisha namba ya mjumbe, kiongozi, PIN, malipo...).
 * Wafanyakazi wa CoopLink wanajibu na kutatua; mazungumzo yote yanahifadhiwa kwenye `messages`.
 */
export const vikundiHelpRequests = pgTable('vikundi_help_requests', {
  id: id(),
  requestNo: integer().generatedAlwaysAsIdentity({ startWith: 1001 }),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  createdByMemberId: uuid().notNull(),
  category: text().notNull(),         // CHANGE_PHONE | CHANGE_LEADER | PIN | PAYMENT | SMS | MEMBER | OTHER
  details: text().notNull(),
  targetMemberId: uuid(),             // mjumbe anayehusika (mf. kubadilisha namba)
  newPhone: text(),                   // CHANGE_PHONE: namba mpya (2557XXXXXXXX)
  newPhoneName: text(),               // jina la mwenye namba mpya (usajili wa mobile money)
  status: text().notNull().default('OPEN'), // OPEN | IN_PROGRESS | RESOLVED | REJECTED
  messages: jsonb().$type<{ from: 'GROUP' | 'COOPLINK'; name: string; text: string; at: string }[]>().notNull().default([]),
  handledById: uuid(),
  resolvedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex().on(t.requestNo), index().on(t.groupId, t.status), index().on(t.status)]);

/**
 * v2.18: ombi la kujiunga kwa NAMBA YA KIKUNDI (akaunti namba). Mtu yeyote anaweza kuomba; viongozi wanaidhinisha kwa PIN,
 * kisha anasajiliwa kama mwanachama wa kawaida (ada ya usajili na PIN kwa SMS). Ombi moja tu linalosubiri kwa namba/kikundi.
 */
export const vikundiJoinRequests = pgTable('vikundi_join_requests', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  phone: text().notNull(),            // 2557XXXXXXXX
  name: text().notNull(),             // jina kutoka usajili wa mobile money (au alilochapa, huduma ikiwa haipatikani)
  nameVerified: boolean().notNull().default(false),
  note: text(),
  status: text().notNull().default('PENDING'), // PENDING | APPROVED | REJECTED
  decidedByMemberId: uuid(),
  decidedAt: timestamp({ withTimezone: true }),
  decisionNote: text(),
  memberId: uuid(),                   // mwanachama aliyesajiliwa (APPROVED)
  ip: text(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('vikundi_join_one_pending').on(t.groupId, t.phone).where(sql`status = 'PENDING'`), index().on(t.groupId, t.status)]);

export const vikundiShareouts = pgTable('vikundi_shareouts', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  cycleNo: integer().notNull(),
  status: text().notNull().default('PENDING_APPROVAL'), // PENDING_APPROVAL | APPROVED | PAID | REJECTED | CANCELLED
  decisions: jsonb().notNull().default([]),
  requestedByMemberId: uuid().notNull(),
  totalShares: integer(),
  fund: money(),                      // mfuko wa mikopo uliogawanywa
  savings: money(),                   // thamani ya hisa zote
  profit: money(),                    // faida (riba + faini)
  lines: jsonb(),                     // [{ memberId, memberNo, name, phone, shares, savings, profit, payout, paidAt, paidRef }]
  approvedAt: timestamp({ withTimezone: true }),
  paidAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index().on(t.groupId, t.status), uniqueIndex().on(t.groupId, t.cycleNo).where(sql`status in ('PENDING_APPROVAL', 'APPROVED', 'PAID')`)]);

/** Matumizi / msaada: kiongozi anaomba, viongozi wengine wanaidhinisha, CoopLink inalipa na kuweka kumbukumbu. */
export const vikundiExpenses = pgTable('vikundi_expenses', {
  id: id(),
  groupId: uuid().notNull().references(() => vikundiGroups.id),
  expenseNo: text().notNull().unique(), // VKM-000001
  category: text().notNull(),         // MSIBA | UGONJWA | DHARURA | MAENDELEO | SHEREHE | MENGINEYO
  beneficiaryMemberId: uuid().references(() => vikundiMembers.id),
  beneficiaryName: text().notNull(),
  payoutPhone: text().notNull(),
  payoutName: text(),                 // jina lililosajiliwa kwenye mobile money kwa namba ya kupokea (Name Lookup) — viongozi wanaliona kabla ya kuidhinisha
     // simu itakayopokea fedha
  amount: money().notNull(),
  reason: text().notNull(),
  status: text().notNull().default('PENDING_APPROVAL'), // PENDING_APPROVAL | APPROVED | PAID | REJECTED | CANCELLED
  requestedByMemberId: uuid().notNull().references(() => vikundiMembers.id),
  decisions: jsonb().notNull().default([]), // [{memberId, name, role, decision, note, at}]
  approvedAt: timestamp({ withTimezone: true }),
  paidAt: timestamp({ withTimezone: true }),
  paidRef: text(),                    // kumbukumbu ya muamala halisi wa kutuma fedha
  paidMethod: text(),
  paidByUserId: uuid(),
  paidNote: text(),
  createdAt: createdAt(),
}, (t) => [index().on(t.groupId, t.status), index().on(t.status)]);
