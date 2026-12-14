import type { Metadata } from 'next';
import { Cinzel, Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { PlatformProvider } from '@/components/PlatformProvider';
import { CoalBackground } from '@/components/CoalBackground';

const cinzel = Cinzel({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-display',
  display: 'swap',
});

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-body',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'BLACK GOLD — Your Luck. Your Moment. Your Reward.',
  description:
    'BLACK GOLD is an 18+ lottery-style draw platform featuring verified member access, unique numbered tickets, automated draw locks, and verifiable three-winner results.',
  openGraph: {
    title: 'BLACK GOLD — Your Luck. Your Moment. Your Reward.',
    description:
      '18+ lottery-style draw platform with verified access, unique numbered tickets, and transparent winner announcements.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'BLACK GOLD — 18+ Lottery-Style Draw Platform',
    description:
      '18+ adult-only lottery-style draw platform with voluntary participation and transparent winner selection.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${cinzel.variable} ${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body suppressHydrationWarning className="min-h-screen bg-[#08080a] text-[#f3f1eb] antialiased">
        <PlatformProvider>
          <CoalBackground />
          <div className="relative z-10 flex min-h-screen flex-col">{children}</div>
        </PlatformProvider>
      </body>
    </html>
  );
}
