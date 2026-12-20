declare const __APP_VERSION__: string;
interface Window {
  /** Present only inside the desktop app (see electron/preload.ts). */
  lumioHost?: {
    kind: 'desktop';
    platform: string;
    print?: () => Promise<boolean>;
    savePdf?: (suggestedName: string) => Promise<boolean>;
    checkForUpdate?: () => Promise<{ version: string; releaseUrl: string } | null>;
    openRelease?: () => Promise<void>;
    onUpdateReady?: (cb: (version: string) => void) => void;
    installUpdate?: () => Promise<boolean>;
  };
}
