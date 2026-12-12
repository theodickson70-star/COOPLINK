// Aina za SMS za CoopLink (orodha tu — haina imports, inatumiwa na settings na sms)
export const SMS_KINDS = {
  // ---- OTP na usalama ----
  LOGIN_OTP: { group: 'OTP', label: 'OTP ya kuingia kwenye mfumo', who: 'Watumishi wote', urgent: true, desc: 'Baada ya nenosiri, namba ya uthibitisho inatumwa kwa simu ya mtumishi. Kifaa kinaaminika siku 30 (SMS moja kwa mwezi kwa kifaa).' },
  PASSWORD_RESET_OTP: { group: 'OTP', label: 'Umesahau nenosiri', who: 'Watumishi wote', urgent: true, desc: 'Mtumishi anaweka nenosiri jipya kwa namba ya uthibitisho iliyotumwa kwa simu yake.' },
  MEMBER_PHONE_OTP: { group: 'OTP', label: 'Kuthibitisha namba ya simu ya mkulima', who: 'Mkulima', urgent: true, desc: 'Wakati wa usajili na wakati wa kubadilisha namba: namba inathibitishwa kwa OTP kabla ya kuhifadhiwa — mtumishi hawezi kuweka namba yake (malipo yanaenda kwenye namba hii).' },
  CASH_PAYOUT_OTP: { group: 'OTP', label: 'Kupokea fedha taslimu kwa OTP', who: 'Mkulima', urgent: true, desc: 'Malipo ya mauzo, mkopo au malipo mengine ya taslimu: mkulima anapokea namba na kuitaja akishashika fedha. Bila namba, Meneja pekee anaruhusu kwa sababu.' },
  GROUP_CONSENT_OTP: { group: 'OTP', label: 'Ridhaa ya kujiunga na kikundi (dhamana)', who: 'Mkulima', urgent: true, desc: 'Kabla ya kuingizwa kwenye kikundi, mkulima anakubali kwa OTP kwamba atadhamini madeni ya wanakikundi wenzake.' },
  FARMER_PORTAL_PIN: { group: 'OTP', label: 'PIN ya portal ya mkulima', who: 'Mkulima', urgent: true, desc: 'PIN ya kuingia kwenye portal ya mkulima inatumwa moja kwa moja kwa simu yake — mtumishi haioni. Haihifadhiwi kwenye kumbukumbu za SMS.' },
  ISSUE_HANDOVER_OTP: { group: 'OTP', label: 'Kukabidhi pembejeo kwa OTP', who: 'Mkulima', urgent: true, desc: 'Mkulima anapokea orodha ya pembejeo na deni lake pamoja na namba ya uthibitisho; anaitaja kwa Storekeeper akipokea mzigo.' },
  STAFF_CREDENTIALS: { group: 'OTP', label: 'Nenosiri la muda la akaunti mpya', who: 'Wafanyakazi wa CoopLink na watumishi wa vyama', urgent: true, desc: 'Mfanyakazi mpya (au aliyeombewa nenosiri jipya) anatumiwa nenosiri la muda; analibadilisha akiingia. Nenosiri halihifadhiwi kwenye kumbukumbu za SMS.' },
  SECURITY_ALERT: { group: 'OTP', label: 'Tahadhari ya kuingia kutoka kifaa kipya', who: 'Wasimamizi wa CoopLink', urgent: true, desc: 'Akaunti ya CoopLink ikiingiwa kutoka mtandao mpya.' },
  // ---- Taarifa kwa mkulima ----
  MEMBER_APPLICATION: { group: 'FARMER', label: 'Ombi la usajili limepokelewa / limekataliwa', who: 'Mkulima', urgent: false, desc: 'Mtumishi akimsajili mkulima: "ombi limepokelewa, linasubiri Meneja". Meneja akikataa: sababu.' },
  MEMBER_REGISTERED: { group: 'FARMER', label: 'Mkulima amesajiliwa', who: 'Mkulima', urgent: false, desc: 'Karibu kwenye chama + namba ya uanachama, baada ya Meneja kuidhinisha usajili.' },
  MEMBER_STATUS: { group: 'FARMER', label: 'Hali ya uanachama imebadilika', who: 'Mkulima', urgent: false, desc: 'Uanachama ukisitishwa, ukirudishwa au mkulima akitoka chama (si kwa marehemu).' },
  MEMBER_PHONE_CHANGED: { group: 'FARMER', label: 'Tahadhari: namba ya simu imebadilishwa', who: 'Mkulima (namba ya zamani)', urgent: true, desc: 'Namba ya simu au ya malipo ikibadilishwa, namba ya ZAMANI inapata taarifa — kama si yeye, aripoti chama mara moja.' },
  MEMBER_RECEIPT: { group: 'FARMER', label: 'Risiti ya fedha alizolipa mkulima', who: 'Mkulima', urgent: false, desc: 'Kiingilio, ada au marejesho ya deni yakipokelewa: kiasi, namba ya risiti na deni lililobaki.' },
  ESTIMATE_APPROVED: { group: 'FARMER', label: 'Makisio ya mavuno yameidhinishwa', who: 'Mkulima', urgent: false, desc: 'Ekari na kilo zinazotarajiwa zikiidhinishwa na Meneja (ndizo msingi wa pembejeo zake).' },
  INPUT_HANDED_OVER: { group: 'FARMER', label: 'Pembejeo alizopokea na deni', who: 'Mkulima', urgent: false, desc: 'Kila mkulima akikabidhiwa pembejeo (kwa OTP au bila): alichopokea, thamani na deni lake la jumla.' },
  LOAN_SENT: { group: 'FARMER', label: 'Mkopo umetumwa', who: 'Mkulima', urgent: false, desc: 'Mkopo wa kuni / grading / miti umetumwa: kiasi, riba na deni.' },
  SALE_SETTLED: { group: 'FARMER', label: 'Hesabu ya mauzo ya tumbaku', who: 'Mkulima', urgent: false, desc: 'Baada ya Meneja kuidhinisha: kilo, mauzo, makato na atakacholipwa.' },
  FARMER_STATEMENT: { group: 'FARMER', label: 'Kiungo salama cha taarifa ya mkulima', who: 'Mkulima', urgent: false, desc: 'Kiungo (siku 90) cha kuona mauzo, pembejeo na deni bila kuingia: kinaongezwa kwenye SMS ya hesabu ya mauzo, au mtumishi anakituma kutoka ukurasa wa mkulima.' },
  PAYMENT_SENT: { group: 'FARMER', label: 'Malipo yametumwa', who: 'Mkulima', urgent: false, desc: 'Mhasibu akithibitisha malipo (ya mauzo au mengine): kiasi na njia (M-Pesa / benki / taslimu).' },
  PAYMENT_FAILED: { group: 'FARMER', label: 'Malipo / mkopo umekwama', who: 'Mkulima', urgent: false, desc: 'Malipo au mkopo ukishindwa kufika (mf. namba si sahihi): mkulima anajua na kuambiwa awasiliane na chama.' },
  GROUP_GUARANTEE_USED: { group: 'FARMER', label: 'Dhamana ya kikundi imetumika', who: 'Mdhamini na mdaiwa', urgent: false, desc: 'Mauzo ya mwanakikundi yakilipa deni la mwenzake: mdhamini anaambiwa kiasi kilichokatwa, mdaiwa anaambiwa deni lake limepungua.' },
  ACCOUNT_CORRECTION: { group: 'FARMER', label: 'Marekebisho kwenye akaunti ya mkulima', who: 'Mkulima', urgent: false, desc: 'Pembejeo zikifutwa au muamala wa mkulima (malipo, mkopo, marejesho) ukisahihishwa: kilichobadilika na deni jipya.' },
  // ---- Vikundi ----
  GROUP_REGISTERED: { group: 'GROUP', label: 'Kikundi kimesajiliwa', who: 'Wanakikundi wote', urgent: false, desc: 'Kikundi kikiidhinishwa: jina, kiongozi na wanachama — wanadhaminiana madeni.' },
  GROUP_MEMBER_JOINED: { group: 'GROUP', label: 'Mwanachama amejiunga na kikundi', who: 'Aliyejiunga + wanakikundi', urgent: false, desc: 'Mwanachama mpya akiidhinishwa kujiunga.' },
  GROUP_MEMBER_LEFT: { group: 'GROUP', label: 'Mwanachama amehama / ametoka kikundini', who: 'Aliyetoka + wanakikundi', urgent: false, desc: 'Mwanachama akiidhinishwa kutoka kwenye kikundi.' },
  GROUP_INPUT_TAKEN: { group: 'GROUP', label: 'Mwanakikundi amechukua pembejeo', who: 'Wanakikundi wengine', urgent: false, desc: 'Mwanakikundi akikabidhiwa pembejeo: alichochukua na deni la jumla la kikundi.' },
  GROUP_DEBT: { group: 'GROUP', label: 'Taarifa ya deni la kikundi', who: 'Wanakikundi wote', urgent: false, desc: 'Meneja / Mhasibu akibonyeza "Tuma deni kwa SMS": deni la kikundi na la kila mmoja.' },
  // ---- COOPLINK VIKUNDI (v2.11) ----
  VIKUNDI_ACCESS: { group: 'VIKUNDI', label: 'Uanachama wa kikundi na PIN ya kuingia', who: 'Wanachama wa COOPLINK VIKUNDI', urgent: true, desc: 'Mwanachama akiongezwa kwenye kikundi (au akiomba PIN mpya): jinsi ya kuingia, PIN (kwa mtu mpya tu) na ada ya usajili. PIN haihifadhiwi kwenye kumbukumbu.' },
  VIKUNDI_RECEIPT: { group: 'VIKUNDI', label: 'Risiti ya ada ya usajili / mchango', who: 'Mwanachama aliyelipa', urgent: true, desc: 'Malipo ya simu yakithibitishwa: kiasi, namba ya risiti, jumla ya michango yake na salio la kikundi.' },
  VIKUNDI_PAY_ALERT: { group: 'VIKUNDI', label: 'Taarifa ya malipo kwa viongozi', who: 'Mwenyekiti, Katibu na Mweka hazina', urgent: true, desc: 'Mwanachama akilipa ada ya usajili au mchango: viongozi wa kikundi wanajulishwa nani amelipa, kiasi, risiti na salio la kikundi.' },
  VIKUNDI_JOIN_REQUEST: { group: 'VIKUNDI', label: 'Ombi la kujiunga (kwa viongozi)', who: 'Mwenyekiti, Katibu na Mweka hazina', urgent: false, desc: 'Mtu akiomba kujiunga kwa namba ya kikundi: viongozi wanajulishwa ili waidhinishe au wakatae kwenye portal.' },
  VIKUNDI_SUPPORT: { group: 'VIKUNDI', label: 'Msaada wa CoopLink kwa vikundi', who: 'Viongozi / wajumbe wa kikundi', urgent: false, desc: 'Majibu ya maombi ya msaada, mabadiliko ya namba ya simu au kiongozi, na ujumbe wa CoopLink kwa kikundi.' },
  VIKUNDI_MEMBER_REMOVED: { group: 'VIKUNDI', label: 'Mjumbe ameondolewa (kutolipa ada)', who: 'Mjumbe aliyeondolewa', urgent: false, desc: 'Mwenyekiti akimwondoa mjumbe kwa kutolipa ada, mjumbe anajulishwa kwa SMS.' },
  VIKUNDI_NEW_MEMBER: { group: 'VIKUNDI', label: 'Mwanachama mpya (kwa wanachama wote)', who: 'Wanachama wote hai wa kikundi', urgent: false, desc: 'Mwanachama mpya akisajiliwa kwenye kikundi: wanachama wote wanajulishwa jina lake na namba yake ya uanachama.' },
  VIKUNDI_CONTRIB_ALL: { group: 'VIKUNDI', label: 'Mchango uliolipwa (kwa wanachama wote)', who: 'Wanachama wote hai wa kikundi', urgent: false, desc: 'Mwanachama akilipa mchango: wanachama wote wanajulishwa nani amechangia, kiasi na salio jipya la kikundi.' },
  VIKUNDI_FINE: { group: 'VIKUNDI', label: 'Faini za kuchelewa', who: 'Wanachama wa kikundi', urgent: false, desc: 'Kanuni ya faini ikiwekwa (kwa wanachama wote), mwanachama akipigwa faini kwa kuchelewa mchango wa mwezi, au faini ikifutwa.' },
  VIKUNDI_LOAN: { group: 'VIKUNDI', label: 'VICOBA: mikopo na mgao', who: 'Mkopaji, viongozi na wanachama wa VICOBA', urgent: false, desc: 'Ombi la mkopo (kwa viongozi), mkopo ukiidhinishwa, kukataliwa au kutumwa; mgao wa mzunguko ukianzishwa, ukiidhinishwa (kila mwanachama anaambiwa kiasi chake) na ukilipwa.' },
  VIKUNDI_EXPENSE: { group: 'VIKUNDI', label: 'Matumizi / msaada wa kikundi', who: 'Viongozi na wanachama wote', urgent: false, desc: 'Ombi jipya la matumizi (kwa viongozi wanaotakiwa kuidhinisha), likiidhinishwa na viongozi watatu au likikataliwa, na fedha zikitolewa (kwa wanachama wote, pamoja na salio jipya).' },
  // ---- Matangazo ----
  CHAMA_BROADCAST: { group: 'BROADCAST', label: 'Matangazo na taarifa za vikao (chama)', who: 'Wakulima (wote / kijiji / kikundi)', urgent: false, desc: 'Meneja anatuma tangazo au taarifa ya kikao kwa wakulima — kikomo cha SMS kwa mwezi kinawekwa na Owner.' },
  OVERSIGHT_NOTICE: { group: 'BROADCAST', label: 'Taarifa za Afisa Ushirika (ukaguzi, maagizo, zuio)', who: 'Meneja na Mhasibu wa chama', urgent: true, desc: 'Ripoti ya ukaguzi ikitolewa, hoja ikirudishwa, agizo jipya, au zuio la malipo likiwekwa/kuondolewa.' },
  STOCK_ALERT: { group: 'CHAMA', label: 'Tahadhari ya stoo (imeisha / inakaribia kuisha)', who: 'Storekeeper na Meneja', urgent: false, desc: 'Bidhaa ikiisha, ikishuka chini ya kiwango cha chini, au ikikaribia kuisha (siku 14 kwa kasi ya sasa). SMS moja kwa chama — inatumwa tu hali ikiwa mbaya zaidi, si kila saa.' },
  DAILY_SUMMARY: { group: 'CHAMA', label: 'Muhtasari wa kila siku kwa Meneja', who: 'Meneja wa chama', urgent: false, desc: 'Kila asubuhi saa 1: mapato na matumizi ya jana, idhini zinazosubiri, pembejeo zilizotolewa, wakulima wapya na hali ya stoo.' },
  OWNER_ANNOUNCEMENT: { group: 'BROADCAST', label: 'Matangazo ya CoopLink kwa vyama', who: 'Watumishi wa vyama', urgent: false, desc: 'Matangazo unayotuma kutoka Marketing & Communication.' },
  STAFF_ALERT: { group: 'BROADCAST', label: 'Arifa za kazi kwa wafanyakazi wa CoopLink', who: 'Wafanyakazi wa CoopLink na Owner', urgent: false, desc: 'Ombi jipya kwa Owner, malipo yaliyosubiri uthibitisho zaidi ya saa 24, tiketi zilizochelewa, leads mpya bila mhusika. Moja kwa kila jambo.' },
  SYSTEM_ALERT: { group: 'BROADCAST', label: 'Tahadhari za mfumo kwa Owner', who: 'Owner / Tech Support', urgent: true, desc: 'System Control Center: tahadhari kubwa (CRITICAL).' },
} as const;
export type SmsKind = keyof typeof SMS_KINDS;

/**
 * Nani anapokea — inaamua Sender ID (v0.41):
 *   FARMER -> Sender ID ya wakulima (MKULIMA): OTP za mkulima, taarifa, vikundi na matangazo ya chama kwa wakulima
 *   STAFF  -> Sender ID ya CoopLink (COOPLINK): wafanyakazi wa CoopLink na watumishi wote wa vyama
 */
export type SmsAudience = 'FARMER' | 'STAFF';
const STAFF_KINDS: SmsKind[] = ['VIKUNDI_ACCESS', 'VIKUNDI_RECEIPT', 'VIKUNDI_PAY_ALERT', 'VIKUNDI_NEW_MEMBER', 'VIKUNDI_MEMBER_REMOVED', 'VIKUNDI_SUPPORT', 'VIKUNDI_JOIN_REQUEST', 'VIKUNDI_CONTRIB_ALL', 'VIKUNDI_FINE', 'VIKUNDI_LOAN', 'VIKUNDI_EXPENSE', 'STOCK_ALERT', 'DAILY_SUMMARY', 'LOGIN_OTP', 'PASSWORD_RESET_OTP', 'STAFF_CREDENTIALS', 'SECURITY_ALERT', 'OWNER_ANNOUNCEMENT', 'STAFF_ALERT', 'SYSTEM_ALERT', 'OVERSIGHT_NOTICE'];
export const smsAudience = (kind: SmsKind | string | null | undefined): SmsAudience =>
  kind && STAFF_KINDS.includes(kind as SmsKind) ? 'STAFF' : kind && kind in SMS_KINDS ? 'FARMER' : 'STAFF';
export const SMS_GROUPS: Record<string, string> = { OTP: 'OTP na usalama', FARMER: 'Taarifa kwa mkulima', GROUP: 'Vikundi (dhamana ya chama)', VIKUNDI: 'COOPLINK VIKUNDI', CHAMA: 'Taarifa kwa watumishi wa chama', BROADCAST: 'Matangazo na tahadhari' };
/** Zilizokuwa zikitumika kabla ya swichi hizi zinaanza zikiwa wazi; mpya zote zimefungwa mpaka Owner aziwashe. */
export const SMS_EVENT_DEFAULTS = Object.fromEntries((Object.keys(SMS_KINDS) as SmsKind[]).map((k) => [k, ['SECURITY_ALERT', 'OWNER_ANNOUNCEMENT', 'SYSTEM_ALERT', 'STAFF_CREDENTIALS', 'STAFF_ALERT', 'OVERSIGHT_NOTICE', 'VIKUNDI_ACCESS', 'VIKUNDI_RECEIPT', 'VIKUNDI_PAY_ALERT', 'VIKUNDI_NEW_MEMBER', 'VIKUNDI_MEMBER_REMOVED', 'VIKUNDI_SUPPORT', 'VIKUNDI_JOIN_REQUEST', 'VIKUNDI_CONTRIB_ALL', 'VIKUNDI_FINE', 'VIKUNDI_LOAN', 'VIKUNDI_EXPENSE'].includes(k)])) as Record<SmsKind, boolean>;

