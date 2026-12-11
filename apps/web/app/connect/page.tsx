import type { Metadata } from 'next';
import Connect from '@/components/Connect';

export const metadata: Metadata = { title: 'Connect your agent — Noxium Vault' };

export default function Page() {
  return <Connect />;
}
