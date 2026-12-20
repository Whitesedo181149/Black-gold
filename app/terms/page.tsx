import { LegalPageShell } from '@/components/LegalPageShell';

export default function TermsPage() {
  return (
    <LegalPageShell kicker="Platform Governance" title="Terms and Conditions">
      <p>
        Welcome to <strong className="text-[#f3d27a]">BLACK GOLD</strong>. By accessing or using this
        website, you acknowledge and agree to the following terms governing ticket entry,
        eligibility, and draw participation.
      </p>

      <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-100">
        <p className="font-semibold text-[#f3d27a]">
          Important Payment Notice — Strictly Non-Refundable
        </p>
        <p className="mt-1 text-xs leading-relaxed text-amber-100/90 sm:text-sm">
          Once any payment is made on BLACK GOLD, the payment is final and will{' '}
          <strong className="text-white">NOT be returned, reversed, or refunded</strong> under any
          circumstances. Please read all terms carefully before completing payment.
        </p>
      </div>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        1. Lottery-Style Platform Format
      </h2>
      <p>
        BLACK GOLD operates in a <strong className="text-[#f3f1eb]">lottery-style draw format</strong>{' '}
        similar to a lottery sector platform, featuring numbered tickets, fixed draw entry
        capacities, automated draw closing, and three-tier winner announcements (First, Second,
        and Third positions).
      </p>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        2. Strictly 18+ Adults Only
      </h2>
      <p>
        This platform is strictly intended for <strong className="text-[#f3d27a]">adults aged 18 years and older (18+ Only)</strong>.
        Only individuals who are 18 years of age or older may register an account, buy or obtain
        tickets, or participate in any draw. Individuals under 18 years of age are strictly
        prohibited from using this website.
      </p>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        3. Voluntary Participation &amp; Personal Discretion (No Compulsion)
      </h2>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          Purchasing or obtaining any ticket on BLACK GOLD must be done{' '}
          <strong className="text-[#f3f1eb]">
            strictly with your own thought, understanding, and personal judgment
          </strong>
          .
        </li>
        <li>
          Participation is <strong className="text-[#f3f1eb]">100% your own choice and free will</strong>.
        </li>
        <li>
          <strong className="text-[#f3d27a]">
            There is no force, pressure, or compulsion on anyone
          </strong>{' '}
          to buy a ticket or enter any draw. By participating, you confirm that you are acting
          entirely on your own voluntary decision and accept full responsibility for your choices.
        </li>
      </ul>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        4. Strict No-Refund Policy — Payments Are Non-Refundable
      </h2>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          <strong className="text-[#f3d27a]">
            No Payment Return After Payment:
          </strong>{' '}
          Once a ticket payment or transaction is completed on BLACK GOLD, the{' '}
          <strong className="text-[#f3f1eb]">
            payment will NOT be returned, cancelled, or refunded
          </strong>{' '}
          under any condition.
        </li>
        <li>
          All ticket purchases and draw entries are{' '}
          <strong className="text-[#f3f1eb]">100% final and non-refundable</strong>, regardless of
          draw outcomes, missed results, or change of mind.
        </li>
        <li>
          By making a payment, you explicitly acknowledge and accept that you have decided on your
          own responsibility and will not claim any refund, chargeback, or payment return after
          payment is completed.
        </li>
      </ul>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        5. Account, Bank Verification &amp; Draw Rules
      </h2>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          Participants must complete email verification and 18+ date-of-birth verification
          before entering draws. Users adding bank details must ensure accurate account ownership
          information for administrative review.
        </li>
        <li>
          For account protection, entering an incorrect password or security passcode 5 times
          automatically locks access for 1 hour (60 minutes).
        </li>
        <li>
          Draws automatically lock upon reaching their configured ticket capacity and begin a
          two-hour verification countdown before announcing three winners.
        </li>
        <li>
          Automated bots, duplicate accounts, or attempts to bypass verification or capacity limits
          will result in immediate account suspension.
        </li>
      </ul>
    </LegalPageShell>
  );
}
