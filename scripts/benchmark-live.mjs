#!/usr/bin/env node
// Live-cluster benchmark driver for NexusForge.
//
// Usage:
//   NEXUSFORGE_TOKEN=... NEXUSFORGE_URL=http://localhost:8787 \
//     node scripts/benchmark-live.mjs [1 2 5 10 20]
//
// Requires a running server in NF_MODE=live. It first runs one /api/benchmark
// cycle (network create, VM boot/resize, first guest exec, snapshot, cleanup),
// then submits N concurrent idempotent strict-isolation workloads per requested
// count, records p50/p95 for provision/execution/cleanup using real Virtax wall
// clock timings, and skips a count when the cluster lacks free capacity.
// Raw results are written to reports/live-bench-<timestamp>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = (process.env.NEXUSFORGE_URL || "http://localhost:8787").replace(/\/$/, "");
const TOKEN = process.env.NEXUSFORGE_TOKEN || "";
if (!TOKEN) {
  console.error("FAIL: NEXUSFORGE_TOKEN is required (admin/operator token)");
  process.exit(1);
}
const counts = process.argv.slice(2).map((v) => Number(v));
const requested = counts.length ? counts : [1];
if (requested.some((n) => !Number.isInteger(n) || n < 1 || n > 100)) {
  console.error("FAIL: counts must be integers between 1 and 100");
  process.exit(1);
}

async function api(method, route, body) {
  const res = await fetch(BASE + route, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status}: ${data.error || text}`);
  return data;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ACTIVE = new Set(["queued", "scheduling", "provisioning", "running", "recovering", "cleaning"]);

function pct(values, p) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
function stats(values) {
  const vals = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!vals.length) return null;
  return {
    n: vals.length,
    min: Math.min(...vals),
    p50: pct(vals, 50),
    p95: pct(vals, 95),
    max: Math.max(...vals),
    avg: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length),
  };
}

const health = await (await fetch(BASE + "/api/health")).json();
if (health.ok !== true || health.mode !== "live" || health.status !== "ready") {
  throw new Error(`Refusing to benchmark: server is not live/ready (${JSON.stringify(health)})`);
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = process.env.NF_BENCH_OUT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "reports");
mkdirSync(outDir, { recursive: true });
const report = {
  at: new Date().toISOString(),
  mode: "live",
  virtaxBuild: health.virtaxBuild,
  sdk: health.sdk,
  cycle: null,
  concurrency: [],
  note: "Live wall-clock timings against a real Virtax cluster. Host OS/kernel/CPU/RAM must be recorded manually from the server; see BENCHMARKS.md.",
};

console.log("Running single-cycle live benchmark (network → checkout/VM boot+resize → first exec → snapshot → cleanup)…");
const cycleRes = await api("POST", "/api/benchmark");
const b = cycleRes.benchmark;
if (!b || b.mode !== "live" || b.cleaned !== true) {
  throw new Error(`Single-cycle benchmark invalid: ${JSON.stringify(cycleRes)}`);
}
report.cycle = {
  id: b.id,
  worker: b.worker,
  cpus: b.cpus,
  memoryMb: b.memoryMb,
  networkMs: b.networkMs,
  provisionMs: b.provisionMs,
  execMs: b.execMs,
  snapshotMs: b.snapshotMs,
  cleanupMs: b.cleanupMs,
  totalMs: b.totalMs,
  execOutput: b.execOutput,
  cleaned: b.cleaned,
};
console.log(
  `cycle ${b.id}: network ${b.networkMs}ms · provision ${b.provisionMs}ms · exec ${b.execMs}ms · snapshot ${b.snapshotMs}ms · cleanup ${b.cleanupMs}ms · total ${b.totalMs}ms (${b.worker})`,
);

for (const n of requested) {
  const stateRes = await api("GET", "/api/state");
  const state = stateRes;
  const workers = state.hosts.filter((h) => h.kind === "worker" && h.health === "alive" && h.placement === "included");
  const totalCpu = workers.reduce((sum, h) => sum + (h.cpus || 0), 0);
  const totalMemMb = workers.reduce((sum, h) => sum + Math.floor((h.memoryTotalBytes || 0) / (1024 * 1024)), 0);
  const activeWorkloads = state.workloads.filter((w) => ACTIVE.has(w.status));
  const activeEnvs = state.environments.filter((e) => ["provisioning", "running", "paused"].includes(e.phase));
  const usedCpu = activeWorkloads.reduce((s, w) => s + (w.vcpu || 0), 0) + activeEnvs.reduce((s, e) => s + (e.cpus || 0), 0);
  const usedMemMb = activeWorkloads.reduce((s, w) => s + (w.memoryMb || 0), 0) + activeEnvs.reduce((s, e) => s + (e.memoryMb || 0), 0);
  const freeCpu = totalCpu - usedCpu;
  const freeMemMb = totalMemMb - usedMemMb;
  // Each benchmark workload asks for 1 vCPU / 512 MiB under the strict policy.
  if (freeCpu < n || freeMemMb < n * 512) {
    const skipped = { n, skipped: true, reason: `insufficient capacity: free ${freeCpu} vCPU / ${freeMemMb} MiB, need ${n} vCPU / ${n * 512} MiB` };
    report.concurrency.push(skipped);
    console.warn(`SKIP n=${n}: ${skipped.reason}`);
    continue;
  }
  console.log(`Submitting ${n} concurrent live workloads (1 vCPU / 512 MiB, strict isolation)…`);
  const batchStart = Date.now();
  const created = await Promise.all(
    Array.from({ length: n }, (_, i) =>
      api("POST", "/api/workloads", {
        engine: "general",
        name: `live-bench-n${n}-${i + 1}`,
        command: "set -e; echo NF_BENCH_OK; uname -srm; nproc",
        cpus: 1,
        memoryMb: 512,
        timeoutSec: 180,
        policyId: "strict",
      }),
    ),
  );
  const ids = created.map((entry) => entry.workload.id);
  const deadline = Date.now() + 360_000;
  let final = [];
  while (true) {
    final = await Promise.all(ids.map(async (id) => (await api("GET", `/api/workloads/${id}`)).workload));
    if (final.every((w) => ["completed", "failed", "cancelled"].includes(w.status))) break;
    if (Date.now() > deadline) throw new Error(`timed out waiting for n=${n} batch`);
    await sleep(1500);
  }
  const failed = final.filter((w) => w.status !== "completed" || w.exitCode !== 0 || !w.security?.egressVerified);
  if (failed.length) {
    throw new Error(`n=${n}: ${failed.length}/${n} workloads failed validation: ${failed.slice(0, 2).map((w) => `${w.name}:${w.statusReason || w.status}`).join("; ")}`);
  }
  const shapesOk = final.every((w) => (w.security?.checks ?? []).every((c) => c.passed));
  if (!shapesOk) throw new Error(`n=${n}: a workload failed its isolation/shape checks`);
  const wallMs = Date.now() - batchStart;
  const entry = {
    n,
    skipped: false,
    wallMs,
    serverCount: workers.length,
    workerCapacity: { totalCpu, totalMemMb },
    provisionMs: stats(final.map((w) => w.provisionMs)),
    startupMs: stats(final.map((w) => w.startupMs)),
    executionMs: stats(final.map((w) => w.executionMs)),
    cleanupMs: stats(final.map((w) => w.cleanupMs)),
    totalMs: stats(final.map((w) => w.totalMs)),
    recoveryMs: stats(final.map((w) => w.recoveryMs)),
    exitCodes: [...new Set(final.map((w) => w.exitCode))],
    machines: final.map((w) => ({ id: w.id, machineId: w.machineId, networkId: w.networkId, worker: w.worker })),
    cleanupVerified: final.every((w) => (w.stages ?? []).find((s) => s.key === "cleanup")?.status === "done"),
  };
  report.concurrency.push(entry);
  console.log(
    `n=${n}: wall ${wallMs}ms · provision p50 ${entry.provisionMs.p50}ms p95 ${entry.provisionMs.p95}ms · exec p50 ${entry.executionMs.p50}ms p95 ${entry.executionMs.p95}ms · cleanup p50 ${entry.cleanupMs.p50}ms p95 ${entry.cleanupMs.p95}ms · cleanupVerified=${entry.cleanupVerified}`,
  );
  if (!entry.cleanupVerified) throw new Error(`n=${n}: cleanup stage not verified for every workload`);
}

const file = path.join(outDir, `live-bench-${stamp}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));
console.log(`Saved live benchmark report: ${file}`);
console.log("Record server host config (OS, kernel, CPU, RAM, Virtax build, storage/network) alongside this report in BENCHMARKS.md.");
