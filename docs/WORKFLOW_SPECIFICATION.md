# Lumio HMS — Workflow Specification

Status markers: ✅ implemented · 🟡 partially implemented · ⏳ specified, not implemented.

## W1 Staff sign-in ✅
1. `POST /auth/login` with email + password.
2. If the account is locked → 423 (generic message). A wrong password increments the failure
   counter. The 5th failure locks the account.
3. If MFA is enabled → `{ mfaRequired: true, challengeToken }`, then `POST /auth/mfa/verify`.
4. A session is created and the response returns `{ accessToken, refreshToken, expiresIn }`.
5. If the user holds a `requiresMfa` role and has no MFA → token is restricted to
   `/auth/mfa/*`, `/auth/me`, `/auth/logout` until enrolment completes.
6. `GET /hospitals` lists hospitals the user may work in. The client picks one, and every
   hospital-scoped call then uses `/hospitals/:hospitalId/...`.

## W2 Token refresh ✅
`POST /auth/refresh` → old token marked used, new token issued in the same session. Presenting an
already-used token revokes the session (all devices on that session must log in again).

## W3 Password reset ✅
`forgot` (always 202) → emailed single-use link (30 min) → `reset` sets the new password, revokes
all sessions, and writes an audit entry.

## W4 Patient self-registration ✅ (identity only)
`POST /auth/register` → User(type PATIENT) + Patient (`LUM-P-######` from a DB sequence) +
PatientPortalAccount + registration consent + verification email, in one transaction.
Registration **never** links to or merges with an existing patient. Duplicate-candidate detection
is ⏳ Phase 2.

## W4a Family profiles ✅ (2026-12-21)
One account per mobile number (`POST /auth/register` refuses a number another patient account has, 409
`AUTH_PHONE_IN_USE`). Patients sign in with their email or that mobile number. The holder adds up to two
family members (`POST /patients/me/profiles`: name, date of birth, gender, relationship, and a confirmation
that they may manage this person; for an adult, with their agreement), 3 profiles in all. Each is a new
patient with its own `LUM-P-` id, sharing the holder's number; audited as `patient.family_profile_added`.

The website keeps the chosen profile per tab and sends it as `X-Lumio-Profile`; every `/patients/me/…`
route then works for that person, and only for profiles of the signed-in account (any other id → 404,
malformed → 400 `PROFILE_INVALID`). Booking asks who the appointment is for, what it is for (required for
new online bookings) and which doctor. A hold belongs to the person it was made for.

At reception, a search by mobile number lists everyone on it with their relationship (Account holder,
Son, Spouse …) and, when there is more than one, asks the receptionist to confirm who the patient is.
Messages to the shared number name the person ("for Arjun").

## W5 Staff onboarding ✅
Hospital admin → `POST /hospitals/:id/staff` with roles → User(type STAFF) + Staff +
UserHospitalAccess + UserRole(hospital-scoped) in one transaction. The role-escalation check runs
first. The staff member then sets a password through the reset flow (invitation email).

## W6 Hospital lifecycle ✅
Platform admin creates an organization and its hospitals, and can suspend or activate a hospital.
A suspended hospital rejects all hospital-scoped operational requests.

## W7 Patient registration at reception ✅
Search first (ID, phone, email or name). If not found, register. The API checks for possible
duplicates (same phone, same email, same or similar name with the same date of birth) and returns
409 `POSSIBLE_DUPLICATE` with candidates. Reception either uses an existing record or confirms
"different person". Records are never merged automatically.

## W8 Duplicate merge ✅
Anyone with `patient.update` reports a duplicate (keep A, merge B, reason). A *different* user with
`patient.merge` approves or rejects. Approval moves contacts, identifiers, consents,
appointments, visits and the portal account to A in one transaction, marks B `MERGED` and records
`PatientMergeHistory`. Conflicts (both have portal accounts, or both are booked in the same slot)
stop the merge with a clear error.

## W9 Doctor schedules ✅
Weekly sessions per doctor and department (local time), leave (whole or part day) and extra hours.
Slots are computed on demand from sessions minus leave plus extra hours. Adding leave over existing
bookings succeeds but returns the affected appointments so reception can move them.

## W10 Appointment booking — one engine for every channel ✅
* **Website (WEB):** patient chooses hospital → department → doctor → date → time. The time is held
  for 5 minutes; the patient confirms; the hold becomes the booking in one transaction.
* **Phone (PHONE) / desk (STAFF):** reception searches or registers the patient, picks doctor and
  live slot, confirms, reads out the `LUM-A-…` reference.
* **Walk-in (WALK_IN):** no slot; the patient joins today's queue immediately and gets a token.
* **AI call (AI_CALL):** reserved for Phase 7; it will call the same engine.
A slot's places are taken with a conditional update, so the last place can only go to one request.
One live appointment per patient per doctor per day.

## W11 Check-in, token and queue ✅
Check-in (today only) creates the visit (`LUM-V-…`) and the next token for that doctor's day. The
queue lists tokens in order with positions. The treating doctor (or `queue.manage`) calls the
patient in (`IN_CONSULTATION`) and completes. A past, un-checked-in appointment can be marked
`NO_SHOW`. Every status change is in the append-only history and emits an outbox event.

## W12 Cancel and reschedule ✅
Cancel needs a reason and frees the place. Reschedule creates a new appointment linked to the old
one (status `RESCHEDULED`); the patient portal moves via a new hold with the same doctor.

## W13 OPD consultation ✅
1. Reception checks the patient in (W11). The visit appears on the doctor's **My patients** list
   in token order; nurses can record vitals from the OPD queue.
2. The treating doctor opens the visit and starts the consultation. The banner shows allergies
   (from every hospital) and active conditions.
3. Notes autosave as a draft. Diagnoses (ICD-10 optional), vitals, allergies, history and
   append-only notes are added as they come.
4. Prescription: the doctor drafts the medicines and finalizes. If a medicine matches a recorded
   allergy, finalizing stops with `ALLERGY_CONFLICT`; the doctor changes the medicine or records
   an override reason (audited). A finalized prescription is frozen; changes are a revision that
   supersedes it, or a cancellation with a reason.
5. Finalize needs a chief complaint, an assessment or a diagnosis, and no unfinished
   prescription draft. It completes the visit and appointment and, if chosen, releases the summary
   to the patient portal. Later corrections are amendments with a reason; every version is kept.
6. Follow-up: the doctor sets a recommended date; reception books it through the appointment
   engine. Referrals go to a doctor, a department or an outside facility.
7. Access: only staff with a care relationship see the record. Anyone else must give an emergency
   reason, which is audited and reviewable.

8. **Where the patient is** (`journey.stage` on the doctor's list and the OPD queue): `WAITING` →
   `WITH_DOCTOR` → `AT_TESTS` (n of m verified) → `RESULTS_READY` → `WITH_DOCTOR` (once reviewed) →
   `AT_PHARMACY` → `MEDICINES_READY` → `DONE`. It is worked out from the orders, prescriptions and
   dispensations (`apps/api/src/clinical/journey.ts`), never stored.
9. A visit is not closed while tests are pending: finalizing returns `TESTS_PENDING` unless the doctor
   sends `closeWithPendingTests`. Closing from the queue is refused while the doctor's consultation is
   a draft (`CONSULTATION_OPEN`) or tests are pending.
   Before the doctor, the queue shows who still needs vitals (`vitalsRecorded`); this guides the nurse and never
   blocks the doctor. After the last stop, billing's *To collect today* list and the front desk show who still owes.
10. **Front desk** (hospital app, `appointment.checkin`): find or register, walk-in, book, check in, and
   see everyone in the building by stage on one screen.
11. **Emails to the patient**: check-in token, tests ordered, scan ordered and scheduled, each report,
   visit summary (only if released), prescription, pharmacy token, medicines ready, medicines collected,
   bill, receipt. Documents are attached as PDFs (`EMAIL_PATIENT_DOCUMENTS`). SMS, WhatsApp and the
   portal's message list still carry no clinical details.

## W14 Patient journey timeline ✅
Built only from saved records (appointments, visits, consultations, diagnoses, vitals,
prescriptions, follow-ups, referrals, allergies, notes). Filterable by kind and date. Other
hospitals appear only with the patient's cross-hospital consent. Patients see their own released
records only.

## W15 Laboratory ✅
1. The treating doctor orders tests and/or packages from the consultation (routine, urgent or
   STAT, optional clinical notes). Prices are snapshotted; a package price is shared over its tests.
2. The lab collects samples (one sample number per specimen type), receives them, and may reject a
   sample with a reason — its tests go back to "awaiting sample" and unsaved drafts are discarded.
3. Results are entered against the range for the patient's sex and age; flags (low/high/critical,
   abnormal option) are computed by the server. Submit needs every active parameter.
4. A verifier who did not enter or start the values verifies (or sends back with a reason).
   Verification locks the values. Critical values raise an alert for the ordering doctor, who
   acknowledges it; open alerts stay on the lab screen so the lab can phone the doctor.
5. Release (by `lab.report.release`) creates the report number; only released versions reach the
   patient portal. Doctors see verified versions straight away and mark them reviewed.
6. Corrections start a new version with a reason; the old released version stays visible, marked
   "under correction", until a different person verifies the new one.
7. Payment is not a gate for any step (hospital policy applies at billing in Phase 5).

## W16 Radiology ✅
1. The treating doctor orders examinations with a clinical indication (one order per examination).
2. Radiology schedules: no slot overlap on the same modality (one machine per modality is assumed
   for now). Urgent/STAT examinations may be fitted into an occupied slot with a reason (audited).
   Priority changes need a reason.
3. The technician starts and completes the examination and attaches files (PDF, JPEG, PNG,
   DICOM; type checked against contents, stored privately).
4. The radiologist drafts and submits the report (impression required); verification makes it
   FINAL, assigns the report number and releases it to the doctor and patient.
5. Corrections create a new draft version with a reason; the released version stays visible until
   the correction is verified. There is no PACS/DICOM viewer: DICOM files can only be downloaded.

## W17 Pharmacy dispensing ✅
0. **While prescribing**, the doctor searches this hospital's pharmacy stock (free, unexpired, pharmacy stores only) and
   picks from it; medicines can still be typed by hand to buy outside.
1. **Closing the patient's file** finalizes the open prescription and issues the pharmacy token in the same transaction.
   An allergy conflict stops the whole close. A prescription finalized before closing appears as *new* at the pharmacy.
   If the doctor later revises or cancels it, a token not yet handed over is cancelled, its stock is freed, and the new
   version gets its own token.
2. For a prescription not sent yet, the pharmacist can issue a token (numbered per hospital per day); the patient sees it in the portal.
   While preparing, the app shows the patient's allergies (all hospitals), fills the course quantity when the doctor
   left it out and the wording is clear (never for "when required", mg or ml doses), warns about the same medicine
   collected in the last 30 days, offers other brands with the same generic, strength and form when stock is short,
   and prints a label per medicine. A medicine matching a recorded allergy is refused until the pharmacist confirms it
   was checked with the doctor (audited). Hand-over in the app asks for the identity and counselling checks (audited).
3. For each line the pharmacist chooses a catalogue medicine (suggestions match name and strength) and a
   quantity, or gives none with a note. Stock is reserved first-expiry-first-out; expired batches are never
   used. Lines end READY, SHORT (part), UNAVAILABLE (no stock) or SKIPPED. Re-preparing releases the old hold.
4. *Hand over* writes DISPENSE ledger rows from the reservation. If a reserved batch expired meanwhile, the
   hand-over is refused and the token must be prepared again. A token can be cancelled before hand-over,
   which releases the stock.

## W18 Stock control ✅
Goods receipt (supplier, batches, expiry, cost) → stock; adjustments with a reason; transfers between
warehouses or hospitals need a second person to approve, leave on dispatch and arrive on receipt by the
receiving hospital; reconciliation compares balances to the ledger. Low-stock and expiry lists come from live stock.

**Expiry.** *Medicine expiry* lists batches on hand by expiry date. Every hour from 8 am hospital time the
`stock-expiry` job emails people with `inventory.read` (pharmacist, stores, hospital admin) about batches that
reached 90 days, 30 days or expiry; each person hears about each batch and stage once (`stock_expiry_alerts`),
and a failed send is retried. Addresses ending in `.local` (demo accounts) are skipped. Expired stock is removed
by someone with `inventory.manage`, as a WRITE_OFF ledger row.

## W19 Billing and payments ✅
1. Billing staff pick the patient and the visit; the invoice pulls every unbilled charge: the doctor's
   consultation fee, ordered lab tests and scans (price at ordering) and dispensed medicine batches (batch price
   plus GST). Catalogue services can be added. Each source can be on only one live invoice.
2. Discounts need `billing.discount.approve` and a reason. Finalizing freezes the invoice.
3. Payments: cash needs an open counter; card/UPI/bank need a reference and are recorded, not verified —
   no gateway is connected. Every payment has an idempotency key; repeats return the first receipt.
4. Refunds need a reason and cannot exceed the payment. A finalized invoice can be cancelled only after
   everything is refunded; its charges become billable again.
5. Investigations are never blocked by unpaid bills.
6. The cashier closes the counter with counted cash; the difference is recorded. The daily report
   adds up payments and refunds by method from the rows themselves.

## W20 Inpatient admission, nursing and discharge ✅
1. A doctor (or the admission desk, naming the attending doctor) requests admission with a reason. One open
   admission per patient.
2. Admission staff admit to an AVAILABLE bed. This opens an IPD visit (no OPD token) and a bed stay with the
   ward's daily rate copied. Two admissions racing for one bed: one succeeds, the other gets BED_NOT_AVAILABLE.
3. Transfers close the current stay and open a new one; the old bed goes to CLEANING until ward staff mark it clean.
4. Nurses are assigned; only an assigned nurse or the attending doctor sees and writes the chart (break-glass is
   audited). Observations, notes and handovers are append-only.
5. The attending doctor charts medicines with dose times (or as-needed). Each scheduled dose is recorded once:
   given, withheld or missed, with a reason for the last two and the recording nurse.
6. Discharge: the attending doctor writes and signs the summary (frozen once signed), optionally releasing it to
   the patient, then approves discharge. Admission staff discharge: the bed goes to cleaning, nurse assignments
   end, medication orders stop, the visit completes. Outstanding bills are shown, never blocking.
7. Billing adds a BED line per ended stay: days = ceil(hours / 24), minimum 1, at the copied rate.

## W21 Patient notifications and live updates ✅
1. A domain change (booking, check-in, report release, medicine ready, payment, admission, discharge…)
   writes a `TransactionalOutbox` row in the same transaction. If the transaction rolls back, nothing is sent.
2. The relay claims rows (`FOR UPDATE SKIP LOCKED`), works out the patient, and creates one `Notification`
   per (event, patient) — `dedupeKey` makes it idempotent, so a replayed event never notifies twice.
   Walk-in bookings do not notify (the patient is at the desk).
3. Channels: PORTAL always (marked sent at once); EMAIL if an address exists and the patient has not
   turned it off; SMS/WhatsApp only for short events and with the patient's consent; reminder calls only
   with consent and when the hospital turned them on. Preference and consent are checked again at send time.
4. Wording comes from the hospital's template, else the platform's, else the built-in default. Templates
   can use only non-clinical placeholders; every message points to the signed-in portal.
5. Each delivery retries after 1, 5, 30 and 120 minutes, then becomes FAILED; an admin can retry it.
   A channel with no provider is recorded SKIPPED with the reason. Nothing is reported sent that was not.
6. Reminders: a job every 15 minutes queues `appointment.reminder` for appointments 24 hours away and
   `followup.reminder` for follow-ups due tomorrow (each once).
7. Live updates: after publishing, the relay pushes `{id, type, topic, entity, entityId, at}` to the
   room `h:{hospital}:{topic}` (staff who may read that topic) and pings `p:{patient}`. Screens re-read
   through the API; after a reconnect they fetch `GET /live/events?after=<cursor>`.

## W22 AI telephone receptionist (HMS side) ✅ — phone line not connected
1. The voice bridge starts a call (`POST /voice/bridge/calls`); the HMS refuses if the hospital turned
   the receptionist off and returns the greeting that says it is an AI.
2. Every caller utterance goes to `/screen` first. Emergency words → scripted message with the emergency
   number, transfer, outcome EMERGENCY_ESCALATED; the call accepts no more tools.
3. Identify: `find_patient` with phone and date of birth. New caller: `register_patient` after spoken
   consent; a possible duplicate hands the call to staff.
4. Book: search department/doctor → `get_available_slots` → read back → `create_appointment` with
   `callerConfirmed: true`. "Booked" is said only when the tool returns `booked: true` and a number.
5. Reschedule/cancel only the identified caller's own appointments, again with confirmation.
6. Hand-over to the reception number for: caller request, repeated misunderstanding, failed booking,
   complaint, account help, exception, emergency.
7. End: the outcome is derived from what happened; transcripts/recordings kept only with consent and
   deleted after the retention period.

## W23 Hospital dashboard ✅
1. A user with `reports.read` opens Dashboard; the default range is the last 30 local days.
2. Every figure is a query on the hospital's own records for the range (hospital time zone):
   appointments by status and channel (a rescheduled appointment is not counted twice), consultations,
   patients registered and seen, money collected/refunded/invoiced/outstanding, pharmacy sales and stock
   alerts, lab and imaging turnaround (median and average, from order to release/verification), beds,
   admissions, discharges, length of stay, AI receptionist outcomes, and a day-by-day series.
3. A department filter narrows what is recorded per department and lists what it cannot narrow.
4. Empty ranges show zeros and "—", never estimates.

## W24 Lumio support access ✅
1. A Lumio support engineer requests access to one hospital: reason, non-clinical permissions, 15–480 minutes.
2. The hospital admin reviews it under "Lumio support access": approve (narrow or shorten), or reject with a reason.
3. While active, the hospital appears in the engineer's app as "Lumio support (time-limited)" with only the granted screens.
4. Every request through the grant is audited. Either side can end it early; it ends by itself at the end time.

## W25 Platform administration ✅
Platform overview (counts per hospital, usage, AI cost, message delivery, errors, background work — no
patient data), platform accounts (disable/enable with reason; sessions end at once), hospitals
(activate/suspend), and support access requests.

## New-patient questions

Reception asks them in the *Health* step of registration, or the patient answers at `/patient/health`; every question may be skipped.
They are the patient's word, not a clinical record: the doctor sees them under *Told by the patient*, can update them, and records a
reported allergy with one click. Until then a reported allergy still stops a matching prescription (the doctor changes it or gives a
reason) and warns the pharmacist. Reception cannot read the answers after registering. Changes are audited without the answers.
