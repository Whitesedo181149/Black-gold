import { LegalPageShell } from '@/components/LegalPageShell';

export default function CookiePolicyPage() {
  return (
    <LegalPageShell kicker="Session & Storage" title="Cookie Policy">
      <p>
        BLACK GOLD uses strictly necessary browser storage and authentication session tokens solely
        to maintain your signed-in session, verify Firebase Authentication tokens, and preserve
        your interface preferences.
      </p>
      <p>
        We do not deploy third-party advertising trackers, behavioral ad pixels, or commercial
        retargeting cookies.
      </p>
    </LegalPageShell>
  );
}
