import { LegalPageShell } from '@/components/LegalPageShell';

export default function PrivacyPolicyPage() {
  return (
    <LegalPageShell kicker="Legal & Privacy" title="Privacy Policy">
      <p>
        <strong className="text-[#f3d27a]">BLACK GOLD</strong> operates as a{' '}
        <strong className="text-[#f3f1eb]">lottery-style draw platform strictly for adults aged 18 years and older (18+ Only)</strong>.
        Only users who are 18+ may register, buy or obtain tickets, and participate on this website.
      </p>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        Voluntary Participation Notice
      </h2>
      <p>
        Every ticket purchase or draw entry on BLACK GOLD is completely voluntary and must be made
        solely with your own thought, understanding, and free choice. No individual is forced,
        pressured, or compelled to participate or buy any ticket on this platform.
      </p>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        Information We Collect
      </h2>
      <p>
        We collect only the essential participant information needed to verify your account,
        confirm 18+ adult eligibility, and issue your draw tickets: your authentication identity,
        verified email address, display name, full name, optional mobile number, regional
        city/state, and date of birth.
      </p>

      <h2 className="font-display pt-3 text-lg font-semibold text-[#f3f1eb]">
        Data Protection &amp; PII Isolation
      </h2>
      <p>
        Personal details (email, full name, mobile number, date of birth) are stored in an
        access-restricted profile subcollection accessible solely to your authenticated session and
        authorized platform administrators for compliance and support.
      </p>
    </LegalPageShell>
  );
}
