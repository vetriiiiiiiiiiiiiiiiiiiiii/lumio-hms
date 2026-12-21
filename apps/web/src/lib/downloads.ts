/** Hospital app installers are published as GitHub Release assets by .github/workflows/release.yml. */
export const RELEASES_REPO = process.env.NEXT_PUBLIC_RELEASES_REPO ?? 'vetriiiiiiiiiiiiiiiiiiiiii/lumio-hms';
const latest = (asset: string) => `https://github.com/${RELEASES_REPO}/releases/latest/download/${asset}`;

export const DOWNLOADS = [
  {
    id: 'windows',
    title: 'Windows',
    subtitle: 'Windows 10 and 11 (64-bit)',
    file: 'Lumio-HMS-Setup.exe',
    href: latest('Lumio-HMS-Setup.exe'),
    format: '.exe installer',
    note: 'Windows may show "Windows protected your PC" because this prototype is not code-signed yet. Choose More info → Run anyway.',
  },
  {
    id: 'mac',
    title: 'macOS',
    subtitle: 'Apple silicon and Intel, macOS 12 or later',
    file: 'Lumio-HMS.dmg',
    href: latest('Lumio-HMS.dmg'),
    format: '.dmg disk image',
    note: 'Not notarized by Apple yet, so macOS blocks it the first time. Drag it to Applications and open it once, then go to System Settings → Privacy & Security, scroll down and click Open Anyway. If macOS says the app is damaged, run this in Terminal: xattr -cr "/Applications/Lumio HMS.app"',
  },
  {
    id: 'android',
    title: 'Android',
    subtitle: 'Android 8.0 or later, phones and tablets',
    file: 'Lumio-HMS.apk',
    href: latest('Lumio-HMS.apk'),
    format: '.apk package',
    note: 'Not on Google Play yet. Allow your browser to install unknown apps when Android asks.',
  },
] as const;

export const RELEASES_PAGE = `https://github.com/${RELEASES_REPO}/releases/latest`;
