import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { authInfoFor, authenticate, authorize, authEnabled } from "./auth.js";
import { bus } from "./bus.js";
import { HttpError, errorMessage } from "./errors.js";
import { Runtime, type EnvironmentInput, type WorkloadInput } from "./runtime.js";
import { POLICIES } from "./policies.js";
import type { BusEvent, Engine, WorkloadStatus } from "./types.js";

// Load environment files from the workspace root and the server directory.
// NF_ENV_FILE can point at a single explicit file (useful for deployments and
// isolated startup tests); otherwise both default locations are checked.
const envFiles = process.env.NF_ENV_FILE
  ? [path.resolve(process.env.NF_ENV_FILE)]
  : [path.resolve(process.cwd(), "../.env"), path.resolve(process.cwd(), ".env")];
for (const candidate of envFiles) {
  if (existsSync(candidate)) loadEnv({ path: candidate, override: false });
}

const PORT = Number(process.env.PORT ?? process.env.NF_PORT ?? 8787);
const HOST = process.env.HOST ?? "0.0.0.0";
const WEB_DIST = fileURLToPath(new URL("../../web/dist", import.meta.url));

let runtime: Runtime;
try {
  runtime = new Runtime();
} catch (error) {
  console.error(`[nexusforge] FATAL: ${errorMessage(error)}`);
  process.exit(1);
}

const app = express();
app.disable("x-powered-by");
app.use(cors());
app.use(express.json({ limit: "1mb" }));

type Handler = (req: Request, res: Response) => Promise<void> | void;

function route(handler: Handler) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => handler(req, res))
      .catch(next);
  };
}

function pickStrings<T extends object>(source: unknown, keys: readonly string[]): T {
  const out: Record<string, unknown> = {};
  if (!source || typeof source !== "object") return out as unknown as T;
  const record = source as Record<string, unknown>;
  for (const key of keys) {
    if (record[key] !== undefined) out[key] = record[key];
  }
  return out as unknown as T;
}

function workloadInputFromBody(body: unknown): WorkloadInput {
  // Internal fields (origin, stressRunId, seedKey) are never accepted from API callers.
  return pickStrings<WorkloadInput>(body, [
    "engine",
    "name",
    "task",
    "repo",
    "branch",
    "scanType",
    "command",
    "cpus",
    "memoryMb",
    "timeoutSec",
    "policyId",
    "failOnce",
  ]);
}

function environmentInputFromBody(body: unknown): EnvironmentInput {
  return pickStrings<EnvironmentInput>(body, ["name", "policyId", "cpus", "memoryMb", "engine"]);
}

// ---------------------------------------------------------------------------
// Health & bootstrap
// ---------------------------------------------------------------------------

app.get("/api/health", (_req, res) => {
  const state = runtime.getState();
  const healthy = runtime.isReady() && state.meta.status === "ready";
  res.status(state.meta.status === "error" ? 503 : 200).json({
    ok: healthy,
    status: state.meta.status,
    mode: state.meta.mode,
    label: state.meta.label,
    initialized: runtime.isReady(),
    virtaxBuild: state.meta.virtaxBuild,
    sdk: state.meta.virtaxSdk,
    uptimeSec: Math.round((Date.now() - state.meta.startedAt) / 1000),
  });
});

// Everything under /api (except /api/health above) and /metrics goes through
// token authentication + RBAC when NF_AUTH_TOKENS / NF_API_TOKEN is configured.
app.use(["/api", "/metrics"], authenticate, authorize);

app.get("/api/state", (_req, res) => {
  res.json({ ...runtime.getState(), auth: authInfoFor(res) });
});

// ---------------------------------------------------------------------------
// Server-Sent Events
// ---------------------------------------------------------------------------

app.get("/api/events", (req, res) => {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write(`retry: 2000\n\n`);

  const send = (event: BusEvent) => {
    try {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`);
    } catch {
      // connection closed while writing; the close handler removes the subscription
    }
  };
  const unsubscribe = bus.subscribe(send);
  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      // ignore
    }
  }, 15000);

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
});

// ---------------------------------------------------------------------------
// Workloads
// ---------------------------------------------------------------------------

app.get(
  "/api/workloads",
  route(async (req, res) => {
    await runtime.ready();
    const { status, engine, origin, stressRunId, limit } = req.query;
    let workloads = runtime.getState().workloads;
    if (typeof status === "string" && status) workloads = workloads.filter((w) => w.status === status);
    if (typeof engine === "string" && engine) workloads = workloads.filter((w) => w.engine === engine);
    if (typeof origin === "string" && origin) workloads = workloads.filter((w) => w.origin === origin);
    if (typeof stressRunId === "string" && stressRunId) {
      workloads = workloads.filter((w) => w.spec.stressRunId === stressRunId);
    }
    const max = typeof limit === "string" ? Math.max(1, Math.min(500, Number(limit) || 100)) : 200;
    res.json({ workloads: workloads.slice(0, max) });
  }),
);

app.post(
  "/api/workloads",
  route(async (req, res) => {
    await runtime.ready();
    const workload = runtime.createWorkload(workloadInputFromBody(req.body));
    res.status(201).json({ workload });
  }),
);

app.get(
  "/api/workloads/:id",
  route(async (req, res) => {
    await runtime.ready();
    const workload = runtime.getWorkload(req.params.id);
    if (!workload) throw new HttpError(404, "Workload not found");
    res.json({ workload });
  }),
);

app.post(
  "/api/workloads/:id/cancel",
  route(async (req, res) => {
    await runtime.ready();
    const workload = runtime.cancelWorkload(req.params.id);
    res.json({ workload });
  }),
);

app.post(
  "/api/workloads/:id/retry",
  route(async (req, res) => {
    await runtime.ready();
    const workload = runtime.retryWorkload(req.params.id);
    res.status(201).json({ workload });
  }),
);

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

app.get(
  "/api/environments",
  route(async (req, res) => {
    res.json({ environments: runtime.getState().environments });
  }),
);

app.post(
  "/api/environments",
  route(async (req, res) => {
    await runtime.ready();
    const environment = await runtime.createPersistentEnvironment(environmentInputFromBody(req.body));
    res.status(201).json({ environment });
  }),
);

app.post(
  "/api/environments/:id/action",
  route(async (req, res) => {
    await runtime.ready();
    const action = (req.body as { action?: unknown } | undefined)?.action;
    const environment = await runtime.environmentAction(req.params.id, action);
    res.json({ environment });
  }),
);

for (const action of ["start", "stop", "pause", "resume", "hibernate", "wake"] as const) {
  app.post(
    `/api/environments/:id/${action}`,
    route(async (req, res) => {
      await runtime.ready();
      const environment = await runtime.environmentAction(req.params.id, action);
      res.json({ environment });
    }),
  );
}

app.post(
  "/api/environments/:id/migrate",
  route(async (req, res) => {
    await runtime.ready();
    const to = (req.body as { to?: unknown } | undefined)?.to;
    const result = await runtime.migrateEnvironment(req.params.id, to);
    res.json(result);
  }),
);

app.post(
  "/api/environments/:id/snapshot",
  route(async (req, res) => {
    await runtime.ready();
    const template = await runtime.snapshotEnvironment(req.params.id);
    res.status(201).json({ template });
  }),
);

app.post(
  "/api/environments/:id/clone",
  route(async (req, res) => {
    await runtime.ready();
    const result = await runtime.cloneEnvironment(req.params.id);
    res.status(201).json(result);
  }),
);

app.delete(
  "/api/environments/:id",
  route(async (req, res) => {
    await runtime.ready();
    const result = await runtime.terminateEnvironment(req.params.id);
    res.json(result);
  }),
);

// ---------------------------------------------------------------------------
// Templates (golden + environment snapshots)
// ---------------------------------------------------------------------------

app.get("/api/templates", (_req, res) => {
  res.json({ templates: runtime.getState().templates });
});

app.post(
  "/api/templates/:id/clone",
  route(async (req, res) => {
    await runtime.ready();
    const body = pickStrings<{ name?: unknown; policyId?: unknown; cpus?: unknown; memoryMb?: unknown }>(req.body, [
      "name",
      "policyId",
      "cpus",
      "memoryMb",
    ]);
    const environment = await runtime.cloneTemplate(req.params.id, body);
    res.status(201).json({ environment });
  }),
);

app.delete(
  "/api/templates/:id",
  route(async (req, res) => {
    await runtime.ready();
    const result = await runtime.deleteTemplate(req.params.id);
    res.json(result);
  }),
);

// ---------------------------------------------------------------------------
// Policies, settings, audit, alerts
// ---------------------------------------------------------------------------

app.get("/api/policies", (_req, res) => {
  res.json({ policies: POLICIES });
});

app.get("/api/settings", (_req, res) => {
  res.json({ settings: runtime.getSettings() });
});

const saveSettings: Handler = (req, res) => {
  const settings = runtime.updateSettings((req.body ?? {}) as Record<string, never>);
  res.json({ settings });
};
app.put("/api/settings", route(saveSettings));
app.patch("/api/settings", route(saveSettings));

app.get(
  "/api/audit",
  route(async (req, res) => {
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 150));
    const category = typeof req.query.category === "string" ? req.query.category : undefined;
    let events = runtime.store.listAudit(limit);
    if (category) events = events.filter((event) => event.category === category);
    res.json({ audit: events });
  }),
);

app.get(
  "/api/alerts",
  route(async (req, res) => {
    res.json({ alerts: runtime.getState().alerts });
  }),
);

app.post(
  "/api/alerts/clear",
  route(async (req, res) => {
    res.json(runtime.clearAlerts());
  }),
);

// ---------------------------------------------------------------------------
// Stress test
// ---------------------------------------------------------------------------

app.post(
  "/api/stress-test",
  route(async (req, res) => {
    const run = await runtime.startStressTest();
    res.status(202).json({ run });
  }),
);

app.get("/api/stress-test", (_req, res) => {
  res.json({ runs: runtime.getState().stressRuns });
});

app.get("/api/stress-test/latest", (_req, res) => {
  res.json({ run: runtime.latestStressRun() ?? null });
});

app.get("/api/stress-test/history", (req, res) => {
  const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 10));
  res.json({ runs: runtime.listStressRuns(limit) });
});

app.get(
  "/api/stress-test/:id",
  route(async (req, res) => {
    const run = runtime.getStressRun(req.params.id);
    if (!run) throw new HttpError(404, "Stress run not found");
    res.json({ run });
  }),
);

// ---------------------------------------------------------------------------
// Benchmark (real provision -> exec -> snapshot -> cleanup timing)
// ---------------------------------------------------------------------------

app.post(
  "/api/benchmark",
  route(async (_req, res) => {
    const result = await runtime.runBenchmark();
    res.json({ benchmark: result });
  }),
);

// ---------------------------------------------------------------------------
// Prometheus metrics
// ---------------------------------------------------------------------------

function labelValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

app.get("/metrics", (_req, res) => {
  const state = runtime.getState();
  const lines: string[] = [];
  const metric = (name: string, help: string, type: "counter" | "gauge" | "summary", samples: { labels?: Record<string, string>; value: number }[]) => {
    lines.push(`# HELP ${name} ${help}`);
    lines.push(`# TYPE ${name} ${type}`);
    for (const sample of samples) {
      const labels = sample.labels
        ? `{${Object.entries(sample.labels)
            .map(([key, val]) => `${key}="${labelValue(val)}"`)
            .join(",")}}`
        : "";
      lines.push(`${name}${labels} ${Number.isFinite(sample.value) ? sample.value : 0}`);
    }
  };

  const statuses: WorkloadStatus[] = [
    "queued",
    "scheduling",
    "provisioning",
    "running",
    "recovering",
    "cleaning",
    "completed",
    "failed",
    "cancelled",
  ];
  metric(
    "nexusforge_workloads_total",
    "Workloads currently known to NexusForge by status.",
    "gauge",
    statuses.map((status) => ({
      labels: { status },
      value: state.workloads.filter((w) => w.status === status).length,
    })),
  );
  const engines: Engine[] = ["agentforge", "flashci", "vmshield", "general"];
  metric(
    "nexusforge_workloads_by_engine",
    "Workloads currently known to NexusForge by engine.",
    "gauge",
    engines.map((engine) => ({
      labels: { engine },
      value: state.workloads.filter((w) => w.engine === engine).length,
    })),
  );
  metric(
    "nexusforge_workloads_completed_by_engine",
    "Completed workloads by engine.",
    "counter",
    engines.map((engine) => ({
      labels: { engine },
      value: state.workloads.filter((w) => w.engine === engine && w.status === "completed").length,
    })),
  );
  metric(
    "nexusforge_workloads_recovered_total",
    "Workloads that completed after at least one automatic recovery.",
    "counter",
    [{ value: state.workloads.filter((w) => w.recoveries > 0 && w.status === "completed").length }],
  );
  metric(
    "nexusforge_environment_migrations_total",
    "Successful live migrations of running microVMs between workers via Virtax machine.move.",
    "counter",
    [{ value: runtime.getMigrationCount() }],
  );
  const workers = state.hosts.filter((host) => host.kind === "worker");
  metric(
    "nexusforge_host_cpu_percent",
    "CPU utilization per Virtax worker (source labeled in nexusforge_host_metric_source).",
    "gauge",
    workers.map((host) => ({ labels: { host: host.name }, value: host.cpuPct })),
  );
  metric(
    "nexusforge_host_memory_percent",
    "Memory utilization per Virtax worker (source labeled in nexusforge_host_metric_source).",
    "gauge",
    workers.map((host) => ({ labels: { host: host.name }, value: host.memPct })),
  );
  metric(
    "nexusforge_host_vms",
    "Active microVMs allocated per Virtax worker.",
    "gauge",
    workers.map((host) => ({ labels: { host: host.name }, value: host.activeVms })),
  );
  metric(
    "nexusforge_host_metric_source",
    "Whether CPU/memory values came from Virtax node telemetry (1) or are modeled from allocations (0).",
    "gauge",
    workers.flatMap((host) => [
      { labels: { host: host.name, metric: "cpu" }, value: host.cpuSource === "virtax" ? 1 : 0 },
      { labels: { host: host.name, metric: "memory" }, value: host.memSource === "virtax" ? 1 : 0 },
    ]),
  );
  metric(
    "nexusforge_environments",
    "Environments by kind and phase.",
    "gauge",
    ["workload", "persistent"].flatMap((kind) =>
      ["provisioning", "running", "paused", "stopped", "hibernated", "error"].map((phase) => ({
        labels: { kind, phase },
        value: state.environments.filter((env) => env.kind === kind && env.phase === phase).length,
      })),
    ),
  );
  const activeAlerts = state.alerts.filter((alert) => !alert.resolvedAt);
  metric(
    "nexusforge_alerts_active",
    "Unresolved alerts by severity.",
    "gauge",
    ["info", "warning", "critical"].map((severity) => ({
      labels: { severity },
      value: activeAlerts.filter((alert) => alert.severity === severity).length,
    })),
  );

  const completedRuns = state.stressRuns.filter((run) => run.status !== "running");
  const latestRun = state.stressRuns[0];
  if (latestRun) {
    metric(
      "nexusforge_stress_last_run_info",
      "Latest stress run result.",
      "gauge",
      [
        { labels: { status: latestRun.status, mode: latestRun.mode }, value: 1 },
        { labels: { metric: "completed" }, value: latestRun.summary?.completed ?? 0 },
        { labels: { metric: "failed" }, value: latestRun.summary?.failed ?? 0 },
        { labels: { metric: "recovered" }, value: latestRun.summary?.recovered ?? 0 },
        { labels: { metric: "avg_startup_ms" }, value: latestRun.summary?.avgStartupMs ?? 0 },
        { labels: { metric: "p95_startup_ms" }, value: latestRun.summary?.p95StartupMs ?? 0 },
        { labels: { metric: "avg_execution_ms" }, value: latestRun.summary?.avgExecutionMs ?? 0 },
        { labels: { metric: "peak_concurrent" }, value: latestRun.summary?.peakConcurrent ?? 0 },
        { labels: { metric: "peak_vcpu" }, value: latestRun.summary?.peakVcpu ?? 0 },
        { labels: { metric: "cleanup_verified" }, value: latestRun.summary?.cleanupVerified ?? 0 },
        { labels: { metric: "rollbacks_verified" }, value: latestRun.summary?.rollbacksVerified ?? 0 },
        {
          labels: { metric: "checks_passed" },
          value: latestRun.checks.filter((check) => check.status === "passed").length,
        },
      ],
    );
    metric(
      "nexusforge_stress_runs_completed_total",
      "Completed stress runs archived in SQLite.",
      "counter",
      [{ value: completedRuns.length }],
    );
  }
  metric(
    "nexusforge_worker_capacity_vcpu",
    "Total vCPU capacity across Virtax workers.",
    "gauge",
    [{ value: workers.reduce((sum, host) => sum + host.cpus, 0) }],
  );
  metric(
    "nexusforge_worker_capacity_memory_bytes",
    "Total memory capacity across Virtax workers.",
    "gauge",
    [{ value: workers.reduce((sum, host) => sum + host.memoryTotalBytes, 0) }],
  );
  metric(
    "nexusforge_allocated_vcpu",
    "vCPU allocated by active workloads and environments.",
    "gauge",
    [{ value: state.metrics[state.metrics.length - 1]?.allocatedVcpu ?? 0 }],
  );
  lines.push(`# HELP nexusforge_build_info Build and mode information.`);
  lines.push(`# TYPE nexusforge_build_info gauge`);
  lines.push(
    `nexusforge_build_info{mode="${labelValue(state.meta.mode)}",sandbox="${state.meta.mode === "sandbox" ? "true" : "false"}",sdk="${labelValue(state.meta.virtaxSdk)}"} 1`,
  );

  res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
  res.send(`${lines.join("\n")}\n`);
});

// ---------------------------------------------------------------------------
// Static dashboard (when web/dist exists) & API fallbacks
// ---------------------------------------------------------------------------

if (existsSync(path.join(WEB_DIST, "index.html"))) {
  app.use(express.static(WEB_DIST, { index: false, maxAge: "1h" }));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/") || req.path === "/api" || req.path === "/metrics") return next();
    res.sendFile(path.join(WEB_DIST, "index.html"));
  });
}

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Error handler
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const status = err instanceof HttpError ? err.status : 500;
  const message = errorMessage(err);
  if (status >= 500) console.error(`[nexusforge] ${req.method} ${req.path} failed:`, err);
  if (res.headersSent) return;
  res.status(status).json({ error: message });
});

let server: ReturnType<typeof app.listen> | undefined;
let shuttingDown = false;

async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[nexusforge] ${signal} received — shutting down`);
  server?.close();
  try {
    await runtime.close();
  } catch {
    // ignore close failures
  }
  process.exit(exitCode);
}

async function main(): Promise<void> {
  try {
    await runtime.start();
  } catch (error) {
    console.error(`[nexusforge] FATAL: ${errorMessage(error)}`);
    console.error("[nexusforge] Startup aborted; no fallback to sandbox mode was attempted.");
    try {
      await runtime.close();
    } catch {
      // ignore close failures during failed startup
    }
    process.exit(1);
  }
  const meta = runtime.getState().meta;
  if (!runtime.isReady() || meta.status !== "ready") {
    console.error(`[nexusforge] FATAL: control plane did not become ready (${meta.initError ?? meta.status})`);
    try {
      await runtime.close();
    } catch {
      // ignore
    }
    process.exit(1);
  }
  if (meta.mode === "sandbox") {
    console.warn("[nexusforge] Explicit sandbox mode: virtax/testing fake control plane; guest execution is simulated. Do not use sandbox results as live verification.");
  }
  if (meta.mode === "live" && !authEnabled()) {
    console.warn("[nexusforge] WARNING: token auth is disabled on a live cluster — set NF_AUTH_TOKENS or NF_API_TOKEN.");
  }
  server = app.listen(PORT, HOST, () => {
    console.log(`[nexusforge] API listening on http://localhost:${PORT} · mode=${meta.mode} · auth=${authEnabled() ? "token + RBAC enabled" : "off (set NF_AUTH_TOKENS or NF_API_TOKEN to enable)"} · dashboard=${existsSync(path.join(WEB_DIST, "index.html")) ? "web/dist" : "run vite dev"}`);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
void main();
