import { FEATURES } from '../lib/features';
import { useEffect, useMemo, useState } from 'react';
import { checkForUpdate, onUpdateReady, type Update } from '../lib/host';
import { live, useLiveStatus } from '../lib/live';
import type { MeResponse } from '@lumio/types';
import { checkServer, getServer, offlineQueue, offlineStatus, setQueueUser } from '../lib/api';
import type { QueuedEntry } from '../../electron/offline-queue';
import type { OfflineState } from '../../electron/offline-cache';
import { Logo, Modal } from '../components/ui';
import { largeText, setLargeText } from '../lib/text-size';
import { Overview } from './Overview';
import { Departments } from './Departments';
import { Staff } from './Staff';
import { AuditLog } from './AuditLog';
import { Account } from './Account';
import { ComingSoon } from './ComingSoon';
import { PlatformHospitals } from './PlatformHospitals';
import { FrontDesk } from './reception/FrontDesk';
import { Appointments } from './reception/Appointments';
import { Doctors } from './reception/Doctors';
import { Merges } from './reception/Merges';
import { Patients } from './reception/Patients';
import { Queue } from './reception/Queue';
import { FollowUps } from './reception/FollowUps';
import { Consultations } from './doctor/Consultations';
import { Results } from './doctor/Results';
import { Laboratory } from './diagnostics/Laboratory';
import { Radiology } from './diagnostics/Radiology';
import { Catalogue } from './diagnostics/Catalogue';
import { Pharmacy } from './pharmacy/Pharmacy';
import { Inventory } from './pharmacy/Inventory';
import { Billing } from './billing/Billing';
import { Wards } from './ipd/Wards';
import { Messages } from './admin/Messages';
import { VoiceAgent } from './admin/VoiceAgent';
import { Dashboard } from './admin/Dashboard';
import { HospitalSettings } from './admin/HospitalSettings';
import { SupportAccess } from './admin/SupportAccess';
import { PlatformOverview } from './platform/PlatformOverview';
import { PlatformUsers } from './platform/PlatformUsers';
import { Expiry, ExpiryNotice, useExpirySummary } from './pharmacy/Expiry';
import { PlatformSupport } from './platform/PlatformSupport';

export type Hospital = MeResponse['hospitals'][number];

interface NavItem {
  id: string;
  label: string;
  permission?: string;
  soon?: string;
}

/** Built modules first; planned modules appear (disabled) only for roles that will use them. */
const NAV: Array<{ section: string; items: NavItem[] }> = [
  {
    section: 'Hospital',
    items: [
      { id: 'dashboard', label: 'Dashboard', permission: 'reports.read' },
      { id: 'overview', label: 'Overview', permission: 'hospital.read' },
      { id: 'departments', label: 'Departments', permission: 'department.read' },
      { id: 'staff', label: 'Staff & roles', permission: 'staff.read' },
      { id: 'lab-catalogue', label: 'Lab catalogue', permission: 'lab.catalogue.manage' },
      { id: 'rad-catalogue', label: 'Imaging catalogue', permission: 'radiology.catalogue.manage' },
      { id: 'messages', label: 'Patient messages', permission: 'notification.manage' },
      ...(FEATURES.voiceReceptionist ? [{ id: 'voice', label: 'AI receptionist', permission: 'voice_agent.calls.read' }] : []),
      { id: 'audit', label: 'Audit log', permission: 'audit.read' },
      { id: 'settings', label: 'Hospital settings', permission: 'hospital.settings.manage' },
      { id: 'support', label: 'Lumio support access', permission: 'hospital.support_access.approve' },
    ],
  },
  {
    section: 'Front desk',
    items: [
      { id: 'frontdesk', label: 'Front desk', permission: 'appointment.checkin' },
      { id: 'appointments', label: 'Appointments', permission: 'appointment.read' },
      { id: 'queue', label: 'OPD queue', permission: 'queue.read' },
      { id: 'patients', label: 'Patients', permission: 'patient.search' },
      { id: 'doctors', label: 'Doctors & schedules', permission: 'appointment.read' },
      { id: 'followups', label: 'Follow-ups', permission: 'appointment.create' },
      { id: 'merges', label: 'Duplicate records', permission: 'patient.merge' },
    ],
  },
  {
    section: 'Clinical',
    items: [
      { id: 'consult', label: 'My patients', permission: 'prescription.create' },
      { id: 'results', label: 'Results to review', permission: 'report.review' },
    ],
  },
  {
    section: 'Operations',
    items: [
      { id: 'lab', label: 'Laboratory', permission: 'lab.order.read' },
      { id: 'radiology', label: 'Radiology', permission: 'radiology.order.read' },
      { id: 'pharmacy', label: 'Pharmacy', permission: 'pharmacy.prescription.read' },
      { id: 'inventory', label: 'Inventory', permission: 'inventory.read' },
      { id: 'expiry', label: 'Medicine expiry', permission: 'inventory.read' },
      { id: 'billing', label: 'Billing', permission: 'billing.invoice.read' },
      { id: 'wards', label: 'Wards & IPD', permission: 'admission.read' },
      { id: 'ward-setup', label: 'Wards & beds', permission: 'bed.manage' },
    ],
  },
];

export function Workspace({ me, onSignOut, onReload }: { me: MeResponse; onSignOut: () => void; onReload: () => Promise<void> }) {
  const pp = new Set(me.platformPermissions);
  const isPlatform = pp.has('platform.hospitals.manage') || pp.has('platform.system.read') || pp.has('platform.users.manage') || pp.has('platform.support_access.request');
  const PLATFORM_NAV = [
    { id: 'platform-overview', label: 'Overview', ok: pp.has('platform.system.read') },
    { id: 'platform', label: 'Hospitals', ok: pp.has('platform.hospitals.manage') },
    { id: 'platform-users', label: 'Platform accounts', ok: pp.has('platform.users.manage') },
    { id: 'platform-support', label: 'Support access', ok: pp.has('platform.support_access.request') },
  ].filter((x) => x.ok);
  const [hospitalId, setHospitalId] = useState<string | null>(me.hospitals[0]?.hospitalId ?? null);
  const hospital = me.hospitals.find((h) => h.hospitalId === hospitalId) ?? null;
  const firstView = (h: Hospital | null) => !h ? (isPlatform ? (PLATFORM_NAV[0]?.id ?? 'account') : 'account') : h.roles.includes('SUPPORT_ACCESS') ? (h.permissions.includes('reports.read') ? 'dashboard' : 'overview') : h.permissions.includes('reports.read') ? 'dashboard' : h.permissions.includes('hospital.settings.manage') ? 'overview' : h.permissions.includes('prescription.create') ? 'consult' : h.permissions.includes('appointment.checkin') ? 'frontdesk' : h.permissions.includes('appointment.read') ? 'appointments' : h.permissions.includes('lab.result.enter') || h.permissions.includes('lab.result.verify') ? 'lab' : h.permissions.includes('radiology.schedule.manage') || h.permissions.includes('radiology.report.write') ? 'radiology' : h.permissions.includes('nursing.observation.write') ? 'wards' : h.permissions.includes('pharmacy.dispense') ? 'pharmacy' : h.permissions.includes('billing.payment.receive') ? 'billing' : h.permissions.includes('inventory.manage') ? 'inventory' : h.permissions.includes('queue.read') ? 'queue' : 'overview';
  const [view, setView] = useState<string>(firstView(hospital));
  const [online, setOnline] = useState(true);
  const [offline, setOffline] = useState<OfflineState>({ offline: false });
  useEffect(() => offlineStatus.subscribe(setOffline), []);
  const [queue, setQueue] = useState<readonly QueuedEntry[]>([]);
  const [reviewing, setReviewing] = useState(false);
  useEffect(() => offlineQueue.subscribe(setQueue), []);
  useEffect(() => { setQueueUser(me.id); }, [me.id]);
  const waiting = queue.filter((e) => e.state === 'waiting' && e.userId === me.id).length;
  const refused = queue.filter((e) => e.state !== 'waiting' && e.userId === me.id);
  // Closing the window would lose entries not yet sent (they are kept in memory only).
  useEffect(() => {
    if (!waiting) return;
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [waiting]);
  const signOut = () => {
    if (waiting && !window.confirm(`${waiting} ${waiting === 1 ? 'entry was' : 'entries were'} saved while offline and not sent yet. Signing out discards ${waiting === 1 ? 'it' : 'them'}. Sign out anyway?`)) return;
    onSignOut();
  };
  const { data: expiry, reload: reloadExpiry } = useExpirySummary(hospital);
  // Stock may have changed on the screen just left.
  useEffect(() => { reloadExpiry(); }, [view, reloadExpiry]);
  const expiryCount = expiry ? expiry.expired.batches + expiry.within30Days.batches : 0;
  const liveOn = useLiveStatus();
  const [update, setUpdate] = useState<Update | null>(null);
  useEffect(() => {
    // Check for a newer release at start and every 6 hours; nothing happens if offline.
    onUpdateReady(setUpdate);
    const check = () => void checkForUpdate().then((u) => u && setUpdate((cur) => (cur?.ready ? cur : u)));
    check();
    const t = setInterval(check, 6 * 60 * 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (hospitalId) void live.start(hospitalId);
    return () => live.stop();
  }, [hospitalId]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const ok = await checkServer();
      if (!alive) return;
      setOnline(ok);
      if (ok) offlineStatus.online();
      else offlineStatus.failed(null);
      // Check more often while offline, so work can resume soon after the connection returns.
      timer = setTimeout(() => void tick(), ok ? 30_000 : 10_000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const can = useMemo(() => new Set(hospital?.permissions ?? []), [hospital]);
  const sections = NAV.map((s) => ({ ...s, items: s.items.filter((i) => !i.permission || can.has(i.permission)) })).filter((s) => s.items.length);
  const [showKeys, setShowKeys] = useState(false);
  const [menu, setMenu] = useState(false);
  const [large, setLarge] = useState(largeText);
  useEffect(() => setMenu(false), [view, hospitalId]);
  const flatNav = useMemo(() => [...(hospital && hospital.status === 'ACTIVE' ? sections.flatMap((x) => x.items.filter((i) => !i.soon).map((i) => i.id)) : []), ...PLATFORM_NAV.map((x) => x.id)], [sections, hospital]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      // Alt+1 … Alt+9: jump to the nth item in the sidebar.
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-9]$/.test(e.code)) {
        const target = flatNav[Number(e.code.slice(5)) - 1];
        if (target) { e.preventDefault(); setView(target); }
        return;
      }
      if (typing) return;
      if (e.key === '?') { e.preventDefault(); setShowKeys((v) => !v); }
      else if (e.key === '/') {
        const field = document.querySelector<HTMLInputElement>('main input[type="search"], main input:not([type]), main input[type="text"]');
        if (field) { e.preventDefault(); field.focus(); }
      } else if (e.key === 'Escape') setShowKeys(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flatNav]);
  const active = NAV.flatMap((s) => s.items).find((i) => i.id === view);

  return (
    <div className="flex h-full">
      {menu ? <button className="fixed inset-0 z-30 bg-navy/40 lg:hidden" aria-label="Close menu" onClick={() => setMenu(false)} /> : null}
      <aside className={`${menu ? 'fixed inset-y-0 left-0 z-40 flex shadow-lg' : 'hidden'} w-64 shrink-0 flex-col border-r border-line bg-surface lg:static lg:flex lg:shadow-none`}>
        <div className="flex h-14 items-center border-b border-line px-4"><Logo /></div>
        {me.hospitals.length > 0 ? (
          <div className="border-b border-line p-3">
            <label htmlFor="hospital" className="mb-1 block text-xs font-medium uppercase tracking-wide text-muted">Hospital</label>
            <select id="hospital" className="field-input" value={hospitalId ?? ''} onChange={(e) => { setHospitalId(e.target.value); setView(firstView(me.hospitals.find((h) => h.hospitalId === e.target.value) ?? null)); }}>
              {me.hospitals.map((h) => <option key={h.hospitalId} value={h.hospitalId}>{h.name}</option>)}
            </select>
            {hospital ? <p className="mt-1.5 truncate text-xs text-muted">{hospital.roles.map(roleLabel).join(', ')}</p> : null}
          </div>
        ) : null}
        <nav className="flex-1 overflow-y-auto p-2" aria-label="Main">
          {hospital && hospital.status === 'ACTIVE' ? sections.map((s) => (
            <div key={s.section} className="mb-3">
              <p className="px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted">{s.section}</p>
              {s.items.map((i) => (
                <NavButton key={i.id} active={view === i.id} onClick={() => setView(i.id)} label={i.label} soon={Boolean(i.soon)} count={i.id === 'expiry' ? expiryCount : 0} />
              ))}
            </div>
          )) : null}
          {isPlatform ? (
            <div className="mb-3">
              <p className="px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted">Lumio platform</p>
              {PLATFORM_NAV.map((x) => <NavButton key={x.id} active={view === x.id} onClick={() => setView(x.id)} label={x.label} />)}
            </div>
          ) : null}
        </nav>
        <div className="border-t border-line p-2">
          <NavButton active={view === 'account'} onClick={() => setView('account')} label="My account" />
          <button className="btn-ghost hidden w-full justify-start text-xs text-muted lg:flex" onClick={() => setShowKeys(true)}>Keyboard shortcuts <kbd className="ml-auto rounded border border-line px-1">?</kbd></button>
          <button className="btn-ghost w-full justify-start" aria-pressed={large} onClick={() => { setLargeText(!large); setLarge(!large); }}>{large ? 'Normal text size' : 'Larger text'}</button>
          <button className="btn-ghost w-full justify-start" onClick={signOut}>Sign out</button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-surface px-4 lg:px-6">
          <button className="btn-secondary mr-3 h-9 shrink-0 px-3 lg:hidden" onClick={() => setMenu(true)}>☰ Menu</button>
          <p className="mr-auto truncate text-sm text-muted">{hospital ? hospital.name : isPlatform ? 'Lumio platform administration' : 'Lumio HMS'}</p>
          <div className="flex items-center gap-4 text-sm">
            {update ? <button className="badge bg-primary-subtle text-primary hover:underline" onClick={update.open} title={`You have version ${__APP_VERSION__}`}>{update.ready ? `Version ${update.version} ready — restart to update` : `Version ${update.version} available — download`}</button> : null}
            <span className="flex items-center gap-1.5 text-xs text-muted" title={getServer()}>
              <span className={`h-2 w-2 rounded-full ${online && !offline.offline ? 'bg-success' : 'bg-critical'}`} />
              {online && !offline.offline ? (liveOn ? 'Online · live' : 'Online') : 'Offline — only vitals, notes and doses can be saved'}
            </span>
            <span className="hidden text-ink sm:inline">{me.fullName}</span>
          </div>
        </header>
        {offline.offline ? (
          <div className="flex shrink-0 items-center justify-between gap-4 border-b border-warning/40 bg-warning/10 px-6 py-2 text-sm text-ink" role="status">
            <span>
              <b>Offline.</b>{' '}
              {offline.showingSavedFrom
                ? `Showing information as it was at ${new Date(offline.showingSavedFrom).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}; it may have changed since.`
                : 'Screens opened earlier in this session can still be viewed.'}{' '}
              Vitals, nursing notes and doses can still be saved on this computer and are sent when the connection returns; nothing else can be saved until then.
            </span>
            <button className="btn-ghost shrink-0" onClick={() => void checkServer().then((ok) => (ok ? offlineStatus.online() : undefined))}>Retry</button>
          </div>
        ) : null}
        {waiting || refused.length ? (
          <div className={`flex shrink-0 items-center justify-between gap-4 border-b px-6 py-2 text-sm text-ink ${refused.length ? 'border-critical/30 bg-critical/5' : 'border-warning/40 bg-warning/10'}`} role="status">
            <span>
              {waiting ? <><b>{waiting} {waiting === 1 ? 'entry' : 'entries'} saved on this computer</b>, waiting to sync. Keep this window open until {waiting === 1 ? 'it is' : 'they are'} sent. </> : null}
              {refused.length ? <><b>{refused.length} {refused.length === 1 ? 'entry was' : 'entries were'} not accepted</b> by the server and need your attention.</> : null}
            </span>
            {refused.length ? <button className="btn-secondary shrink-0" onClick={() => setReviewing(true)}>Review</button> : null}
          </div>
        ) : null}
        {reviewing ? (
          <Modal title="Entries not accepted" onClose={() => setReviewing(false)}>
            <p className="mb-3 text-sm text-muted">These were saved while offline but the server refused them, for example because the dose was already recorded or the patient was discharged. Check the chart and enter them again if they are still needed.</p>
            <ul className="space-y-2">
              {refused.map((e) => (
                <li key={e.id} className="rounded-md border border-line p-3 text-sm">
                  <p className="font-medium">{e.label}</p>
                  <p className="text-xs text-muted">Saved {new Date(e.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
                  <p className="mt-1 text-critical">{e.error}</p>
                  <div className="mt-2 flex justify-end"><button className="btn-ghost" onClick={() => { offlineQueue.dismiss(e.id); if (refused.length === 1) setReviewing(false); }}>Done</button></div>
                </li>
              ))}
            </ul>
          </Modal>
        ) : null}
        {showKeys ? <Shortcuts onClose={() => setShowKeys(false)} items={flatNav.slice(0, 9).map((id) => [...NAV.flatMap((x) => x.items), ...PLATFORM_NAV].find((i) => i.id === id)?.label ?? id)} /> : null}
        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          {hospital?.status === 'ACTIVE' && ['pharmacy', 'inventory', 'dashboard'].includes(view) ? <ExpiryNotice data={expiry} onOpen={() => setView('expiry')} /> : null}
          {view === 'platform' && pp.has('platform.hospitals.manage') ? <PlatformHospitals /> :
           view === 'platform-overview' && isPlatform ? <PlatformOverview canReadSystem={pp.has('platform.system.read')} /> :
           view === 'platform-users' && pp.has('platform.users.manage') ? <PlatformUsers myId={me.id} /> :
           view === 'platform-support' && pp.has('platform.support_access.request') ? <PlatformSupport onAccessChanged={() => void onReload()} /> :
           view === 'account' ? <Account me={me} onReload={onReload} onSignOut={signOut} /> :
           !hospital ? <NoHospital /> :
           hospital.status !== 'ACTIVE' ? <ComingSoon title="Hospital unavailable" body="This hospital is not active. Contact Lumio support." /> :
           view === 'dashboard' ? <Dashboard hospital={hospital} /> :
           view === 'settings' ? <HospitalSettings hospital={hospital} /> :
           view === 'support' ? <SupportAccess hospital={hospital} /> :
           view === 'overview' ? <Overview hospital={hospital} /> :
           view === 'departments' ? <Departments hospital={hospital} /> :
           view === 'staff' ? <Staff hospital={hospital} me={me} /> :
           view === 'audit' ? <AuditLog hospital={hospital} /> :
           view === 'frontdesk' ? <FrontDesk hospital={hospital} /> :
           view === 'appointments' ? <Appointments hospital={hospital} /> :
           view === 'queue' ? <Queue hospital={hospital} me={me} /> :
           view === 'patients' ? <Patients hospital={hospital} /> :
           view === 'doctors' ? <Doctors hospital={hospital} /> :
           view === 'followups' ? <FollowUps hospital={hospital} /> :
           view === 'consult' ? <Consultations hospital={hospital} /> :
           view === 'results' ? <Results hospital={hospital} /> :
           view === 'lab' ? <Laboratory hospital={hospital} /> :
           view === 'radiology' ? <Radiology hospital={hospital} /> :
           view === 'lab-catalogue' ? <Catalogue key="lab" hospital={hospital} initial="lab" /> :
           view === 'rad-catalogue' ? <Catalogue key="rad" hospital={hospital} initial="radiology" /> :
           view === 'pharmacy' ? <Pharmacy hospital={hospital} /> :
           view === 'inventory' ? <Inventory hospital={hospital} /> :
           view === 'expiry' ? <Expiry hospital={hospital} onChanged={reloadExpiry} /> :
           view === 'billing' ? <Billing hospital={hospital} /> :
           view === 'messages' ? <Messages hospital={hospital} /> :
           view === 'voice' && FEATURES.voiceReceptionist ? <VoiceAgent hospital={hospital} /> :
           view === 'wards' || view === 'ward-setup' ? <Wards key={view} hospital={hospital} initial={view === 'ward-setup' ? 'setup' : undefined} /> :
           view === 'merges' ? <Merges hospital={hospital} myUserId={me.id} /> :
           active?.soon ? <ComingSoon title={active.label} body={active.soon} /> : null}
        </main>
      </div>
    </div>
  );
}

function Shortcuts({ onClose, items }: { onClose: () => void; items: string[] }) {
  const mod = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl';
  const rows: Array<[string, string]> = [
    ...items.map((label, i) => [`Alt + ${i + 1}`, label] as [string, string]),
    ['/', 'Jump to the search box on this screen'],
    [`${mod} + P`, 'Print the open document'],
    ['?', 'Show or hide this list'],
    ['Esc', 'Close a dialog'],
  ];
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-navy/30 p-4" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={onClose}>
      <div className="card w-full max-w-md p-4" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-2 font-semibold text-navy">Keyboard shortcuts</h2>
        <table className="w-full text-sm"><tbody>{rows.map(([k, v]) => <tr key={k}><td className="py-1 pr-4"><kbd className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-xs">{k}</kbd></td><td>{v}</td></tr>)}</tbody></table>
        <div className="mt-3 text-right"><button className="btn-secondary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function NavButton({ active, onClick, label, soon, count }: { active: boolean; onClick: () => void; label: string; soon?: boolean; count?: number }) {
  return (
    <button onClick={onClick} aria-current={active ? 'page' : undefined}
      className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm ${active ? 'bg-primary-subtle font-medium text-primary' : 'text-ink hover:bg-canvas'}`}>
      <span className={soon && !active ? 'text-muted' : ''}>{label}</span>
      {soon ? <span className="badge bg-canvas text-[10px] text-muted">Soon</span> : null}
      {count ? <span className="badge bg-warning/10 text-warning" title={`${count} need attention`}>{count}</span> : null}
    </button>
  );
}

function NoHospital() {
  return <ComingSoon title="No hospital access yet" body="Your account is not assigned to a hospital. Ask your hospital administrator to add you." />;
}

export function roleLabel(code: string) {
  if (code === 'SUPPORT_ACCESS') return 'Lumio support (time-limited)';
  return code.toLowerCase().split('_').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');
}
