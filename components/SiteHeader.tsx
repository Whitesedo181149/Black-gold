'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, X, User, Shield } from 'lucide-react';
import { usePlatform } from './PlatformProvider';
import { DEFAULT_LOGO_URL } from '@/lib/default-cms';

export function SiteHeader() {
  const pathname = usePathname();
  const { user, publicUser, isAdmin, settings, openAuthModal } = usePlatform();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navLinks = [
    { href: '/', label: 'Home' },
    { href: '/#draws', label: 'Draws' },
    { href: '/results', label: 'Results' },
    { href: '/about', label: 'About' },
    { href: '/contact', label: 'Contact' },
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-[#d4af37]/20 bg-[#08080a]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-4 py-3 sm:px-6 lg:px-8">
        {/* Zone 1: Brand Emblem + Single-line Wordmark */}
        <Link
          href="/"
          className="flex shrink-0 items-center gap-3 whitespace-nowrap"
        >
          <img
            src={settings.logoUrl || DEFAULT_LOGO_URL}
            alt="BLACK GOLD Logo"
            className="h-10 w-10 rounded-full border border-[#d4af37]/60 object-cover shadow-[0_0_16px_rgba(212,175,55,0.28)]"
          />
          <span className="font-display gold-metallic-text text-lg font-bold tracking-wider whitespace-nowrap shrink-0">
            {settings.siteName || 'BLACK GOLD'}
          </span>
        </Link>

        {/* Zone 2: 5 Clean Single-Line Nav Links */}
        <nav className="hidden items-center gap-7 md:flex">
          {navLinks.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`whitespace-nowrap shrink-0 text-sm font-medium transition-colors ${
                  active
                    ? 'text-[#f3d27a] underline decoration-[#d4af37]/70 underline-offset-8'
                    : 'text-[#d4d0c8] hover:text-[#f3d27a]'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action / User Profile Icon */}
        <div className="flex shrink-0 items-center gap-3">
          {user ? (
            <div className="flex items-center gap-2.5">
              {isAdmin && (
                <Link
                  href="/admin"
                  className="hidden items-center gap-1.5 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-2 text-xs font-semibold text-[#f3d27a] transition-colors hover:bg-[#d4af37]/20 sm:inline-flex whitespace-nowrap shrink-0"
                >
                  <Shield className="h-3.5 w-3.5" />
                  <span>Admin Panel</span>
                </Link>
              )}
              <Link
                href="/dashboard"
                aria-label="Open User Dashboard"
                className="flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-[#f3f1eb] transition-colors hover:border-[#d4af37]/60 hover:text-[#f3d27a] whitespace-nowrap shrink-0"
              >
                {publicUser?.photoUrl ? (
                  <img
                    src={publicUser.photoUrl}
                    alt={publicUser.displayName}
                    className="h-6 w-6 rounded-full border border-[#d4af37]/60 object-cover"
                  />
                ) : (
                  <User className="h-4 w-4 text-[#e6c25a]" />
                )}
                <span className="max-w-[110px] truncate">
                  {publicUser?.displayName || 'Dashboard'}
                </span>
              </Link>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => openAuthModal('signin')}
              className="gold-cta-btn rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              Sign In
            </button>
          )}

          <button
            type="button"
            aria-label="Toggle navigation menu"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 text-[#d4d0c8] hover:border-[#d4af37]/50 hover:text-white md:hidden"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Responsive Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="border-t border-white/10 bg-[#0b0b0e]/95 px-4 py-4 md:hidden">
          <div className="flex flex-col gap-3">
            {navLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className="rounded-lg px-3 py-2.5 text-sm font-medium text-[#e7e4dc] hover:bg-white/5 hover:text-[#f3d27a]"
              >
                {item.label}
              </Link>
            ))}
            {user && (
              <Link
                href="/dashboard"
                onClick={() => setMobileOpen(false)}
                className="rounded-lg px-3 py-2.5 text-sm font-medium text-[#f3d27a] hover:bg-white/5"
              >
                User Dashboard
              </Link>
            )}
            {isAdmin && (
              <Link
                href="/admin"
                onClick={() => setMobileOpen(false)}
                className="rounded-lg px-3 py-2.5 text-sm font-medium text-[#f3d27a] hover:bg-white/5"
              >
                Super Admin Panel
              </Link>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
