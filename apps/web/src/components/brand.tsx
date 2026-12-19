import Link from 'next/link';

export function Logo({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2.5" aria-label="Lumio HMS home">
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <rect width="28" height="28" rx="6" fill="#087F68" />
        <path d="M14 7v14M7 14h14" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
      </svg>
      <span className="text-[15px] font-semibold tracking-tight text-navy">
        Lumio <span className="font-normal text-muted">HMS</span>
      </span>
    </Link>
  );
}

export function SiteHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-5">
        <Logo />
        <nav className="flex items-center gap-2">{children}</nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-6 text-xs text-muted sm:flex-row sm:justify-between">
        <span>© {new Date().getFullYear()} Lumio Digital Enterprises</span>
        <span>Prototype · in an emergency, call 108 or go to the nearest emergency department.</span>
      </div>
    </footer>
  );
}
