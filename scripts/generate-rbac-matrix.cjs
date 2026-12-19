// Regenerates docs/RBAC_MATRIX.md (role/permission tables) from @lumio/permissions.
// Usage: pnpm --filter @lumio/permissions build && node scripts/generate-rbac-matrix.cjs
const fs = require('node:fs');
const path = require('node:path');
const { SYSTEM_ROLES, PERMISSION_DEFINITIONS } = require('../packages/permissions/dist');

const ABBR = { LUMIO_SUPER_ADMIN: 'SA', ORGANIZATION_ADMIN: 'OA', HOSPITAL_ADMIN: 'HA', RECEPTIONIST: 'REC', DOCTOR: 'DOC', LAB_TECHNICIAN: 'LAB', LAB_VERIFIER: 'LBV', RADIOLOGY_STAFF: 'RAD', RADIOLOGIST: 'RDG', BILLING_STAFF: 'BIL', PHARMACIST: 'PHA', INVENTORY_MANAGER: 'INV', NURSE: 'NUR', PATIENT: 'PAT' };
const abbr = (code) => ABBR[code] ?? code;

const file = path.join(__dirname, '../docs/RBAC_MATRIX.md');
const existing = fs.readFileSync(file, 'utf8');
const rulesStart = existing.indexOf('\n## Resolution rules');
if (rulesStart < 0) throw new Error('RBAC_MATRIX.md: "## Resolution rules" section not found');

let out = '# Lumio HMS — RBAC Matrix\n\n> Generated from `packages/permissions` (the source of truth) by `scripts/generate-rbac-matrix.cjs`.\n> Do not edit the tables by hand.\n\n## Roles\n\n| Abbr | Role | Scope | MFA required | Description |\n|---|---|---|---|---|\n';
for (const r of SYSTEM_ROLES) out += `| ${abbr(r.code)} | ${r.name} (\`${r.code}\`) | ${r.scope} | ${r.requiresMfa ? 'Yes' : 'No'} | ${r.description} |\n`;
out += `\n## Permission matrix\n\n| Permission | Scope | Sensitive | ${SYSTEM_ROLES.map((r) => abbr(r.code)).join(' | ')} |\n|---|---|---|${SYSTEM_ROLES.map(() => ':-:').join('|')}|\n`;
for (const p of PERMISSION_DEFINITIONS) {
  out += `| \`${p.code}\` — ${p.description} | ${p.scope} | ${p.sensitive ? '●' : ''} | ${SYSTEM_ROLES.map((r) => (r.permissions.includes(p.code) ? '✓' : '')).join(' | ')} |\n`;
}
fs.writeFileSync(file, out + existing.slice(rulesStart));
console.log('docs/RBAC_MATRIX.md regenerated');
