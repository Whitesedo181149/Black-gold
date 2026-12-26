# BLACK GOLD Security Specification (Phase 0)

## 1. Data Invariants
1. **Strict PII, Bank & IP Isolation & Zero Passwords in Firestore**: Public `/users/{userId}` documents contain only `displayName`, `verifiedStatus`, `accountStatus`, `role`, and `isAdultConfirmed`. All PII, bank payout details (`bankAccountHolder`, `bankName`, `bankAccountNumber`, `bankIfscCode`, `upiId`), and network audit IPs (`signupIp`, `lastLoginIp`, `bankUpdatedIp`) live exclusively in `/users/{userId}/private/{docId}` and are readable only by the owner (`request.auth.uid == userId`) or a verified Admin. Passwords are handled exclusively by Firebase Authentication and strictly rejected by Firestore `hasOnly()` rules.
2. **Genuine Email Verification Binding (`email_verified`)**: Neither `verifiedStatus: 'VERIFIED'` nor `emailVerified: true` can be written unless `request.auth.token.email_verified == true`. Unverified Email/Password users cannot update profiles, enter draws, generate tickets, or submit support requests.
3. **5-Attempt / 1-Hour Password & Passcode Lockout**: User sign-in, Admin sign-in, and Admin 2FA passcode endpoints enforce a maximum of 5 failed attempts before applying a 1-hour server-tracked lockout (`429`) and logging failed passcode state in `/adminSecurity/passcode`.
4. **No Self-Escalation of Roles**: A standard user creating or updating `/users/{userId}` cannot set `role` to `SUPER_ADMIN` or `MODERATOR`, cannot set `accountStatus` to anything other than `ACTIVE`, and cannot alter immutable `uid` or `createdAt` or `signupIp`.
5. **1–10 Tickets Per Purchase & 10-Ticket Cap Per User Per Draw**: `/demonstrationEntries/{entryId}` requires `entryId == drawId + '_' + request.auth.uid`, `isVerifiedUser()`, `ticketCount <= 10`, and an atomic increment of `demonstrationDraws/{drawId}.currentEntries` by `1..10` alongside `existsAfter(/tickets/{ticketId})`.
6. **Automatic Draw Closing Enforcement**: When `currentEntries + delta == maxEntries`, the draw transition MUST set `status = 'RESULT_PENDING'`. No user can enter a draw whose status is not `'ACTIVE'` or where `currentEntries + delta > maxEntries`.
7. **Owner-Only Ticket & Support Reads**: `/tickets/{ticketId}`, `/paymentTransactions/{orderId}`, and `/supportRequests/{requestId}` enforce `resource.data.userId == request.auth.uid` on both `get` and `list` (unless `isAdmin()`).
8. **Admin-Only Winner & CMS Publishing**: Only verified Admins (`isAdmin()`) can create/update `/demonstrationWinners`, `/websiteSettings`, `/admins`, and `/adminLogs`.
9. **Server-Verified Payment Gate Before Ticket Issuance**: For paid draws (`ticketPrice > 0`), non-admin ticket creation requires an active `paymentTransactions/{paymentOrderId}` belonging to `request.auth.uid` in status `PAYMENT_SUCCESSFUL` with `gatewayVerifiedSig` or admin verification, transitioning atomically from `ticketsIssued == false` to `true`.

## 2. Dirty Dozen Attack Payloads
1. **Role Escalation on Registration**: Creating `/users/attacker` with `role: "SUPER_ADMIN"` -> `PERMISSION_DENIED`.
2. **Shadow Field / Password Injection**: Writing `/users/u1/private/profile` with `{ ..., password: "secret" }` -> `PERMISSION_DENIED` (blocked by `hasOnly(...)`).
3. **Email Verification Spoofing**: Unverified user (`email_verified == false`) creating `/users/u1` with `verifiedStatus: "VERIFIED"` -> `PERMISSION_DENIED`.
4. **Unverified Draw Entry Bypass**: User with `request.auth.token.email_verified == false` attempting to create `/demonstrationEntries/draw1_u1` -> `PERMISSION_DENIED`.
5. **Cross-User PII Read**: Authenticated `u2` reading `/users/u1/private/profile` -> `PERMISSION_DENIED`.
6. **Duplicate Draw Entry**: User `u1` creating `/demonstrationEntries/draw1_u1` when document already exists -> `PERMISSION_DENIED`.
7. **Orphan Ticket Without Entry**: User `u1` creating `/tickets/BG-DEMO-999999` without atomic `demonstrationEntries` write -> `PERMISSION_DENIED`.
8. **Ticket Status Tampering**: User `u1` updating own `/tickets/BG-DEMO-000001` to `resultStatus: "WINNER_1ST"` -> `PERMISSION_DENIED`.
9. **Unauthorized Winner Creation**: Non-admin `u1` writing `/demonstrationWinners/w1` -> `PERMISSION_DENIED`.
10. **CMS Defacement**: Non-admin `u1` updating `/websiteSettings/main` -> `PERMISSION_DENIED`.
11. **Oversized ID Poisoning**: Attempting to write `/tickets/` with a 256-char or invalid-char document ID -> `PERMISSION_DENIED`.
12. **Blanket Ticket List Scraping**: Non-admin listing `/tickets` without `where('userId', '==', auth.uid)` -> `PERMISSION_DENIED`.
