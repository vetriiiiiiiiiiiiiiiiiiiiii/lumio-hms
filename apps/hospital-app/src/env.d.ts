declare const __APP_VERSION__: string;
/** True in the browser build served by the website at /app/ (vite build --mode web). */
declare const __WEB_APP__: boolean;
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
