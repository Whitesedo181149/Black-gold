'use client';

import { SiteHeader } from './SiteHeader';
import { SiteFooter } from './SiteFooter';
import { AuthModal } from './AuthModal';

export function LegalPageShell({
  kicker,
  title,
  children,
}: {
  kicker: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <SiteHeader />
      <AuthModal />
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-12 sm:px-6 lg:px-8">
        <article className="gold-border-surface rounded-2xl p-7 sm:p-10">
          <p className="text-xs font-medium text-[#e6c25a]">{kicker}</p>
          <h1 className="font-display mt-2 text-3xl font-bold text-[#f3f1eb] sm:text-4xl">
            {title}
          </h1>
          <div className="mt-6 space-y-5 text-sm leading-relaxed text-[#c9c5bc]">{children}</div>
        </article>
      </main>
      <SiteFooter />
    </>
  );
}
