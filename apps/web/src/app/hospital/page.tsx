import type { Metadata } from 'next';
import { SiteFooter, SiteHeader } from '@/components/brand';
import { DOWNLOADS, RELEASES_PAGE } from '@/lib/downloads';
import { RecommendedPlatform } from './recommended';

export const metadata: Metadata = { title: 'Hospital app' };

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
/** Neutral device icons (no third-party logos). */
const ICONS: Record<string, React.ReactNode> = {
  windows: (
    <g {...stroke}>
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M8 20h8M12 16v4" />
    </g>
  ),
  mac: (
    <g {...stroke}>
      <rect x="5" y="5" width="14" height="10" rx="1.5" />
      <path d="M2.5 19h19l-1.5-4h-16z" />
    </g>
  ),
  android: (
    <g {...stroke}>
      <rect x="7" y="2.5" width="10" height="19" rx="2" />
      <path d="M11 18.5h2" />
    </g>
  ),
};

export default function HospitalDownloadsPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader>
        <a href="/" className="btn-ghost">Back</a>
      </SiteHeader>
      <main className="mx-auto w-full max-w-5xl flex-1 px-5 py-12">
        <p className="text-sm font-medium text-primary">For hospital staff</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-navy sm:text-3xl">Lumio HMS hospital app</h1>
        <p className="mt-2 max-w-2xl text-muted">
          Reception, doctors, laboratory, pharmacy, billing and administration use the same app. Sign in with the work
          account your hospital administrator created for you.
        </p>
        <section className="mt-6 flex flex-col items-start gap-4 rounded-lg border border-primary/30 bg-primary-subtle p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold text-navy">Use it in your browser</h2>
            <p className="mt-1 max-w-xl text-sm text-muted">
              Nothing to install. Works in Chrome, Edge, Safari or Firefox on any computer or tablet, with the same
              accounts and records as the installed apps.
            </p>
          </div>
          <a href="/app" className="btn-primary shrink-0">Open the hospital app</a>
        </section>

        <h2 className="mt-10 text-lg font-semibold text-navy">Or install it</h2>
        <p className="mt-1 text-sm text-muted">The installed app opens in its own window and can print and save PDFs directly.</p>
        <RecommendedPlatform />

        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {DOWNLOADS.map((d) => (
            <section key={d.id} id={d.id} className="card flex flex-col p-5">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-md bg-canvas text-navy">
                  <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">{ICONS[d.id]}</svg>
                </span>
                <div>
                  <h2 className="font-semibold text-navy">{d.title}</h2>
                  <p className="text-xs text-muted">{d.subtitle}</p>
                </div>
              </div>
              <a href={d.href} className="btn-primary mt-5 w-full" download>
                Download for {d.title}
              </a>
              <p className="mt-2 text-center text-xs text-muted">{d.file} · {d.format}</p>
              <p className="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-muted">{d.note}</p>
            </section>
          ))}
        </div>

        <div className="mt-8 grid gap-4 md:grid-cols-2">
          <div className="card p-5">
            <h2 className="font-semibold text-navy">First sign-in</h2>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted">
              <li>Your administrator adds you to the hospital. You get an email to set your password.</li>
              <li>Open the app (in the browser or installed) and sign in with your work email.</li>
              <li>Administrators set up two-factor authentication with an authenticator app on first sign-in.</li>
            </ol>
          </div>
          <div className="card p-5">
            <h2 className="font-semibold text-navy">Release information</h2>
            <p className="mt-2 text-sm text-muted">
              This is a prototype release. Installers are built automatically from the Lumio HMS source code.
            </p>
            <a href={RELEASES_PAGE} className="mt-3 inline-block text-sm font-semibold text-primary hover:underline">
              Release notes and checksums →
            </a>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
