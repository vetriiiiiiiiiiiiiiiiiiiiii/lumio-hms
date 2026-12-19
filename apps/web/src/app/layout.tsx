import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Lumio HMS', template: '%s · Lumio HMS' },
  description: 'Lumio HMS — patient portal and hospital software by Lumio Digital Enterprises.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: '#087F68', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
