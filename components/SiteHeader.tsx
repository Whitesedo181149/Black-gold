'use client';

import { useState, type MouseEvent } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Menu, X, User } from 'lucide-react';
import { usePlatform } from './PlatformProvider';
import { DEFAULT_LOGO_URL } from '@/lib/default-cms';

// Module-level tap tracker so rapid logo clicks persist even if click 1 triggers navigation to "/"
let logoTapCount = 0;
let lastLogoTapAt = 0;
const LOGO_TAP_WINDOW_MS = 2000;
const REQUIRED_ADMIN_TAPS = 5;

export function SiteHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, publicUser, settings, openAuthModal } = usePlatform();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogoClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const now = Date.now();
    if (now - lastLogoTapAt > LOGO_TAP_WINDOW_MS) {
      logoTapCount = 0;
    }

    logoTapCount += 1;
    lastLogoTapAt = now;

    if (logoTapCount >= REQUIRED_ADMIN_TAPS) {
      event.preventDefault();
      logoTapCount = 0;
      lastLogoTapAt = 0;
      setMobileOpen(false);
      router.push('/admin');
    }
  };

  const navLinks = [
    { href: '/', label: 'Home' },
    { href: '/#draws', label: 'Draws' },
    { href: '/results', label: 'Results' },
    { href: '/about', label: 'About' },
    { href: '/contact', label: 'Contact' },
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-[#d4af37]/20 bg-[#08080a]/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3.5 py-2.5 sm:gap-6 sm:px-6 sm:py-3 lg:gap-8 lg:px-8">
        {/* Zone 1: Brand Emblem + Single-line Wordmark (5 rapid clicks open Admin Login) */}
        <Link
          href="/"
          onClick={handleLogoClick}
          className="flex min-h-[44px] min-w-0 shrink-0 select-none items-center gap-2.5 whitespace-nowrap sm:gap-3"
        >
          <img
            src={settings.logoUrl || DEFAULT_LOGO_URL}
            alt="BLACK GOLD Logo"
            className="h-9 w-9 shrink-0 rounded-full border border-[#d4af37]/60 object-cover shadow-[0_0_16px_rgba(212,175,55,0.28)] sm:h-10 sm:w-10"
          />
          <span className="font-display gold-metallic-text text-base font-bold tracking-wider whitespace-nowrap shrink-0 sm:text-lg">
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
        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          {user ? (
            <Link
              href="/dashboard"
              aria-label="Open User Dashboard"
              className="flex min-h-[40px] items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-[#f3f1eb] transition-colors hover:border-[#d4af37]/60 hover:text-[#f3d27a] whitespace-nowrap shrink-0 sm:px-3"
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
              <span className="max-w-[84px] truncate sm:max-w-[110px]">
                {publicUser?.displayName || 'Dashboard'}
              </span>
            </Link>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openAuthModal('signin')}
                className="min-h-[40px] rounded-lg border border-[#d4af37]/45 bg-black/50 px-3 py-2 text-xs font-semibold text-[#f3d27a] transition-colors hover:border-[#d4af37] hover:bg-[#d4af37]/10 whitespace-nowrap shrink-0 sm:px-3.5"
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('register')}
                className="gold-cta-btn min-h-[40px] rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap shrink-0 sm:px-4"
              >
                Sign Up
              </button>
            </div>
          )}

          <button
            type="button"
            aria-label="Toggle navigation menu"
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 text-[#d4d0c8] hover:border-[#d4af37]/50 hover:text-white md:hidden"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Responsive Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="border-t border-white/10 bg-[#0b0b0e]/95 px-4 py-3 md:hidden">
          <div className="flex flex-col gap-1.5">
            {navLinks.map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={`flex min-h-[44px] items-center rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#d4af37]/15 text-[#f3d27a]'
                      : 'text-[#e7e4dc] hover:bg-white/5 hover:text-[#f3d27a]'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
            {user ? (
              <Link
                href="/dashboard"
                onClick={() => setMobileOpen(false)}
                className="flex min-h-[44px] items-center rounded-lg px-3.5 py-2.5 text-sm font-medium text-[#f3d27a] hover:bg-white/5"
              >
                User Dashboard
              </Link>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-2 border-t border-white/10 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    openAuthModal('signin');
                  }}
                  className="min-h-[44px] rounded-lg border border-[#d4af37]/45 bg-black/50 px-3 py-2 text-xs font-semibold text-[#f3d27a]"
                >
                  Log In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    openAuthModal('register');
                  }}
                  className="gold-cta-btn min-h-[44px] rounded-lg px-3 py-2 text-xs font-semibold"
                >
                  Sign Up
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
