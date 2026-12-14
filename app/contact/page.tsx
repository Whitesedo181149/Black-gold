'use client';

import { useState } from 'react';
import { LegalPageShell } from '@/components/LegalPageShell';
import { usePlatform } from '@/components/PlatformProvider';
import { submitSupportRequest } from '@/lib/firestore-service';
import { OFFICIAL_CONTACT_EMAIL } from '@/lib/default-cms';

export default function ContactPage() {
  const { user, isEmailVerified, settings, openAuthModal } = usePlatform();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState('');

  const officialEmail = settings.contactEmail || OFFICIAL_CONTACT_EMAIL;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!user) {
      openAuthModal('signin');
      return;
    }
    if (!isEmailVerified) {
      openAuthModal('verify');
      return;
    }
    try {
      await submitSupportRequest(user.uid, user.email || '', subject, message);
      setSent(true);
      setSubject('');
      setMessage('');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to send message.');
    }
  };

  return (
    <LegalPageShell kicker="Official Support Desk" title="Contact Us">
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-[#d4af37]/30 bg-black/45 p-5 sm:grid-cols-3 text-xs">
        <div>
          <p className="text-[#a8a49c]">Official Support Email</p>
          <a
            href={`mailto:${officialEmail}`}
            className="mt-1 inline-block font-semibold text-[#f3d27a] hover:underline"
          >
            {officialEmail}
          </a>
        </div>
        <div>
          <p className="text-[#a8a49c]">Support Desk Line</p>
          <p className="mt-1 font-semibold text-[#f3f1eb]">{settings.contactPhone}</p>
        </div>
        <div>
          <p className="text-[#a8a49c]">Platform Desk</p>
          <p className="mt-1 font-semibold text-[#f3f1eb]">{settings.contactAddress}</p>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-[#a8a49c]">
        For account verification assistance, password recovery questions, or draw inquiries, email
        our official team directly at{' '}
        <a href={`mailto:${officialEmail}`} className="font-semibold text-[#f3d27a] hover:underline">
          {officialEmail}
        </a>{' '}
        or submit a verified support request below.
      </p>

      {sent && (
        <p className="rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/10 p-4 text-xs text-[#f8e59d]">
          Your inquiry has been logged in our Support Center.
        </p>
      )}
      {err && (
        <p className="rounded-xl border border-red-500/40 bg-red-950/40 p-4 text-xs text-red-200">
          {err}
        </p>
      )}

      <form onSubmit={handleSubmit} className="space-y-4 pt-2">
        <div>
          <label className="block text-xs text-[#a8a49c]">Subject</label>
          <input
            type="text"
            required
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Account verification help, ticket inquiry, or general support"
            className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-sm text-[#f3f1eb]"
          />
        </div>
        <div>
          <label className="block text-xs text-[#a8a49c]">Message</label>
          <textarea
            rows={4}
            required
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-sm text-[#f3f1eb]"
          />
        </div>
        <button type="submit" className="gold-cta-btn rounded-xl px-6 py-2.5 text-xs font-semibold">
          {!user
            ? 'Sign In to Send Inquiry'
            : !isEmailVerified
              ? 'Verify Email to Send Inquiry'
              : 'Send Inquiry'}
        </button>
      </form>
    </LegalPageShell>
  );
}
