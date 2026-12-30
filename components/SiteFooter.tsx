'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePlatform } from './PlatformProvider';
import { DEFAULT_LOGO_URL } from '@/lib/default-cms';

export function SiteFooter() {
  const { settings } = usePlatform();
  const [year, setYear] = useState(2026);

  useEffect(() => {
    const timer = setTimeout(() => {
      setYear(new Date().getUTCFullYear());
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  return (
    <footer className="relative z-10 mt-auto border-t border-[#d4af37]/20 bg-[#060608]/95 backdrop-blur-xl">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-4 md:gap-10">
          <div className="col-span-2">
            <div className="flex items-center gap-3">
              <img
                src={settings.logoUrl || DEFAULT_LOGO_URL}
                alt="BLACK GOLD Logo"
                className="h-11 w-11 rounded-full border border-[#d4af37]/50 object-cover"
              />
              <div>
                <p className="font-display gold-metallic-text text-lg font-bold tracking-wider">
                  {settings.siteName}
                </p>
                <p className="text-xs text-[#a8a49c]">{settings.tagline}</p>
              </div>
            </div>
            <p className="mt-4 max-w-xl text-xs leading-relaxed text-[#a8a49c]">
              {settings.footerNote}
            </p>
            <div className="mt-4 space-y-1 break-words text-xs text-[#8d8980]">
              <p>{settings.contactAddress}</p>
              <p>{settings.contactEmail}</p>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-[#f3f1eb]">Platform</h3>
            <ul className="mt-3 space-y-2.5 text-xs text-[#a8a49c]">
              <li>
                <Link href="/" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Homepage
                </Link>
              </li>
              <li>
                <Link href="/results" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Draw Results
                </Link>
              </li>
              <li>
                <Link href="/dashboard" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  User Dashboard
                </Link>
              </li>
              <li>
                <Link href="/about" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  About Us
                </Link>
              </li>
              <li>
                <Link href="/contact" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Contact & Support
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-[#f3f1eb]">Legal & Governance</h3>
            <ul className="mt-3 space-y-2.5 text-xs text-[#a8a49c]">
              <li>
                <Link href="/privacy-policy" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link href="/terms" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Terms & Conditions
                </Link>
              </li>
              <li>
                <Link href="/cookie-policy" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Cookie Policy
                </Link>
              </li>
              <li>
                <Link href="/data-retention-policy" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Data Retention Policy
                </Link>
              </li>
              <li>
                <Link href="/account-deletion-policy" className="inline-block py-0.5 hover:text-[#f3d27a]">
                  Account Deletion Policy
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-start justify-between gap-4 border-t border-white/10 pt-6 text-xs text-[#8d8980] sm:flex-row sm:items-center">
          <p>
            © {year} {settings.siteName}. All rights reserved.
          </p>
          <p>18+ Adults Only · Voluntary Participation · No Compulsion</p>
        </div>
      </div>
    </footer>
  );
}
