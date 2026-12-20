#!/usr/bin/env node
// Load test for a running Lumio HMS API (local or staging — never production patients).
//   API_URL=http://localhost:4000 LOAD_EMAIL=reception.hosp-a@lumio.local LOAD_PASSWORD=... node scripts/load-test.mjs
// Options: CONCURRENCY (default 25), REQUESTS (default 1000), RACE_CALLERS (default 30).
// Reports latency percentiles per endpoint and runs a slot race: many simultaneous bookings for one
// slot must produce exactly one appointment.
const API = `${process.env.API_URL ?? 'http://localhost:4000'}/api/v1`;
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 25);
const REQUESTS = Number(process.env.REQUESTS ?? 1000);
const RACE = Number(process.env.RACE_CALLERS ?? 30);
const email = process.env.LOAD_EMAIL;
const password = process.env.LOAD_PASSWORD;
if (!email || !password) { console.error('Set LOAD_EMAIL and LOAD_PASSWORD (a receptionist test account).'); process.exit(2); }

const call = async (path, token, body) => {
  const t = performance.now();
  const r = await fetch(API + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => null);
  return { status: r.status, ms: performance.now() - t, json };
};
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0; };

const login = await call('/auth/login', null, { email, password });
if (login.status !== 200 || !login.json?.accessToken) { console.error('login failed', login.status); process.exit(1); }
const token = login.json.accessToken;
const me = (await call('/auth/me', token)).json;
const h = me.hospitals[0];
const base = `/hospitals/${h.hospitalId}`;
const doctors = (await call(`${base}/doctors`, token)).json;
const doctor = (doctors.items ?? doctors)[0];
const today = new Date().toLocaleDateString('en-CA');

const scenarios = [
  ['OPD queue', `${base}/queue`],
  ['appointments today', `${base}/appointments?date=${today}`],
  ['patient search', `${base}/patients?q=ra`],
  ['doctor slots', `${base}/doctors/${doctor.staffId}/slots?date=${today}`],
  ['who am I', '/auth/me'],
  ['public directory', '/directory/hospitals'],
];

const results = Object.fromEntries(scenarios.map(([n]) => [n, { ms: [], errors: 0, statuses: {} }]));
let next = 0;
const started = performance.now();
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < REQUESTS) {
    const [name, path] = scenarios[next++ % scenarios.length];
    const r = await call(path, token).catch(() => ({ status: 0, ms: 0 }));
    const s = results[name];
    s.ms.push(r.ms);
    s.statuses[r.status] = (s.statuses[r.status] ?? 0) + 1;
    if (r.status !== 200) s.errors++;
  }
}));
const seconds = (performance.now() - started) / 1000;

console.log(`\n${REQUESTS} requests, ${CONCURRENCY} at a time, ${seconds.toFixed(1)} s → ${(REQUESTS / seconds).toFixed(0)} requests/s\n`);
console.log('endpoint'.padEnd(22), 'n'.padStart(5), 'p50 ms'.padStart(8), 'p95 ms'.padStart(8), 'p99 ms'.padStart(8), 'non-200'.padStart(8));
for (const [name, s] of Object.entries(results)) {
  console.log(name.padEnd(22), String(s.ms.length).padStart(5), pct(s.ms, 50).toFixed(0).padStart(8), pct(s.ms, 95).toFixed(0).padStart(8), pct(s.ms, 99).toFixed(0).padStart(8), String(s.errors).padStart(8), s.errors ? JSON.stringify(s.statuses) : '');
}

// Slot race: RACE patients try to book the same free slot at the same moment.
let free;
for (let d = 1; d <= 21 && !free; d++) {
  const day = new Date(Date.now() + d * 86_400_000).toLocaleDateString('en-CA');
  const slots = (await call(`${base}/doctors/${doctor.staffId}/slots?date=${day}`, token)).json?.slots ?? [];
  free = slots.find((s) => s.status === 'AVAILABLE');
}
if (!free) { console.log('\nslot race skipped: no free slot in the next 3 weeks'); process.exit(0); }
const patients = [];
for (let i = 0; i < RACE; i++) {
  const tag = `${Date.now().toString(36)}${i}`.replace(/[0-9]/g, (d) => 'abcdefghij'[Number(d)]);
  const r = await call(`${base}/patients`, token, { fullName: `Loadtest ${tag}`, dateOfBirth: '1980-01-01', phone: `+91 9${String(Date.now() * 100 + i).slice(-9)}`, consentConfirmed: true, acknowledgePossibleDuplicates: true });
  const id = r.json?.patient?.id ?? r.json?.id;
  if (id) patients.push(id);
  else if (i === 0) console.log('patient registration failed', r.status, JSON.stringify(r.json?.error ?? r.json).slice(0, 200));
}
const race = await Promise.all(patients.map((patientId) => call(`${base}/appointments`, token, { patientId, doctorStaffId: doctor.staffId, startAt: free.startAt, source: 'PHONE' })));
const won = race.filter((r) => r.status === 201).length;
const codes = race.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {});
console.log(`\nslot race: ${patients.length} simultaneous bookings for ${free.startAt} → ${won} booked, statuses ${JSON.stringify(codes)}`);
if (free.capacity && won > free.capacity) { console.error('FAIL: more bookings than capacity'); process.exit(1); }
if (!free.capacity && won !== 1) { console.error('FAIL: expected exactly one booking'); process.exit(1); }
console.log('slot race passed');
