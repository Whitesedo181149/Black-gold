'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { motion, AnimatePresence } from 'motion/react';
import {
  ArrowRight,
  Award,
  BadgeCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Lock,
  ShieldCheck,
  Ticket,
  Trophy,
} from 'lucide-react';
import { usePlatform } from './PlatformProvider';
import { SiteHeader } from './SiteHeader';
import { SiteFooter } from './SiteFooter';
import { AuthModal } from './AuthModal';
import { CountdownClock } from './CountdownClock';
import { TicketPassModal } from './TicketPassModal';
import { TicketBuyModal } from './TicketBuyModal';
import { formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import { DEFAULT_LOGO_URL } from '@/lib/default-cms';
import type { DemonstrationDraw, DemonstrationWinner, TicketRecord } from '@/lib/types';

interface GroupedWinnerBoard {
  drawId: string;
  drawName: string;
  winners: DemonstrationWinner[];
}

export function HomeClient() {
  const {
    user,
    isEmailVerified,
    publicUser,
    settings,
    draws,
    winners,
    openAuthModal,
    refreshPlatformData,
  } = usePlatform();

  const [drawFilter, setDrawFilter] = useState<'ALL' | 'ACTIVE' | 'RESULT_PENDING' | 'COMPLETED'>('ALL');
  const [actionMessage, setActionMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [checkoutDraw, setCheckoutDraw] = useState<DemonstrationDraw | null>(null);
  const [issuedTicket, setIssuedTicket] = useState<TicketRecord | null>(null);
  const [expandedDrawIds, setExpandedDrawIds] = useState<Record<string, boolean>>({});

  const featuredActiveDraw = useMemo(
    () => draws.find((d) => d.status === 'ACTIVE') ?? draws[0],
    [draws],
  );

  const filteredDraws = useMemo(() => {
    if (drawFilter === 'ALL') return draws;
    return draws.filter((d) => d.status === drawFilter);
  }, [draws, drawFilter]);

  const stats = useMemo(() => {
    const totalEntries = draws.reduce((acc, d) => acc + (d.currentEntries || 0), 0);
    const activeCount = draws.filter((d) => d.status === 'ACTIVE').length;
    const completedCount = draws.filter((d) => d.status === 'COMPLETED').length;
    const pendingCount = draws.filter(
      (d) => d.status === 'RESULT_PENDING' || d.status === 'FULL' || d.status === 'LOCKED',
    ).length;
    return { totalEntries, activeCount, completedCount, pendingCount };
  }, [draws]);

  // Group homepage-visible winners by drawId (with 1st/2nd/3rd sorted in order)
  const winnerBoards = useMemo<GroupedWinnerBoard[]>(() => {
    const homepageWinners = winners.filter((w) => w.showOnHomepage !== false);
    const source = homepageWinners.length > 0 ? homepageWinners : winners;
    const map = new Map<string, GroupedWinnerBoard>();

    for (const w of source) {
      const existing = map.get(w.drawId);
      if (existing) {
        existing.winners.push(w);
      } else {
        map.set(w.drawId, {
          drawId: w.drawId,
          drawName: w.drawName,
          winners: [w],
        });
      }
    }

    const grouped = Array.from(map.values()).map((board) => ({
      ...board,
      winners: [...board.winners].sort((a, b) => a.position - b.position),
    }));
    return grouped.slice(0, 3);
  }, [winners]);

  const toggleWinnerBoard = (drawId: string) => {
    setExpandedDrawIds((prev) => ({ ...prev, [drawId]: !prev[drawId] }));
  };

  const handleOpenBuyModal = (draw: DemonstrationDraw) => {
    setActionMessage(null);
    if (!user) {
      openAuthModal('signin');
      return;
    }
    if (!isEmailVerified || publicUser?.verifiedStatus !== 'VERIFIED' || !publicUser?.isAdultConfirmed) {
      openAuthModal('verify');
      return;
    }
    if (publicUser.accountStatus === 'SUSPENDED') {
      setActionMessage({
        type: 'err',
        text: 'Your participant account is currently suspended. Contact support for assistance.',
      });
      return;
    }
    setCheckoutDraw(draw);
  };

  const getRankBadgeLabel = (position: 1 | 2 | 3) => {
    if (position === 1) return '1st Prize · Rank #1';
    if (position === 2) return '2nd Prize · Rank #2';
    return '3rd Prize · Rank #3';
  };

  return (
    <>
      <SiteHeader />
      <AuthModal />
      <TicketBuyModal
        draw={checkoutDraw}
        uid={user?.uid ?? null}
        displayName={publicUser?.displayName || user?.displayName || 'Participant'}
        onClose={() => setCheckoutDraw(null)}
        onPurchased={async (ticket, drawClosedAutomatically) => {
          setCheckoutDraw(null);
          setIssuedTicket(ticket);
          setActionMessage({
            type: 'ok',
            text: drawClosedAutomatically
              ? `Ticket ${ticket.ticketId} purchased! Draw reached 100% capacity and automatically started the 2-hour verification countdown.`
              : `Ticket ${ticket.ticketId} purchased and generated for ${ticket.drawName}.`,
          });
          await refreshPlatformData();
        }}
      />
      <TicketPassModal ticket={issuedTicket} onClose={() => setIssuedTicket(null)} />

      <main className="flex-1">
        {/* HERO SECTION */}
        <section className="mx-auto max-w-7xl px-4 pt-8 pb-10 sm:px-6 sm:pt-12 sm:pb-14 lg:px-8 lg:pt-20">
          <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12 lg:gap-10">
            {/* Hero Left */}
            <div className="flex flex-col justify-center lg:col-span-7">
              <p className="text-xs font-medium tracking-wide text-[#e6c25a]">
                18+ Lottery-Style Draw Platform · Verified Access
              </p>

              <h1 className="font-display mt-3 text-[clamp(2rem,4vw,3.75rem)] font-bold leading-[1.1] tracking-tight text-balance text-[#f3f1eb] sm:mt-4">
                {settings.heroHeadline}
              </h1>

              <p className="font-display mt-3 text-base font-medium text-[#e6c25a] sm:text-lg">
                {settings.tagline}
              </p>

              <p className="mt-4 max-w-2xl text-sm leading-relaxed text-[#c9c5bc] sm:mt-5 sm:text-base">
                {settings.heroSubheadline}
              </p>

              <div className="mt-7 flex flex-col gap-3 sm:mt-8 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
                {user &&
                isEmailVerified &&
                publicUser?.verifiedStatus === 'VERIFIED' &&
                publicUser?.isAdultConfirmed ? (
                  <Link
                    href="/dashboard"
                    className="gold-cta-btn inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-6 py-3.5 text-sm font-semibold whitespace-nowrap sm:w-auto sm:shrink-0"
                  >
                    <span>Open Member Dashboard</span>
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => openAuthModal(user ? 'verify' : 'signin')}
                    className="gold-cta-btn inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-6 py-3.5 text-sm font-semibold whitespace-nowrap sm:w-auto sm:shrink-0"
                  >
                    <Ticket className="h-4 w-4" />
                    <span>
                      {!user
                        ? 'Enter BLACK GOLD'
                        : !isEmailVerified
                          ? 'Verify Your Email'
                          : 'Complete 18+ Verification'}
                    </span>
                  </button>
                )}

                <Link
                  href="/results"
                  className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[#d4af37]/35 bg-black/40 px-6 py-3.5 text-sm font-semibold text-[#f3f1eb] transition-colors hover:border-[#d4af37] hover:text-[#f3d27a] whitespace-nowrap sm:w-auto sm:shrink-0"
                >
                  <span>View Draw Results</span>
                </Link>
              </div>
            </div>

            {/* Hero Right: Luxury Perforated Physical Ticket Preview */}
            <div className="flex items-center lg:col-span-5">
              <motion.div
                initial={false}
                whileHover={{ rotateX: 2, rotateY: -3, y: -4 }}
                transition={{ duration: 0.25 }}
                className="relative w-full overflow-hidden rounded-2xl border border-[#d4af37]/70 bg-gradient-to-br from-[#1d180e] via-[#101014] to-[#08080a] shadow-[0_24px_65px_-18px_rgba(212,175,55,0.4)]"
              >
                {/* Top Metallic Ticket Header Ribbon */}
                <div className="flex items-center justify-between gap-2 bg-gradient-to-r from-[#9e7514] via-[#f3d27a] to-[#b5861a] px-4 py-2.5 text-[#09090b] sm:px-5">
                  <div className="flex min-w-0 items-center gap-2">
                    <Ticket className="h-4 w-4 shrink-0" />
                    <span className="font-display truncate text-[10px] font-extrabold tracking-widest sm:text-xs">
                      {settings.siteName || 'BLACK GOLD'} · OFFICIAL TICKET
                    </span>
                  </div>
                  <span className="shrink-0 rounded bg-[#09090b]/15 px-2 py-0.5 text-[10px] font-extrabold tracking-wider">
                    18+ ONLY
                  </span>
                </div>

                {/* Main Ticket Body */}
                <div className="px-4 pt-4 pb-4 sm:px-6 sm:pt-5 sm:pb-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <img
                        src={settings.logoUrl || DEFAULT_LOGO_URL}
                        alt="BLACK GOLD Seal"
                        className="h-10 w-10 shrink-0 rounded-full border border-[#d4af37]/70 object-cover shadow-[0_0_16px_rgba(212,175,55,0.3)] sm:h-11 sm:w-11"
                      />
                      <div className="min-w-0">
                        <p className="text-[11px] uppercase tracking-wider text-[#a8a49c]">
                          Serial Ticket Format
                        </p>
                        <p className="font-mono-tabular gold-metallic-text mt-0.5 break-all text-lg font-extrabold tracking-wider sm:break-normal sm:text-2xl sm:tracking-widest">
                          {settings.heroTicketPreviewCode || 'BG-DEMO-000001'}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end">
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/50 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                        <BadgeCheck className="h-3 w-3" />
                        VERIFIED
                      </span>
                      <span className="font-mono-tabular mt-1.5 text-sm font-bold text-[#f3d27a]">
                        {formatTicketPrice(
                          featuredActiveDraw?.ticketPrice,
                          featuredActiveDraw?.currency,
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:mt-5 sm:gap-4">
                    <div className="min-w-0">
                      <p className="text-[11px] text-[#8d8980]">Active Draw</p>
                      <p className="mt-0.5 truncate font-semibold text-[#f3f1eb]">
                        {featuredActiveDraw?.name || 'Obsidian Chronometer'}
                      </p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] text-[#8d8980]">Winning Reward</p>
                      <p className="mt-0.5 truncate font-semibold text-[#e6c25a]">
                        {featuredActiveDraw?.prizeTitle || 'Gold Reserve Trophy'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Perforated Tear Line with Semicircular Side Notches */}
                <div className="relative flex items-center">
                  <span className="h-6 w-3 rounded-r-full border-y border-r border-[#d4af37]/65 bg-[#08080a]" />
                  <div className="flex-1 border-t-2 border-dashed border-[#d4af37]/45" />
                  <span className="h-6 w-3 rounded-l-full border-y border-l border-[#d4af37]/65 bg-[#08080a]" />
                </div>

                {/* Perforated Ticket Stub */}
                <div className="bg-black/45 px-4 pt-3.5 pb-4 sm:px-6 sm:pt-4 sm:pb-5">
                  <div className="flex items-center justify-between gap-3 sm:gap-4">
                    <div className="min-w-0 flex-1">
                      <CountdownClock
                        targetMs={featuredActiveDraw?.countdownEndsAtMs}
                        label="Next Draw Closing"
                      />
                      <p className="mt-2 text-[11px] text-[#8d8980]">
                        Instant verified ticket generated upon checkout
                      </p>
                    </div>
                    <div className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/10 sm:h-14 sm:w-14">
                      <ShieldCheck className="h-5 w-5 text-[#f3d27a] sm:h-6 sm:w-6" />
                      <span className="mt-0.5 text-[8px] font-bold tracking-wider text-[#f3d27a]">
                        OFFICIAL
                      </span>
                    </div>
                  </div>
                </div>
              </motion.div>
            </div>
          </div>

          {/* 4-Column Participation Statistics Bar */}
          <div className="mt-8 grid grid-cols-2 gap-3 sm:mt-12 sm:gap-4 lg:grid-cols-4">
            <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
              <p className="text-[11px] text-[#a8a49c] sm:text-xs">Total Ticket Entries</p>
              <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb] sm:mt-1.5 sm:text-2xl">
                {stats.totalEntries.toLocaleString('en-US')}
              </p>
            </div>
            <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
              <p className="text-[11px] text-[#a8a49c] sm:text-xs">Active Draws</p>
              <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3d27a] sm:mt-1.5 sm:text-2xl">
                {stats.activeCount}
              </p>
            </div>
            <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
              <p className="text-[11px] text-[#a8a49c] sm:text-xs">2h Countdowns Active</p>
              <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb] sm:mt-1.5 sm:text-2xl">
                {stats.pendingCount}
              </p>
            </div>
            <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
              <p className="text-[11px] text-[#a8a49c] sm:text-xs">Completed Draws</p>
              <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb] sm:mt-1.5 sm:text-2xl">
                {stats.completedCount}
              </p>
            </div>
          </div>
        </section>

        {/* FEATURED DRAWS */}
        <section id="draws" className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-xs font-medium text-[#e6c25a]">
                Live Capacity &amp; Automated Closing
              </p>
              <h2 className="font-display mt-1 text-2xl font-bold text-[#f3f1eb] sm:text-3xl">
                Featured Draws
              </h2>
            </div>

            <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-white/10 bg-black/50 p-1">
              {(
                [
                  { id: 'ALL', label: 'All Draws' },
                  { id: 'ACTIVE', label: 'Active' },
                  { id: 'RESULT_PENDING', label: '2h Audit' },
                  { id: 'COMPLETED', label: 'Completed' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDrawFilter(tab.id)}
                  className={`min-h-[40px] rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    drawFilter === tab.id
                      ? 'bg-[#d4af37] text-[#09090b]'
                      : 'text-[#a8a49c] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {actionMessage && (
            <div
              className={`mt-6 rounded-xl border px-4 py-3 text-sm ${
                actionMessage.type === 'ok'
                  ? 'border-[#d4af37]/50 bg-[#d4af37]/10 text-[#f8e59d]'
                  : 'border-red-500/40 bg-red-950/40 text-red-200'
              }`}
            >
              {actionMessage.text}
            </div>
          )}

          <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {filteredDraws.map((draw) => {
              const remaining = Math.max(0, draw.maxEntries - draw.currentEntries);
              const pct = Math.min(100, Math.round((draw.currentEntries / draw.maxEntries) * 100));
              const priceText = formatTicketPrice(draw.ticketPrice, draw.currency);

              return (
                <article
                  key={draw.drawId}
                  className="gold-border-surface flex flex-col overflow-hidden rounded-2xl"
                >
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#121216]">
                    <img
                      src={draw.prizeImageUrl}
                      alt={draw.prizeTitle}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-500 hover:scale-105"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#09090b] via-black/30 to-transparent" />
                    <div className="absolute top-3 right-3 rounded-lg border border-[#d4af37]/60 bg-black/80 px-2.5 py-1 font-mono-tabular text-xs font-bold text-[#f3d27a] backdrop-blur-sm">
                      {priceText}
                    </div>
                    <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-xs">
                      <span className="font-mono-tabular text-[#d4af37]">{draw.drawId}</span>
                      <span className="font-medium text-[#f3f1eb]">
                        {draw.status === 'RESULT_PENDING' ? 'FULL · 2H AUDIT' : draw.status}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-1 flex-col p-4 sm:p-6">
                    <h3 className="font-display text-lg font-semibold text-[#f3f1eb]">
                      {draw.name}
                    </h3>
                    <p className="mt-1 text-xs font-medium text-[#e6c25a]">{draw.prizeTitle}</p>
                    <p className="mt-2 flex-1 text-xs leading-relaxed text-[#a8a49c]">
                      {draw.prizeDescription}
                    </p>

                    <div className="mt-4 space-y-1.5 rounded-xl border border-white/10 bg-black/40 p-3 text-[11px] text-[#c9c5bc]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#8d8980]">Closing Time:</span>
                        <span className="text-right font-medium text-[#f3f1eb]">
                          {formatDrawTiming(draw.closingTime)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#8d8980]">Final Result:</span>
                        <span className="text-right font-medium text-[#e6c25a]">
                          {formatDrawTiming(draw.finalResultTime)}
                        </span>
                      </div>
                    </div>

                    <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#a8a49c]">Draw Capacity</span>
                        <span className="font-mono-tabular font-semibold text-[#f3f1eb]">
                          {draw.currentEntries.toLocaleString('en-US')} /{' '}
                          {draw.maxEntries.toLocaleString('en-US')}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#a87f17] via-[#d4af37] to-[#f8e59d] transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#8d8980]">
                        <span className="font-mono-tabular">
                          {remaining.toLocaleString('en-US')} remaining
                        </span>
                        <span className="font-mono-tabular">{pct}% filled</span>
                      </div>
                    </div>

                    {draw.countdownEndsAtMs && draw.status !== 'COMPLETED' && (
                      <div className="mt-4 rounded-lg border border-white/10 bg-black/40 px-3 py-2">
                        <CountdownClock
                          targetMs={draw.countdownEndsAtMs}
                          label={
                            draw.status === 'RESULT_PENDING'
                              ? '2-Hour Verification Countdown'
                              : 'Draw Window'
                          }
                        />
                      </div>
                    )}

                    <div className="mt-5">
                      {draw.status === 'ACTIVE' && remaining > 0 ? (
                        <button
                          type="button"
                          onClick={() => handleOpenBuyModal(draw)}
                          className="gold-cta-btn flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold"
                        >
                          <Ticket className="h-4 w-4" />
                          <span>Buy Ticket · {priceText}</span>
                        </button>
                      ) : draw.status === 'COMPLETED' ? (
                        <Link
                          href={`/results?draw=${encodeURIComponent(draw.drawId)}`}
                          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 px-4 py-2.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
                        >
                          <Trophy className="h-4 w-4" />
                          <span>View Draw Winners</span>
                        </Link>
                      ) : (
                        <div className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-medium text-[#a8a49c]">
                          <Lock className="h-3.5 w-3.5" />
                          <span>Entries Locked · Verification in Progress</span>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {/* PREMIUM WINNER BOARD (SELECTED ELEMENT 1) */}
        <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-xs font-medium text-[#e6c25a]">
                Official Verified Draw Winners
              </p>
              <h2 className="font-display mt-1 text-2xl font-bold text-[#f3f1eb] sm:text-3xl">
                Latest Draw Results
              </h2>
            </div>
            <Link
              href="/results"
              className="text-xs font-semibold text-[#f3d27a] hover:underline"
            >
              Browse Full Results Archive →
            </Link>
          </div>

          <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
            {winnerBoards.map((board) => {
              const topWinner = board.winners[0];
              if (!topWinner) return null;
              const otherWinners = board.winners.slice(1);
              const isExpanded = Boolean(expandedDrawIds[board.drawId]);

              return (
                <div
                  key={board.drawId}
                  className="overflow-hidden rounded-2xl border border-[#d4af37]/60 bg-gradient-to-br from-[#1b160b] via-[#101015] to-[#08080b] shadow-[0_20px_55px_-20px_rgba(212,175,55,0.35)]"
                >
                  {/* Top Clickable Draw Name Header + Verified Sticker */}
                  <button
                    type="button"
                    onClick={() => toggleWinnerBoard(board.drawId)}
                    className="flex min-h-[56px] w-full flex-col justify-between gap-2.5 border-b border-[#d4af37]/30 bg-gradient-to-r from-[#d4af37]/20 via-[#d4af37]/10 to-transparent px-4 py-3.5 text-left transition-colors hover:from-[#d4af37]/30 sm:flex-row sm:items-center sm:gap-3 sm:px-6 sm:py-4"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular text-[11px] font-semibold text-[#d4af37]">
                          {board.drawId}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-bold tracking-wider text-emerald-300">
                          <BadgeCheck className="h-3 w-3" />
                          VERIFIED
                        </span>
                      </div>
                      <h3 className="font-display mt-1 truncate text-base font-bold text-[#f3f1eb] sm:text-lg">
                        {board.drawName}
                      </h3>
                    </div>

                    <div className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-[#d4af37]/40 bg-black/50 px-3 py-1.5 text-xs font-semibold text-[#f3d27a]">
                      <span>
                        {otherWinners.length > 0
                          ? isExpanded
                            ? 'Hide 2nd & 3rd'
                            : `View 2nd & 3rd (${otherWinners.length})`
                          : 'Details'}
                      </span>
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </div>
                  </button>

                  {/* Main Winner Row (Left: Winner Name + Ticket No | Right: Rank & Prize) */}
                  <div className="p-4 sm:p-6">
                    <div className="flex flex-col justify-between gap-3.5 sm:flex-row sm:items-start sm:gap-4">
                      <div className="min-w-0">
                        <p className="text-[11px] font-medium uppercase tracking-wider text-[#a8a49c]">
                          {board.drawName} · Top Winner
                        </p>
                        <p className="font-display mt-1 break-words text-xl font-bold text-[#f3f1eb] sm:text-2xl">
                          {topWinner.displayName}
                        </p>
                        <p className="font-mono-tabular mt-1.5 break-all text-xs font-semibold tracking-wider text-[#f3d27a] sm:text-sm">
                          Ticket: {topWinner.ticketId}
                        </p>
                      </div>

                      {/* Right Side Rank & Prize Callout */}
                      <div className="w-full shrink-0 rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/15 px-3.5 py-2.5 text-left sm:w-auto sm:text-right">
                        <div className="flex items-center gap-1.5 text-[#f3d27a] sm:justify-end">
                          <Trophy className="h-4 w-4" />
                          <span className="text-xs font-extrabold uppercase tracking-wide">
                            {getRankBadgeLabel(topWinner.position)}
                          </span>
                        </div>
                        {topWinner.prizeTitle && (
                          <p className="mt-1 truncate text-[11px] font-medium text-[#f8e59d] sm:max-w-[160px]">
                            {topWinner.prizeTitle}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Expandable 2nd & 3rd Place Winners Drawer */}
                    <AnimatePresence initial={false}>
                      {isExpanded && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.2 }}
                          className="overflow-hidden"
                        >
                          <div className="mt-5 space-y-3 border-t border-dashed border-[#d4af37]/30 pt-4">
                            {otherWinners.length === 0 ? (
                              <p className="text-xs text-[#a8a49c]">
                                Additional position winners will appear here once published.
                              </p>
                            ) : (
                              otherWinners.map((win) => (
                                <div
                                  key={win.winnerId}
                                  className="flex flex-col justify-between gap-2.5 rounded-xl border border-white/10 bg-black/45 px-3.5 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-4"
                                >
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <p className="truncate text-sm font-bold text-[#f3f1eb]">
                                        {win.displayName}
                                      </p>
                                      <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/40 bg-emerald-950/50 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                                        <BadgeCheck className="h-2.5 w-2.5" />
                                        VERIFIED
                                      </span>
                                    </div>
                                    <p className="font-mono-tabular mt-0.5 break-all text-xs text-[#f3d27a]">
                                      Ticket: {win.ticketId}
                                    </p>
                                  </div>

                                  <div className="shrink-0 text-left sm:text-right">
                                    <span className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-bold text-[#e6c25a]">
                                      <Award className="h-3.5 w-3.5" />
                                      {getRankBadgeLabel(win.position)}
                                    </span>
                                    {win.prizeTitle && (
                                      <p className="mt-1 truncate text-[11px] text-[#a8a49c] sm:max-w-[140px]">
                                        {win.prizeTitle}
                                      </p>
                                    )}
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
          <p className="text-xs font-medium text-[#e6c25a]">Platform Process</p>
          <h2 className="font-display mt-1 text-2xl font-bold text-[#f3f1eb] sm:text-3xl">
            How It Works
          </h2>

          <div className="mt-6 grid grid-cols-1 gap-4 sm:mt-8 sm:grid-cols-2 sm:gap-6 lg:grid-cols-4">
            {settings.howItWorksSteps.map((step) => (
              <div key={step.step} className="gold-border-surface rounded-2xl p-5 sm:p-6">
                <p className="font-mono-tabular text-sm font-semibold text-[#d4af37]">
                  {step.step}.
                </p>
                <h3 className="mt-3 text-base font-semibold text-[#f3f1eb]">{step.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-[#a8a49c]">
                  {step.description}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* ABOUT BLACK GOLD */}
        <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
          <div className="gold-border-surface rounded-2xl p-5 sm:p-10">
            <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
              <div className="lg:col-span-8">
                <p className="text-xs font-medium text-[#e6c25a]">18+ Lottery-Style Format</p>
                <h2 className="font-display mt-1 text-2xl font-bold text-[#f3f1eb] sm:text-3xl">
                  {settings.aboutTitle}
                </h2>
                <p className="mt-4 text-sm leading-relaxed text-[#c9c5bc]">
                  {settings.aboutBody}
                </p>
              </div>
              <div className="flex flex-col justify-center gap-4 border-t border-white/10 pt-6 lg:col-span-4 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#d4af37]" />
                  <div>
                    <p className="text-sm font-semibold text-[#f3f1eb]">18+ Adults Only · Voluntary</p>
                    <p className="text-xs text-[#a8a49c]">
                      Participate solely at your own thought, understanding, and choice with no compulsion.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[#d4af37]" />
                  <div>
                    <p className="text-sm font-semibold text-[#f3f1eb]">2-Hour Draw Lock</p>
                    <p className="text-xs text-[#a8a49c]">
                      Automated threshold locking with transparent three-winner announcements.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
