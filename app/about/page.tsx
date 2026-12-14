'use client';

import { LegalPageShell } from '@/components/LegalPageShell';
import { usePlatform } from '@/components/PlatformProvider';

export default function AboutPage() {
  const { settings } = usePlatform();

  return (
    <LegalPageShell kicker="About BLACK GOLD" title={settings.aboutTitle}>
      <p>{settings.aboutBody}</p>
      <h2 className="font-display pt-4 text-xl font-semibold text-[#f3f1eb]">
        18+ Eligibility &amp; Voluntary Participation
      </h2>
      <p>
        BLACK GOLD is a lottery-style draw platform designed strictly for adults aged 18 years and
        older. All ticket participation is completely voluntary, undertaken at each participant&apos;s
        own thought, understanding, and choice, with zero pressure or compulsion.
      </p>
      <h2 className="font-display pt-4 text-xl font-semibold text-[#f3f1eb]">
        How Draws Operate
      </h2>
      <ul className="list-disc space-y-2 pl-5">
        {settings.howItWorksSteps.map((s) => (
          <li key={s.step}>
            <strong className="text-[#f3d27a]">{s.title}:</strong> {s.description}
          </li>
        ))}
      </ul>
    </LegalPageShell>
  );
}
