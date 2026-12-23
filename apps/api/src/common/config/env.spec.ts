import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './env';

/** The production settings file as setup-server.sh writes it: placeholders filled, everything else as shipped. */
function productionFile(): Record<string, string> {
  const text = readFileSync(join(__dirname, '../../../../../infrastructure/deploy/env.production.example'), 'utf8')
    .replace('__DB_PASSWORD__', 'a'.repeat(48))
    .replace(/^JWT_ACCESS_SECRET=.*$/m, `JWT_ACCESS_SECRET=${'b'.repeat(64)}`)
    .replace(/^JWT_MFA_CHALLENGE_SECRET=.*$/m, `JWT_MFA_CHALLENGE_SECRET=${'c'.repeat(64)}`)
    .replace(/^FIELD_ENCRYPTION_KEY=.*$/m, `FIELD_ENCRYPTION_KEY=${Buffer.alloc(32, 7).toString('base64')}`);
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!.replace(/^"(.*)"$/, '$1');
  }
  return out;
}

describe('production settings file', () => {
  it('loads as shipped, with blank optional settings treated as unset', () => {
    const c = loadConfig(productionFile());
    expect(c.NODE_ENV).toBe('production');
    expect(c.VOICE_BRIDGE_TOKEN).toBeUndefined();
    expect(c.DATABASE_URL).toContain('postgresql://lumio_hms:');
  });

  it('requires two-factor for admins unless it is switched off explicitly', () => {
    const { ENFORCE_PRIVILEGED_MFA: _shipped, ...unset } = productionFile();
    expect(loadConfig(productionFile()).ENFORCE_PRIVILEGED_MFA).toBe(true);
    expect(loadConfig(unset).ENFORCE_PRIVILEGED_MFA).toBe(true);
    expect(loadConfig({ ...unset, ENFORCE_PRIVILEGED_MFA: 'false' }).ENFORCE_PRIVILEGED_MFA).toBe(false);
  });

  it('still refuses a voice bridge token that is too short', () => {
    expect(() => loadConfig({ ...productionFile(), VOICE_BRIDGE_TOKEN: 'short' })).toThrow(/VOICE_BRIDGE_TOKEN/);
  });
});
