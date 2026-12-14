import { LegalPageShell } from '@/components/LegalPageShell';

export default function AccountDeletionPolicyPage() {
  return (
    <LegalPageShell kicker="Participant Rights" title="Account Deletion Policy">
      <p>
        Participants may request complete deletion of their private profile data and authentication
        association at any time through the User Dashboard Support Center or via our Contact page.
      </p>
      <p>
        Upon verified deletion request, all personal profile details (full name, email, mobile
        number, date of birth, city, and state) are permanently removed, while anonymized draw
        counters and ticket IDs are preserved solely for draw audit integrity.
      </p>
    </LegalPageShell>
  );
}
