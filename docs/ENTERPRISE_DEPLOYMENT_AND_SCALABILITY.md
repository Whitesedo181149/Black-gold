# BLACK GOLD Enterprise Deployment, Scalability & Disaster Recovery Guide

This document describes the production architecture implemented in the codebase alongside the external cloud infrastructure and validation steps required to scale **BLACK GOLD** safely from single-instance preview to high-concurrency production (targeting 500,000+ concurrent active users).

---

## 1. Application Architecture Implemented in Code

### 1.1 Edge Security & Traffic Protection (`/middleware.ts`)
- Attaches security headers to every response: `X-Request-Id`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Strict-Transport-Security`.
- Enforces sliding-window per-IP rate limits on `/api/*` routes (`429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers).
- Automatically switches to shared distributed rate limiting across multiple instances whenever `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured.

### 1.2 Resilience, Circuit Breakers & Caching (`/lib/enterprise-resilience.ts`)
- `fetchWithResilience`: wraps upstream calls (`youpi_pg`, `firestore`, `google_certs`) with `AbortController` timeouts, exponential backoff + jitter on transient failures (`429`/`5xx`/network timeouts) for idempotent requests, and automatic circuit breakers (`CLOSED` -> `OPEN` -> `HALF_OPEN`) to prevent cascading failures.
- `getCachedValue` / `setCachedValue`: LRU in-memory cache with optional Upstash Redis REST backing (`GET /api/draws` caches for 10s + `s-maxage=10, stale-while-revalidate=30`).
- Live instance telemetry: tracks concurrent requests, active 5-minute user window, route Avg/P95/P99 latency, CPU/RSS/heap usage, auth lockouts, payment metrics, security alerts, error logs, and verified webhook delivery logs.

### 1.3 Auth & Multi-Device Session Recovery
- Distributed-ready 5-attempt / 1-hour account + IP login lockout (`/api/auth/login-attempt` & `/lib/login-rate-limit.ts`).
- Client auth mutex + `sessionStorage` transient form preservation + offline banner (`/components/PlatformProvider.tsx`, `/components/AuthModal.tsx`).
- Periodic 40-minute & reconnect-triggered Firebase ID token renewal.
- Multi-device session registry (`/users/{uid}/sessions/{sessionId}`) allowing users to view active devices and revoke other sessions.

### 1.4 Youpi PG UPI Safety, UTR Verification & Refunds
- **Pre-checkout ledger**: `POST /api/youpi-pg/create-order` checks unresolved orders for `(uid, drawId)` before creating a new order, reuses fresh pending orders via `idempotencyKey`, computes minor-unit INR amounts using `bigint` arithmetic (`toPaise`), and records `paymentTransactions/{orderId}` (`PAYMENT_PENDING`) in Firestore.
- **Disconnection & UTR recovery**: Users submit their 12-digit NPCI UTR (`POST /api/youpi-pg/submit-utr`) transitioning the order to `PAYMENT_PROCESSING`, auto-reconcile via `POST /api/youpi-pg/reconcile`, and never issue paid tickets until verified.
- **Atomic ticket issuance**: Super Admin bank-statement verification (`POST /api/youpi-pg/admin-verify` + `adminIssuePaidTicketsForOrder`) or verified external Youpi PG portal callbacks atomically bind issued tickets to `paymentTransactions/{orderId}`.
- **Signed Webhooks**: `POST /api/youpi-pg/webhook` verifies `X-Gateway-Signature: sha256=...`, `X-Gateway-Timestamp`, and `X-Gateway-Delivery` HMAC-SHA256 payloads with replay window protection.
- **Refund management**: `POST /api/youpi-pg/refund` (Admin-only) records full or partial UPI refunds with duplicate-refund blocking (`409 Conflict`) and optional return UTR tracking.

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

### 2.4 Youpi PG Configuration & Bank Reconciliation Cron
1. Configure `YOUPI_PG_VPA` (or set Merchant UPI VPA in Admin Panel -> `K. Site Settings`) for zero-fee Direct NPCI UPI QR + UTR verification, OR set `YOUPI_PG_API_URL`, `YOUPI_PG_MERCHANT_ID`, `YOUPI_PG_API_KEY`, and `YOUPI_PG_WEBHOOK_SECRET` for an external Youpi PG Core Portal.
2. In your external Youpi PG Merchant Portal (optional), configure webhook endpoint:
   `https://<your-domain>/api/youpi-pg/webhook`
3. Use Admin Panel -> `N. Payments & Refunds` (including the built-in Bank Statement CSV/SMS UTR Quick-Matcher) or schedule `POST /api/youpi-pg/reconcile` every 5 minutes for escalated orders.

---

## 3. Running Safe Local Load Benchmarks

Use the included script to benchmark the local Next.js instance safely (never targets external payment gateways or Google APIs):

```bash
node scripts/load-test.mjs
```

Optional overrides:
- `BASE_URL=http://127.0.0.1:3000`
- `CONCURRENCY=40`
- `DURATION_MS=8000`
