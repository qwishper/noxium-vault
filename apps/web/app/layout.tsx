import type { Metadata } from 'next';
import { Newsreader, JetBrains_Mono, Inter_Tight } from 'next/font/google';
import './globals.css';

const serif = Newsreader({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-serif' });
const mono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono' });
const sans = Inter_Tight({ subsets: ['latin'], weight: ['300', '400', '500', '600'], variable: '--font-sans' });

export const metadata: Metadata = {
  title: 'Noxium Vault — quantum-safe vault for AI agents',
  description: 'Offline post-quantum vault with scoped MCP agents and guardian evacuation on Robinhood Chain.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${serif.variable} ${mono.variable} ${sans.variable}`}>
      <body>{children}</body>
    </html>
  );
}
