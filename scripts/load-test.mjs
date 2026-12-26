#!/usr/bin/env node
/**
 * Safe Local Load & Resilience Benchmark Script for BLACK GOLD
 * Targets ONLY local Next.js server endpoints (never calls external payment gateways or Google APIs).
 */

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 25));
const DURATION_MS = Math.max(2000, Number(process.env.DURATION_MS || 6000));

const TARGETS = [
  { name: 'GET /api/health', url: `${BASE_URL}/api/health`, method: 'GET' },
  { name: 'GET /api/time', url: `${BASE_URL}/api/time`, method: 'GET' },
  { name: 'GET /api/draws', url: `${BASE_URL}/api/draws`, method: 'GET' },
];

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 10) / 10;
}

async function runTarget(target) {
  const latencies = [];
  const statusCounts = {};
  let total = 0;
  let networkErrors = 0;
  const stopAt = Date.now() + DURATION_MS;

  const worker = async () => {
    while (Date.now() < stopAt) {
      const t0 = performance.now();
      try {
        const res = await fetch(target.url, {
          method: target.method,
          headers: { 'x-load-test': 'local-safe' },
          signal: AbortSignal.timeout(5000),
        });
        await res.arrayBuffer();
        const ms = performance.now() - t0;
        latencies.push(ms);
        statusCounts[res.status] = (statusCounts[res.status] || 0) + 1;
      } catch {
        networkErrors += 1;
      }
      total += 1;
    }
  };

  const startedAt = performance.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const elapsedSec = (performance.now() - startedAt) / 1000;

  latencies.sort((a, b) => a - b);
  const avg =
    latencies.length > 0
      ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 10) / 10
      : 0;

  return {
    name: target.name,
    concurrency: CONCURRENCY,
    elapsedSec: Math.round(elapsedSec * 100) / 100,
    totalRequests: total,
    rps: Math.round((total / elapsedSec) * 10) / 10,
    avgMs: avg,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    statusCounts,
    networkErrors,
  };
}

async function main() {
  console.log(
    `Running safe local load test against ${BASE_URL} (concurrency=${CONCURRENCY}, duration=${DURATION_MS}ms per endpoint)...`,
  );
  const summary = [];
  for (const target of TARGETS) {
    const result = await runTarget(target);
    summary.push(result);
    console.log(JSON.stringify(result));
  }
  console.log('\nLoad benchmark complete (single local container).');
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
