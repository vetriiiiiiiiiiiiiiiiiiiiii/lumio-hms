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

## W5 Staff onboarding ✅
Hospital admin → `POST /hospitals/:id/staff` with roles → User(type STAFF) + Staff +
UserHospitalAccess + UserRole(hospital-scoped) in one transaction. The role-escalation check runs
first. The staff member then sets a password through the reset flow (invitation email).

## W6 Hospital lifecycle ✅
Platform admin creates an organization and its hospitals, and can suspend or activate a hospital.
A suspended hospital rejects all hospital-scoped operational requests.

## W7–W20 ⏳
Appointment booking (all channels, one engine), check-in & queue, OPD consultation, lab, radiology,
pharmacy & FEFO dispensing, billing & payments, IPD & nursing, notifications, AI voice booking,
patient timeline. Each is specified in the master product brief §9–§19 and gets a detailed
section here when its phase starts.
