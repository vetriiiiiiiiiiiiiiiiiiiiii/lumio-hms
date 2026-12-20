// Installer build configuration. The release workflow sets LUMIO_SIGN_MAC / LUMIO_SIGN_WIN to 1
// only when the matching signing secrets exist; otherwise the builds are unsigned prototypes.
//   macOS signed:   CSC_LINK + CSC_KEY_PASSWORD (Developer ID Application .p12), and for notarization
//                   APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID
//   Windows signed: CSC_LINK + CSC_KEY_PASSWORD (OV/EV code-signing .pfx)
// A signed build gets "lumioSigned": true in its package.json, which turns on silent updates.
const signMac = process.env.LUMIO_SIGN_MAC === '1';
const signWin = process.env.LUMIO_SIGN_WIN === '1';

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'store.lumiodigital.hms',
  productName: 'Lumio HMS',
  copyright: '© Lumio Digital Enterprises',
  directories: { output: 'release', buildResources: 'build' },
  files: ['dist/**', 'dist-electron/**', 'package.json'],
  asar: true,
  extraMetadata: { lumioSigned: signMac || signWin },
  // Writes latest.yml / latest-mac.yml next to the installers (uploaded by the release workflow);
  // electron-updater reads them from the GitHub release. --publish never: nothing is uploaded here.
  publish: [{ provider: 'github', owner: 'vetriiiiiiiiiiiiiiiiiiiiii', repo: 'lumio-hms', releaseType: 'release' }],
  mac: signMac
    ? {
        category: 'public.app-category.medical',
        // The zip is what the updater downloads; the dmg is for first installs.
        target: [{ target: 'dmg' }, { target: 'zip' }],
        artifactName: 'Lumio-HMS.${ext}',
        hardenedRuntime: true,
        gatekeeperAssess: false,
        entitlements: 'build/entitlements.mac.plist',
        entitlementsInherit: 'build/entitlements.mac.plist',
        notarize: true,
      }
    : {
        category: 'public.app-category.medical',
        target: [{ target: 'dmg' }],
        artifactName: 'Lumio-HMS.${ext}',
        identity: '-', // ad-hoc: runs after "Open Anyway", cannot auto-update
        hardenedRuntime: false,
        notarize: false,
      },
  dmg: { title: 'Lumio HMS' },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    artifactName: 'Lumio-HMS-Setup.${ext}',
    signAndEditExecutable: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    shortcutName: 'Lumio HMS',
  },
};
