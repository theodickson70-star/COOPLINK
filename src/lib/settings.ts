// Mipangilio ya jukwaa (platform_settings) — inabadilishwa na Owner bila kubadilisha code.
import { eq } from 'drizzle-orm';
import { db, schema, type DbOrTx } from '../db';
import { SMS_EVENT_DEFAULTS, type SmsKind } from './sms-kinds';

export interface PlatformConfig {
  defaultTrialDays: number;
  defaultGraceDays: number;
  expiringWindowDays: number;   // "inakaribia kuisha" ndani ya siku hizi
  enforceSubscriptions: boolean; // kusitisha chama baada ya kuisha + grace
  currency: 'TZS' | 'USD';
}
/** Ada za CoopLink (zinabadilishwa na Owner). Kiasi ni TSh. */
export interface FeeConfig {
  enabled: boolean;            // vyama vipya vinadaiwa kingilio vikifunguliwa
  entranceFee: number;         // ada ya kingilio (mara moja)
  entranceDays: number;        // siku za kulipa kingilio baada ya kufunguliwa
  seasonFee: number;           // ada ya msimu
  seasonInstallments: number;  // awamu (sawa kwa sawa)
  deadlineMonth: number;       // mwisho wa kulipa ada ya msimu: mwezi
  deadlineDay: number;         //   na siku (15/10)
  primaryProvider?: 'TEEPAY' | 'ABLINER'; // njia ya kwanza ya malipo; ikishindwa, nyingine inajaribiwa
}
export interface Maintenance { enabled: boolean; message: string }
/** SMS: kikomo cha matangazo ya chama kwa mwezi, bei ya SMS moja (makadirio ya gharama), saa za kimya (taarifa zinasubiri) */
export interface SmsLimits { broadcastPerMonth: number; pricePerSms: number; quietStart: number; quietEnd: number }
/** Swichi za dharura: kuzima kipengele kwa mfumo mzima bila deploy (Owner + nenosiri, kila badiliko kwenye audit). */
export interface Switches { mobilePayments: boolean; sms: boolean; farmerPortal: boolean; nameLookup: boolean }
/** Matokeo ya mwisho ya "Jaribu muunganiko" kwa kila integration */
export type IntegrationTests = Record<string, { ok: boolean; message: string; at: string; ms: number }>;
/** v0.38: 2FA ni lazima kwa wafanyakazi wa CoopLink (siku graceDays tangu staff2faSince au akaunti kuundwa) */
export interface SecurityConfig {
  staff2fa: boolean; staff2faSince: string; graceDays: number;
  /** v2.4: 2FA ni lazima pia kwa Meneja na Mhasibu wa chama (wanaidhinisha fedha) — muda mrefu zaidi wa kujiandaa */
  amcos2fa: boolean; amcos2faSince: string; amcosGraceDays: number;
}
/** v0.38: vikumbusho vya ada vya kiotomatiki na SMS za kazi kwa wafanyakazi */
export interface RemindersConfig { feesAuto: boolean; staffSms: boolean }
export interface Banner { enabled: boolean; message: string; tone: 'info' | 'warn' }
export interface BusinessProfile {
  companyName: string; productName: string; slogan: string; ownerName: string; poweredBy: string;
  phone: string; email: string; address: string; tin: string; website: string;
  /** Msaada wa kiufundi (tofauti na simu/email ya mauzo). Zinawekwa na Owner kwenye Business Center — hazikai kwenye code. */
  supportPhone: string; supportEmail: string;
}

/** v2.11: COOPLINK VIKUNDI — ada ya usajili ya kila mwanachama (mara moja) */
export interface VikundiConfig {
  joinFee: number;
  /** Malipo ya vikundi (msaada, mikopo, mgao) yatumwe na mfumo wenyewe kupitia TeePay baada ya viongozi kuidhinisha */
  autoPayout: boolean;
  /** Kiasi cha juu kinachotumwa chenyewe; zaidi ya hapo kinasubiri mfanyakazi wa Fedha kubonyeza "Tuma kwa TeePay" */
  autoPayoutMax: number;
  /** Ada (makato) ya kutuma: GROUP = inabebwa na kikundi husika (mpokeaji anapata kiasi kamili); COOPLINK = CoopLink inaibeba */
  payoutFeeFrom: 'GROUP' | 'COOPLINK';
  /** Jumla ya juu inayotumwa chenyewe kwa kikundi kimoja kwa siku; zaidi ya hapo inasubiri mfanyakazi wa Fedha */
  groupDailyMax: number;
  /** v2.17: akaunti ambayo pesa za vikundi zinatoka. ABLINER = salio lilipo michango ya vikundi (chaguo-msingi) */
  payoutProvider: 'ABLINER' | 'TEEPAY';
}

export const DEFAULTS = {
  config: { defaultTrialDays: 14, defaultGraceDays: 7, expiringWindowDays: 14, enforceSubscriptions: true, currency: 'TZS' } as PlatformConfig,
  fees: { enabled: true, entranceFee: 45000, entranceDays: 3, seasonFee: 700000, seasonInstallments: 2, deadlineMonth: 10, deadlineDay: 15, primaryProvider: 'TEEPAY' } as FeeConfig,
  security: { staff2fa: true, staff2faSince: '2026-11-13T00:00:00.000Z', graceDays: 3, amcos2fa: true, amcos2faSince: '2026-11-20T00:00:00.000Z', amcosGraceDays: 14 } as SecurityConfig,
  reminders: { feesAuto: true, staffSms: true } as RemindersConfig,
  maintenance: { enabled: false, message: 'Mfumo uko kwenye matengenezo. Tafadhali jaribu tena baadaye.' } as Maintenance,
  banner: { enabled: false, message: '', tone: 'info' } as Banner,
  switches: { mobilePayments: true, sms: true, farmerPortal: true, nameLookup: true } as Switches,
  vikundi: { joinFee: 1240, autoPayout: false, autoPayoutMax: 500_000, payoutFeeFrom: 'GROUP', groupDailyMax: 1_000_000, payoutProvider: 'ABLINER' } as VikundiConfig,
  'sms.events': SMS_EVENT_DEFAULTS as Record<SmsKind, boolean>,
  'sms.limits': { broadcastPerMonth: 1000, pricePerSms: 20, quietStart: 21, quietEnd: 7 } as SmsLimits,
  'integrations.tests': {} as IntegrationTests,
  'business.profile': {
    companyName: 'DUKALANGU SOLUTION', productName: 'CoopLink', slogan: 'Connecting Cooperatives. Empowering Farmers.',
    ownerName: '', phone: '', email: '', address: '', tin: '', website: '', poweredBy: 'DUKALANGU SOLUTION', supportPhone: '', supportEmail: '',
  } as BusinessProfile,
};
type Key = keyof typeof DEFAULTS;
type Val<K extends Key> = (typeof DEFAULTS)[K];

const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 15_000;

export async function getSetting<K extends Key>(key: K, opts: { fresh?: boolean } = {}): Promise<Val<K>> {
  const c = cache.get(key);
  if (!opts.fresh && c && Date.now() - c.at < TTL) return c.value as Val<K>;
  const row = await db.query.platformSettings.findFirst({ where: eq(schema.platformSettings.key, key) });
  const value = { ...DEFAULTS[key], ...((row?.value as object) ?? {}) } as Val<K>;
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function setSetting<K extends Key>(tx: DbOrTx, key: K, value: Val<K>, userId?: string) {
  await tx.insert(schema.platformSettings)
    .values({ key, value, updatedById: userId })
    .onConflictDoUpdate({ target: schema.platformSettings.key, set: { value, updatedById: userId, updatedAt: new Date() } });
  cache.delete(key);
  // Mara nyingi setSetting inaitwa ndani ya transaction: ombi jingine (mf. kazi ya SMS ya nyuma) likisoma kabla ya commit,
  // lingehifadhi thamani ya zamani kwa sekunde 15. Futa tena baada ya commit ili mabadiliko yaonekane mara moja.
  setTimeout(() => cache.delete(key), 1500).unref?.();
}

export const clearSettingsCache = () => cache.clear();
