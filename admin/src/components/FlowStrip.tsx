// =====================================================================
//  v2.10: "NJIA YA KAZI" — ukanda mwembamba juu ya ukurasa unaoonyesha mtumishi:
//  yuko hatua gani ya kazi, nini kinasubiri kila hatua (idadi halisi), na aende wapi baadaye.
//  Hauonekani kwenye kurasa zisizo sehemu ya mtiririko. Unaweza kukunjwa (kifaa hiki kinakumbuka).
// =====================================================================
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useFetch } from '../lib/hooks';
import { useT } from '../lib/prefs';
import { countText, FLOWS, type FlowCounts, stepHref, stepMatches } from '../lib/flows';
import { Icon } from './icons';

const STAFF = ['AMCOS_ADMIN', 'ACCOUNTANT', 'CLERK'];
const KEY = 'cooplink.flowstrip.min';
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

export function useFlowCounts(active: boolean) {
  const loc = useLocation();
  const r = useFetch<{ counts: FlowCounts }>(active ? '/workspace/flow' : null);
  // kila ukiingia ukurasa mpya, idadi zinasasishwa (zilizohifadhiwa zinaonekana papo hapo)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) r.reload(); }, [loc.pathname, active]);
  return r.data?.counts ?? {};
}

export function FlowStrip() {
  const t = useT();
  const { user, may } = useAuth();
  const loc = useLocation();
  const staff = !!user && STAFF.includes(user.role);
  const matched = useMemo(() => FLOWS.filter((f) => f.steps.some((s) => stepMatches(s, loc.pathname, loc.search))), [loc.pathname, loc.search]);
  const counts = useFlowCounts(staff && matched.length > 0);
  const [pick, setPick] = useState<string | null>(null);
  const [min, setMin] = useState(read);
  useEffect(() => setPick(null), [loc.pathname]);
  if (!staff || !matched.length) return null;

  // Ukurasa unaotumiwa na mitiririko kadhaa (mf. Idhini): chagua wenye kazi nyingi zinazosubiri hapa
  const pending = (fk: string) => {
    const f = FLOWS.find((x) => x.key === fk)!;
    return f.steps.filter((s) => stepMatches(s, loc.pathname, loc.search)).reduce((n, s) => n + (s.count ? counts[s.count] ?? 0 : 0), 0);
  };
  const flow = matched.find((f) => f.key === pick) ?? [...matched].sort((a, b) => pending(b.key) - pending(a.key))[0];
  const here = flow.steps.map((s) => stepMatches(s, loc.pathname, loc.search));
  const last = here.lastIndexOf(true);
  const first = here.indexOf(true);
  const next = flow.steps.slice(last + 1).find((s) => may(...s.perm));
  const toggle = () => { const v = !min; setMin(v); try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* kifaa hakihifadhi */ } };

  return (
    <nav className={`flow-strip no-print ${min ? 'min' : ''}`} aria-label={t('Njia ya kazi')}>
      <div className="fs-head">
        <span className="fs-title"><Icon name="route" size={16} />{t('Njia ya kazi')}</span>
        {matched.length > 1 ? (
          <span className="fs-flows">
            {matched.map((f) => (
              <button key={f.key} type="button" className={f.key === flow.key ? 'on' : ''} onClick={() => setPick(f.key)}>
                {t(f.title)}{pending(f.key) > 0 && <i>{pending(f.key)}</i>}
              </button>
            ))}
          </span>
        ) : <b className="fs-flow">{t(flow.title)}</b>}
        <span className="fs-sp" />
        {!min && <Link to="/mtiririko" className="fs-map">{t('Ramani ya kazi zote')}</Link>}
        <button type="button" className="fs-min" onClick={toggle} aria-expanded={!min}>{t(min ? 'Onyesha' : 'Kunja')}</button>
      </div>
      {!min && (
        <ol className="fs-steps">
          {flow.steps.map((s, i) => {
            const can = may(...s.perm);
            const ct = countText(s, counts);
            const cls = `fs-step ${here[i] ? 'here' : i < first ? 'done' : ''} ${can ? '' : 'other'}`;
            const body = (
              <>
                <span className="fs-n">{i < first ? '✓' : i + 1}</span>
                <span className="fs-l"><b>{t(s.label)}</b><small>{ct ? t(ct) : t(s.who)}</small></span>
              </>
            );
            return (
              <li key={s.key} className={cls} title={`${t(s.what)} — ${t(s.who)}`}>
                {can && !here[i] ? <Link to={stepHref(s, loc.pathname)}>{body}</Link> : <span>{body}</span>}
              </li>
            );
          })}
        </ol>
      )}
      {next && (
        <div className="fs-next">
          <span>{t('Ukimaliza hapa')} →</span>
          <Link to={stepHref(next, loc.pathname)} className="fs-go">{t('Hatua inayofuata')}: <b>{t(next.label)}</b>{countText(next, counts) && <i>{t(countText(next, counts)!)}</i>}</Link>
        </div>
      )}
    </nav>
  );
}
