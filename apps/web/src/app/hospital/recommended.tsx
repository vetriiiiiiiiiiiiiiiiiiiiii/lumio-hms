'use client';

import { useEffect, useState } from 'react';
import { DOWNLOADS } from '@/lib/downloads';

/** Highlights the installer for the visitor's operating system. */
export function RecommendedPlatform() {
  const [platform, setPlatform] = useState<(typeof DOWNLOADS)[number] | null>(null);
  useEffect(() => {
    const ua = navigator.userAgent;
    const id = /Android/i.test(ua) ? 'android' : /Mac OS X|Macintosh/i.test(ua) && !/iPhone|iPad/i.test(ua) ? 'mac' : /Windows/i.test(ua) ? 'windows' : null;
    setPlatform(DOWNLOADS.find((d) => d.id === id) ?? null);
  }, []);
  if (!platform) return null;
  return (
    <div className="mt-6 flex flex-col items-start gap-3 rounded-lg border border-primary/30 bg-primary-subtle p-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-navy">
        You seem to be on <strong>{platform.title}</strong>.
      </p>
      <a href={platform.href} className="btn-primary" download>
        Download for {platform.title}
      </a>
    </div>
  );
}
