import { useState } from 'react';
import { ErrorBox, Field, fieldErrors, Modal, useAction } from '../../components/ui';
import { api } from '../../lib/api';

export const canSetTray = (permissions: readonly string[]) => permissions.includes('inventory.manage') || permissions.includes('pharmacy.dispense');

/** Trays in walking order: A2 before A10. */
export const byTray = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/** Where one medicine is kept, for each store given. */
export function TrayModal({ base, medicine, stores, onClose }: { base: string; medicine: { id: string; label: string }; stores: Array<{ id: string; name: string; tray: string | null }>; onClose: (changed: boolean) => void }) {
  const [f, setF] = useState<Record<string, string>>(Object.fromEntries(stores.map((s) => [s.id, s.tray ?? ''])));
  const act = useAction();
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      for (const s of stores) {
        if ((f[s.id] ?? '').trim() !== (s.tray ?? '')) await api(`${base}/inventory/trays`, { method: 'PUT', body: { warehouseId: s.id, medicineId: medicine.id, location: f[s.id] ?? '' } });
      }
      onClose(true);
    });
  };
  return (
    <Modal title={`Tray for ${medicine.label}`} onClose={() => onClose(false)}>
      <form onSubmit={save} className="space-y-3">
        <ErrorBox error={act.error} />
        {stores.map((s) => <Field key={s.id} label={s.name} maxLength={40} placeholder="Rack A, Tray 3" value={f[s.id] ?? ''} onChange={(e) => setF({ ...f, [s.id]: e.target.value })} error={fieldErrors(act.error).location} />)}
        <p className="text-xs text-muted">Leave empty if it has no fixed place.</p>
        <div className="flex justify-end"><button className="btn-primary" disabled={act.busy}>{act.busy ? 'Saving…' : 'Save tray'}</button></div>
      </form>
    </Modal>
  );
}
