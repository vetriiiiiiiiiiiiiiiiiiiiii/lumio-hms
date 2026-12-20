import { useState } from 'react';
import { canSavePdf, printPage, savePdf } from '../lib/host';

/** Print, and on the desktop app also "Save as PDF". Hidden when printing. */
export function PrintButtons({ name }: { name: string }) {
  const [saved, setSaved] = useState(false);
  return (
    <>
      {saved ? <span className="self-center text-xs text-success">Saved</span> : null}
      {canSavePdf() ? <button className="btn-secondary" onClick={() => void savePdf(name).then(setSaved)}>Save as PDF</button> : null}
      <button className="btn-primary" onClick={() => void printPage()}>Print</button>
    </>
  );
}
