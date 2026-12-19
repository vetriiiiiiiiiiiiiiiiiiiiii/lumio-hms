export default async function globalTeardown(): Promise<void> {
  const pg = (globalThis as { __LUMIO_PG__?: { stop: () => Promise<void> } }).__LUMIO_PG__;
  if (pg) await pg.stop();
}
