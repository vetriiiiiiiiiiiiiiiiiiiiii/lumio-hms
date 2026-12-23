import { PrintButtons } from '../../components/PrintButtons';
import { Modal } from '../../components/ui';
import { timingLabel } from '../../lib/clinical';
import type { Dispensation } from '../../lib/pharmacy';

/** One label per medicine to stick on the pack. The wording is the doctor's own; nothing is worked out here. */
export function LabelModal({ d, hospitalName, onClose }: { d: Dispensation; hospitalName: string; onClose: () => void }) {
  const items = d.items.filter((i) => i.batches.length > 0);
  return (
    <Modal title="Medicine labels" onClose={onClose}>
      <div className="print-area grid grid-cols-1 gap-3 bg-white text-[13px] text-ink sm:grid-cols-2 print:grid-cols-2">
        {items.map((i) => (
          <div key={i.id} className="break-inside-avoid rounded border border-ink/60 p-3">
            <p className="flex justify-between text-xs"><b>{d.patient.fullName}</b><span className="font-mono">{d.patient.globalPatientId}</span></p>
            <p className="mt-1 text-base font-bold text-navy">{i.medicine?.label ?? i.prescribed.name}</p>
            <p className="mt-1 text-sm font-semibold">{[i.prescribed.dose, i.prescribed.frequency].filter(Boolean).join(' · ')}</p>
            <p>{[i.prescribed.route, timingLabel(i.prescribed.timing), i.prescribed.durationDays ? `for ${i.prescribed.durationDays} days` : null].filter(Boolean).join(' · ')}</p>
            {i.prescribed.instructions ? <p className="mt-1">{i.prescribed.instructions}</p> : null}
            <p className="mt-2 border-t border-line pt-1 text-[11px]">Qty {i.batches.reduce((s, b) => s + b.quantity, 0)} · {i.batches.map((b) => `Batch ${b.batchNumber}, exp ${b.expiryDate}`).join(' · ')}</p>
            <p className="text-[11px] text-muted">{hospitalName} · Token {d.token}, {d.tokenDate}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 flex justify-end gap-2"><PrintButtons name={`Labels ${d.dispenseNumber}`} /></div>
    </Modal>
  );
}
