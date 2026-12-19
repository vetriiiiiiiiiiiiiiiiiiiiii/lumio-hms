import { FLAG_MARK, FLAG_STYLE, type LabItem } from '../../lib/diagnostics';
import { titleCase } from '../../components/ui';

/** Read-only results of one test (the version the viewer is allowed to see). */
export function ResultTable({ item }: { item: LabItem }) {
  if (item.results.length === 0) return null;
  return (
    <table className="data mt-1">
      <thead><tr><th>Parameter</th><th>Result</th><th>Unit</th><th>Reference</th></tr></thead>
      <tbody>{item.results.map((r) => (
        <tr key={r.id}>
          <td>{r.name}{r.comment ? <span className="block text-xs text-muted">{r.comment}</span> : null}</td>
          <td className={FLAG_STYLE[r.flag]}>{r.value} {FLAG_MARK[r.flag] ? <span title={titleCase(r.flag)}>{FLAG_MARK[r.flag]}</span> : null}</td>
          <td className="text-muted">{r.unit ?? ''}</td>
          <td className="text-muted">{r.referenceText ?? '—'}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

export const ITEM_STATUS: Record<string, string> = {
  ORDERED: 'Awaiting sample',
  COLLECTED: 'Sample collected',
  RECEIVED: 'In the lab',
  IN_PROCESS: 'Being tested',
  RESULTED: 'Awaiting verification',
  VERIFIED: 'Verified',
  RELEASED: 'Released',
  CANCELLED: 'Cancelled',
};
