import { LegalPageShell } from '@/components/LegalPageShell';

export default function DataRetentionPolicyPage() {
  return (
    <LegalPageShell kicker="Data Lifecycle" title="Data Retention Policy">
      <p>
        Participant profile records, ticket identifiers, and draw audit logs are retained only for
        as long as your account remains active or as required for draw verification and platform
        integrity.
      </p>
      <p>
        Email verification links and password reset tokens are managed securely by Firebase
        Authentication and expire automatically after their security window. Passwords are never
        stored in Firestore, and non-essential session logs are periodically purged by platform
        administrators.
      </p>
    </LegalPageShell>
  );
}
