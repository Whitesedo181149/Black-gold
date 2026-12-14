'use client';

import Link from 'next/link';
import { usePlatform } from './PlatformProvider';
import { DEFAULT_LOGO_URL } from '@/lib/default-cms';

export function SiteFooter() {
  const { settings } = usePlatform();

  return (
    <footer className="relative z-10 mt-auto border-t border-[#d4af37]/20 bg-[#060608]/95 backdrop-blur-xl">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-4">
          <div className="md:col-span-2">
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
            <div className="mt-4 space-y-1 text-xs text-[#8d8980]">
              <p>{settings.contactAddress}</p>
              <p>
                {settings.contactEmail} · {settings.contactPhone}
              </p>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-[#f3f1eb]">Platform</h3>
            <ul className="mt-3 space-y-2 text-xs text-[#a8a49c]">
              <li>
                <Link href="/" className="hover:text-[#f3d27a]">
                  Homepage
                </Link>
              </li>
              <li>
                <Link href="/results" className="hover:text-[#f3d27a]">
                  Draw Results
                </Link>
              </li>
              <li>
                <Link href="/dashboard" className="hover:text-[#f3d27a]">
                  User Dashboard
                </Link>
              </li>
              <li>
                <Link href="/about" className="hover:text-[#f3d27a]">
                  About Us
                </Link>
              </li>
              <li>
                <Link href="/contact" className="hover:text-[#f3d27a]">
                  Contact & Support
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-[#f3f1eb]">Legal & Governance</h3>
            <ul className="mt-3 space-y-2 text-xs text-[#a8a49c]">
              <li>
                <Link href="/privacy-policy" className="hover:text-[#f3d27a]">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link href="/terms" className="hover:text-[#f3d27a]">
                  Terms & Conditions
                </Link>
              </li>
              <li>
                <Link href="/cookie-policy" className="hover:text-[#f3d27a]">
                  Cookie Policy
                </Link>
              </li>
              <li>
                <Link href="/data-retention-policy" className="hover:text-[#f3d27a]">
                  Data Retention Policy
                </Link>
              </li>
              <li>
                <Link href="/account-deletion-policy" className="hover:text-[#f3d27a]">
                  Account Deletion Policy
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-start justify-between gap-4 border-t border-white/10 pt-6 text-xs text-[#8d8980] sm:flex-row sm:items-center">
          <p>
            © {new Date().getUTCFullYear()} {settings.siteName}. All rights reserved.
          </p>
          <p>18+ Adults Only · Voluntary Participation · No Compulsion</p>
        </div>
      </div>
    </footer>
  );
}
