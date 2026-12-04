// =====================================================================
//  v2.10: MTIRIRIKO WA KAZI — ramani ya kazi kuu za chama, hatua kwa hatua:
//  nani anafanya nini, wapi, na nini kinasubiri sasa hivi (idadi halisi kutoka /workspace/flow).
// =====================================================================
import { Link } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/prefs';
import { countText, FLOWS } from '../lib/flows';
import { useFlowCounts } from '../components/FlowStrip';
import { Icon } from '../components/icons';
import { PageHead } from '../components/ui';

const ROLE_NAME: Record<string, string> = { AMCOS_ADMIN: 'Meneja', ACCOUNTANT: 'Mhasibu', CLERK: 'Storekeeper' };

export function Workflow() {
  const t = useT();
  const { user, may } = useAuth();
  const counts = useFlowCounts(true);
  const me = ROLE_NAME[user?.role ?? ''] ?? '';
  return (
    <div className="wf-page">
      <PageHead title="Mtiririko wa kazi" sub="Kila kazi kuu ya chama, hatua kwa hatua: nani anafanya nini, na ukimaliza hatua moja unaenda wapi." />
      <div className="wf-legend">
        <span><i className="wf-dot mine" />{t('Hatua zako')}{me && ` (${t(me)})`}</span>
        <span><i className="wf-dot other" />{t('Hatua za mtumishi mwingine')}</span>
        <span><i className="wf-dot wait" />{t('Kuna kazi inayosubiri')}</span>
      </div>
      <div className="wf-grid">
        {FLOWS.map((f) => (
          <section key={f.key} className="wf-flow">
            <header>
              <span className="stat-chip chip-green"><Icon name={f.icon} /></span>
              <div><h3>{t(f.title)}</h3><p className="muted">{t(f.goal)}</p></div>
            </header>
            <ol>
              {f.steps.map((s, i) => {
                const can = may(...s.perm);
                const ct = countText(s, counts);
                return (
                  <li key={s.key} className={`wf-step ${can ? 'mine' : 'other'} ${ct ? 'wait' : ''}`}>
                    <span className="wf-n">{i + 1}</span>
                    <div className="wf-body">
                      <div className="wf-top"><b>{t(s.label)}</b><span className="wf-who">{t(s.who)}</span>{ct && <span className="wf-count">{t(ct)}</span>}</div>
                      <p>{t(s.what)}</p>
                    </div>
                    {can && <Link to={s.to} className="wf-go" aria-label={t(s.label)}>{t('Fungua')} →</Link>}
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}
