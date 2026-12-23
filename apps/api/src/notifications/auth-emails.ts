import type { EmailMessage } from './email.provider';

/**
 * Account emails. They carry a link only — never medical information.
 * HTML is minimal and inline-styled for client compatibility.
 */
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function layout(title: string, body: string, actionUrl: string, actionLabel: string, footer = 'If you did not request this, you can ignore this email.'): string {
  return `<!doctype html><html><body style="margin:0;background:#F5F7F8;font-family:Inter,Segoe UI,Arial,sans-serif;color:#18252E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #E3E9EC;border-radius:8px">
<tr><td style="padding:20px 28px;border-bottom:1px solid #E3E9EC;font-weight:600;color:#172B3A">Lumio HMS</td></tr>
<tr><td style="padding:28px">
<h1 style="font-size:18px;margin:0 0 12px">${escape(title)}</h1>
<p style="font-size:14px;line-height:1.6;color:#18252E;margin:0 0 20px">${body}</p>
<a href="${escape(actionUrl)}" style="display:inline-block;background:#087F68;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px;font-weight:600">${escape(actionLabel)}</a>
<p style="font-size:12px;color:#687782;margin:24px 0 0">${escape(footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
}

export function passwordResetEmail(to: string, name: string, url: string, expiresMinutes: number): EmailMessage {
  return {
    to,
    template: 'password_reset',
    subject: 'Reset your Lumio HMS password',
    html: layout('Reset your password', `Hello ${escape(name)}, use the button below to set a new password. The link expires in ${expiresMinutes} minutes and can be used once.`, url, 'Reset password'),
    text: `Hello ${name}, reset your Lumio HMS password: ${url} (expires in ${expiresMinutes} minutes).`,
  };
}

export function staffInvitationEmail(to: string, name: string, hospitalName: string, url: string, expiresHours: number): EmailMessage {
  return {
    to,
    template: 'staff_invitation',
    subject: `You have been added to ${hospitalName} on Lumio HMS`,
    html: layout('Set up your account', `Hello ${escape(name)}, an administrator at ${escape(hospitalName)} created your Lumio HMS account. Set your password to get started. The link expires in ${expiresHours} hours.`, url, 'Set password'),
    text: `Hello ${name}, set your Lumio HMS password for ${hospitalName}: ${url} (expires in ${expiresHours} hours).`,
  };
}

export function staffAccessAddedEmail(to: string, name: string, hospitalName: string, url: string): EmailMessage {
  return {
    to,
    template: 'staff_access_added',
    subject: `You now have staff access at ${hospitalName} on Lumio HMS`,
    html: layout('Staff access added', `Hello ${escape(name)}, an administrator at ${escape(hospitalName)} gave your existing Lumio account staff access. Sign in to the Lumio HMS hospital app with your usual email and password. If you did not expect this, contact the hospital.`, url, 'Open Lumio HMS'),
    text: `Hello ${name}, an administrator at ${hospitalName} gave your existing Lumio account staff access. Sign in to the Lumio HMS hospital app with your usual email and password: ${url}. If you did not expect this, contact the hospital.`,
  };
}

export function emailVerificationEmail(to: string, name: string, url: string): EmailMessage {
  return {
    to,
    template: 'email_verification',
    subject: 'Verify your email for Lumio HMS',
    html: layout('Verify your email', `Hello ${escape(name)}, please confirm this email address for your Lumio patient account.`, url, 'Verify email'),
    text: `Hello ${name}, verify your email for Lumio HMS: ${url}`,
  };
}

export function mfaResetEmail(to: string, name: string, url: string): EmailMessage {
  return {
    to,
    template: 'mfa_reset',
    subject: 'Your Lumio HMS two-factor sign-in was reset',
    html: layout('Two-factor sign-in was reset', `Hello ${escape(name)}, an administrator reset two-factor sign-in on your account and signed you out everywhere. Next time you sign in you will be asked to set it up again with your authenticator app. If you did not ask for this, tell your administrator straight away.`, url, 'Open Lumio HMS'),
    text: `Hello ${name}, an administrator reset two-factor sign-in on your Lumio HMS account and signed you out everywhere. You will set it up again at your next sign-in. If you did not ask for this, tell your administrator straight away. ${url}`,
  };
}

export interface ExpiringBatch { medicine: { label: string; unit: string }; batchNumber: string; expiryDate: string; daysLeft: number; stage: string; quantity: number }

/** Stock only: no patient appears in it. */
export function stockExpiryEmail(to: string, name: string, hospitalName: string, batches: ExpiringBatch[], url: string): EmailMessage {
  const groups: Array<[string, string]> = [['EXPIRED', 'Expired: remove from the shelf'], ['DAYS_30', 'Expires within 30 days'], ['DAYS_90', 'Expires within 90 days']];
  const MAX = 50;
  const shown = batches.slice(0, MAX);
  const more = batches.length - shown.length;
  const line = (b: ExpiringBatch) => `${b.medicine.label}, batch ${b.batchNumber}, expiry ${b.expiryDate}, ${b.quantity} in stock (${b.medicine.unit})`;
  const parts = groups.map(([k, title]) => ({ title, rows: shown.filter((b) => b.stage === k) })).filter((g) => g.rows.length);
  const expired = batches.filter((b) => b.stage === 'EXPIRED').length;
  const rest = more > 0 ? `And ${more} more in the app.` : '';
  return {
    to,
    template: 'stock_expiry',
    subject: expired ? `${expired} expired medicine ${expired === 1 ? 'batch' : 'batches'} in stock at ${hospitalName}` : `Medicines expiring soon at ${hospitalName}`,
    html: layout(
      'Medicine expiry',
      `Hello ${escape(name)}, these batches at ${escape(hospitalName)} need attention.${parts.map((g) => `<br><br><b>${escape(g.title)}</b>${g.rows.map((b) => `<br>${escape(line(b))}`).join('')}`).join('')}${rest ? `<br><br>${rest}` : ''}`,
      url,
      'Open Lumio HMS',
      'You get this because your role can see this hospital\'s stock.',
    ),
    text: `Hello ${name}, these batches at ${hospitalName} need attention.\n\n${parts.map((g) => `${g.title}\n${g.rows.map((b) => `- ${line(b)}`).join('\n')}`).join('\n\n')}\n\n${rest ? `${rest}\n\n` : ''}Open Lumio HMS, Medicine expiry: ${url}`,
  };
}
