import Link from 'next/link';
import { SiteFooter, SiteHeader } from '@/components/brand';

export default function EntryPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center px-5 py-14">
        <h1 className="text-2xl font-semibold tracking-tight text-navy sm:text-3xl">Welcome to Lumio HMS</h1>
        <p className="mt-2 text-muted">Choose how you use Lumio HMS.</p>

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <ChoiceCard
            href="/patient"
            title="I'm a patient"
            body="Register once, use your Lumio patient ID at any of our hospitals, and see your records."
            cta="Open patient portal"
            icon={
              <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            }
          />
          <ChoiceCard
            href="/hospital"
            title="I work at a hospital"
            body="Use the hospital app in your browser, or download it for Windows, macOS or Android."
            cta="Open hospital app"
            icon={
              <>
                <rect x="4" y="4" width="16" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
                <path d="M12 8v8M8 12h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </>
            }
          />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

function ChoiceCard(props: { href: string; title: string; body: string; cta: string; icon: React.ReactNode }) {
  return (
    <Link
      href={props.href}
      className="card group flex flex-col p-6 transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-md bg-primary-subtle text-primary">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">{props.icon}</svg>
      </span>
      <h2 className="mt-4 text-lg font-semibold text-navy">{props.title}</h2>
      <p className="mt-1 flex-1 text-sm leading-relaxed text-muted">{props.body}</p>
      <span className="mt-5 text-sm font-semibold text-primary group-hover:underline">{props.cta} →</span>
    </Link>
  );
}
