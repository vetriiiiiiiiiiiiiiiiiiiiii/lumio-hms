export function ComingSoon({ title, body }: { title: string; body: string }) {
  return (
    <div className="mx-auto mt-16 max-w-md text-center">
      <span className="badge bg-canvas text-muted">In development</span>
      <h1 className="mt-3 text-xl font-semibold text-navy">{title}</h1>
      <p className="mt-2 text-sm text-muted">{body}</p>
      <p className="mt-4 text-xs text-muted">This module ships in an upcoming release. Nothing here uses sample data.</p>
    </div>
  );
}
