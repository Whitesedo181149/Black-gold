import type {
  DemonstrationDraw,
  DemonstrationWinner,
  WebsiteSettings,
} from './types';

export const DEFAULT_LOGO_URL =
  '/assets/aistudio/file_00000000a9c88211b112941b8b64a801_3e8ace93.png';

export const DEFAULT_COAL_BG_URL =
  '/assets/aistudio/Screenshot_2026_1213_175415_173f28d5.png';

export const ADMIN_BOOTSTRAP_EMAIL = 'mandeepkumar63558@gmail.com';
export const OFFICIAL_CONTACT_EMAIL = 'contact.blackgold.3@gmail.com';

export const DEFAULT_WEBSITE_SETTINGS: WebsiteSettings = {
  siteName: 'BLACK GOLD',
  tagline: 'Your Luck. Your Moment. Your Reward.',
  logoUrl: DEFAULT_LOGO_URL,
  backgroundImageUrl: DEFAULT_COAL_BG_URL,
  heroHeadline: 'Where Carbon Pressure Forges Pure Gold',
  heroSubheadline:
    'BLACK GOLD is a luxury 18+ lottery-style draw platform featuring verified email member access, unique QR-sealed tickets, automated capacity locks, and transparent three-winner draws. All ticket participation is strictly voluntary and at your own discretion.',
  heroTicketPreviewCode: 'BG-DEMO-000001',
  aboutTitle: 'About BLACK GOLD',
  aboutBody:
    'BLACK GOLD operates in a transparent lottery-style draw format designed strictly for adults aged 18 years and older. Every participant registers with email verification and 18+ age confirmation, receives unique QR-verifiable ticket numbers, and participates solely by their own choice, thought, and understanding with zero compulsion. When a draw reaches full capacity, entries lock automatically and initiate a two-hour verification countdown before announcing First, Second, and Third position winners.',
  howItWorksSteps: [
    {
      step: '01',
      title: 'Register & Verify 18+ Email',
      description:
        'Create your account with Email & Password or Google, click the Firebase verification link sent to your inbox, and confirm 18+ eligibility.',
    },
    {
      step: '02',
      title: 'Get Your Unique Ticket',
      description:
        'Select any active draw voluntarily at your own discretion to generate a unique ticket ID (BG-DEMO-XXXXXX) with a QR verification seal.',
    },
    {
      step: '03',
      title: 'Automated Capacity Lock & 2-Hour Window',
      description:
        'When a draw reaches 100% ticket capacity, new entries lock automatically and a synchronized two-hour verification countdown begins.',
    },
    {
      step: '04',
      title: 'Three Winner Positions Announced',
      description:
        'Server-side cryptographic selection identifies First, Second, and Third position winners with verifiable public audit records.',
    },
  ],
  faqs: [
    {
      question: 'What kind of platform is BLACK GOLD?',
      answer:
        'BLACK GOLD operates in a lottery-style draw format featuring numbered tickets, fixed draw capacities, automated draw closing, and First, Second, and Third position winner announcements.',
    },
    {
      question: 'Who is eligible to buy or obtain tickets on BLACK GOLD?',
      answer:
        'This platform is strictly for adults aged 18 years and older (18+ Only). All participants must verify their email address and confirm their date of birth before entering any draw.',
    },
    {
      question: 'Is there any pressure or compulsion to buy tickets?',
      answer:
        'No. Participation and buying or obtaining any ticket is 100% voluntary, done strictly with your own thought, understanding, and free choice. There is no force or compulsion on anyone.',
    },
    {
      question: 'What happens when a draw reaches 100% capacity?',
      answer:
        'The system immediately stops accepting new entries, marks the draw as FULL and LOCKED, starts a two-hour verification countdown, and prepares the three winner announcements.',
    },
    {
      question: 'How are the three winners selected?',
      answer:
        'Winners are selected using a server-side cryptographic random generator across verified entries for that draw, producing First, Second, and Third winners along with a SHA-256 verification seed.',
    },
    {
      question: 'Can I download or verify my ticket?',
      answer:
        'Yes. From your User Dashboard under My Tickets, you can inspect ticket details, view your QR verification code, and download your ticket pass.',
    },
  ],
  contactEmail: OFFICIAL_CONTACT_EMAIL,
  contactPhone: '+1 (800) 555-0194',
  contactAddress: 'BLACK GOLD Platform Support · Verification & Member Desk',
  footerNote:
    'BLACK GOLD IS A LOTTERY-STYLE DRAW PLATFORM STRICTLY FOR ADULTS (18+ ONLY). TICKET PARTICIPATION IS COMPLETELY VOLUNTARY AND MUST BE DONE AT YOUR OWN THOUGHT, UNDERSTANDING, AND CHOICE WITH NO COMPULSION.',
  seoTitle: 'BLACK GOLD — Your Luck. Your Moment. Your Reward.',
  seoDescription:
    'BLACK GOLD is an 18+ lottery-style draw platform featuring verified member access, unique QR tickets, automated draw locks, and transparent three-winner results.',
  themeAccent: '#D4AF37',
  socialLinks: [
    { label: 'About BLACK GOLD', url: '/about' },
    { label: 'Draw Results', url: '/results' },
    { label: 'Terms & Policies', url: '/terms' },
  ],
};

export const PREVIEW_DRAWS: DemonstrationDraw[] = [
  {
    drawId: 'BG-DRAW-2026-01',
    name: 'Obsidian Chronometer Draw',
    description:
      'Flagship high-capacity draw supporting up to 100,000 unique QR-verified ticket entries.',
    prizeTitle: 'Obsidian & 24K Gold Skeleton Timepiece',
    prizeDescription:
      'Flagship luxury timepiece featured in Series I with automated capacity tracking and three-tier winner selection.',
    prizeImageUrl: '/images/prizes/chronometer.jpg',
    ticketPrice: 199,
    currency: 'INR',
    maxEntries: 100000,
    currentEntries: 65420,
    startDate: '2026-12-01',
    closingTime: '2026-12-20T18:00',
    finalResultTime: '2026-12-20T20:00',
    status: 'ACTIVE',
    countdownEndsAtMs: Date.UTC(2026, 11, 20, 18, 0, 0),
  },
  {
    drawId: 'BG-DRAW-2026-02',
    name: 'Sovereign Ingot Gold Draw',
    description:
      'Near-capacity draw featuring automated entry locking and a two-hour verification countdown upon reaching 100%.',
    prizeTitle: 'Sculpted Gold Monolith Edition',
    prizeDescription:
      'Limited-capacity collector draw showcasing instant capacity lock once remaining ticket slots reach zero.',
    prizeImageUrl: '/images/prizes/monolith.jpg',
    ticketPrice: 99,
    currency: 'INR',
    maxEntries: 10000,
    currentEntries: 9998,
    startDate: '2026-12-10',
    closingTime: '2026-12-15T18:00',
    finalResultTime: '2026-12-15T20:00',
    status: 'ACTIVE',
    countdownEndsAtMs: Date.UTC(2026, 11, 15, 18, 0, 0),
  },
  {
    drawId: 'BG-DRAW-2026-00',
    name: 'Imperial Vault Series',
    description:
      'Completed draw with finalized cryptographic verification and three published winner positions.',
    prizeTitle: 'Imperial Anodized Vault Suite',
    prizeDescription:
      'Concluded series with verified First, Second, and Third position winner announcements.',
    prizeImageUrl: '/images/prizes/vault.jpg',
    ticketPrice: 149,
    currency: 'INR',
    maxEntries: 25000,
    currentEntries: 25000,
    startDate: '2026-11-15',
    closingTime: '2026-11-30T18:00',
    finalResultTime: '2026-11-30T20:00',
    status: 'COMPLETED',
    auditHash: '8f4e2a9c71b0d43e92a11c8b4f7029e5a1d9c3f8b2e4a7d1065f3e2c1b9a84d2',
  },
];

export const PREVIEW_WINNERS: DemonstrationWinner[] = [
  {
    winnerId: 'BG-WIN-2026-00-1',
    drawId: 'BG-DRAW-2026-00',
    drawName: 'Imperial Vault Series',
    userId: 'demo-participant-01',
    displayName: 'Aarav K.',
    ticketId: 'BG-DEMO-014892',
    position: 1,
    positionLabel: 'First Demonstration Winner',
    prizeTitle: '1st Prize · Imperial Anodized Vault Suite + Gold Trophy',
    showOnHomepage: true,
    auditSeed: 'csprng-sha256-91a4c8d2',
    simulated: true,
  },
  {
    winnerId: 'BG-WIN-2026-00-2',
    drawId: 'BG-DRAW-2026-00',
    drawName: 'Imperial Vault Series',
    userId: 'demo-participant-02',
    displayName: 'Elena V.',
    ticketId: 'BG-DEMO-003417',
    position: 2,
    positionLabel: 'Second Demonstration Winner',
    prizeTitle: '2nd Prize · Collector Silver & Gold Reserve',
    showOnHomepage: true,
    auditSeed: 'csprng-sha256-91a4c8d2',
    simulated: true,
  },
  {
    winnerId: 'BG-WIN-2026-00-3',
    drawId: 'BG-DRAW-2026-00',
    drawName: 'Imperial Vault Series',
    userId: 'demo-participant-03',
    displayName: 'Marcus T.',
    ticketId: 'BG-DEMO-022105',
    position: 3,
    positionLabel: 'Third Demonstration Winner',
    prizeTitle: '3rd Prize · Verified Edition Commemorative Crest',
    showOnHomepage: true,
    auditSeed: 'csprng-sha256-91a4c8d2',
    simulated: true,
  },
];
