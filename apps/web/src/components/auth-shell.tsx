import { SiteHeader } from './brand';

export function AuthShell({ title, subtitle, children, aside }: { title: string; subtitle?: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <>
      <SiteHeader>
        <a href="/" className="btn-ghost">Home</a>
      </SiteHeader>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-12">
        <h1 className="text-xl font-semibold tracking-tight text-navy">{title}</h1>
        {subtitle ? <p className="mt-1 text-sm text-muted">{subtitle}</p> : null}
        <div className="card mt-6 p-6">{children}</div>
        {aside ? <div className="mt-4 text-center text-sm text-muted">{aside}</div> : null}
      </main>
    </>
  );
}
