import { useState } from 'react';

/** Shows a fresh set of recovery codes once, with copy and download, and asks the person to confirm they saved them. */
export function RecoveryCodes({ codes, email, onDone, doneLabel = 'I have saved them' }: { codes: string[]; email: string; onDone: () => void; doneLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = `Lumio HMS recovery codes for ${email}\nEach code works once. Keep them somewhere safe, away from your phone.\n\n${codes.join('\n')}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'lumio-hms-recovery-codes.txt' });
    a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
  };
  const copy = async () => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopied(true);
    setSaved(true);
  };
  return (
    <div>
      <h2 className="text-base font-semibold text-navy">Save your recovery codes</h2>
      <p className="mt-1 text-sm text-muted">If you lose your phone, sign in with one of these instead of the 6-digit code. Each code works once. They are shown only now.</p>
      <ol className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1 rounded-md border border-line bg-canvas px-4 py-3 font-mono text-sm text-navy" aria-label="Recovery codes">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" onClick={download}>Download</button>
        <button type="button" className="btn-secondary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="btn-secondary" onClick={() => { window.print(); setSaved(true); }}>Print</button>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have stored these codes somewhere safe
      </label>
      <button type="button" className="btn-primary mt-4 w-full" disabled={!saved} onClick={onDone}>{doneLabel}</button>
    </div>
  );
}
