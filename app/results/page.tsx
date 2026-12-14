'use client';

import { useMemo, useState } from 'react';
import { Award, BadgeCheck, ChevronDown, ChevronUp, Search, ShieldCheck, Trophy } from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { AuthModal } from '@/components/AuthModal';
import type { DemonstrationWinner } from '@/lib/types';

export default function ResultsPage() {
  const { winners, draws } = usePlatform();
  const [searchDrawId, setSearchDrawId] = useState('');
  const [expandedDraws, setExpandedDraws] = useState<Record<string, boolean>>({});

  const filteredWinners = useMemo(() => {
    const q = searchDrawId.trim().toLowerCase();
    if (!q) return winners;
    return winners.filter(
      (w) =>
        w.drawId.toLowerCase().includes(q) ||
        w.drawName.toLowerCase().includes(q) ||
        w.ticketId.toLowerCase().includes(q) ||
        w.displayName.toLowerCase().includes(q),
    );
  }, [winners, searchDrawId]);

  const groupedBoards = useMemo(() => {
    const map = new Map<
      string,
      { drawId: string; drawName: string; winners: DemonstrationWinner[] }
    >();
    for (const w of filteredWinners) {
      const entry = map.get(w.drawId);
      if (entry) {
        entry.winners.push(w);
      } else {
        map.set(w.drawId, { drawId: w.drawId, drawName: w.drawName, winners: [w] });
      }
    }
    return Array.from(map.values()).map((g) => ({
      ...g,
      winners: [...g.winners].sort((a, b) => a.position - b.position),
    }));
  }, [filteredWinners]);

  const completedDraws = useMemo(
    () => draws.filter((d) => d.status === 'COMPLETED' || d.status === 'RESULT_PENDING'),
    [draws],
  );

  return (
    <>
      <SiteHeader />
      <AuthModal />

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-12 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-6 border-b border-white/10 pb-8 md:flex-row md:items-end">
          <div>
            <p className="text-xs font-medium text-[#e6c25a]">
              Verified Three-Winner Archive · 18+ Lottery-Style Draws
            </p>
            <h1 className="font-display mt-2 text-3xl font-bold text-[#f3f1eb] sm:text-4xl">
              Winner Announcements
            </h1>
            <p className="mt-3 max-w-2xl text-sm text-[#a8a49c]">
              Click any draw banner below to expand and inspect 1st, 2nd, and 3rd position verified
              winners, ticket serials, and awarded prizes.
            </p>
          </div>

          <div className="relative w-full md:w-80">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a8a49c]" />
            <input
              type="text"
              value={searchDrawId}
              onChange={(e) => setSearchDrawId(e.target.value)}
              placeholder="Search Draw, Winner, or Ticket ID..."
              className="w-full rounded-xl border border-white/15 bg-black/50 py-2.5 pl-10 pr-4 text-sm text-[#f3f1eb] placeholder:text-[#78746c] focus:border-[#d4af37] focus:outline-none"
            />
          </div>
        </div>

        {/* Draw-Grouped Premium Winner Boards */}
        <section className="mt-10">
          {groupedBoards.length === 0 ? (
            <div className="gold-border-surface rounded-2xl p-10 text-center">
              <Trophy className="mx-auto h-10 w-10 text-[#d4af37]/60" />
              <p className="mt-3 text-base font-semibold text-[#f3f1eb]">
                No matching winners found
              </p>
              <p className="mt-1 text-xs text-[#a8a49c]">
                Try clearing your search filter or inspect draws in progress.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {groupedBoards.map((board) => {
                const topWinner = board.winners[0];
                const restWinners = board.winners.slice(1);
                const expanded = expandedDraws[board.drawId] ?? true;

                return (
                  <article
                    key={board.drawId}
                    className="overflow-hidden rounded-2xl border border-[#d4af37]/60 bg-gradient-to-br from-[#1b160b] via-[#101015] to-[#08080b] shadow-xl"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDraws((prev) => ({
                          ...prev,
                          [board.drawId]: !expanded,
                        }))
                      }
                      className="flex w-full items-center justify-between gap-3 border-b border-[#d4af37]/30 bg-gradient-to-r from-[#d4af37]/20 via-[#d4af37]/10 to-transparent px-6 py-4 text-left"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular text-[11px] font-semibold text-[#d4af37]">
                            {board.drawId}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                            <BadgeCheck className="h-3 w-3" />
                            VERIFIED
                          </span>
                        </div>
                        <h2 className="font-display mt-1 text-lg font-bold text-[#f3f1eb]">
                          {board.drawName}
                        </h2>
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-lg border border-[#d4af37]/40 bg-black/50 px-3 py-1.5 text-xs font-semibold text-[#f3d27a]">
                        <span>{expanded ? 'Hide 2nd & 3rd' : 'Show All Ranks'}</span>
                        {expanded ? (
                          <ChevronUp className="h-4 w-4" />
                        ) : (
                          <ChevronDown className="h-4 w-4" />
                        )}
                      </span>
                    </button>

                    <div className="p-6 space-y-4">
                      {topWinner && (
                        <div className="flex items-start justify-between gap-4">
                          <div>
                            <p className="text-[11px] uppercase tracking-wider text-[#a8a49c]">
                              {board.drawName} · Champion
                            </p>
                            <p className="font-display mt-1 text-2xl font-bold text-[#f3f1eb]">
                              {topWinner.displayName}
                            </p>
                            <p className="font-mono-tabular mt-1 text-sm font-semibold text-[#f3d27a]">
                              Ticket: {topWinner.ticketId}
                            </p>
                          </div>
                          <div className="rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/15 px-3.5 py-2.5 text-right">
                            <p className="flex items-center justify-end gap-1 text-xs font-extrabold text-[#f3d27a]">
                              <Trophy className="h-4 w-4" />
                              <span>
                                {topWinner.position === 1
                                  ? '1st Prize'
                                  : topWinner.position === 2
                                    ? '2nd Prize'
                                    : '3rd Prize'}
                              </span>
                            </p>
                            {topWinner.prizeTitle && (
                              <p className="mt-1 text-[11px] text-[#f8e59d]">
                                {topWinner.prizeTitle}
                              </p>
                            )}
                          </div>
                        </div>
                      )}

                      {expanded && restWinners.length > 0 && (
                        <div className="space-y-2.5 border-t border-dashed border-[#d4af37]/30 pt-4">
                          {restWinners.map((win) => (
                            <div
                              key={win.winnerId}
                              className="flex items-center justify-between gap-4 rounded-xl border border-white/10 bg-black/45 px-4 py-3"
                            >
                              <div>
                                <div className="flex items-center gap-2">
                                  <p className="text-sm font-bold text-[#f3f1eb]">
                                    {win.displayName}
                                  </p>
                                  <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/40 bg-emerald-950/50 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                                    <BadgeCheck className="h-2.5 w-2.5" />
                                    VERIFIED
                                  </span>
                                </div>
                                <p className="font-mono-tabular mt-0.5 text-xs text-[#f3d27a]">
                                  Ticket: {win.ticketId}
                                </p>
                              </div>

                              <div className="text-right">
                                <span className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-bold text-[#e6c25a]">
                                  <Award className="h-3.5 w-3.5" />
                                  {win.position === 2 ? '2nd Prize' : '3rd Prize'}
                                </span>
                                {win.prizeTitle && (
                                  <p className="mt-1 text-[11px] text-[#a8a49c]">
                                    {win.prizeTitle}
                                  </p>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Draw History & Audit Trail */}
        <section className="mt-14">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#d4af37]" />
            <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
              Draw Audit History
            </h2>
          </div>

          <div className="gold-border-surface mt-4 overflow-x-auto rounded-2xl">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-[#a8a49c]">
                <tr>
                  <th className="px-5 py-3.5 font-medium">Draw ID</th>
                  <th className="px-5 py-3.5 font-medium">Draw Title</th>
                  <th className="px-5 py-3.5 font-medium text-right">Total Entries</th>
                  <th className="px-5 py-3.5 font-medium">Status</th>
                  <th className="px-5 py-3.5 font-medium">SHA-256 Audit Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {completedDraws.map((d) => (
                  <tr key={d.drawId} className="hover:bg-white/[0.03]">
                    <td className="font-mono-tabular px-5 py-3.5 text-[#f3d27a]">{d.drawId}</td>
                    <td className="px-5 py-3.5 font-medium text-[#f3f1eb]">{d.name}</td>
                    <td className="font-mono-tabular px-5 py-3.5 text-right text-[#c9c5bc]">
                      {d.currentEntries.toLocaleString('en-US')} /{' '}
                      {d.maxEntries.toLocaleString('en-US')}
                    </td>
                    <td className="px-5 py-3.5 text-[#e6c25a]">{d.status}</td>
                    <td className="font-mono-tabular max-w-[240px] truncate px-5 py-3.5 text-[#8d8980]">
                      {d.auditHash || 'Pending final 2h audit lock'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
