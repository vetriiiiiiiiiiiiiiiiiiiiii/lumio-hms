import { useEffect, useMemo, useState } from 'react';
import { live, useLiveStatus } from '../lib/live';
import type { MeResponse } from '@lumio/types';
import { checkServer, getServer } from '../lib/api';
import { Logo } from '../components/ui';
import { Overview } from './Overview';
import { Departments } from './Departments';
import { Staff } from './Staff';
import { AuditLog } from './AuditLog';
import { Account } from './Account';
import { ComingSoon } from './ComingSoon';
import { PlatformHospitals } from './PlatformHospitals';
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
      { id: 'overview', label: 'Overview', permission: 'hospital.read' },
      { id: 'departments', label: 'Departments', permission: 'department.read' },
      { id: 'staff', label: 'Staff & roles', permission: 'staff.read' },
      { id: 'lab-catalogue', label: 'Lab catalogue', permission: 'lab.catalogue.manage' },
      { id: 'rad-catalogue', label: 'Imaging catalogue', permission: 'radiology.catalogue.manage' },
      { id: 'messages', label: 'Patient messages', permission: 'notification.manage' },
      { id: 'voice', label: 'AI receptionist', permission: 'voice_agent.calls.read' },
      { id: 'audit', label: 'Audit log', permission: 'audit.read' },
    ],
  },
  {
    section: 'Front desk',
    items: [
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
      { id: 'billing', label: 'Billing', permission: 'billing.invoice.read' },
      { id: 'wards', label: 'Wards & IPD', permission: 'admission.read' },
      { id: 'ward-setup', label: 'Wards & beds', permission: 'bed.manage' },
    ],
  },
];

export function Workspace({ me, onSignOut, onReload }: { me: MeResponse; onSignOut: () => void; onReload: () => Promise<void> }) {
  const isPlatform = me.platformPermissions.includes('platform.hospitals.manage');
  const [hospitalId, setHospitalId] = useState<string | null>(me.hospitals[0]?.hospitalId ?? null);
  const hospital = me.hospitals.find((h) => h.hospitalId === hospitalId) ?? null;
  const firstView = (h: Hospital | null) => !h ? (isPlatform ? 'platform' : 'account') : h.permissions.includes('hospital.settings.manage') ? 'overview' : h.permissions.includes('prescription.create') ? 'consult' : h.permissions.includes('appointment.read') ? 'appointments' : h.permissions.includes('lab.result.enter') || h.permissions.includes('lab.result.verify') ? 'lab' : h.permissions.includes('radiology.schedule.manage') || h.permissions.includes('radiology.report.write') ? 'radiology' : h.permissions.includes('nursing.observation.write') ? 'wards' : h.permissions.includes('pharmacy.dispense') ? 'pharmacy' : h.permissions.includes('billing.payment.receive') ? 'billing' : h.permissions.includes('inventory.manage') ? 'inventory' : h.permissions.includes('queue.read') ? 'queue' : 'overview';
  const [view, setView] = useState<string>(firstView(hospital));
  const [online, setOnline] = useState(true);
  const liveOn = useLiveStatus();
  useEffect(() => {
    if (hospitalId) void live.start(hospitalId);
    return () => live.stop();
  }, [hospitalId]);

  useEffect(() => {
    let alive = true;
    const tick = async () => alive && setOnline(await checkServer());
    void tick();
    const t = setInterval(tick, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const can = useMemo(() => new Set(hospital?.permissions ?? []), [hospital]);
  const sections = NAV.map((s) => ({ ...s, items: s.items.filter((i) => !i.permission || can.has(i.permission)) })).filter((s) => s.items.length);
  const active = NAV.flatMap((s) => s.items).find((i) => i.id === view);

  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-surface">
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
                <NavButton key={i.id} active={view === i.id} onClick={() => setView(i.id)} label={i.label} soon={Boolean(i.soon)} />
              ))}
            </div>
          )) : null}
          {isPlatform ? (
            <div className="mb-3">
              <p className="px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted">Lumio platform</p>
              <NavButton active={view === 'platform'} onClick={() => setView('platform')} label="Hospitals" />
            </div>
          ) : null}
        </nav>
        <div className="border-t border-line p-2">
          <NavButton active={view === 'account'} onClick={() => setView('account')} label="My account" />
          <button className="btn-ghost w-full justify-start" onClick={onSignOut}>Sign out</button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-surface px-6">
          <p className="truncate text-sm text-muted">{hospital ? hospital.name : isPlatform ? 'Lumio platform administration' : 'Lumio HMS'}</p>
          <div className="flex items-center gap-4 text-sm">
            <span className="flex items-center gap-1.5 text-xs text-muted" title={getServer()}>
              <span className={`h-2 w-2 rounded-full ${online ? 'bg-success' : 'bg-critical'}`} />
              {online ? (liveOn ? 'Online · live' : 'Online') : 'Offline — changes cannot be saved'}
            </span>
            <span className="text-ink">{me.fullName}</span>
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-6">
          {view === 'platform' && isPlatform ? <PlatformHospitals /> :
           view === 'account' ? <Account me={me} onReload={onReload} onSignOut={onSignOut} /> :
           !hospital ? <NoHospital /> :
           hospital.status !== 'ACTIVE' ? <ComingSoon title="Hospital unavailable" body="This hospital is not active. Contact Lumio support." /> :
           view === 'overview' ? <Overview hospital={hospital} /> :
           view === 'departments' ? <Departments hospital={hospital} /> :
           view === 'staff' ? <Staff hospital={hospital} me={me} /> :
           view === 'audit' ? <AuditLog hospital={hospital} /> :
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
           view === 'billing' ? <Billing hospital={hospital} /> :
           view === 'messages' ? <Messages hospital={hospital} /> :
           view === 'voice' ? <VoiceAgent hospital={hospital} /> :
           view === 'wards' || view === 'ward-setup' ? <Wards key={view} hospital={hospital} initial={view === 'ward-setup' ? 'setup' : undefined} /> :
           view === 'merges' ? <Merges hospital={hospital} myUserId={me.id} /> :
           active?.soon ? <ComingSoon title={active.label} body={active.soon} /> : null}
        </main>
      </div>
    </div>
  );
}

function NavButton({ active, onClick, label, soon }: { active: boolean; onClick: () => void; label: string; soon?: boolean }) {
  return (
    <button onClick={onClick} aria-current={active ? 'page' : undefined}
      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm ${active ? 'bg-primary-subtle font-medium text-primary' : 'text-ink hover:bg-canvas'}`}>
      <span className={soon && !active ? 'text-muted' : ''}>{label}</span>
      {soon ? <span className="badge bg-canvas text-[10px] text-muted">Soon</span> : null}
    </button>
  );
}

function NoHospital() {
  return <ComingSoon title="No hospital access yet" body="Your account is not assigned to a hospital. Ask your hospital administrator to add you." />;
}

export function roleLabel(code: string) {
  return code.toLowerCase().split('_').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');
}
