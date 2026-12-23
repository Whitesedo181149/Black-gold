# BLACK GOLD Enterprise Deployment, Scalability & Disaster Recovery Guide

This document describes the production architecture implemented in the codebase alongside the external cloud infrastructure and validation steps required to scale **BLACK GOLD** safely from single-instance preview to high-concurrency production (targeting 500,000+ concurrent active users).

---

## 1. Application Architecture Implemented in Code

### 1.1 Edge Security & Traffic Protection (`/middleware.ts`)
- Attaches security headers to every response: `X-Request-Id`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Strict-Transport-Security`.
- Enforces sliding-window per-IP rate limits on `/api/*` routes (`429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers).
- Automatically switches to shared distributed rate limiting across multiple instances whenever `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured.

### 1.2 Resilience, Circuit Breakers & Caching (`/lib/enterprise-resilience.ts`)
- `fetchWithResilience`: wraps upstream calls (`razorpay`, `firestore`, `google_certs`) with `AbortController` timeouts, exponential backoff + jitter on transient failures (`429`/`5xx`/network timeouts) for idempotent requests, and automatic circuit breakers (`CLOSED` -> `OPEN` -> `HALF_OPEN`) to prevent cascading failures.
- `getCachedValue` / `setCachedValue`: LRU in-memory cache with optional Upstash Redis REST backing (`GET /api/draws` caches for 10s + `s-maxage=10, stale-while-revalidate=30`).
- Live instance telemetry: tracks concurrent requests, active 5-minute user window, route Avg/P95/P99 latency, CPU/RSS/heap usage, auth lockouts, payment metrics, security alerts, error logs, and verified webhook delivery logs.

### 1.3 Auth & Multi-Device Session Recovery
- Distributed-ready 5-attempt / 1-hour account + IP login lockout (`/api/auth/login-attempt` & `/lib/login-rate-limit.ts`).
- Client auth mutex + `sessionStorage` transient form preservation + offline banner (`/components/PlatformProvider.tsx`, `/components/AuthModal.tsx`).
- Periodic 40-minute & reconnect-triggered Firebase ID token renewal.
- Multi-device session registry (`/users/{uid}/sessions/{sessionId}`) allowing users to view active devices and revoke other sessions.

### 1.4 Payment Safety, Disconnection Recovery & Refunds
- **Pre-checkout ledger**: `POST /api/razorpay/create-order` checks Razorpay for any already-captured payment on unresolved orders for `(uid, drawId)` before creating a new order, reuses fresh pending orders via `idempotencyKey`, and records `paymentTransactions/{orderId}` (`PAYMENT_PENDING`) in Firestore.
- **Disconnection recovery**: Client stores active pending order state, transitions to `PAYMENT_PROCESSING`, auto-reconciles when connectivity returns, and exposes **"Verify Payment Status"** (`POST /api/razorpay/reconcile`).
- **Atomic idempotent ticket issuance**: `enterDemonstrationDraw` checks `paymentTransactions/{orderId}` inside `runTransaction` and enforces atomic creation (`ticketsIssued == true` bound in `/firestore.rules`), guaranteeing no duplicate tickets or double charges.
- **API-Key Verified Callbacks & Optional Signed Webhooks**: `POST /api/razorpay/webhook` verifies incoming payment/order/refund notifications directly with Razorpay's API using `RAZORPAY_KEY_ID` & `RAZORPAY_KEY_SECRET` (or `X-Razorpay-Signature` HMAC-SHA256 if `RAZORPAY_WEBHOOK_SECRET` is also set) and deduplicates repeated deliveries.
- **Refund management**: `POST /api/razorpay/refund` (Admin-only) supports full & partial Razorpay refunds with duplicate-refund blocking (`409 Conflict`), distinct lifecycle tracking (`REFUND_INITIATED`, `REFUND_PROCESSING`, `REFUND_COMPLETED`, `REFUND_FAILED`), and gateway reconciliation.

---

## 2. External Cloud Infrastructure Required for 500,000+ Concurrent Users

> **Important Capacity Note**: A single Next.js container cannot serve 500,000 concurrent users by itself. Before claiming 500k+ concurrent capacity, provision and load-test the external infrastructure below.

### 2.1 Compute & Horizontal Autoscaling
- **Cloud Run / Kubernetes (GKE / EKS)**:
  - Container image: `npm run build && npm run start` (listening on port `3000`).
  - Liveness & readiness probe: `GET /api/health` (verifies Firestore reachability and gateway circuit state).
  - Horizontal Pod Autoscaler / Cloud Run concurrency: `minInstances >= 4`, `maxInstances >= 200+`, target CPU 60% or concurrency 80–120 req/instance.
- **Global Load Balancing & CDN**:
  - Place Google Cloud External Application Load Balancer + Cloud Armor (or Cloudflare Enterprise) in front of compute.
  - Cache static `/_next/static/*`, images, and `GET /api/draws` (`s-maxage=10, stale-while-revalidate=30`) at the CDN edge to absorb 90%+ of read traffic.

### 2.2 Distributed Cache & Rate Limiting (Redis)
- Provision **Upstash Redis** (or VPC-connected Memorystore Redis behind an HTTP proxy) and set:
  - `UPSTASH_REDIS_REST_URL`
  - `UPSTASH_REDIS_REST_TOKEN`
- All instances automatically share `/middleware.ts` IP rate limits, `/api/auth/login-attempt` lockouts, and `/api/draws` cache entries.

### 2.3 Cloud Firestore High-Concurrency Tuning
- **Composite Indexes** (create in Firebase Console):
  - `paymentTransactions`: `(userId ASC, createdAt DESC)` and `(status ASC, escalatedToAdmin ASC)`
  - `tickets`: `(userId ASC, entryDate DESC)` and `(drawId ASC, ticketStatus ASC)`
  - `notifications`: `(userId ASC, read ASC)`
- **Hot-Document Scaling (1 write/sec Firestore doc limit)**:
  - Currently `counters/tickets` and `demonstrationDraws/{drawId}.currentEntries` use single-document transactions. At very high ticket purchase bursts (>500 purchases/sec on a single draw), migrate `counters/tickets` and per-draw counters to **distributed sharded counters** (e.g., 50–100 shards aggregated asynchronously via Cloud Functions / Cloud Tasks).
- **Automated Backups & Disaster Recovery (DR)**:
  - Enable **Firestore Point-in-Time Recovery (PITR)** and daily scheduled exports to a multi-region Cloud Storage bucket (`gs://.../firestore-backups`).
  - Maintain multi-region Firestore (`nam5` or `eur3` / `asia-south1` replica strategy per compliance region).

### 2.4 Razorpay API Key Verification & Reconciliation Cron
1. Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in production secrets (`RAZORPAY_WEBHOOK_SECRET` is optional because `/api/razorpay/webhook` and `/api/razorpay/reconcile` verify transactions directly against Razorpay using your API Key & Secret).
2. In Razorpay Dashboard -> Webhooks (optional), configure endpoint:
   `https://<your-domain>/api/razorpay/webhook`
   Events: `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed`, `refund.failed`.
3. Schedule a Cloud Scheduler job every 5 minutes calling `POST /api/razorpay/reconcile` with an authorized admin service account or review escalated orders (>15 minutes pending) inside Admin Panel -> `N. Payments & Refunds`.

---

## 3. Running Safe Local Load Benchmarks

Use the included script to benchmark the local Next.js instance safely (never targets Razorpay or Google APIs):

```bash
node scripts/load-test.mjs
```

Optional overrides:
- `BASE_URL=http://127.0.0.1:3000`
- `CONCURRENCY=40`
- `DURATION_MS=8000`
