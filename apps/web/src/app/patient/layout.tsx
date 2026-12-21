import type { Metadata } from 'next';
import { SiteFooter } from '@/components/brand';
import { ProfileBar } from '@/components/profile-bar';

export const metadata: Metadata = { title: 'Patient portal' };

export default function PatientLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <ProfileBar />
      {children}
      <SiteFooter />
    </div>
  );
}
