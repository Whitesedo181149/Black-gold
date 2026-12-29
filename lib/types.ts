export type VerifiedStatus = 'UNVERIFIED' | 'PENDING_OTP' | 'VERIFIED';
export type AccountStatus = 'ACTIVE' | 'SUSPENDED';
export type UserRole = 'USER' | 'MODERATOR' | 'SUPER_ADMIN';
export type DrawStatus =
  | 'DRAFT'
  | 'UPCOMING'
  | 'ACTIVE'
  | 'FULL'
  | 'LOCKED'
  | 'RESULT_PENDING'
  | 'COMPLETED';

export type TicketStatus = 'ACTIVE' | 'LOCKED' | 'FINALIZED';
export type ResultStatus =
  | 'PENDING'
  | 'WINNER_1ST'
  | 'WINNER_2ND'
  | 'WINNER_3RD'
  | 'NOT_SELECTED';

export interface UserSessionRecord {
  sessionId: string;
  userId: string;
  deviceLabel: string;
  userAgent: string;
  ipAddress: string;
  revoked: boolean;
  createdAt?: unknown;
  lastActiveAt?: unknown;
}

export interface UserPublic {
  uid: string;
  displayName: string;
  photoUrl?: string;
  verifiedStatus: VerifiedStatus;
  accountStatus: AccountStatus;
  role: UserRole;
  isAdultConfirmed: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserPrivateProfile {
  uid: string;
  fullName: string;
  email: string;
  mobileNumber?: string;
  dateOfBirth?: string;
  state?: string;
  city?: string;
  termsAccepted?: boolean;
  bankHolderName?: string;
  bankCifNumber?: string;
  bankAccountNumber?: string;
  bankIfscCode?: string;
  bankName?: string;
  bankBranch?: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  signupIp?: string;
  lastLoginIp?: string;
  bankUpdatedIp?: string;
  lastLoginAt?: unknown;
  bankUpdatedAt?: unknown;
  emailVerifiedAt?: unknown;
  otpVerifiedAt?: unknown;
  updatedAt?: unknown;
}

export interface DemonstrationDraw {
  drawId: string;
  name: string;
  description?: string;
  prizeTitle: string;
  prizeDescription: string;
  prizeImageUrl: string;
  ticketPrice?: number;
  currency?: string;
  maxEntries: number;
  currentEntries: number;
  startDate: string;
  closingTime?: string;
  finalResultTime?: string;
  status: DrawStatus;
  countdownEndsAtMs?: number;
  lockedAt?: unknown;
  auditHash?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type PaymentLifecycleStatus =
  | 'PAYMENT_PENDING'
  | 'PAYMENT_PROCESSING'
  | 'PAYMENT_SUCCESSFUL'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_CANCELLED'
  | 'REFUND_INITIATED'
  | 'REFUND_COMPLETED'
  | 'REFUND_FAILED';

export type TicketGenerationStatus = 'NOT_REQUIRED' | 'PENDING' | 'ISSUED' | 'FAILED_RETRY';

export interface PaymentTransactionRecord {
  orderId: string;
  idempotencyKey?: string;
  userId: string;
  displayName: string;
  drawId: string;
  drawName: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  currency: string;
  status: PaymentLifecycleStatus;
  gatewayMode?: string;
  gatewayOrderId?: string;
  gatewayPaymentId?: string;
  utrNumber?: string;
  upiApp?: string;
  paymentSignature?: string;
  gatewayVerifiedSig?: string;
  ticketsIssued: boolean;
  issuedTicketIds?: string[];
  ticketGenerationStatus?: TicketGenerationStatus;
  ticketErrorReason?: string;
  escalatedToAdmin?: boolean;
  failureReason?: string;
  cancelledAtIso?: string;
  paymentConfirmedAtIso?: string;
  verifiedByAdmin?: string;
  refundId?: string;
  refundAmount?: number;
  refundStatus?: string;
  refundReason?: string;
  refundUtr?: string;
  refundedByAdmin?: string;
  expiresAtMs?: number;
  createdAtIso: string;
  updatedAtIso: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TicketRecord {
  ticketId: string;
  ticketNumber?: string;
  userId: string;
  userEmail?: string;
  drawId: string;
  drawName: string;
  displayName: string;
  ticketStatus: TicketStatus;
  resultStatus: ResultStatus;
  qrPayload: string;
  qrCodeData?: string;
  ticketPrice?: number;
  amount?: number;
  currency?: string;
  paymentMethod?: string;
  paymentId?: string;
  paymentRef?: string;
  orderId?: string;
  paymentOrderId?: string;
  utrNumber?: string;
  paymentStatus?: 'PAID' | 'FREE';
  entryDate?: unknown;
  createdAt?: unknown;
}

export interface DemonstrationWinner {
  winnerId: string;
  drawId: string;
  drawName: string;
  userId: string;
  displayName: string;
  ticketId: string;
  position: 1 | 2 | 3;
  positionLabel:
    | 'First Demonstration Winner'
    | 'Second Demonstration Winner'
    | 'Third Demonstration Winner';
  prizeTitle?: string;
  showOnHomepage?: boolean;
  auditSeed: string;
  simulated: boolean;
  resultDate?: unknown;
}

export interface AppNotification {
  notificationId: string;
  userId: string;
  title: string;
  message: string;
  type: 'INFO' | 'DRAW_UPDATE' | 'VERIFICATION' | 'RESULT' | 'ADMIN';
  read: boolean;
  createdAt?: unknown;
}

export interface HowItWorksStep {
  step: string;
  title: string;
  description: string;
}

export interface FaqItem {
  question: string;
  answer: string;
}

export interface SocialLinkItem {
  label: string;
  url: string;
}

export interface WebsiteSettings {
  siteName: string;
  tagline: string;
  logoUrl: string;
  backgroundImageUrl: string;
  heroHeadline: string;
  heroSubheadline: string;
  heroTicketPreviewCode: string;
  aboutTitle: string;
  aboutBody: string;
  howItWorksSteps: HowItWorksStep[];
  faqs: FaqItem[];
  contactEmail: string;
  contactPhone: string;
  contactAddress: string;
  footerNote: string;
  seoTitle: string;
  seoDescription: string;
  themeAccent: string;
  socialLinks: SocialLinkItem[];
  merchantUpiVpa?: string;
  merchantPayeeName?: string;
  autoApproveTicketIssuance?: boolean;
  updatedAt?: unknown;
}

export interface AdminLog {
  logId: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  details: string;
  createdAt?: unknown;
}

export interface SupportRequest {
  requestId: string;
  userId: string;
  email: string;
  subject: string;
  message: string;
  status: 'OPEN' | 'IN_REVIEW' | 'RESOLVED';
  adminReply?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AdminUserRecord {
  uid: string;
  email: string;
  role: 'SUPER_ADMIN' | 'MODERATOR' | 'CMS_EDITOR' | 'AUDITOR';
  permissions: string[];
  createdAt?: unknown;
}
