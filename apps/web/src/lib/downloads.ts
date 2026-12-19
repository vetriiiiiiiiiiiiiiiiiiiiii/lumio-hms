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
    note: 'The prototype is not notarized by Apple yet. After dragging it to Applications, right-click the app → Open, or allow it in System Settings → Privacy & Security.',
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
