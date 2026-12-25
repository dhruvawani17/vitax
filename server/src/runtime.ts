import {
  connect,
  failed,
  type Client,
  type DiskId,
  type Egress,
  type Machine,
  type MachineId,
  type Network,
  type NetworkId,
  type Node,
  type OciMachine,
  type OciPoint,
  type OciResume,
  type Phase,
  type PointId,
  type Version,
} from "virtax";
import { control, type Control } from "virtax/testing";
import { bus } from "./bus.js";
import { Store } from "./db.js";
import { CancelledError, ExecutionError, HttpError, RollbackError, errorMessage } from "./errors.js";
import {
  ACTIVE_STATUSES,
  DEFAULT_SETTINGS,
  TERMINAL_STATUSES,
  type Alert,
  type AppState,
  type AuditEvent,
  type BenchmarkResult,
  type ClusterInfo,
  type Engine,
  type EngineStat,
  type EngineSummary,
  type Environment,
  type Host,
  type LogLine,
  type Meta,
  type PolicyId,
  type SecurityCheck,
  type Settings,
  type Stage,
  type StageStatus,
  type StressCheck,
  type StressLane,
  type StressRun,
  type StressSummary,
  type SystemMetricPoint,
  type Template,
  type Workload,
  type WorkloadMetrics,
  type WorkloadSpec,
  type WorkloadStatus,
} from "./types.js";
import { POLICIES, egressFor, getPolicy, normalizeEngine, policyForEngine } from "./policies.js";
import {
  ARTIFACT_PATH,
  ENGINE_DEFAULTS,
  ENGINE_LABELS,
  EGRESS_PROBE_SCRIPT,
  buildPlan,
  describeStep,
  parseFindings,
  scanProfileLabel,
} from "./plans.js";
import { agentLlmConfig, requestAgentPlan, type AgentPlan, type AgentLlmConfig } from "./agent.js";
import { simulateExec } from "./simulator.js";
import { average, clamp, egressEquals, fmtMs, percentile, rid, round, sleep } from "./util.js";

const GiB = (n: number) => n * 1024 ** 3;
const MiB = (n: number) => n * 1024 ** 2;
const SAMPLER_MS = 800;
const MAX_METRIC_POINTS = 240;
const MAX_WORKLOAD_METRIC_POINTS = 80;
const MAX_LOGS = 320;
const MAX_AUDIT_MEMORY = 400;
const STRESS_PER_ENGINE = 5;
const VIRTAX_SDK = "0.1.19";

interface HostBaseline {
  memInUseBytes: number;
  memGivenBytes: number;
  baseCpu: number;
}

interface Allocation {
  cpus: number;
  memMb: number;
  vms: number;
  cpuLoadCores: number;
  workingMb: number;
}

interface ResolvedSpec {
  spec: WorkloadSpec;
  policyId: PolicyId;
}

export type RuntimeMode = "sandbox" | "live";

/**
 * Resolve the execution mode explicitly. Sandbox mode is never selected
 * implicitly: production/live deployments must set NF_MODE=live together with
 * VIRTAX_API and VIRTAX_API_KEY, and a broken live configuration fails
 * startup instead of falling back to the in-process fake control plane.
 */
export function resolveRuntimeMode(env: NodeJS.ProcessEnv = process.env): RuntimeMode {
  const raw = env.NF_MODE?.trim().toLowerCase();
  if (!raw) {
    throw new Error(
      'NF_MODE is required. Set NF_MODE=live with VIRTAX_API + VIRTAX_API_KEY for a real Virtax cluster, or NF_MODE=sandbox for the explicit local virtax/testing demo.',
    );
  }
  if (raw !== "live" && raw !== "sandbox") {
    throw new Error(`NF_MODE must be "live" or "sandbox" (got "${env.NF_MODE}")`);
  }
  if (raw === "live") {
    if (!env.VIRTAX_API?.trim()) {
      throw new Error("NF_MODE=live requires VIRTAX_API to point at the Virtax control API");
    }
    if (!env.VIRTAX_API_KEY?.trim()) {
      throw new Error("NF_MODE=live requires VIRTAX_API_KEY for the Virtax control API");
    }
  }
  return raw;
}

export interface EnvironmentInput {
  name?: unknown;
  policyId?: unknown;
  cpus?: unknown;
  memoryMb?: unknown;
  engine?: unknown;
  fromPointId?: string;
}

export interface WorkloadInput {
  engine?: unknown;
  name?: unknown;
  task?: unknown;
  repo?: unknown;
  branch?: unknown;
  scanType?: unknown;
  command?: unknown;
  cpus?: unknown;
  memoryMb?: unknown;
  timeoutSec?: unknown;
  policyId?: unknown;
  failOnce?: unknown;
  origin?: unknown;
  stressRunId?: unknown;
  seedKey?: unknown;
}

function sandboxMembers(): Record<string, unknown>[] {
  const worker = (
    name: string,
    at: string,
    cpus: number,
    totalGb: number,
    usedGb: number,
    givenGb: number,
    poolGb: number,
    poolFreeGb: number,
  ) => ({
    node: { worker: { name, at } },
    has: { architecture: "ARCHITECTURE_X86_64" },
    membership: "MEMBERSHIP_SERVING",
    placement: "PLACEMENT_INCLUDED",
    health: "HEALTH_ALIVE",
    build: "fake",
    cpus,
    memory_total: GiB(totalGb),
    memory_in_use: GiB(usedGb),
    memory_reclaimable: GiB(Math.round(usedGb * 0.3)),
    memory_given: GiB(givenGb),
    pool: GiB(poolGb),
    pool_free: GiB(poolFreeGb),
    memory_put_away: 0,
    put_away_room: GiB(poolFreeGb),
    disk: GiB(1024),
    disk_used: GiB(200),
    disk_unpushed: GiB(0),
    disk_cached: GiB(90),
    overcommit: { most: "times", times: 1.5 },
  });
  return [
    worker("worker-1", "10.0.0.11", 16, 64, 7, 10, 256, 222),
    worker("worker-2", "10.0.0.12", 16, 64, 5, 8, 256, 230),
    worker("worker-3", "10.0.0.13", 8, 32, 3, 5, 128, 118),
    {
      node: { ingress: { name: "ingress-1", at: "10.0.0.21" } },
      has: { architecture: "ARCHITECTURE_X86_64" },
      membership: "MEMBERSHIP_SERVING",
      health: "HEALTH_ALIVE",
      build: "fake",
    },
  ];
}

function bootDiskIdOf(machine: Machine): string | undefined {
  for (const device of machine.devices) {
    if (device.kind === "block" && device.name === "boot") return device.disk;
  }
  return undefined;
}

function emptyMetrics(): WorkloadMetrics {
  return { timeline: [], peakCpuPct: 0, peakMemMb: 0, avgCpuPct: 0 };
}

function defaultStages(): Stage[] {
  return [
    { key: "schedule", label: "Schedule on worker", status: "pending" },
    { key: "provision", label: "Provision microVM & network", status: "pending" },
    { key: "isolate", label: "Verify isolation & egress policy", status: "pending" },
    { key: "snapshot", label: "Capture pre-execution snapshot", status: "pending" },
    { key: "execute", label: "Execute workload", status: "pending" },
    { key: "recover", label: "Auto-recover in fresh microVM", status: "pending" },
    { key: "rollback", label: "Rollback to clean snapshot", status: "pending" },
    { key: "cleanup", label: "Destroy microVM, disk & network", status: "pending" },
  ];
}

function isActive(status: WorkloadStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

function isTerminal(status: WorkloadStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

function asString(value: unknown, max = 400): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim().slice(0, max);
  return clean.length > 0 ? clean : undefined;
}

function asInt(value: unknown, min: number, max: number): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return undefined;
  return clamp(Math.round(n), min, max);
}

function engineList(): Engine[] {
  return ["agentforge", "flashci", "vmshield", "general"];
}

function defaultSettings(): Settings {
  return { ...DEFAULT_SETTINGS };
}

function sanitizeSettings(input: Partial<Settings>, base: Settings): Settings {
  const next = { ...base };
  if (typeof input.autoRecovery === "boolean") next.autoRecovery = input.autoRecovery;
  if (typeof input.autoCleanup === "boolean") next.autoCleanup = input.autoCleanup;
  const maxRecoveries = asInt(input.maxRecoveries, 0, 5);
  if (maxRecoveries !== undefined) next.maxRecoveries = maxRecoveries;
  const maxConcurrent = asInt(input.maxConcurrent, 1, 64);
  if (maxConcurrent !== undefined) next.maxConcurrent = maxConcurrent;
  if (input.schedulerStrategy === "least-loaded" || input.schedulerStrategy === "spread" || input.schedulerStrategy === "bin-pack") {
    next.schedulerStrategy = input.schedulerStrategy;
  }
  const timeout = asInt(input.defaultTimeoutSec, 10, 3600);
  if (timeout !== undefined) next.defaultTimeoutSec = timeout;
  const cpu = asInt(input.alertCpuThreshold, 30, 100);
  if (cpu !== undefined) next.alertCpuThreshold = cpu;
  const mem = asInt(input.alertMemThreshold, 30, 100);
  if (mem !== undefined) next.alertMemThreshold = mem;
  return next;
}

export class Runtime {
  readonly store: Store;
  private client: Client | null = null;
  private fake: Control | null = null;
  private initPromise: Promise<void> = Promise.resolve();
  private initialized = false;
  private state: AppState;
  private rrIndex = 0;
  private counter = 0;
  private migrations = 0;
  private sampler: NodeJS.Timeout | null = null;
  private sampling = false;
  private sampleCount = 0;
  private rawNodes: Node[] = [];
  private hostBaseline = new Map<string, HostBaseline>();
  private activeThresholdAlerts = new Map<string, string>();
  private activeStressId: string | null = null;
  private finalizingStress = new Set<string>();
  private touchedMachines = new Map<string, Set<string>>();
  private touchedDisks = new Map<string, Set<string>>();
  private touchedNetworks = new Map<string, Set<string>>();
  private touchedPoints = new Map<string, Set<string>>();
  private cancelControllers = new Map<string, AbortController>();
  private goldenPointId: string | null = null;
  private baseImage = process.env.NF_BASE_IMAGE?.trim() || "docker.io/library/alpine:3.20";
  private lastInfraRefresh = 0;
  private stressSignatures = new Map<string, string>();

  private get settings(): Settings {
    return this.state.settings;
  }

  constructor(store = new Store()) {
    this.store = store;
    const mode = resolveRuntimeMode();
    const settings = sanitizeSettings(store.getSettings() ?? {}, defaultSettings());
    const seededStress = store.listStressRuns(10).map((run) =>
      run.status === "running"
        ? {
            ...run,
            status: "failed" as const,
            completedAt: run.completedAt ?? Date.now(),
            timeline: [
              ...run.timeline,
              { at: Date.now(), label: "Run interrupted by a control-plane restart", kind: "warn" as const },
            ],
          }
        : run,
    );
    const meta: Meta = {
      mode,
      label: mode === "sandbox" ? "Virtax Sandbox" : "Virtax Live Cluster",
      virtaxBuild: "connecting…",
      virtaxSdk: VIRTAX_SDK,
      endpoint: mode === "sandbox" ? "sandbox://in-process" : (process.env.VIRTAX_API ?? ""),
      startedAt: Date.now(),
      status: "initializing",
      initMessage: "Connecting to the Virtax control plane…",
      telemetryNote: "",
      seedEnabled: process.env.NF_SEED !== "false",
      maxConcurrent: settings.maxConcurrent,
    };
    this.state = {
      meta,
      cluster: { workersTotal: 0, workersHealthy: 0 },
      hosts: [],
      workloads: [],
      environments: [],
      templates: [],
      policies: POLICIES,
      audit: store.listAudit(250),
      alerts: [],
      settings,
      metrics: [],
      stressRuns: seededStress,
      engineStats: [],
    };
  }

  // -------------------------------------------------------------------------
  // Boot & connection
  // -------------------------------------------------------------------------

  start(): Promise<void> {
    this.initPromise = this.initialize();
    return this.initPromise;
  }

  async ready(): Promise<void> {
    try {
      await this.initPromise;
    } catch {
      // initialize() records the failure in meta; the check below surfaces it as 503.
    }
    if (this.state.meta.status === "error" || !this.client) {
      throw new HttpError(503, this.state.meta.initError ?? "Virtax control plane is not available");
    }
  }

  isReady(): boolean {
    return this.initialized && this.state.meta.status === "ready";
  }

  async close(): Promise<void> {
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = null;
    try {
      await this.client?.close();
    } catch {
      // ignore
    }
    try {
      await this.fake?.close();
    } catch {
      // ignore
    }
    this.store.close();
  }

  private async initialize(): Promise<void> {
    try {
      if (this.state.meta.mode === "sandbox") {
        this.fake = await control({ exec: simulateExec });
        this.fake.state.members = sandboxMembers();
        this.client = await connect({ endpoint: "sandbox://in-process", apiKey: "sandbox" });
      } else {
        const endpoint = process.env.VIRTAX_API?.trim();
        const apiKey = process.env.VIRTAX_API_KEY?.trim();
        if (!endpoint) throw new Error("VIRTAX_API is not set");
        if (!apiKey) throw new Error("VIRTAX_API_KEY is not set");
        this.client = await connect({ endpoint, apiKey });
      }

      const version = await this.client.cluster.version();
      this.state.meta.virtaxBuild = version.build;
      this.state.meta.endpoint = this.state.meta.mode === "sandbox" ? "sandbox://in-process (virtax/testing)" : (process.env.VIRTAX_API ?? "");
      this.state.meta.telemetryNote =
        this.state.meta.mode === "sandbox"
          ? "Virtax Sandbox: the official virtax/testing fake control plane answers real SDK gRPC calls. Machines, boot disks, networks, points and lifecycle operations are real objects in the control plane; guest command execution is simulated and per-workload/host CPU and memory are modeled from allocations."
          : "Virtax Live Cluster: inventory, machines, disks, networks and points are real. Per-workload CPU/memory are modeled because no guest metrics service is attached; host usage uses Virtax node statistics when reported.";
      this.audit(
        "system",
        "info",
        "Virtax connected",
        this.state.meta.mode === "sandbox"
          ? "Connected to the in-process fake control plane via the real virtax SDK wire protocol"
          : `Connected to Virtax cluster · build ${version.build}`,
        { actor: "system" },
      );
      this.writeMeta();

      await this.refreshInfrastructure(true);
      this.writeMeta("Pulling base image and building the pinned golden snapshot…");
      await this.initializeGolden();

      if (this.state.meta.seedEnabled) {
        try {
          await this.createPersistentEnvironment({ name: "dev-sandbox", policyId: "open", cpus: 1, memoryMb: 768 }, true);
        } catch (error) {
          this.audit("environment", "warning", "Seed environment skipped", errorMessage(error), { actor: "system" });
        }
      }

      this.initialized = true;
      this.state.meta.status = "ready";
      this.state.meta.initMessage = "Control plane ready";
      this.state.meta.initError = undefined;
      this.state.meta.maxConcurrent = this.state.settings.maxConcurrent;
      bus.publish({ type: "meta.updated", payload: { ...this.state.meta } });

      this.startSampler();
      await this.sampleTick();

      if (this.state.meta.seedEnabled) this.seedDemoWorkloads();
    } catch (error) {
      const message = errorMessage(error);
      this.state.meta.status = "error";
      this.state.meta.initError = message;
      this.state.meta.initMessage = "Control plane initialization failed";
      bus.publish({ type: "meta.updated", payload: { ...this.state.meta } });
      this.audit("system", "critical", "Control plane initialization failed", message, { actor: "system" });
      throw new Error(`Virtax initialization failed (${this.state.meta.mode} mode): ${message}`);
    }
  }

  private writeMeta(message?: string): void {
    if (message) this.state.meta.initMessage = message;
    bus.publish({ type: "meta.updated", payload: { ...this.state.meta } });
  }

  private requireClient(): Client {
    if (!this.client) throw new HttpError(503, "Virtax control plane is not connected");
    return this.client;
  }

  // -------------------------------------------------------------------------
  // Audit, alerts, state snapshots
  // -------------------------------------------------------------------------

  private audit(
    category: AuditEvent["category"],
    severity: AuditEvent["severity"],
    action: string,
    detail: string,
    options: { actor?: string; workloadId?: string; host?: string; silent?: boolean } = {},
  ): AuditEvent {
    const event: AuditEvent = {
      id: rid("aud"),
      ts: Date.now(),
      category,
      severity,
      actor: options.actor ?? "operator",
      action,
      detail,
      ...(options.workloadId ? { workloadId: options.workloadId } : {}),
      ...(options.host ? { host: options.host } : {}),
    };
    this.state.audit.unshift(event);
    if (this.state.audit.length > MAX_AUDIT_MEMORY) this.state.audit.length = MAX_AUDIT_MEMORY;
    try {
      this.store.insertAudit(event);
      if (this.counter % 25 === 0) this.store.trimAudit(2000);
    } catch {
      // archive failures must not stop orchestration
    }
    if (!options.silent) bus.publish({ type: "audit.created", payload: event });
    return event;
  }

  private createAlert(input: Omit<Alert, "id" | "ts">): Alert {
    const alert: Alert = { id: rid("alt"), ts: Date.now(), ...input };
    this.state.alerts.unshift(alert);
    if (this.state.alerts.length > 80) {
      const active = this.state.alerts.filter((a) => !a.resolvedAt);
      const resolved = this.state.alerts.filter((a) => a.resolvedAt).slice(0, Math.max(0, 80 - active.length));
      this.state.alerts = [...active, ...resolved].sort((a, b) => b.ts - a.ts);
    }
    bus.publish({ type: "alert.created", payload: { ...alert } });
    return alert;
  }

  private resolveAlert(id: string, reason = "Condition cleared"): void {
    const alert = this.state.alerts.find((a) => a.id === id);
    if (!alert || alert.resolvedAt) return;
    alert.resolvedAt = Date.now();
    alert.message = `${alert.message.replace(/\s*\(auto-resolved:.*\)$/, "")} (auto-resolved: ${reason})`;
    bus.publish({ type: "alert.updated", payload: { ...alert } });
  }

  private engineStats(): EngineStat[] {
    return engineList().map((engine) => {
      const scoped = this.state.workloads.filter((w) => w.engine === engine);
      return {
        engine,
        total: scoped.length,
        active: scoped.filter((w) => isActive(w.status)).length,
        completed: scoped.filter((w) => w.status === "completed").length,
        failed: scoped.filter((w) => w.status === "failed").length,
        recovered: scoped.filter((w) => w.recoveries > 0).length,
      };
    });
  }

  getState(): AppState {
    const snapshot = structuredClone(this.state);
    snapshot.settings = { ...this.state.settings };
    snapshot.meta = { ...this.state.meta };
    snapshot.engineStats = this.engineStats();
    snapshot.policies = POLICIES;
    return snapshot;
  }

  getSettings(): Settings {
    return { ...this.state.settings };
  }

  getMigrationCount(): number {
    return this.migrations;
  }

  // -------------------------------------------------------------------------
  // Virtax infrastructure, golden template & host modeling
  // -------------------------------------------------------------------------

  private async refreshInfrastructure(initial = false): Promise<void> {
    const client = this.requireClient();
    const [nodes, totals, version] = await Promise.all([
      client.node.list(),
      client.cluster.totals(),
      client.cluster.version(),
    ]);
    this.rawNodes = nodes;
    this.lastInfraRefresh = Date.now();
    if (initial) this.state.meta.virtaxBuild = version.build;
    for (const node of nodes) {
      if (node.kind !== "worker" || this.hostBaseline.has(node.name)) continue;
      const total = node.memoryTotal ?? GiB(32);
      let hash = 0;
      for (let i = 0; i < node.name.length; i += 1) hash = (hash * 31 + node.name.charCodeAt(i)) >>> 0;
      this.hostBaseline.set(node.name, {
        memInUseBytes: Math.min(node.memoryInUse ?? GiB(4), total),
        memGivenBytes: node.memoryGiven ?? 0,
        baseCpu: 3 + (hash % 4),
      });
    }
    const leader = nodes.find((node) => node.kind === "control" && node.leading)?.name;
    const workers = nodes.filter((node) => node.kind === "worker");
    const healthy = workers.filter(
      (node) => (node.health ?? "alive") === "alive" && node.membership !== "draining" && node.membership !== "drained",
    );
    const cluster: ClusterInfo = {
      ...(leader ? { leader } : {}),
      version: version.build,
      ...(version.rules !== undefined ? { rules: version.rules } : {}),
      poolTotalBytes: totals.pool,
      poolUsedBytes: totals.poolUsed,
      workersTotal: totals.workers || workers.length,
      workersHealthy: healthy.length,
    };
    this.state.cluster = cluster;
    this.state.hosts = this.buildHosts();
  }

  /** Allocations that consume worker capacity, based on the actual environment/workload state. */
  private allocationModel(): Map<string, Allocation> {
    const map = new Map<string, Allocation>();
    const add = (worker: string, cpus: number, memMb: number, vms: number, cpuLoadCores: number, workingMb: number) => {
      const current = map.get(worker) ?? { cpus: 0, memMb: 0, vms: 0, cpuLoadCores: 0, workingMb: 0 };
      current.cpus += cpus;
      current.memMb += memMb;
      current.vms += vms;
      current.cpuLoadCores += cpuLoadCores;
      current.workingMb += workingMb;
      map.set(worker, current);
    };

    for (const w of this.state.workloads) {
      if (!w.worker || !isActive(w.status)) continue;
      const last = w.metrics.timeline[w.metrics.timeline.length - 1];
      const cpuPct = last?.cpu ?? (w.status === "running" ? 32 : w.status === "recovering" ? 18 : 8);
      const workingMb = last?.mem ?? w.memoryMb * 0.2;
      add(w.worker, w.vcpu, w.memoryMb, 1, (w.vcpu * cpuPct) / 100, workingMb);
    }

    for (const env of this.state.environments) {
      if (!env.worker) continue;
      const linked = env.workloadId ? this.state.workloads.find((w) => w.id === env.workloadId) : undefined;
      if (linked && isActive(linked.status)) continue; // already counted through the workload
      if (env.phase !== "provisioning" && env.phase !== "running" && env.phase !== "paused") continue;
      const cpuPct = env.phase === "running" ? 10 : env.phase === "paused" ? 0 : 4;
      const workingMb = env.memoryMb * (env.phase === "running" ? 0.34 : 0.12);
      add(env.worker, env.cpus, env.memoryMb, 1, (env.cpus * cpuPct) / 100, workingMb);
    }
    return map;
  }

  private allocationSummary(): Map<string, { cpus: number; memMb: number; vms: number }> {
    const summary = new Map<string, { cpus: number; memMb: number; vms: number }>();
    for (const [worker, alloc] of this.allocationModel()) {
      summary.set(worker, { cpus: alloc.cpus, memMb: alloc.memMb, vms: alloc.vms });
    }
    return summary;
  }

  /** In sandbox mode, mirror modeled allocations into the fake control-plane's member records. */
  private syncFakeState(): void {
    if (!this.fake) return;
    const alloc = this.allocationModel();
    const members = (this.fake.state.members ?? []) as Record<string, any>[];
    for (const member of members) {
      const workerName = member?.node?.worker?.name as string | undefined;
      if (!workerName) continue;
      const base = this.hostBaseline.get(workerName);
      if (!base) continue;
      const a = alloc.get(workerName) ?? { cpus: 0, memMb: 0, vms: 0, cpuLoadCores: 0, workingMb: 0 };
      const total = Number(member.memory_total ?? GiB(32));
      member.memory_given = base.memGivenBytes + MiB(a.memMb);
      member.memory_in_use = Math.min(total, base.memInUseBytes + MiB(a.workingMb));
    }
  }

  private buildHosts(): Host[] {
    const alloc = this.allocationModel();
    const live = this.state.meta.mode === "live";
    const hosts: Host[] = [];
    for (const node of this.rawNodes) {
      const isWorker = node.kind === "worker";
      const base = this.hostBaseline.get(node.name) ?? { memInUseBytes: GiB(4), memGivenBytes: 0, baseCpu: 5 };
      const a = alloc.get(node.name) ?? { cpus: 0, memMb: 0, vms: 0, cpuLoadCores: 0, workingMb: 0 };
      const memoryTotalBytes = node.memoryTotal ?? 0;
      let cpuPct = 0;
      let memUsedBytes = 0;
      let cpuSource: Host["cpuSource"] = "modeled";
      let memSource: Host["memSource"] = "modeled";

      if (isWorker) {
        const liveCpu = node.usage?.cpu;
        if (live && liveCpu !== undefined) {
          cpuPct = clamp(liveCpu <= 1 ? liveCpu * 100 : liveCpu, 0, 100);
          cpuSource = "virtax";
        } else {
          const cpuCap = node.cpus && node.cpus > 0 ? node.cpus : 1;
          cpuPct = clamp(base.baseCpu + (a.cpuLoadCores / cpuCap) * 100, 0, 100);
        }
        if (live && node.memoryInUse !== undefined) {
          memUsedBytes = node.memoryInUse;
          memSource = "virtax";
        } else {
          const modeled = base.memInUseBytes + MiB(a.workingMb);
          memUsedBytes = memoryTotalBytes > 0 ? Math.min(memoryTotalBytes, modeled) : modeled;
        }
      }

      hosts.push({
        name: node.name,
        address: node.at,
        kind: node.kind,
        health: node.health ?? "unknown",
        membership: node.membership ?? "unknown",
        placement: node.placement ?? "included",
        cpus: node.cpus ?? 0,
        memoryTotalBytes,
        memoryUsedBytes: Math.round(memUsedBytes),
        cpuPct: round(cpuPct, 1),
        memPct: memoryTotalBytes > 0 ? round((memUsedBytes / memoryTotalBytes) * 100, 1) : 0,
        activeVms: a.vms,
        ...(node.build ? { build: node.build } : {}),
        ...(node.has?.architecture ? { architecture: node.has.architecture } : node.architecture ? { architecture: node.architecture } : {}),
        ...(node.poolFree !== undefined ? { poolFreeBytes: node.poolFree } : {}),
        ...(node.memoryReclaimable !== undefined ? { memoryReclaimableBytes: node.memoryReclaimable } : {}),
        ...(node.overcommit !== undefined ? { overcommit: node.overcommit } : {}),
        cpuSource,
        memSource,
      });
    }
    return hosts;
  }

  private async initializeGolden(): Promise<void> {
    const client = this.requireClient();
    this.baseImage = process.env.NF_BASE_IMAGE?.trim() || "docker.io/library/alpine:3.20";
    const baseImage = this.baseImage;
    this.writeMeta(`Pulling ${baseImage} and waiting for the boot disk…`);
    const image = await client.image.oci(baseImage, { name: "nexus-golden-rootfs" });
    this.writeMeta("Booting the golden template builder microVM…");
    // The builder gets a generous `most` shape so every workload/environment
    // booted from the captured point can be resized with machine.resize to the
    // exact vCPU/RAM envelope the caller requested.
    let buildNetId: string | undefined;
    let builder: Machine | undefined;
    let builderHasNet = false;
    try {
      const buildNet = await client.network.create({
        name: "nf-golden-build-net",
        labels: { "nexusforge.role": "golden-build" },
      });
      buildNetId = buildNet.id;
      builder = await client.machine.create({
        name: "nf-golden-builder",
        from: image,
        cpus: 1,
        memory: MiB(512),
        most: { cpus: 16, memory: GiB(32) },
        command: ["sleep", "2147483647"],
        devices: [
          client.machine.device.net({
            name: "net0",
            network: buildNet.id,
            egress: true,
          }),
        ],
        labels: { "nexusforge.role": "golden-builder" },
      });
      builderHasNet = true;
      await client.machine.until(builder, "running");
    } catch (error) {
      // Fall back to an offline builder if network creation is unavailable.
      if (builder) {
        try {
          await this.removeMachineAndBoot(builder.id);
        } catch {
          // ignore
        }
        builder = undefined;
      }
      if (buildNetId) {
        try {
          await this.removeNetworkSafe(buildNetId);
        } catch {
          // ignore
        }
        buildNetId = undefined;
      }
      this.audit("template", "warning", "Golden builder network unavailable", errorMessage(error), { actor: "system" });
      builder = await client.machine.create({
        name: "nf-golden-builder",
        from: image,
        cpus: 1,
        memory: MiB(512),
        most: { cpus: 16, memory: GiB(32) },
        command: ["sleep", "2147483647"],
        labels: { "nexusforge.role": "golden-builder" },
      });
      await client.machine.until(builder, "running");
    }
    this.trackDisk("__golden__", bootDiskIdOf(builder));

    // Bake the toolchain used by real AgentForge / FlashCI / VMShield plans into
    // the golden rootfs. In sandbox mode the fake control plane models this
    // command; on a live cluster it is an actual apk install inside the builder.
    this.writeMeta("Installing guest toolchain (git, node, npm, python3, pip, busybox networking)…");
    let toolingOk = false;
    try {
      const install = await client.machine.exec(
        builder.id,
        [
          "/bin/sh",
          "-lc",
          "set -e; apk add --no-cache git nodejs npm python3 py3-pip curl bind-tools iproute2 >/dev/null; " +
            "echo TOOLING_OK; git --version; node --version; npm --version; python3 --version",
        ],
        { timeout: 420, env: { NF_ENGINE: "general", NF_STEP_INDEX: "0", NF_STEP_DELAY_MS: "120" } },
      );
      toolingOk = install.code === 0;
      if (!toolingOk) {
        this.audit("template", "warning", "Golden toolchain install failed", "apk add exited non-zero; live CI/scan plans may fail if tools are missing", { actor: "system" });
      }
    } catch (error) {
      this.audit("template", "warning", "Golden toolchain install error", errorMessage(error), { actor: "system" });
    }

    if (builderHasNet) {
      try {
        await client.machine.removeDevice(builder.id, "net0");
      } catch (error) {
        this.audit("template", "warning", "Could not detach builder network", errorMessage(error), { actor: "system" });
      }
    }
    if (buildNetId) {
      try {
        await this.removeNetworkSafe(buildNetId);
        buildNetId = undefined;
      } catch {
        // best effort; point capture can still proceed
      }
    }

    this.writeMeta("Capturing the golden point snapshot and waiting for it to become ready…");
    const point = await client.machine.capture(
      builder.id,
      { name: "nexus-golden-base", labels: { "nexusforge.role": "golden-template" } },
      { wait: true },
    );
    if (point.kind !== "oci") throw new Error("Base image did not produce an OCI machine");

    let pinned = false;
    let pinnedOn: string[] = [];
    try {
      const result = await client.point.pin(point);
      pinned = Boolean(result.pinned);
      pinnedOn = [...(result.pinned?.on ?? [])];
    } catch (error) {
      this.audit(
        "template",
        "warning",
        "Golden point could not be pinned",
        `${errorMessage(error)} — continuing with the pool-backed point`,
        { actor: "system" },
      );
    }

    const template: Template = {
      id: point.id,
      name: "nexus-golden-base",
      kind: "golden",
      pointId: point.id,
      sourceMachineId: builder.id,
      image: baseImage,
      createdAt: Date.now(),
      ready: true,
      pinned,
      pinnedOn,
      workers: pinnedOn.length,
      engine: "all",
      cpus: 1,
      memoryMb: 512,
      ephemeral: false,
      note: `Pinned microVM snapshot of ${baseImage} booted with sleep infinity${toolingOk ? " + git/node/npm/python3 toolchain" : ""} (most: 16 vCPU / 32 GiB). Every workload and environment cold-starts from a copy of this point and is resized with machine.resize to its requested shape.`,
    };
    this.goldenPointId = point.id;
    this.state.templates.unshift(template);
    bus.publish({ type: "template.updated", payload: structuredClone(template) });
    this.audit(
      "template",
      "success",
      "Golden snapshot captured",
      `Point ${point.id} captured from ${baseImage}${pinned ? ` and pinned on ${pinnedOn.join(", ") || "matching workers"}` : " (pool-backed)"} · toolchain ${toolingOk ? "installed" : "modeled/unavailable"}`,
      { actor: "system" },
    );

    try {
      await this.removeMachineAndBoot(builder.id);
    } catch (error) {
      this.audit("template", "warning", "Golden builder cleanup failed", errorMessage(error), { actor: "system" });
    }
  }

  private seedDemoWorkloads(): void {
    const seeds: WorkloadInput[] = [
      {
        engine: "agentforge",
        name: "agent-checkout-refactor",
        task: "Refactor the checkout service and add idempotent retry handling",
        origin: "seed",
      },
      {
        engine: "flashci",
        name: "ci-storefront-api",
        repo: "github.com/acme/storefront-api",
        branch: "main",
        origin: "seed",
      },
      {
        engine: "vmshield",
        name: "shield-untrusted-pr-scan",
        scanType: "untrusted-pr",
        repo: "github.com/acme/storefront-api",
        origin: "seed",
      },
      {
        engine: "general",
        name: "etl-nightly-batch",
        command: 'echo "nightly ETL batch · 2,400 records processed" && echo "checksum verified · 0 errors"',
        origin: "seed",
      },
    ];
    for (const seed of seeds) {
      try {
        this.createWorkload(seed);
      } catch (error) {
        this.audit("workload", "warning", "Demo workload could not be seeded", errorMessage(error), { actor: "system" });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Scheduling
  // -------------------------------------------------------------------------

  private pickWorker(cpus: number, memoryMb: number): Host | undefined {
    const alloc = this.allocationSummary();
    const strategy = this.state.settings.schedulerStrategy;
    const candidates = this.state.hosts
      .filter(
        (host) =>
          host.kind === "worker" &&
          host.health === "alive" &&
          host.membership !== "draining" &&
          host.membership !== "drained" &&
          host.placement === "included",
      )
      .map((host) => {
        const a = alloc.get(host.name) ?? { cpus: 0, memMb: 0, vms: 0 };
        const cpuCap = host.cpus > 0 ? host.cpus : 16;
        const memCap = host.memoryTotalBytes > 0 ? host.memoryTotalBytes / MiB(1) : 32768;
        const fits = a.cpus + cpus <= cpuCap && a.memMb + memoryMb <= memCap;
        const cpuRatio = (a.cpus + cpus) / cpuCap;
        const memRatio = (a.memMb + memoryMb) / memCap;
        const utilization = cpuRatio * 0.5 + memRatio * 0.5;
        let score = utilization;
        if (strategy === "spread") score = a.vms * 10 + utilization;
        else if (strategy === "bin-pack") score = -utilization;
        return { host, fits, score };
      })
      .filter((entry) => entry.fits);

    if (candidates.length === 0) return undefined;
    const offset = this.rrIndex % candidates.length;
    this.rrIndex += 1;
    const rotated = [...candidates.slice(offset), ...candidates.slice(0, offset)];
    rotated.sort((a, b) => a.score - b.score);
    return rotated[0]?.host;
  }

  schedulePump(): void {
    if (this.state.meta.status !== "ready") return;
    // Only in-flight work holds a concurrency slot — queued workloads are waiting for one.
    // (Counting them here would stop the pump from ever draining a full queue.)
    let activeCount = this.state.workloads.filter((w) => w.status !== "queued" && isActive(w.status)).length;
    let slots = Math.max(0, this.state.settings.maxConcurrent - activeCount);
    if (slots <= 0) return;
    const queued = this.state.workloads.filter((w) => w.status === "queued").sort((a, b) => a.queuedAt - b.queuedAt);
    for (const w of queued) {
      if (slots <= 0) break;
      if (w.status !== "queued") continue;
      const host = this.pickWorker(w.vcpu, w.memoryMb);
      if (!host) continue;
      activeCount += 1;
      slots -= 1;
      w.status = "scheduling";
      w.worker = host.name;
      w.scheduledAt = Date.now();
      w.scheduleMs = Math.max(0, w.scheduledAt - w.queuedAt);
      this.setStage(w, "schedule", "active", `Placed on ${host.name} · ${this.state.settings.schedulerStrategy}`);
      this.log(w, "system", `[forge] accepted · engine=${ENGINE_LABELS[w.engine]} · policy=${w.policyName}`);
      this.log(w, "system", `[forge] scheduled on ${host.name} using ${this.state.settings.schedulerStrategy} (${w.vcpu} vCPU · ${w.memoryMb} MiB)`);
      this.audit("workload", "info", "Workload scheduled", `${w.name} → ${host.name}`, {
        actor: "scheduler",
        workloadId: w.id,
        host: host.name,
      });
      this.publishWorkload(w);
      void this.runWorkload(w.id);
    }
  }

  // -------------------------------------------------------------------------
  // Workload helpers & submission
  // -------------------------------------------------------------------------

  private findWorkload(id: string): Workload | undefined {
    return this.state.workloads.find((w) => w.id === id);
  }

  getWorkload(id: string): Workload | undefined {
    const found = this.findWorkload(id);
    return found ? structuredClone(found) : undefined;
  }

  private track(map: Map<string, Set<string>>, key: string, value: string | undefined): void {
    if (!value) return;
    const set = map.get(key) ?? new Set<string>();
    set.add(value);
    map.set(key, set);
  }

  private trackMachine(w: Workload, id: string | undefined): void {
    this.track(this.touchedMachines, w.id, id);
  }

  private trackDisk(target: Workload | string, id: string | undefined): void {
    this.track(this.touchedDisks, typeof target === "string" ? target : target.id, id);
  }

  private trackNetwork(w: Workload, id: string | undefined): void {
    this.track(this.touchedNetworks, w.id, id);
  }

  private trackPoint(w: Workload, id: string | undefined): void {
    this.track(this.touchedPoints, w.id, id);
  }

  private setStage(w: Workload, key: string, status: StageStatus, detail?: string): void {
    const stage = w.stages.find((s) => s.key === key);
    if (!stage) return;
    stage.status = status;
    if (status === "active") {
      stage.startedAt = Date.now();
      stage.endedAt = undefined;
    } else if (status === "done" || status === "failed") {
      stage.endedAt = Date.now();
      if (stage.startedAt === undefined) stage.startedAt = stage.endedAt;
    }
    if (detail !== undefined) stage.detail = detail;
  }

  private log(w: Workload, stream: LogLine["stream"], text: string): void {
    const lines = text.replace(/\r/g, "").split("\n");
    for (const raw of lines) {
      const line = raw.length > 600 ? `${raw.slice(0, 596)}…` : raw;
      if (line.trim() === "") continue;
      w.logs.push({ at: Date.now(), stream, line });
    }
    if (w.logs.length > MAX_LOGS) w.logs.splice(0, w.logs.length - MAX_LOGS);
  }

  private emitLog(w: Workload, stream: LogLine["stream"], text: string): void {
    this.log(w, stream, text);
    this.publishWorkload(w);
  }

  private publishWorkload(w: Workload): void {
    bus.publish({ type: "workload.updated", payload: structuredClone(w) });
    this.afterWorkloadChanged(w);
  }

  private slug(text: string): string {
    return (
      text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 30) || "job"
    );
  }

  createWorkload(input: WorkloadInput): Workload {
    if (!this.client) throw new HttpError(503, "Virtax control plane is not connected");
    const engine = normalizeEngine(input.engine);
    if (!engine) throw new HttpError(400, "engine must be one of agentforge, flashci, vmshield, general");
    const defaults = ENGINE_DEFAULTS[engine];
    const cpus = asInt(input.cpus, 1, 16) ?? defaults.cpus;
    const memoryMb = asInt(input.memoryMb, 128, 32768) ?? defaults.memoryMb;
    const timeoutSec =
      asInt(input.timeoutSec, 5, 3600) ?? Math.min(Math.max(30, this.state.settings.defaultTimeoutSec), defaults.timeoutSec);
    const requestedPolicy =
      typeof input.policyId === "string" && POLICIES.some((p) => p.id === input.policyId)
        ? (input.policyId as PolicyId)
        : undefined;
    const policyId: PolicyId = engine === "vmshield" ? "strict" : (requestedPolicy ?? policyForEngine(engine));
    const policy = getPolicy(policyId);
    const origin: Workload["origin"] =
      input.origin === "seed" || input.origin === "stress" ? input.origin : "user";

    const task = asString(input.task, 400);
    const repo = asString(input.repo, 240);
    const branch = asString(input.branch, 80);
    const scanType = asString(input.scanType, 60);
    const command = asString(input.command, 600);
    const spec: WorkloadSpec = {
      ...(task ? { task } : {}),
      ...(repo ? { repo } : {}),
      ...(branch ? { branch } : {}),
      ...(scanType ? { scanType } : {}),
      ...(command ? { command } : {}),
      cpus,
      memoryMb,
      timeoutSec,
      policyId,
      failOnce: Boolean(input.failOnce),
      origin,
      ...(typeof input.stressRunId === "string" ? { stressRunId: input.stressRunId } : {}),
      ...(typeof input.seedKey === "string" ? { seedKey: input.seedKey } : {}),
    };

    const id = rid("wl");
    const seq = ++this.counter;
    const generated =
      engine === "agentforge"
        ? `agent-${this.slug(task ?? "task")}`
        : engine === "flashci"
          ? `${this.slug((repo ?? "repo").split("/").pop() ?? "repo")}-ci`
          : engine === "vmshield"
            ? `${this.slug(scanType ?? "untrusted-pr")}-scan`
            : "runtime-job";
    const name = asString(input.name, 80) ?? `${generated}-${String(seq).padStart(2, "0")}`;
    const summary = describeStep(engine, spec);
    const now = Date.now();
    const prefix = engine === "agentforge" ? "af" : engine === "flashci" ? "ci" : engine === "vmshield" ? "vs" : "rt";
    const machineName = `nf-${prefix}-${id.slice(3)}-${seq}`;

    const workload: Workload = {
      id,
      name,
      engine,
      status: "queued",
      summary,
      spec,
      policyId,
      policyName: policy.name,
      vcpu: cpus,
      memoryMb,
      timeoutSec,
      machineName,
      createdAt: now,
      queuedAt: now,
      attempts: 0,
      recoveries: 0,
      logs: [],
      metrics: emptyMetrics(),
      stages: defaultStages(),
      security: {
        isolation: "dedicated-network",
        egressMode: policy.egressMode,
        egressRules: policy.rules.length,
        egressVerified: false,
        rolledBack: false,
        checks: [],
      },
      origin,
    };
    this.log(
      workload,
      "system",
      `[forge] queued ${name} · ${ENGINE_LABELS[engine]} · ${cpus} vCPU / ${memoryMb} MiB · policy "${policy.name}"`,
    );
    if (spec.stressRunId) {
      const run = this.state.stressRuns.find((r) => r.id === spec.stressRunId && r.status === "running");
      if (run && !run.workloadIds.includes(id)) run.workloadIds.push(id);
    }
    this.state.workloads.unshift(workload);
    this.audit("workload", "info", "Workload submitted", `${name} · ${ENGINE_LABELS[engine]} · policy ${policy.id}`, {
      workloadId: id,
    });
    this.publishWorkload(workload);
    if (this.state.meta.status === "ready") this.schedulePump();
    return structuredClone(workload);
  }

  retryWorkload(id: string): Workload {
    const old = this.findWorkload(id);
    if (!old) throw new HttpError(404, "Workload not found");
    if (!isTerminal(old.status)) throw new HttpError(409, "Workload is still active — cancel it before retrying");
    return this.createWorkload({
      engine: old.engine,
      name: `${old.name.replace(/-retry-\d+$/, "")}-retry-${++this.counter}`,
      task: old.spec.task,
      repo: old.spec.repo,
      branch: old.spec.branch,
      scanType: old.spec.scanType,
      command: old.spec.command,
      cpus: old.vcpu,
      memoryMb: old.memoryMb,
      timeoutSec: old.timeoutSec,
      policyId: old.policyId,
      failOnce: false,
      origin: "user",
    });
  }

  cancelWorkload(id: string): Workload {
    const w = this.findWorkload(id);
    if (!w) throw new HttpError(404, "Workload not found");
    if (isTerminal(w.status)) throw new HttpError(409, `Workload is already ${w.status}`);
    if (w.status === "cleaning") throw new HttpError(409, "Workload is already cleaning up");
    w.cancelRequested = true;
    if (w.status === "queued") {
      const now = Date.now();
      w.completedAt = now;
      w.cleanedAt = now;
      w.totalMs = now - w.createdAt;
      w.status = "cancelled";
      w.statusReason = "Cancelled before scheduling";
      for (const stage of w.stages) {
        stage.status = "skipped";
        stage.detail = "Cancelled before scheduling";
      }
      this.log(w, "system", "[forge] cancelled by operator before scheduling");
      this.audit("workload", "warning", "Workload cancelled", `${w.name} was cancelled while queued`, { workloadId: w.id });
      this.publishWorkload(w);
      this.schedulePump();
      return structuredClone(w);
    }
    this.log(w, "system", "[forge] cancellation requested by operator — aborting execution and cleaning up");
    this.audit("workload", "warning", "Cancellation requested", `${w.name} · operator requested cancellation`, { workloadId: w.id });
    this.publishWorkload(w);
    const controller = this.cancelControllers.get(id);
    controller?.abort(new CancelledError());
    return structuredClone(w);
  }

  // -------------------------------------------------------------------------
  // Low-level Virtax resource operations
  // -------------------------------------------------------------------------

  private async removeMachineAndBoot(id: string): Promise<void> {
    const client = this.requireClient();
    try {
      const machine = await client.machine.get(id as MachineId);
      if (machine.phase === "running" || machine.phase === "paused") {
        await client.machine.stop(id as MachineId, { force: true, grace: 1, wait: true });
      }
      await client.machine.remove(id as MachineId, { disks: "boot" });
    } catch (error) {
      if (failed(error, "missing")) return;
      throw error;
    }
  }

  private async removeDiskSafe(id: string): Promise<void> {
    const client = this.requireClient();
    try {
      await client.disk.remove(id as DiskId);
    } catch (error) {
      if (failed(error, "missing")) return;
      throw error;
    }
  }

  private async removeNetworkSafe(id: string): Promise<void> {
    const client = this.requireClient();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await client.network.remove(id as NetworkId);
        return;
      } catch (error) {
        if (failed(error, "missing")) return;
        if (failed(error, "conflict") && attempt < 7) {
          await sleep(120);
          continue;
        }
        throw error;
      }
    }
  }

  private async removePointSafe(id: string): Promise<void> {
    const client = this.requireClient();
    try {
      await client.point.remove(id as PointId);
    } catch (error) {
      if (failed(error, "missing")) return;
      throw error;
    }
  }

  private async machineMissing(id: string): Promise<boolean> {
    const client = this.requireClient();
    try {
      await client.machine.get(id as MachineId);
      return false;
    } catch (error) {
      if (failed(error, "missing")) return true;
      throw error;
    }
  }

  private workloadBaseMachineName(w: Workload): string {
    return (w.machineName ?? `nf-${w.id.slice(3)}`).replace(/-r\d+$/, "");
  }

  private baseGuestEnv(w: Workload): Record<string, string> {
    const policy = getPolicy(w.policyId);
    const env: Record<string, string> = {
      NF_ENGINE: w.engine,
      NF_WORKLOAD_ID: w.id,
      NF_ARTIFACT_PATH: ARTIFACT_PATH,
      NF_STEP_DELAY_MS: w.spec.origin === "stress" ? "430" : "540",
      NF_POLICY_ID: policy.id,
      NF_PROBE_MODE: policy.egressMode,
      NF_PROBE_ALLOW: this.probeAllowList(policy),
    };
    if (w.spec.task) env.NF_TASK = w.spec.task;
    if (w.spec.repo) env.NF_REPO = w.spec.repo;
    if (w.spec.branch) env.NF_BRANCH = w.spec.branch;
    if (w.spec.scanType) env.NF_SCAN = w.spec.scanType;
    if (w.spec.command) env.NF_CUSTOM_COMMAND = w.spec.command;
    return env;
  }

  /** Egress probe tags the guest should be able to reach under this policy (derived from allow rules). */
  private expectedProbes(policy = getPolicy("strict")): Record<string, boolean> {
    if (policy.egressMode === "unrestricted") return { tcp443: true, dns53: true, tcp22: true };
    const allowed = (protocol: "tcp" | "udp", port: number): boolean =>
      policy.rules.some(
        (rule) =>
          rule.action === "allow" &&
          rule.protocol === protocol &&
          (rule.ports === undefined || rule.ports.includes(port)),
      );
    return {
      tcp443: allowed("tcp", 443),
      dns53: allowed("udp", 53),
      tcp22: allowed("tcp", 22),
    };
  }

  private probeAllowList(policy = getPolicy("strict")): string {
    const expected = this.expectedProbes(policy);
    const ports: string[] = [];
    if (expected.tcp443) ports.push("443");
    if (expected.dns53) ports.push("53");
    if (expected.tcp22) ports.push("22");
    return ports.join(",");
  }

  /**
   * Applies the caller's exact vCPU/RAM envelope to a machine booted from a
   * point (points carry the builder's 1 vCPU / 512 MiB shape with a large
   * `most`) and verifies the resulting shape against a fresh machine.get.
   */
  private async fitShape(client: Client, machine: Machine, cpus: number, memoryMb: number): Promise<{
    machine: Machine;
    cpus: number;
    memoryMb: number;
  }> {
    let current = machine;
    const currentCpus = current.shape?.cpus ?? current.cpus;
    const currentMemMb = Math.round(Number(current.shape?.memory ?? current.memory) / MiB(1));
    const wantedMem = Math.max(128, memoryMb);
    // Virtax memory sizes move in 128 MiB steps; round up to the next valid step.
    const alignedMem = Math.max(128, Math.ceil(wantedMem / 128) * 128);
    if (currentCpus !== cpus || currentMemMb !== alignedMem) {
      let resized: Machine;
      try {
        resized = await client.machine.resize(current.id, { cpus, memory: MiB(alignedMem) });
      } catch (error) {
        // Virtax grows memory in 128 MiB steps from the point's starting size;
        // fall back to the next valid step at or above the requested amount.
        const rounded = Math.max(128, 512 + Math.ceil((wantedMem - 512) / 128) * 128);
        if (rounded !== alignedMem) {
          try {
            resized = await client.machine.resize(current.id, { cpus, memory: MiB(rounded) });
          } catch {
            throw error;
          }
        } else {
          throw error;
        }
      }
      // A running machine keeps at least the memory it started with: resizing
      // below that only takes effect after a stop + start. Do that explicitly
      // so the reported allocation is the memory the guest actually has.
      if (alignedMem < currentMemMb) {
        await client.machine.stop(resized.id, { force: true, grace: 1, wait: true });
        const arrival = await client.machine.start(resized.id, { wait: true });
        if ("calledOff" in arrival) {
          throw new Error(`MicroVM could not restart at ${alignedMem} MiB: ${arrival.why}`);
        }
      }
      current = await client.machine.get(resized.id);
    }
    const actualCpus = current.shape?.cpus ?? current.cpus;
    const actualMemMb = Math.round(Number(current.shape?.memory ?? current.memory) / MiB(1));
    const waiting = current.waiting ?? "";
    const shrinkPending = /cannot be changed|guest keeps|keeps \d+ MiB/.test(waiting);
    if (actualCpus !== cpus || actualMemMb < wantedMem || shrinkPending) {
      throw new Error(
        `MicroVM shape verification failed: requested ${cpus} vCPU / ${memoryMb} MiB but Virtax reports ${actualCpus} vCPU / ${actualMemMb} MiB${waiting ? ` (${waiting})` : ""}`,
      );
    }
    return { machine: current, cpus: actualCpus, memoryMb: actualMemMb };
  }

  private envForWorkload(w: Workload): Environment | undefined {
    return this.state.environments.find((env) => env.kind === "workload" && env.workloadId === w.id);
  }

  private upsertWorkloadEnv(w: Workload, patch: Partial<Environment> = {}): Environment {
    let env = this.envForWorkload(w);
    if (!env) {
      env = {
        id: rid("env"),
        name: w.name,
        kind: "workload",
        workloadId: w.id,
        engine: w.engine,
        policyId: w.policyId,
        policyName: w.policyName,
        cpus: w.vcpu,
        memoryMb: w.memoryMb,
        phase: "provisioning",
        createdAt: Date.now(),
        labels: { nexusforge: "workload", engine: w.engine, workload: w.id },
      };
      this.state.environments.unshift(env);
    }
    env.worker = w.worker;
    env.machineId = w.machineId;
    env.machineName = w.machineName;
    env.networkId = w.networkId;
    env.networkName = w.networkName;
    env.bootDiskId = w.bootDiskId;
    env.ip = w.ip;
    Object.assign(env, patch);
    if (patch.lastAction !== undefined) env.lastAction = patch.lastAction;
    w.environmentId = env.id;
    bus.publish({ type: "environment.updated", payload: structuredClone(env) });
    return env;
  }

  private removeWorkloadEnv(w: Workload): void {
    const env = this.envForWorkload(w);
    if (!env) return;
    this.state.environments = this.state.environments.filter((e) => e.id !== env.id);
    w.environmentId = undefined;
    bus.publish({ type: "environment.removed", payload: { id: env.id } });
  }

  /**
   * Creates a network + microVM from a point and applies the workload metadata.
   * The point is copied by `image.point` (fresh boot disk) and started with a
   * dedicated net device whose egress firewall comes from the security policy.
   */
  private async instantiateFromPoint(
    w: Workload,
    pointId: string,
    networkId: string,
    machineName: string,
    options: { initialEgress?: true | ReturnType<typeof egressFor> } = {},
  ): Promise<{ machine: Machine; bootDiskId?: string; ip?: string; shapeCpus: number; shapeMemoryMb: number }> {
    const client = this.requireClient();
    const policy = getPolicy(w.policyId);
    const point = await client.point.get(pointId as PointId);
    if (point.kind !== "oci") throw new Error("Template point is not an OCI point");
    const resume: OciResume = await client.image.point(point as OciPoint);
    this.trackDisk(w.id, resume.disk);
    const device = client.machine.device.net({
      name: "net0",
      network: networkId as NetworkId,
      egress: (options.initialEgress ?? egressFor(policy)) as Egress,
    });
    const created = await client.machine.create({
      name: machineName,
      from: resume,
      devices: [device],
      ...(w.worker ? { on: w.worker } : {}),
      labels: {
        "nexusforge.workload": w.id,
        "nexusforge.engine": w.engine,
        "nexusforge.policy": w.policyId,
      },
    });
    const booted = await client.machine.until(created, "running");
    const fitted = await this.fitShape(client, booted, w.vcpu, w.memoryMb);
    const running = fitted.machine;
    const bootDiskId = bootDiskIdOf(running);
    this.trackDisk(w.id, bootDiskId);
    this.trackMachine(w, running.id);
    const net = running.devices.find((d) => d.kind === "net" && d.name === "net0");
    const ip = net && net.kind === "net" && net.ip ? net.ip : undefined;
    try {
      await client.machine.setEnvironment(running.id, { env: this.baseGuestEnv(w) });
    } catch (error) {
      this.log(w, "system", `[forge] warning: could not persist guest env: ${errorMessage(error)}`);
    }
    return {
      machine: running,
      ...(bootDiskId ? { bootDiskId } : {}),
      ...(ip ? { ip } : {}),
      shapeCpus: fitted.cpus,
      shapeMemoryMb: fitted.memoryMb,
    };
  }

  /** Fallback used only if the golden point is unavailable: start directly from the base OCI image. */
  private async instantiateFromBaseImage(
    w: Workload,
    networkId: string,
    machineName: string,
  ): Promise<{ machine: Machine; bootDiskId?: string; ip?: string; shapeCpus: number; shapeMemoryMb: number }> {
    const client = this.requireClient();
    const policy = getPolicy(w.policyId);
    const baseImage = process.env.NF_BASE_IMAGE?.trim() || "docker.io/library/alpine:3.20";
    const image = await client.image.oci(baseImage, { name: `${machineName}-rootfs` });
    this.trackDisk(w.id, image.disk);
    const device = client.machine.device.net({
      name: "net0",
      network: networkId as NetworkId,
      egress: egressFor(policy) as Egress,
    });
    const created = await client.machine.create({
      name: machineName,
      from: image,
      cpus: w.vcpu,
      memory: MiB(w.memoryMb),
      command: ["sleep", "2147483647"],
      devices: [device],
      ...(w.worker ? { on: w.worker } : {}),
      labels: {
        "nexusforge.workload": w.id,
        "nexusforge.engine": w.engine,
        "nexusforge.policy": w.policyId,
      },
    });
    const booted = await client.machine.until(created, "running");
    const fitted = await this.fitShape(client, booted, w.vcpu, w.memoryMb);
    const running = fitted.machine;
    const bootDiskId = bootDiskIdOf(running);
    this.trackDisk(w.id, bootDiskId);
    this.trackMachine(w, running.id);
    const net = running.devices.find((d) => d.kind === "net" && d.name === "net0");
    const ip = net && net.kind === "net" && net.ip ? net.ip : undefined;
    try {
      await client.machine.setEnvironment(running.id, { env: this.baseGuestEnv(w) });
    } catch {
      // environment is also passed with every exec call
    }
    return {
      machine: running,
      ...(bootDiskId ? { bootDiskId } : {}),
      ...(ip ? { ip } : {}),
      shapeCpus: fitted.cpus,
      shapeMemoryMb: fitted.memoryMb,
    };
  }

  /** Dedicated network + microVM for one attempt (initial or post-recovery). */
  private async allocateAttemptResources(w: Workload, suffix: string, recovering: boolean): Promise<void> {
    const client = this.requireClient();
    const policy = getPolicy(w.policyId);
    const attemptName = `${this.workloadBaseMachineName(w)}${suffix}`;
    const networkName = `${attemptName}-net`;
    this.upsertWorkloadEnv(w, {
      phase: "provisioning",
      lastAction: recovering ? "Re-provisioning microVM from golden snapshot" : "Creating dedicated network",
    });
    const network: Network = await client.network.create({
      name: networkName,
      labels: { "nexusforge.workload": w.id, "nexusforge.engine": w.engine, "nexusforge.network": "dedicated" },
    });
    w.networkId = network.id;
    w.networkName = networkName;
    this.trackNetwork(w, network.id);
    this.log(w, "system", `[forge] dedicated network ${network.id} created (${networkName})`);
    this.upsertWorkloadEnv(w, { networkId: network.id, networkName, lastAction: "Booting microVM from golden snapshot" });
    this.publishWorkload(w);

    // VMShield may need to fetch an untrusted repository before locking down to
    // deny-all. It boots with the CI allowlist, clones, then setEgress(strict)
    // and only then runs isolation verification.
    const repoSpec = w.spec.repo?.trim() ?? "";
    const needsRepoFetch = w.engine === "vmshield" && /^(https?:\/\/|git@|ssh:\/\/)/.test(repoSpec);
    const initialEgress = needsRepoFetch ? egressFor(getPolicy("ci")) : undefined;
    let instance: { machine: Machine; bootDiskId?: string; ip?: string; shapeCpus: number; shapeMemoryMb: number };
    if (this.goldenPointId) {
      instance = await this.instantiateFromPoint(w, this.goldenPointId, network.id, attemptName, {
        ...(initialEgress ? { initialEgress } : {}),
      });
    } else {
      instance = await this.instantiateFromBaseImage(w, network.id, attemptName);
    }
    w.machineName = attemptName;
    w.machineId = instance.machine.id;
    if (!recovering && !w.initialMachineId) w.initialMachineId = instance.machine.id;
    w.bootDiskId = instance.bootDiskId;
    w.ip = instance.ip;
    w.worker = instance.machine.on || w.worker;
    w.networkId = network.id;
    w.networkName = networkName;
    this.trackMachine(w, instance.machine.id);
    w.security = {
      ...(w.security ?? {
        isolation: "dedicated-network",
        egressMode: policy.egressMode,
        egressRules: policy.rules.length,
        egressVerified: false,
        rolledBack: false,
        checks: [],
      }),
      egressMode: policy.egressMode,
      egressRules: policy.rules.length,
      checks: [
        {
          name: "MicroVM shape matches requested vCPU/memory",
          passed: instance.shapeCpus === w.vcpu && instance.shapeMemoryMb >= w.memoryMb,
          detail: `Virtax machine.get reports ${instance.shapeCpus} vCPU / ${instance.shapeMemoryMb} MiB (requested ${w.vcpu} vCPU / ${w.memoryMb} MiB) after machine.resize`,
        },
        ...(w.security?.checks ?? []).filter((c) => c.name !== "MicroVM shape matches requested vCPU/memory"),
      ],
    };
    this.log(
      w,
      "system",
      `[forge] microVM shape verified via Virtax: ${instance.shapeCpus} vCPU · ${instance.shapeMemoryMb} MiB`,
    );

    if (needsRepoFetch) {
      const branch = w.spec.branch?.trim() || "main";
      this.log(w, "system", `[shield] fetching ${repoSpec} @ ${branch} under the CI allowlist before locking down`);
      const clone = await this.execGuest(
        w,
        ["/bin/sh", "-lc", 'set -e; rm -rf /workspace/repo; mkdir -p /workspace; git clone --depth 1 --branch "$NF_BRANCH" "$NF_REPO" /workspace/repo; echo "[shield] repository fetched"'],
        { env: { NF_BRANCH: branch, NF_REPO: repoSpec, NF_SPECIAL: "clone-repo" }, controller: new AbortController(), timeoutSec: Math.min(180, Math.max(60, w.timeoutSec)) },
      );
      if (clone.output) this.log(w, "stdout", clone.output);
      if (clone.errors) this.log(w, "stderr", clone.errors);
      if (clone.code !== 0) {
        throw new ExecutionError(`Could not fetch repository ${repoSpec}: ${clone.errors || `exit ${clone.code}`}`, clone.code || 1);
      }
      await client.machine.setEgress(w.machineId as MachineId, "net0", egressFor(policy) as Egress);
      this.log(w, "system", `[shield] egress locked down to policy "${policy.id}" (${policy.egressMode}) before any code executes`);
    }

    this.upsertWorkloadEnv(w, {
      phase: "running",
      machineId: w.machineId,
      machineName: w.machineName,
      bootDiskId: w.bootDiskId,
      ip: w.ip,
      memoryMb: instance.shapeMemoryMb,
      lastAction: "MicroVM running",
    });
  }

  private async verifyIsolation(w: Workload, policy = getPolicy(w.policyId)): Promise<void> {
    const client = this.requireClient();
    if (!w.machineId || !w.networkId) throw new Error("Missing microVM or network for isolation verification");
    const net = await client.machine.net(w.machineId as MachineId, "net0");
    const members = await client.network.members(w.networkId as NetworkId);
    const networkOk =
      net.network === w.networkId &&
      members.length === 1 &&
      members[0]?.machine === w.machineId;
    const expected = egressFor(policy);
    const egressOk = net.network === w.networkId && egressEquals(net.egress, expected);

    // Active probe: execute inside the guest and compare observed reachability
    // with what the policy's allow rules permit. This is what proves actual
    // enforcement rather than firewall config read-back alone.
    const expectedProbes = this.expectedProbes(policy);
    let probeCode = 0;
    let probeOutput = "";
    try {
      const res = await client.machine.exec(
        w.machineId as MachineId,
        ["/bin/sh", "-lc", EGRESS_PROBE_SCRIPT],
        {
          env: {
            ...this.baseGuestEnv(w),
            NF_SPECIAL: "egress-probe",
            NF_INJECT_CRASH: "0",
          },
          timeout: 25,
        },
      );
      probeCode = res.code;
      probeOutput = new TextDecoder().decode(res.output);
    } catch (error) {
      probeCode = 1;
      probeOutput = `probe exec failed: ${errorMessage(error)}`;
    }
    const observed = new Map<string, boolean>();
    for (const match of probeOutput.matchAll(/NF_PROBE\s+(\w+)=(reachable|blocked)/g)) {
      observed.set(match[1]!, match[2] === "reachable");
    }
    const missing = Object.keys(expectedProbes).filter((key) => !observed.has(key));
    const mismatches = Object.keys(expectedProbes).filter(
      (key) => observed.has(key) && observed.get(key) !== expectedProbes[key],
    );
    const probeOk = probeCode === 0 && missing.length === 0 && mismatches.length === 0;
    const observedSummary = Object.keys(expectedProbes)
      .map((key) => `${key}=${observed.has(key) ? (observed.get(key) ? "reachable" : "blocked") : "no-data"}`)
      .join(" · ");
    const expectedSummary = Object.keys(expectedProbes)
      .map((key) => `${key}=${expectedProbes[key] ? "reachable" : "blocked"}`)
      .join(" · ");

    const checks: SecurityCheck[] = [
      {
        name: "Dedicated Virtax network",
        passed: networkOk,
        detail: networkOk
          ? `Network ${w.networkId} has exactly one member (${w.machineId}) — zero east-west peers`
          : `Expected ${w.machineId} to be the only member of ${w.networkId}; found ${members.length} member(s)`,
      },
      {
        name: "Egress firewall matches policy",
        passed: egressOk,
        detail: egressOk
          ? policy.egressMode === "unrestricted"
            ? "Unrestricted egress attached and read back from net0 as required by the policy"
            : `${policy.egressMode} policy verified on net0 · ${policy.rules.length} rule(s) read back from Virtax`
          : `net0 egress does not match policy "${policy.id}"`,
      },
      {
        name: "Active egress probe from guest matches policy",
        passed: probeOk,
        detail: probeOk
          ? `Guest-observed reachability: ${observedSummary}`
          : `probe exit ${probeCode}; observed ${observedSummary}; expected ${expectedSummary}${missing.length ? `; missing ${missing.join(",")}` : ""}${mismatches.length ? `; mismatched ${mismatches.join(",")}` : ""}`,
      },
    ];
    const existing = w.security ?? {
      isolation: "dedicated-network" as const,
      egressMode: policy.egressMode,
      egressRules: policy.rules.length,
      egressVerified: false,
      rolledBack: false,
      checks: [],
    };
    const keepNames = new Set(checks.map((c) => c.name));
    const keep = existing.checks.filter((check) => !keepNames.has(check.name));
    w.security = { ...existing, egressVerified: egressOk && probeOk, checks: [...checks, ...keep] };
    this.log(
      w,
      probeOk ? "system" : "stderr",
      `[shield] active egress probe (${policy.egressMode}): ${observedSummary}${probeOk ? "" : ` — expected ${expectedSummary} (exit ${probeCode})`}`,
    );
    if (!networkOk || !egressOk || !probeOk) {
      throw new Error(
        !networkOk
          ? "Isolation verification failed: dedicated network membership check did not pass"
          : !egressOk
            ? "Isolation verification failed: egress firewall does not match the security policy"
            : `Isolation verification failed: active egress probe did not match policy "${policy.id}" (${observedSummary}; expected ${expectedSummary})`,
      );
    }
    if (w.ip === undefined && net.kind === "net" && net.ip) w.ip = net.ip;
  }

  private async captureRollbackSnapshot(w: Workload): Promise<void> {
    const client = this.requireClient();
    if (!w.machineId) throw new RollbackError("No running microVM to snapshot");
    const point = await client.machine.capture(
      w.machineId as MachineId,
      {
        name: `${w.machineName}-pre`,
        labels: { "nexusforge.workload": w.id, "nexusforge.role": "pre-execution-snapshot" },
      },
      { wait: true },
    );
    w.preSnapshotId = point.id;
    this.trackPoint(w, point.id);
    const existing = w.security!;
    w.security = {
      ...existing,
      preSnapshotId: point.id,
      checks: [
        {
          name: "Pre-execution snapshot ready",
          passed: true,
          detail: `Point ${point.id} was captured and became ready before untrusted code ran`,
        },
        ...existing.checks.filter((c) => c.name !== "Pre-execution snapshot ready"),
      ],
    };
    this.log(w, "system", `[forge] pre-execution snapshot ${point.id} ready (${w.machineName}-pre)`);
    this.audit("security", "info", "Pre-execution snapshot captured", `${w.name}: point ${point.id}`, {
      workloadId: w.id,
      host: w.worker,
    });
    this.publishWorkload(w);
  }

  private checkCancelled(w: Workload): void {
    if (w.cancelRequested) throw new CancelledError();
  }

  private stepEnv(w: Workload, stepIndex: number, crashable: boolean, injectCrash: boolean): Record<string, string> {
    return {
      ...this.baseGuestEnv(w),
      NF_STEP_INDEX: String(stepIndex),
      NF_STEP_CRASHABLE: crashable ? "1" : "0",
      NF_INJECT_CRASH: injectCrash ? "1" : "0",
    };
  }

  private resultFor(w: Workload, output = ""): string {
    switch (w.engine) {
      case "agentforge": {
        if (w.agent && !w.agent.fallback) {
          const tests =
            w.agent.testsPassed !== undefined
              ? ` · ${w.agent.testsPassed}/${w.agent.testsTotal ?? w.agent.testsPassed} tests passed`
              : "";
          return `AgentForge · model ${w.agent.model} · ${w.agent.iterations} iteration(s)${tests} · artifact /workspace/solution.py`;
        }
        if (w.agent?.fallback) {
          return "Deterministic fallback plan completed (no model calls) — set NF_LLM_API_KEY for real model planning · artifact /workspace/solution.py";
        }
        return "3/3 checks passed · artifact /workspace/result.json";
      }
      case "flashci": {
        let passed: number | undefined;
        const direct = /Tests?\s+(\d+)\s+passed/i.exec(output);
        if (direct) passed = Number(direct[1]);
        const tap = /# pass (\d+)/i.exec(output);
        if (tap) passed = Number(tap[1]);
        const fraction = /(\d+)\/(\d+) tests passed/i.exec(output);
        if (fraction) passed = Number(fraction[1]);
        const built = /artifact \/workspace\/artifact\.tar\.gz ready/i.test(output) || /artifact ready/i.test(output);
        return `${passed !== undefined ? `${passed} tests passed · ` : ""}${built ? "build & package completed" : "pipeline completed"} · artifact /workspace/artifact.tar.gz`;
      }
      case "vmshield": {
        const count = w.findings?.length ?? 0;
        return `${count} finding(s) · active egress probe + isolation verified · clean snapshot restored`;
      }
      default:
        return "Job finished · artifact /workspace/result.json";
    }
  }

  private applyFindings(w: Workload, output: string): void {
    const source = this.state.meta.mode === "sandbox" ? "modeled" : "guest-scan";
    w.findings = parseFindings(output, source);
  }

  private async execGuest(
    w: Workload,
    command: string[],
    options: { env?: Record<string, string>; timeoutSec?: number; controller: AbortController },
  ): Promise<{ code: number; output: string; errors: string }> {
    const client = this.requireClient();
    const decoder = new TextDecoder();
    const timeoutSec = Math.max(5, Math.min(options.timeoutSec ?? w.timeoutSec, 600));
    try {
      const result = await client.machine.exec(w.machineId as MachineId, command, {
        env: { ...this.baseGuestEnv(w), ...(options.env ?? {}) },
        signal: options.controller.signal,
        timeout: timeoutSec,
      });
      return {
        code: result.code,
        output: decoder.decode(result.output).trim(),
        errors: decoder.decode(result.errors).trim(),
      };
    } catch (error) {
      if (w.cancelRequested || options.controller.signal.aborted) throw new CancelledError();
      const name = (error as { name?: string })?.name;
      if (name === "AbortError" || name === "TimeoutError") {
        throw new ExecutionError(`Execution timed out after ${timeoutSec}s`, 124);
      }
      throw error;
    }
  }

  private async runAgentLoop(
    w: Workload,
    cfg: AgentLlmConfig,
    injectCrash: boolean,
    controller: AbortController,
  ): Promise<string> {
    let allOutput = "";
    const sandbox = this.state.meta.mode === "sandbox";
    const logStep = (text: string) => {
      this.log(w, "system", text);
    };

    // 1. Workspace init inside the guest
    this.setStage(w, "execute", "active", `Agent init · model ${cfg.model}`);
    const init = await this.execGuest(
      w,
      ["/bin/sh", "-lc", 'set -e; mkdir -p /workspace; echo "[agent] task: ${NF_TASK:-autonomous task}"; echo "[agent] workspace ready at /workspace"; python3 --version 2>/dev/null || echo "[agent] python3 missing"'],
      { env: { NF_STEP_INDEX: "0", NF_SPECIAL: "agent-init" }, controller },
    );
    if (init.output) {
      this.log(w, "stdout", init.output);
      allOutput += `${init.output}\n`;
    }
    if (init.errors) this.log(w, "stderr", init.errors);
    if (init.code !== 0) throw new ExecutionError(init.errors || "Agent workspace initialization failed", init.code || 1);

    logStep(
      `[agent] real model loop · provider endpoint ${cfg.baseUrl} · model ${cfg.model} · max ${cfg.maxIterations} iteration(s)` +
        (sandbox ? " · guest python execution is modeled by virtax/testing in sandbox mode" : " · python3 executes inside the microVM"),
    );

    if (injectCrash) {
      this.log(w, "stderr", "[agent] injected failure: agent worker crashed mid-plan on the first attempt");
      throw new ExecutionError("Injected failure: agent worker crashed mid-plan", 1);
    }

    const runner = [
      "import importlib.util, sys, traceback",
      'sys.path.insert(0, "/workspace")',
      'spec = importlib.util.spec_from_file_location("test_solution", "/workspace/test_solution.py")',
      "mod = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(mod)",
      'fns = [(n, getattr(mod, n)) for n in sorted(dir(mod)) if n.startswith("test_") and callable(getattr(mod, n))]',
      "if not fns:",
      '    print("NO TESTS FOUND"); sys.exit(2)',
      "failed = 0",
      "for name, fn in fns:",
      "    try:",
      "        fn(); print('PASS ' + name)",
      "    except Exception:",
      "        failed += 1; print('FAIL ' + name); traceback.print_exc()",
      'print(f"{len(fns) - failed}/{len(fns)} tests passed")',
      "sys.exit(1 if failed else 0)",
    ].join("\n");

    const toB64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
    let previous: AgentPlan | undefined;
    let failure: string | undefined;
    let iterations = 0;
    let testsPassed: number | undefined;
    let testsTotal: number | undefined;
    let succeeded = false;

    for (let iteration = 1; iteration <= cfg.maxIterations; iteration += 1) {
      this.checkCancelled(w);
      iterations = iteration;
      this.setStage(w, "execute", "active", `Agent iteration ${iteration}/${cfg.maxIterations} · planning with ${cfg.model}`);
      logStep(`[agent] iteration ${iteration}/${cfg.maxIterations} · requesting plan from ${cfg.model}`);
      this.publishWorkload(w);

      let plan: AgentPlan;
      try {
        plan = await requestAgentPlan(
          {
            task: w.spec.task?.trim() || "Write a small useful Python module and test it.",
            iteration,
            ...(previous && failure ? { previous: { solution: previous.solution, tests: previous.tests }, failure } : {}),
          },
          controller.signal,
        );
      } catch (error) {
        if (w.cancelRequested || controller.signal.aborted) throw new CancelledError();
        throw new ExecutionError(`Agent model call failed: ${errorMessage(error)}`, 1);
      }
      const solutionLines = plan.solution.trim().split("\n").length;
      const testLines = plan.tests.trim().split("\n").length;
      logStep(`[agent] model returned solution.py (${solutionLines} lines) + test_solution.py (${testLines} lines)`);
      if (plan.rationale) this.log(w, "stdout", `[agent] rationale: ${plan.rationale}`);
      previous = plan;

      const script = [
        "set -e",
        "mkdir -p /workspace",
        `printf '%s' '${toB64(plan.solution)}' | base64 -d > /workspace/solution.py`,
        `printf '%s' '${toB64(plan.tests)}' | base64 -d > /workspace/test_solution.py`,
        `printf '%s' '${toB64(runner)}' | base64 -d > /workspace/run_tests.py`,
        "python3 /workspace/run_tests.py",
      ].join("\n");

      const testEnv: Record<string, string> = {
        NF_STEP_INDEX: "1",
        NF_SPECIAL: "agent-test",
        NF_AGENT_TEST_NOTE: sandbox
          ? `[agent] model ${cfg.model} iteration ${iteration} · guest python execution modeled by virtax/testing`
          : `[agent] model ${cfg.model} iteration ${iteration} · executing generated tests in microVM`,
      };
      if (failure) testEnv.NF_AGENT_LAST_FAILURE = failure.slice(0, 400);
      const result = await this.execGuest(w, ["/bin/sh", "-lc", script], { env: testEnv, controller });
      if (result.output) {
        this.log(w, "stdout", result.output);
        allOutput += `${result.output}\n`;
      }
      if (result.errors) this.log(w, "stderr", result.errors);

      if (result.code === 0) {
        const frac = /(\d+)\/(\d+) tests passed/.exec(result.output);
        if (frac) {
          testsPassed = Number(frac[1]);
          testsTotal = Number(frac[2]);
        } else {
          const passCount = (result.output.match(/^PASS /gm) ?? []).length;
          if (passCount > 0) {
            testsPassed = passCount;
            testsTotal = passCount;
          }
        }
        succeeded = true;
        break;
      }

      failure = `${result.output}\n${result.errors}`.trim();
      this.log(
        w,
        "stderr",
        `[agent] iteration ${iteration} failed self-tests (exit ${result.code})` +
          (iteration < cfg.maxIterations ? " — feeding actual failure output back to the model" : ""),
      );
      if (iteration < cfg.maxIterations) {
        logStep(`[agent] repair iteration ${iteration + 1}/${cfg.maxIterations} · sending failure output back to ${cfg.model}`);
      }
    }

    if (!succeeded) {
      throw new ExecutionError(
        `Agent failed self-tests after ${cfg.maxIterations} iteration(s): ${(failure ?? "unknown failure").split("\n").slice(-3).join(" ").slice(0, 300)}`,
        1,
      );
    }

    w.agent = {
      model: cfg.model,
      iterations,
      ...(testsPassed !== undefined ? { testsPassed } : {}),
      ...(testsTotal !== undefined ? { testsTotal } : {}),
      fallback: false,
      ranInGuest: !sandbox,
    };

    // 3. Package artifact inside the guest
    const safeModel = cfg.model.replace(/[^A-Za-z0-9._:-]/g, "");
    const pkg = await this.execGuest(
      w,
      [
        "/bin/sh",
        "-lc",
        `set -e; cd /workspace; printf '{"ok":true,"engine":"agentforge","model":"${safeModel}","iterations":${iterations}}\n' > ${ARTIFACT_PATH}; echo "[agent] artifact ${ARTIFACT_PATH} written"`,
      ],
      { env: { NF_STEP_INDEX: "2", NF_SPECIAL: "agent-package" }, controller },
    );
    if (pkg.output) {
      this.log(w, "stdout", pkg.output);
      allOutput += `${pkg.output}\n`;
    }
    if (pkg.errors) this.log(w, "stderr", pkg.errors);
    if (pkg.code !== 0) throw new ExecutionError(pkg.errors || "Agent artifact packaging failed", pkg.code || 1);

    logStep(
      `[agent] model loop completed · model ${cfg.model} · ${iterations} iteration(s) · ${testsPassed ?? "?"}/${testsTotal ?? "?"} tests passed${sandbox ? " (suite pass/fail is modeled in sandbox; real in live mode)" : ""}`,
    );
    return allOutput;
  }

  private async runSteps(w: Workload, injectCrash: boolean, controller: AbortController): Promise<string> {
    if (w.engine === "agentforge") {
      const cfg = agentLlmConfig();
      const allowLlmForStress = process.env.NF_STRESS_USE_LLM === "true";
      if (cfg && !(w.spec.origin === "stress" && !allowLlmForStress)) {
        return this.runAgentLoop(w, cfg, injectCrash, controller);
      }
      w.agent = { model: "deterministic-fallback", iterations: 1, fallback: true };
      this.log(
        w,
        "system",
        cfg
          ? "[agent] stress lane uses the deterministic fallback plan (set NF_STRESS_USE_LLM=true to call the model for stress lanes)"
          : "[agent] NF_LLM_API_KEY not configured — running deterministic fallback plan (no model calls)",
      );
    }
    const plan = buildPlan(w.engine, w.spec);
    let allOutput = "";
    for (let index = 0; index < plan.length; index += 1) {
      this.checkCancelled(w);
      const step = plan[index]!;
      this.setStage(w, "execute", "active", `Step ${index + 1}/${plan.length} · ${step.label}`);
      this.log(w, "system", `[forge] exec ${index + 1}/${plan.length} · ${step.label}`);
      this.publishWorkload(w);
      const env = this.stepEnv(w, index, step.crashable, injectCrash);
      if (step.special) env.NF_SPECIAL = step.special;
      const result = await this.execGuest(w, step.command, { env, controller });
      if (result.output) {
        this.log(w, "stdout", result.output);
        allOutput += `${result.output}\n`;
      }
      if (result.errors) this.log(w, "stderr", result.errors);
      if (w.engine === "vmshield") this.applyFindings(w, allOutput);
      if (result.code !== 0) {
        const firstError = result.errors.split("\n").find((line) => line.trim().length > 0);
        throw new ExecutionError(firstError ?? `Step "${step.label}" exited with code ${result.code}`, result.code);
      }
    }
    return allOutput;
  }

  // -------------------------------------------------------------------------
  // Workload execution pipeline
  // -------------------------------------------------------------------------

  private async performWorkload(w: Workload, controller: AbortController): Promise<void> {
    const policy = getPolicy(w.policyId);

    // 1. Provision network + microVM from the golden snapshot
    this.setStage(w, "schedule", "done", `Scheduled on ${w.worker} · ${this.state.settings.schedulerStrategy}`);
    this.setStage(w, "provision", "active");
    w.status = "provisioning";
    this.publishWorkload(w);
    await this.allocateAttemptResources(w, "", false);
    w.provisionedAt = Date.now();
    w.provisionMs = Math.max(0, w.provisionedAt - (w.scheduledAt ?? w.queuedAt));
    w.startupMs = w.provisionMs;
    this.setStage(w, "provision", "done", `${w.machineId} running on ${w.worker}`);
    this.log(
      w,
      "system",
      `[forge] microVM ${w.machineId} running on ${w.worker}${w.ip ? ` · ${w.ip}` : ""} · cold start ${w.provisionMs} ms`,
    );

    // 2. Prove the isolation properties from Virtax's own answers
    this.setStage(w, "isolate", "active");
    this.publishWorkload(w);
    await this.verifyIsolation(w, policy);
    this.setStage(w, "isolate", "done", `Dedicated network ${w.networkId} · egress verified (${policy.egressMode})`);
    this.log(w, "system", `[forge] isolation verified · network=${w.networkId} · egress=${policy.egressMode} · members=1`);

    // 3. Pre-execution snapshot for strict policies (VMShield rollback)
    if (policy.snapshotBeforeRun) {
      this.setStage(w, "snapshot", "active");
      this.publishWorkload(w);
      await this.captureRollbackSnapshot(w);
      this.setStage(w, "snapshot", "done", `Point ${w.preSnapshotId} ready`);
    } else {
      this.setStage(w, "snapshot", "skipped", "Policy does not require a pre-execution snapshot");
    }

    // 4. Execute with automatic recovery on failure
    this.setStage(w, "execute", "active", "Starting execution");
    w.status = "running";
    this.publishWorkload(w);
    let attemptIndex = 0;
    const injectCrash = w.spec.failOnce;
    let executionOutput = "";

    for (;;) {
      this.checkCancelled(w);
      w.attempts += 1;
      const attemptStarted = Date.now();
      try {
        executionOutput = await this.runSteps(w, injectCrash && attemptIndex === 0, controller);
        w.exitCode = 0;
        w.executedAt = Date.now();
        w.executionMs = w.executedAt - attemptStarted;
        w.result = this.resultFor(w, executionOutput);
        this.setStage(w, "execute", "done", `${w.result} · attempt ${w.attempts} · ${w.executionMs} ms`);
        this.log(w, "system", `[forge] execution finished · exit 0 · ${w.executionMs} ms`);
        break;
      } catch (error) {
        if (error instanceof CancelledError || w.cancelRequested || controller.signal.aborted) {
          throw new CancelledError();
        }
        w.executedAt = Date.now();
        w.executionMs = w.executedAt - attemptStarted;
        const exitCode = error instanceof ExecutionError ? (error.exitCode ?? 1) : undefined;
        const reason = errorMessage(error);
        if (!(error instanceof ExecutionError)) {
          // Unexpected transport/control-plane errors are still surfaced like a failed run.
        }
        this.setStage(w, "execute", "failed", `${reason}${exitCode !== undefined ? ` · exit code ${exitCode}` : ""}`);
        this.log(w, "stderr", `[forge] attempt ${w.attempts} failed: ${reason}`);
        const canRecover =
          this.settings.autoRecovery &&
          w.recoveries < this.settings.maxRecoveries &&
          Boolean(this.goldenPointId);
        if (!canRecover) {
          this.publishWorkload(w);
          throw new ExecutionError(reason, exitCode);
        }

        // 5. Auto-recovery in a brand new microVM
        w.status = "recovering";
        w.recoveryStartedAt = Date.now();
        w.recoveredFrom = { exitCode: exitCode ?? 1, reason, at: Date.now() };
        this.setStage(w, "recover", "active", `Attempt ${w.attempts} failed — rebuilding from golden snapshot`);
        this.log(
          w,
          "system",
          `[forge] auto-recovery ${w.recoveries + 1}/${this.settings.maxRecoveries} started · destroying failed environment and booting a fresh microVM from golden snapshot`,
        );
        this.audit("automation", "warning", "Auto-recovery started", `${w.name} · attempt ${w.attempts} failed: ${reason}`, {
          actor: "recovery-controller",
          workloadId: w.id,
          host: w.worker,
        });
        const failureAlert = this.createAlert({
          severity: "warning",
          title: `Failure detected: ${w.name}`,
          message: `${reason} — automatic recovery started`,
          source: "recovery",
          workloadId: w.id,
          ...(w.worker ? { host: w.worker } : {}),
        });
        this.publishWorkload(w);
        try {
          this.checkCancelled(w);
          await this.recoverWorkloadEnvironment(w, policy);
          w.recoveries += 1;
          w.recoveryMs = Date.now() - (w.recoveryStartedAt ?? Date.now());
          this.resolveAlert(failureAlert.id, "recovered in a fresh microVM");
          this.createAlert({
            severity: "info",
            title: `Auto-recovery succeeded: ${w.name}`,
            message: `Fresh microVM ${w.machineId} booted on ${w.worker} from the golden snapshot in ${w.recoveryMs} ms; isolation re-verified and the plan is re-running`,
            source: "recovery",
            workloadId: w.id,
            ...(w.worker ? { host: w.worker } : {}),
          });
          this.setStage(w, "recover", "done", `Fresh microVM ${w.machineId} on ${w.worker} · ${w.recoveryMs} ms`);
          this.log(
            w,
            "system",
            `[forge] recovery ${w.recoveries} complete · fresh microVM ${w.machineId} on ${w.worker} · isolation re-verified · ${w.recoveryMs} ms`,
          );
          this.audit("automation", "success", "Auto-recovery succeeded", `${w.name} rebuilt as ${w.machineId} in ${w.recoveryMs} ms`, {
            actor: "recovery-controller",
            workloadId: w.id,
            host: w.worker,
          });
        } catch (recoveryError) {
          if (recoveryError instanceof CancelledError || w.cancelRequested) throw new CancelledError();
          const recMessage = errorMessage(recoveryError);
          this.resolveAlert(failureAlert.id, "recovery attempt failed");
          this.setStage(w, "recover", "failed", `Recovery failed: ${recMessage}`);
          this.log(w, "stderr", `[forge] recovery failed: ${recMessage}`);
          this.publishWorkload(w);
          throw new ExecutionError(`Recovery failed: ${recMessage}`, exitCode ?? 1);
        }
        w.status = "running";
        attemptIndex += 1;
        this.publishWorkload(w);
      }
    }

    if (w.stages.find((stage) => stage.key === "recover")?.status === "pending") {
      this.setStage(w, "recover", "skipped", "No failure required recovery");
    }

    // 6. Post-execution rollback for strict policies (VMShield)
    if (policy.rollbackAfterRun) {
      this.setStage(w, "rollback", "active", "Destroying untrusted microVM and restoring the clean snapshot");
      this.log(w, "system", "[shield] destroying untrusted microVM and boot disk, then restoring the pre-execution snapshot");
      this.publishWorkload(w);
      await this.rollbackWorkload(w, controller);
      w.result = this.resultFor(w, executionOutput);
      this.setStage(w, "rollback", "done", `Restored from ${w.preSnapshotId} as ${w.restoreMachineId} · boot verified`);
    } else {
      this.setStage(w, "rollback", "skipped", "Policy does not require rollback");
    }
  }

  private async runWorkload(id: string): Promise<void> {
    const w = this.findWorkload(id);
    if (!w) return;
    const controller = new AbortController();
    this.cancelControllers.set(id, controller);
    let outcome: "completed" | "failed" | "cancelled" = "completed";
    let failure: unknown;

    try {
      await sleep(25 + Math.random() * 55);
      this.checkCancelled(w);
      await this.performWorkload(w, controller);
    } catch (error) {
      if (error instanceof CancelledError || (w.cancelRequested && !(error instanceof RollbackError))) {
        outcome = "cancelled";
      } else {
        outcome = "failed";
        failure = error;
      }
    }

    let cleanupError: string | undefined;
    try {
      await this.cleanupWorkload(w, outcome === "cancelled");
    } catch (error) {
      cleanupError = errorMessage(error);
    }

    const now = Date.now();
    w.completedAt = now;
    if (outcome === "cancelled") {
      w.status = "cancelled";
      w.statusReason = "Cancelled by operator";
      w.logs.push({ at: now, stream: "system", line: "[forge] workload cancelled and resources cleaned up" });
      this.audit("workload", "warning", "Workload cancelled", `${w.name} cancelled after ${now - w.createdAt} ms`, {
        workloadId: w.id,
      });
    } else if (outcome === "failed") {
      const message = errorMessage(failure);
      w.status = "failed";
      w.statusReason = message;
      if (failure instanceof RollbackError) w.exitCode = 0;
      else if (failure instanceof ExecutionError) w.exitCode = failure.exitCode ?? 1;
      w.logs.push({ at: now, stream: "stderr", line: `[forge] workload failed: ${message}` });
      this.audit("workload", "critical", "Workload failed", `${w.name}: ${message}`, { workloadId: w.id });
      this.createAlert({
        severity: "critical",
        title: `Workload failed: ${w.name}`,
        message,
        source: "workload",
        workloadId: w.id,
        ...(w.worker ? { host: w.worker } : {}),
      });
    } else {
      w.status = "completed";
      if (!w.exitCode) w.exitCode = 0;
      if (!w.result) w.result = this.resultFor(w);
      w.logs.push({ at: now, stream: "system", line: `[forge] workload completed · resources released` });
      this.audit(
        "workload",
        "success",
        w.recoveries > 0 ? "Workload completed after auto-recovery" : "Workload completed",
        `${w.name} · ${w.result ?? "done"}${w.recoveries > 0 ? ` · ${w.recoveries} recovery` : ""}`,
        { workloadId: w.id, host: w.worker },
      );
    }
    if (cleanupError) {
      w.statusReason = w.statusReason ? `${w.statusReason} · cleanup incomplete: ${cleanupError}` : `Cleanup incomplete: ${cleanupError}`;
    }
    this.finalizeStages(w, outcome, w.statusReason);
    w.totalMs = Math.max(0, (w.cleanedAt ?? w.completedAt ?? now) - w.createdAt);
    this.cancelControllers.delete(id);
    bus.publish({ type: "workload.updated", payload: structuredClone(w) });
    this.afterWorkloadChanged(w);
    this.schedulePump();
  }

  private finalizeStages(w: Workload, outcome: "completed" | "failed" | "cancelled", reason?: string): void {
    for (const stage of w.stages) {
      if (stage.key === "cleanup") continue;
      if (stage.status === "pending") {
        stage.status = "skipped";
        stage.detail =
          stage.detail ??
          (outcome === "cancelled" ? "Cancelled before this stage" : outcome === "failed" ? "Not reached" : "Not required by policy");
      } else if (outcome === "cancelled" && stage.status === "active") {
        stage.status = "skipped";
        stage.endedAt = Date.now();
        stage.detail = "Cancelled by operator";
      } else if (outcome === "failed" && stage.status === "active") {
        stage.status = "failed";
        stage.endedAt = Date.now();
        stage.detail = stage.detail ?? reason ?? "Failed";
      }
    }
  }

  private async recoverWorkloadEnvironment(w: Workload, policy = getPolicy(w.policyId)): Promise<void> {
    const failedMachine = w.machineId;
    const failedNetwork = w.networkId;
    if (failedMachine) {
      await this.removeMachineAndBoot(failedMachine);
      this.log(w, "system", `[forge] failed microVM ${failedMachine} removed with its boot disk`);
    }
    if (failedNetwork) {
      await this.removeNetworkSafe(failedNetwork);
      this.log(w, "system", `[forge] failed dedicated network ${failedNetwork} removed`);
    }
    if (w.preSnapshotId) {
      await this.removePointSafe(w.preSnapshotId);
      this.log(w, "system", `[forge] superseded pre-execution snapshot ${w.preSnapshotId} removed`);
    }
    w.machineId = undefined;
    w.networkId = undefined;
    w.networkName = undefined;
    w.bootDiskId = undefined;
    w.ip = undefined;
    w.preSnapshotId = undefined;
    const existing = w.security!;
    w.security = {
      ...existing,
      preSnapshotId: undefined,
      rolledBack: false,
      checks: existing.checks.filter(
        (check) => check.name === "Dedicated Virtax network" || check.name === "Egress firewall matches policy",
      ),
    };
    this.upsertWorkloadEnv(w, {
      phase: "provisioning",
      machineId: undefined,
      machineName: w.machineName,
      networkId: undefined,
      networkName: undefined,
      bootDiskId: undefined,
      ip: undefined,
      lastAction: "Auto-recovery: rebuilding microVM",
    });
    this.publishWorkload(w);

    const suffix = `-r${w.recoveries + 1}`;
    await this.allocateAttemptResources(w, suffix, true);
    await this.verifyIsolation(w, policy);
    this.log(w, "system", `[forge] fresh microVM ${w.machineId} isolation re-verified · network=${w.networkId}`);
    if (policy.snapshotBeforeRun) await this.captureRollbackSnapshot(w);
  }

  private async rollbackWorkload(w: Workload, controller: AbortController): Promise<void> {
    const client = this.requireClient();
    const decoder = new TextDecoder();
    const policy = getPolicy(w.policyId);
    const before = w.machineId;
    const networkId = w.networkId;
    const snapshot = w.preSnapshotId;
    if (!snapshot) throw new RollbackError("No pre-execution snapshot is available for rollback");
    if (!before) throw new RollbackError("No microVM is available to roll back");
    if (!networkId) throw new RollbackError("No dedicated network is available for the restored microVM");

    await this.removeMachineAndBoot(before);
    const stillThere = !(await this.machineMissing(before));
    if (stillThere) throw new RollbackError(`Untrusted microVM ${before} still exists after removal`);
    this.log(w, "system", `[shield] untrusted microVM ${before} and its boot disk destroyed`);

    w.machineId = undefined;
    w.bootDiskId = undefined;
    w.ip = undefined;
    this.upsertWorkloadEnv(w, {
      phase: "provisioning",
      machineId: undefined,
      bootDiskId: undefined,
      ip: undefined,
      lastAction: "Restoring clean pre-execution snapshot",
    });
    this.publishWorkload(w);

    const base = this.workloadBaseMachineName(w);
    const restoreName = `${base}-restore`;
    let restored: { machine: Machine; bootDiskId?: string; ip?: string };
    try {
      restored = await this.instantiateFromPoint(w, snapshot, networkId, restoreName);
    } catch (error) {
      throw new RollbackError(`Could not start a microVM from snapshot ${snapshot}: ${errorMessage(error)}`);
    }
    w.machineName = restoreName;
    w.restoreMachineId = restored.machine.id;
    w.machineId = restored.machine.id;
    w.bootDiskId = restored.bootDiskId;
    w.ip = restored.ip;
    w.worker = restored.machine.on || w.worker;
    this.upsertWorkloadEnv(w, {
      phase: "running",
      machineId: w.machineId,
      machineName: w.machineName,
      bootDiskId: w.bootDiskId,
      ip: w.ip,
      lastAction: "Restored from clean snapshot",
    });
    await this.verifyIsolation(w, policy);
    this.log(w, "system", `[shield] clean snapshot ${snapshot} restored as ${w.machineId} on ${w.worker}`);

    let verifyCode = 0;
    let verifyOut = "";
    try {
      const verifyScript =
        'set -e; if [ -e /workspace/.nf-untrusted-write ]; then echo "[shield] rollback check failed: untrusted-write marker survived" >&2; exit 1; fi; echo "[shield] rollback verified: untrusted-write marker absent from restored snapshot"';
      const res = await client.machine.exec(w.machineId as MachineId, ["/bin/sh", "-lc", verifyScript], {
        env: { ...this.baseGuestEnv(w), NF_SPECIAL: "verify-restore", NF_INJECT_CRASH: "0" },
        signal: controller.signal,
        timeout: 30,
      });
      verifyCode = res.code;
      verifyOut = decoder.decode(res.output).trim();
      if (res.errors.length > 0) {
        const errText = decoder.decode(res.errors).trim();
        if (errText) this.log(w, "stderr", errText);
      }
    } catch (error) {
      if (w.cancelRequested || controller.signal.aborted) throw new CancelledError();
      throw new RollbackError(`Boot verification of restored microVM failed: ${errorMessage(error)}`);
    }
    if (verifyOut) this.log(w, "stdout", verifyOut);
    if (verifyCode !== 0) throw new RollbackError(`Restored microVM boot check exited with code ${verifyCode}`);

    const oldGone = await this.machineMissing(before);
    const existing = w.security!;
    const rollbackChecks: SecurityCheck[] = [
      {
        name: "Untrusted microVM destroyed",
        passed: oldGone,
        detail: oldGone
          ? `Original microVM ${before} and its boot disk no longer exist in Virtax`
          : `Original microVM ${before} was still found after removal`,
      },
      {
        name: "Clean snapshot restored & boot verified",
        passed: verifyCode === 0,
        detail: `Point ${snapshot} booted as ${w.machineId} on ${w.worker}; post-rollback exec check returned exit code ${verifyCode}`,
      },
    ];
    w.security = {
      ...existing,
      rolledBack: oldGone && verifyCode === 0,
      checks: [
        ...existing.checks.filter(
          (check) => check.name !== "Untrusted microVM destroyed" && check.name !== "Clean snapshot restored & boot verified",
        ),
        ...rollbackChecks,
      ],
    };
    this.audit(
      "security",
      "success",
      "VMShield rollback verified",
      `${w.name}: destroyed ${before}, restored ${snapshot} as ${w.machineId}, boot check exited 0`,
      { workloadId: w.id, host: w.worker },
    );
    this.publishWorkload(w);
  }

  private async cleanupWorkload(w: Workload, cancelled: boolean): Promise<void> {
    const hasLiveResources = Boolean(w.machineId || w.networkId);
    const retain = !cancelled && w.spec.origin !== "stress" && !this.settings.autoCleanup && hasLiveResources;
    if (retain) {
      this.setStage(w, "cleanup", "skipped", "Retained — automatic cleanup is disabled in Automation settings");
      this.upsertWorkloadEnv(w, {
        phase: w.machineId ? "running" : "error",
        retained: true,
        lastAction: "Retained (auto-cleanup disabled)",
      });
      this.log(w, "system", "[forge] cleanup skipped — environment retained because automatic cleanup is disabled");
      this.publishWorkload(w);
      return;
    }

    this.setStage(w, "cleanup", "active", "Destroying resources");
    w.status = "cleaning";
    const cleanupStarted = Date.now();
    this.publishWorkload(w);

    const machineIds = new Set<string>([...(this.touchedMachines.get(w.id) ?? []), ...(w.machineId ? [w.machineId] : [])]);
    const diskIds = new Set<string>([...(this.touchedDisks.get(w.id) ?? []), ...(w.bootDiskId ? [w.bootDiskId] : [])]);
    const networkIds = new Set<string>([...(this.touchedNetworks.get(w.id) ?? []), ...(w.networkId ? [w.networkId] : [])]);
    const pointIds = new Set<string>([...(this.touchedPoints.get(w.id) ?? []), ...(w.preSnapshotId ? [w.preSnapshotId] : [])]);
    const errors: string[] = [];

    for (const id of machineIds) {
      try {
        await this.removeMachineAndBoot(id);
      } catch (error) {
        errors.push(`microVM ${id}: ${errorMessage(error)}`);
      }
    }
    for (const id of diskIds) {
      try {
        await this.removeDiskSafe(id);
      } catch (error) {
        errors.push(`disk ${id}: ${errorMessage(error)}`);
      }
    }
    for (const id of networkIds) {
      try {
        await this.removeNetworkSafe(id);
      } catch (error) {
        errors.push(`network ${id}: ${errorMessage(error)}`);
      }
    }
    for (const id of pointIds) {
      try {
        await this.removePointSafe(id);
      } catch (error) {
        errors.push(`snapshot ${id}: ${errorMessage(error)}`);
      }
    }

    w.cleanupMs = Date.now() - cleanupStarted;
    if (errors.length > 0) {
      const detail = errors.join("; ");
      this.setStage(w, "cleanup", "failed", `Incomplete: ${errors.length} resource(s) could not be confirmed destroyed`);
      this.log(w, "stderr", `[forge] cleanup incomplete: ${detail}`);
      this.upsertWorkloadEnv(w, { phase: "error", retained: true, lastAction: "Cleanup incomplete" });
      this.audit("workload", "critical", "Cleanup incomplete", `${w.name}: ${detail}`, { workloadId: w.id });
      this.createAlert({
        severity: "critical",
        title: `Cleanup incomplete: ${w.name}`,
        message: detail,
        source: "cleanup",
        workloadId: w.id,
      });
      this.publishWorkload(w);
      throw new Error(detail);
    }

    this.removeWorkloadEnv(w);
    w.cleanedAt = Date.now();
    const summary = `${machineIds.size} microVM(s), boot disk(s), ${networkIds.size} network(s)${pointIds.size > 0 ? `, ${pointIds.size} snapshot(s)` : ""}`;
    this.setStage(w, "cleanup", "done", `Destroyed ${summary}`);
    this.log(w, "system", `[forge] cleanup verified: ${summary} removed · zero resources left behind`);
    this.audit("workload", "info", "Resources destroyed", `${w.name}: ${summary}`, { workloadId: w.id });
    this.publishWorkload(w);
  }

  // -------------------------------------------------------------------------
  // Persistent environments, snapshots & template clones
  // -------------------------------------------------------------------------

  getEnvironment(id: string): Environment | undefined {
    const env = this.state.environments.find((e) => e.id === id);
    return env ? structuredClone(env) : undefined;
  }

  async createPersistentEnvironment(input: EnvironmentInput = {}, seed = false): Promise<Environment> {
    const client = this.requireClient();
    const name = asString(input.name, 64) ?? `env-${String(++this.counter).padStart(2, "0")}`;
    const engine = normalizeEngine(input.engine) ?? "general";
    const cpus = asInt(input.cpus, 1, 16) ?? 1;
    const memoryMb = asInt(input.memoryMb, 128, 16384) ?? 1024;
    const policyId: PolicyId =
      typeof input.policyId === "string" && POLICIES.some((p) => p.id === input.policyId)
        ? (input.policyId as PolicyId)
        : "open";
    const policy = getPolicy(policyId);
    const worker = this.pickWorker(cpus, memoryMb);
    if (!worker) throw new HttpError(409, "No Virtax worker has enough free capacity for this environment");

    const env: Environment = {
      id: rid("env"),
      name,
      kind: "persistent",
      engine,
      policyId,
      policyName: policy.name,
      cpus,
      memoryMb,
      phase: "provisioning",
      createdAt: Date.now(),
      worker: worker.name,
      lastAction: "Provisioning from golden snapshot",
      labels: { nexusforge: "environment", engine },
    };
    this.state.environments.unshift(env);
    bus.publish({ type: "environment.updated", payload: structuredClone(env) });

    const machineName = `nf-env-${env.id.slice(4)}`;
    let resumeDisk: string | undefined;
    try {
      const fromPoint = input.fromPointId ?? this.goldenPointId;
      if (!fromPoint) throw new Error("No golden template point is available");
      const network = await client.network.create({
        name: `${machineName}-net`,
        labels: { "nexusforge.environment": env.id, "nexusforge.network": "dedicated" },
      });
      env.networkId = network.id;
      env.networkName = `${machineName}-net`;
      bus.publish({ type: "environment.updated", payload: structuredClone(env) });

      const point = await client.point.get(fromPoint as PointId);
      if (point.kind !== "oci") throw new Error("Template point is not an OCI point");
      const resume = await client.image.point(point as OciPoint);
      resumeDisk = resume.disk;
      const device = client.machine.device.net({
        name: "net0",
        network: network.id,
        egress: egressFor(policy) as Egress,
      });
      const created = await client.machine.create({
        name: machineName,
        from: resume,
        devices: [device],
        on: worker.name,
        labels: { "nexusforge.environment": env.id, "nexusforge.policy": policyId },
      });
      const booted = await client.machine.until(created, "running");
      const fitted = await this.fitShape(client, booted, cpus, memoryMb);
      const running = fitted.machine;
      env.machineId = running.id;
      env.machineName = machineName;
      env.bootDiskId = bootDiskIdOf(running);
      env.memoryMb = fitted.memoryMb;
      const net = running.devices.find((d) => d.kind === "net" && d.name === "net0");
      if (net && net.kind === "net" && net.ip) env.ip = net.ip;
      env.worker = running.on || worker.name;
      env.phase = "running";
      env.lastAction = `Running · cold-started from snapshot · ${fitted.cpus} vCPU / ${fitted.memoryMb} MiB verified`;
      env.labels = { ...(env.labels ?? {}), sourcePoint: fromPoint };
      bus.publish({ type: "environment.updated", payload: structuredClone(env) });
      this.audit(
        "environment",
        "success",
        "Environment provisioned",
        `${name} · ${env.machineId} on ${env.worker} · ${fitted.cpus} vCPU / ${fitted.memoryMb} MiB · network ${env.networkId}${seed ? " (seed environment)" : ""}`,
        { actor: seed ? "system" : "operator", host: env.worker },
      );
      return structuredClone(env);
    } catch (error) {
      const message = errorMessage(error);
      if (env.machineId) {
        try {
          await this.removeMachineAndBoot(env.machineId);
        } catch {
          // best effort
        }
      } else if (resumeDisk) {
        try {
          await this.removeDiskSafe(resumeDisk);
        } catch {
          // best effort
        }
      }
      if (env.networkId) {
        try {
          await this.removeNetworkSafe(env.networkId);
        } catch {
          // best effort
        }
      }
      this.state.environments = this.state.environments.filter((e) => e.id !== env.id);
      bus.publish({ type: "environment.removed", payload: { id: env.id } });
      this.audit("environment", "critical", "Environment creation failed", `${name}: ${message}`, {
        actor: seed ? "system" : "operator",
      });
      throw error instanceof HttpError ? error : new HttpError(502, `Could not create environment: ${message}`);
    }
  }

  private async destroyEnvironmentResources(env: Environment): Promise<void> {
    const w = env.workloadId ? this.findWorkload(env.workloadId) : undefined;
    const machineIds = new Set<string>([...(w ? (this.touchedMachines.get(w.id) ?? []) : []), ...(env.machineId ? [env.machineId] : [])]);
    const diskIds = new Set<string>([...(w ? (this.touchedDisks.get(w.id) ?? []) : []), ...(env.bootDiskId ? [env.bootDiskId] : [])]);
    const networkIds = new Set<string>([...(w ? (this.touchedNetworks.get(w.id) ?? []) : []), ...(env.networkId ? [env.networkId] : [])]);
    const pointIds = new Set<string>([...(w ? (this.touchedPoints.get(w.id) ?? []) : [])]);
    const errors: string[] = [];
    for (const id of machineIds) {
      try {
        await this.removeMachineAndBoot(id);
      } catch (error) {
        errors.push(`microVM ${id}: ${errorMessage(error)}`);
      }
    }
    for (const id of diskIds) {
      try {
        await this.removeDiskSafe(id);
      } catch (error) {
        errors.push(`disk ${id}: ${errorMessage(error)}`);
      }
    }
    for (const id of networkIds) {
      try {
        await this.removeNetworkSafe(id);
      } catch (error) {
        errors.push(`network ${id}: ${errorMessage(error)}`);
      }
    }
    for (const id of pointIds) {
      try {
        await this.removePointSafe(id);
      } catch (error) {
        errors.push(`snapshot ${id}: ${errorMessage(error)}`);
      }
    }
    if (errors.length > 0) throw new Error(errors.join("; "));
  }

  async environmentAction(id: string, rawAction: unknown): Promise<Environment> {
    const client = this.requireClient();
    const env = this.state.environments.find((e) => e.id === id);
    if (!env) throw new HttpError(404, "Environment not found");
    const action = typeof rawAction === "string" ? rawAction : "";
    if (!["start", "stop", "pause", "resume", "hibernate", "wake"].includes(action)) {
      throw new HttpError(400, "action must be one of start, stop, pause, resume, hibernate, wake");
    }
    if (!env.machineId) throw new HttpError(409, "Environment has no microVM");
    const machineId = env.machineId as MachineId;
    const requirePhase = (allowed: Environment["phase"][]) => {
      if (!allowed.includes(env.phase)) {
        throw new HttpError(409, `Cannot ${action} an environment that is ${env.phase} (requires ${allowed.join(" or ")})`);
      }
    };
    try {
      switch (action) {
        case "start":
          requirePhase(["stopped"]);
          await client.machine.start(machineId);
          await client.machine.until(machineId, "running");
          env.phase = "running";
          break;
        case "stop":
          requirePhase(["running", "paused"]);
          await client.machine.stop(machineId, { grace: 5 });
          await client.machine.until(machineId, "stopped");
          env.phase = "stopped";
          break;
        case "pause":
          requirePhase(["running"]);
          await client.machine.pause(machineId);
          await client.machine.until(machineId, "paused");
          env.phase = "paused";
          break;
        case "resume":
          requirePhase(["paused"]);
          await client.machine.resume(machineId);
          await client.machine.until(machineId, "running");
          env.phase = "running";
          break;
        case "hibernate":
          requirePhase(["running", "paused"]);
          await client.machine.hibernate(machineId);
          await client.machine.until(machineId, "hibernated");
          env.phase = "hibernated";
          break;
        case "wake":
          requirePhase(["hibernated"]);
          await client.machine.wake(machineId);
          await client.machine.until(machineId, "running");
          env.phase = "running";
          break;
      }
      const info = await client.machine.get(machineId);
      if (info.on) env.worker = info.on;
      env.lastAction = `${action} completed via Virtax machine API`;
      env.lastActionAt = Date.now();
      bus.publish({ type: "environment.updated", payload: structuredClone(env) });
      this.audit("environment", "success", `Environment ${action}`, `${env.name} · ${env.machineId} is now ${env.phase}`, {
        host: env.worker,
      });
      this.schedulePump();
      return structuredClone(env);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      const message = errorMessage(error);
      this.audit("environment", "warning", `Environment ${action} failed`, `${env.name}: ${message}`);
      throw new HttpError(502, `Virtax could not ${action} the environment: ${message}`);
    }
  }

  /**
   * Picks where a running microVM should live after a live migration. With an explicit target, that worker is
   * validated; otherwise the least-loaded other eligible worker that has room for the environment after the move.
   */
  private pickMigrationTarget(env: Environment, rawTo?: unknown): Host {
    const requested = typeof rawTo === "string" && rawTo.trim().length > 0 ? rawTo.trim() : undefined;
    const alloc = this.allocationSummary();
    const eligible = this.state.hosts.filter(
      (host) =>
        host.kind === "worker" &&
        host.name !== env.worker &&
        host.health === "alive" &&
        host.membership !== "draining" &&
        host.membership !== "drained" &&
        host.placement === "included",
    );
    const fits = (host: Host): boolean => {
      const a = alloc.get(host.name) ?? { cpus: 0, memMb: 0, vms: 0 };
      const cpuCap = host.cpus > 0 ? host.cpus : 16;
      const memCap = host.memoryTotalBytes > 0 ? host.memoryTotalBytes / MiB(1) : 32768;
      return a.cpus + env.cpus <= cpuCap && a.memMb + env.memoryMb <= memCap;
    };
    if (requested) {
      const host = eligible.find((candidate) => candidate.name === requested);
      if (!host) {
        const knownWorker = this.state.hosts.some((candidate) => candidate.kind === "worker" && candidate.name === requested);
        if (!knownWorker) throw new HttpError(400, `Unknown Virtax worker: ${requested}`);
        if (requested === env.worker) throw new HttpError(409, `Environment is already running on ${requested}`);
        throw new HttpError(409, `${requested} is not accepting new microVMs (draining, excluded or unhealthy)`);
      }
      if (!fits(host)) {
        throw new HttpError(409, `${requested} does not have enough free capacity for ${env.cpus} vCPU / ${env.memoryMb} MiB`);
      }
      return host;
    }
    const candidates = eligible
      .filter(fits)
      .map((host) => {
        const a = alloc.get(host.name) ?? { cpus: 0, memMb: 0, vms: 0 };
        const cpuCap = host.cpus > 0 ? host.cpus : 16;
        const memCap = host.memoryTotalBytes > 0 ? host.memoryTotalBytes / MiB(1) : 32768;
        const utilization = ((a.cpus + env.cpus) / cpuCap) * 0.5 + ((a.memMb + env.memoryMb) / memCap) * 0.5;
        return { host, score: utilization, vms: a.vms };
      })
      .sort((a, b) => a.score - b.score || a.vms - b.vms || a.host.name.localeCompare(b.host.name));
    if (candidates.length === 0) {
      throw new HttpError(409, "No other healthy Virtax worker has enough free capacity to receive this microVM");
    }
    return candidates[0].host;
  }

  /**
   * Live-migrates a running microVM to another worker with the Virtax SDK `machine.move` call (keeping the same
   * machine, disks and network), then verifies the new placement through `machine.get` before reporting success.
   */
  async migrateEnvironment(id: string, rawTo?: unknown): Promise<{ environment: Environment; movedFrom: string; movedTo: string }> {
    const client = this.requireClient();
    const env = this.state.environments.find((e) => e.id === id);
    if (!env) throw new HttpError(404, "Environment not found");
    if (!env.machineId) throw new HttpError(409, "Environment has no microVM");
    if (env.phase !== "running") {
      throw new HttpError(409, `Cannot migrate an environment that is ${env.phase} (requires running)`);
    }
    const from = env.worker;
    if (!from) throw new HttpError(409, "Environment has no recorded worker placement");
    const target = this.pickMigrationTarget(env, rawTo);
    const machineId = env.machineId as MachineId;
    env.lastAction = `Live migration ${from} → ${target.name} requested (machine.move)`;
    env.lastActionAt = Date.now();
    bus.publish({ type: "environment.updated", payload: structuredClone(env) });
    try {
      await client.machine.move(machineId, {
        to: target.name,
        heldStillAtMost: 5000,
        wait: true,
        signal: AbortSignal.timeout(30_000),
      });
      const info = await client.machine.get(machineId);
      if (info.on !== target.name) {
        throw new Error(`machine.move returned, but Virtax reports ${machineId} on ${info.on || "an unknown worker"}`);
      }
      const heldStill = info.heldStillAtMost ? ` · budget ${info.heldStillAtMost} ms` : "";
      env.worker = info.on;
      env.lastAction = `Live-migrated ${from} → ${info.on} · same microVM, disks and network (machine.move${heldStill})`;
      env.lastActionAt = Date.now();
      this.migrations += 1;
      bus.publish({ type: "environment.updated", payload: structuredClone(env) });
      this.audit(
        "environment",
        "success",
        "Environment live-migrated",
        `${env.name} · ${env.machineId} moved ${from} → ${info.on} while running via Virtax machine.move (placement verified with machine.get)`,
        { host: info.on },
      );
      this.schedulePump();
      return { environment: structuredClone(env), movedFrom: from, movedTo: info.on };
    } catch (error) {
      const message = errorMessage(error);
      // The move may have landed before a timeout or read error; reconcile the real placement with Virtax.
      let actual = from;
      try {
        const info = await client.machine.get(machineId);
        if (info.on) actual = info.on;
      } catch {
        // keep the last known placement
      }
      if (actual !== from) {
        env.worker = actual;
        env.lastAction = `Live-migrated ${from} → ${actual} · confirmed by machine.get after: ${message}`;
        env.lastActionAt = Date.now();
        this.migrations += 1;
        bus.publish({ type: "environment.updated", payload: structuredClone(env) });
        this.audit(
          "environment",
          "warning",
          "Environment live-migrated (late confirmation)",
          `${env.name} · ${env.machineId} moved ${from} → ${actual}; the SDK call reported "${message}" but machine.get confirms the new placement`,
          { host: actual },
        );
        this.schedulePump();
        return { environment: structuredClone(env), movedFrom: from, movedTo: actual };
      }
      env.worker = from;
      env.lastAction = `Live migration ${from} → ${target.name} did not complete`;
      env.lastActionAt = Date.now();
      bus.publish({ type: "environment.updated", payload: structuredClone(env) });
      this.audit("environment", "warning", "Environment live migration failed", `${env.name} · ${env.machineId}: ${message}`, {
        host: from,
      });
      throw new HttpError(502, `Virtax could not live-migrate the environment: ${message}`);
    }
  }

  async snapshotEnvironment(id: string): Promise<Template> {
    const client = this.requireClient();
    const env = this.state.environments.find((e) => e.id === id);
    if (!env) throw new HttpError(404, "Environment not found");
    if (!env.machineId) throw new HttpError(409, "Environment has no microVM to snapshot");
    if (env.phase === "stopped") throw new HttpError(409, "Start the environment before taking a snapshot");
    let pointId: string;
    try {
      const point = await client.machine.capture(
        env.machineId as MachineId,
        {
          name: `${env.name}-snapshot`,
          labels: { "nexusforge.environment": env.id, "nexusforge.role": "environment-snapshot" },
        },
        { wait: true },
      );
      pointId = point.id;
    } catch (error) {
      throw new HttpError(502, `Virtax could not capture a snapshot: ${errorMessage(error)}`);
    }
    let pinned = false;
    let pinnedOn: string[] = [];
    try {
      const result = await client.point.pin(pointId as PointId);
      pinned = Boolean(result.pinned);
      pinnedOn = [...(result.pinned?.on ?? [])];
    } catch {
      // pinning is best-effort; the point remains usable through the pool
    }
    const template: Template = {
      id: pointId,
      name: `${env.name}-snap-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`,
      kind: "snapshot",
      pointId,
      sourceMachineId: env.machineId,
      image: env.kind === "persistent" ? "persistent environment snapshot" : "workload environment snapshot",
      createdAt: Date.now(),
      ready: true,
      pinned,
      pinnedOn,
      workers: pinnedOn.length,
      policyId: env.policyId,
      engine: env.engine,
      cpus: env.cpus,
      memoryMb: env.memoryMb,
      ephemeral: false,
      note: `Snapshot of ${env.name} (${env.machineId}) taken with machine.capture + { wait: true }. Clones cold-start from a copy of this point.`,
    };
    this.state.templates.unshift(template);
    bus.publish({ type: "template.updated", payload: structuredClone(template) });
    env.lastAction = `Snapshot ${pointId} captured`;
    env.lastActionAt = Date.now();
    bus.publish({ type: "environment.updated", payload: structuredClone(env) });
    this.audit("template", "success", "Environment snapshot captured", `${env.name} → point ${pointId}${pinned ? " (pinned)" : ""}`, {
      host: env.worker,
    });
    return structuredClone(template);
  }

  async cloneEnvironment(id: string): Promise<{ environment: Environment; template: Template }> {
    const env = this.state.environments.find((e) => e.id === id);
    if (!env) throw new HttpError(404, "Environment not found");
    const template = await this.snapshotEnvironment(id);
    const clone = await this.createPersistentEnvironment({
      name: `${env.name}-clone-${String(++this.counter).padStart(2, "0")}`,
      policyId: env.policyId,
      cpus: env.cpus,
      memoryMb: env.memoryMb,
      engine: env.engine,
      fromPointId: template.pointId,
    });
    return { environment: clone, template };
  }

  async cloneTemplate(id: string, input: { name?: unknown; policyId?: unknown; cpus?: unknown; memoryMb?: unknown } = {}): Promise<Environment> {
    const template = this.state.templates.find((t) => t.id === id);
    if (!template) throw new HttpError(404, "Template not found");
    if (!template.pointId) throw new HttpError(409, "Template has no point to clone from");
    const engine = template.engine && template.engine !== "all" ? template.engine : "general";
    return this.createPersistentEnvironment({
      name: input.name ?? `${template.name}-clone-${String(++this.counter).padStart(2, "0")}`,
      policyId: input.policyId ?? template.policyId ?? "open",
      cpus: input.cpus ?? template.cpus ?? 1,
      memoryMb: input.memoryMb ?? template.memoryMb ?? 1024,
      engine,
      fromPointId: template.pointId,
    });
  }

  async deleteTemplate(id: string): Promise<{ removed: string }> {
    const template = this.state.templates.find((t) => t.id === id);
    if (!template) throw new HttpError(404, "Template not found");
    if (template.kind === "golden") throw new HttpError(409, "The golden template is required for provisioning and cannot be deleted");
    if (template.pointId) {
      try {
        await this.removePointSafe(template.pointId);
      } catch (error) {
        throw new HttpError(502, `Virtax could not remove the snapshot point: ${errorMessage(error)}`);
      }
    }
    this.state.templates = this.state.templates.filter((t) => t.id !== id);
    bus.publish({ type: "template.removed", payload: { id } });
    this.audit("template", "info", "Snapshot deleted", `${template.name} (${template.id}) removed from Virtax`, {});
    return { removed: id };
  }

  async terminateEnvironment(id: string): Promise<{ removed: string }> {
    const env = this.state.environments.find((e) => e.id === id);
    if (!env) throw new HttpError(404, "Environment not found");
    if (env.phase === "provisioning") throw new HttpError(409, "Environment is still provisioning — try again in a moment");
    try {
      await this.destroyEnvironmentResources(env);
    } catch (error) {
      env.phase = "error";
      env.lastAction = `Termination incomplete: ${errorMessage(error)}`;
      bus.publish({ type: "environment.updated", payload: structuredClone(env) });
      this.audit("environment", "critical", "Environment termination incomplete", `${env.name}: ${errorMessage(error)}`, {});
      throw new HttpError(502, `Some resources could not be destroyed: ${errorMessage(error)}`);
    }
    this.state.environments = this.state.environments.filter((e) => e.id !== id);
    bus.publish({ type: "environment.removed", payload: { id } });
    this.audit("environment", "info", "Environment terminated", `${env.name} · microVM, boot disk, network and snapshots destroyed`, {
      workloadId: env.workloadId,
    });
    this.schedulePump();
    return { removed: id };
  }

  // -------------------------------------------------------------------------
  // Automation settings & alerts
  // -------------------------------------------------------------------------

  /**
   * Measures one real provision -> exec -> snapshot -> cleanup cycle against
   * Virtax. In sandbox mode the numbers are fake-control-plane latency, not a
   * physical microVM boot; the result is labelled accordingly and never
   * presented as a live benchmark.
   */
  async runBenchmark(): Promise<BenchmarkResult> {
    await this.ready();
    if (!this.goldenPointId) throw new HttpError(503, "The golden snapshot is not ready yet");
    const client = this.requireClient();
    const worker = this.pickWorker(1, 1024);
    if (!worker) throw new HttpError(409, "No Virtax worker has enough free capacity for a 1 vCPU / 1024 MiB benchmark");
    const id = rid("bnc");
    const started = Date.now();
    const policy = getPolicy("strict");
    let networkId: string | undefined;
    let machineId: string | undefined;
    let bootDiskId: string | undefined;
    let pointId: string | undefined;
    try {
      const network = await client.network.create({
        name: `nf-bench-${id.slice(4)}-net`,
        labels: { "nexusforge.role": "benchmark" },
      });
      networkId = network.id;
      const networkMs = Date.now() - started;

      const point = await client.point.get(this.goldenPointId as PointId);
      if (point.kind !== "oci") throw new Error("Golden point is not an OCI point");
      const resume: OciResume = await client.image.point(point as OciPoint);
      bootDiskId = resume.disk;
      const device = client.machine.device.net({
        name: "net0",
        network: network.id,
        egress: egressFor(policy) as Egress,
      });
      const created = await client.machine.create({
        name: `nf-bench-${id.slice(4)}`,
        from: resume,
        devices: [device],
        on: worker.name,
        labels: { "nexusforge.role": "benchmark", "nexusforge.policy": policy.id },
      });
      const booted = await client.machine.until(created, "running");
      const fitted = await this.fitShape(client, booted, 1, 1024);
      machineId = fitted.machine.id;
      bootDiskId = bootDiskIdOf(fitted.machine) ?? bootDiskId;
      const provisionMs = Date.now() - started - networkMs;

      const execStarted = Date.now();
      const exec = await client.machine.exec(machineId as MachineId, ["/bin/sh", "-lc", 'echo "bench-ok $(uname -sm)"'], {
        env: { NF_ENGINE: "general", NF_STEP_INDEX: "0", NF_STEP_DELAY_MS: "1" },
        timeout: 60,
      });
      const execMs = Date.now() - execStarted;
      const execOutput = new TextDecoder().decode(exec.output).trim();

      const snapStarted = Date.now();
      const snap = await client.machine.capture(
        machineId as MachineId,
        { name: `nf-bench-${id.slice(4)}-snap`, labels: { "nexusforge.role": "benchmark-snapshot" } },
        { wait: true },
      );
      pointId = snap.id;
      const snapshotMs = Date.now() - snapStarted;

      const cleanStarted = Date.now();
      const removedMachineId = machineId;
      const removedDiskId = bootDiskId;
      const removedPointId = pointId;
      const removedNetworkId = networkId;
      await this.removeMachineAndBoot(machineId);
      machineId = undefined;
      await this.removePointSafe(pointId);
      pointId = undefined;
      await this.removeNetworkSafe(networkId);
      networkId = undefined;
      const gone = async (read: () => Promise<unknown>): Promise<boolean> => {
        try {
          await read();
          return false;
        } catch (error) {
          if (failed(error, "missing")) return true;
          throw error;
        }
      };
      const checks = await Promise.all([
        removedMachineId ? gone(() => client.machine.get(removedMachineId as MachineId)) : Promise.resolve(true),
        removedDiskId ? gone(() => client.disk.get(removedDiskId as DiskId)) : Promise.resolve(true),
        removedPointId ? gone(() => client.point.get(removedPointId as PointId)) : Promise.resolve(true),
        removedNetworkId ? gone(() => client.network.get(removedNetworkId as NetworkId)) : Promise.resolve(true),
      ]);
      const cleanupMs = Date.now() - cleanStarted;
      const cleaned = checks.every(Boolean);
      const result: BenchmarkResult = {
        id,
        at: Date.now(),
        mode: this.state.meta.mode,
        worker: fitted.machine.on || worker.name,
        cpus: fitted.cpus,
        memoryMb: fitted.memoryMb,
        networkMs,
        provisionMs,
        execMs,
        snapshotMs,
        cleanupMs,
        totalMs: Date.now() - started,
        execOutput,
        cleaned,
        note:
          (this.state.meta.mode === "sandbox"
            ? "Sandbox timing: measures the in-process virtax/testing fake control plane, not a physical microVM boot. Configure NF_MODE=live with VIRTAX_API + VIRTAX_API_KEY on a live cluster for real numbers."
            : "Live cluster timing: network create, VM boot/resize, in-guest exec, snapshot capture and verified cleanup measured against Virtax.") +
          (cleaned ? "" : " CLEANUP VERIFICATION FAILED: at least one benchmark resource is still present."),
      };
      this.audit(
        "system",
        cleaned ? "success" : "critical",
        cleaned ? "Benchmark completed" : "Benchmark cleanup verification failed",
        `${result.mode} · ${result.worker} · ${result.cpus} vCPU / ${result.memoryMb} MiB · provision ${result.provisionMs} ms · exec ${result.execMs} ms · snapshot ${result.snapshotMs} ms · cleanup ${result.cleanupMs} ms · cleaned=${cleaned}`,
        { host: result.worker },
      );
      return result;
    } catch (error) {
      // Best-effort cleanup of any benchmark resources on failure.
      if (machineId) {
        try {
          await this.removeMachineAndBoot(machineId);
        } catch {
          // ignore
        }
      }
      if (pointId) {
        try {
          await this.removePointSafe(pointId);
        } catch {
          // ignore
        }
      }
      if (!machineId && bootDiskId) {
        try {
          await this.removeDiskSafe(bootDiskId);
        } catch {
          // ignore
        }
      }
      if (networkId) {
        try {
          await this.removeNetworkSafe(networkId);
        } catch {
          // ignore
        }
      }
      throw error instanceof HttpError ? error : new HttpError(502, `Benchmark failed: ${errorMessage(error)}`);
    }
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const previous = this.state.settings;
    const next = sanitizeSettings(patch ?? {}, previous);
    const changed = (Object.keys(next) as (keyof Settings)[]).filter((key) => next[key] !== previous[key]);
    this.state.settings = next;
    this.store.saveSettings(next);
    this.state.meta.maxConcurrent = next.maxConcurrent;
    bus.publish({ type: "settings.updated", payload: { ...next } });
    bus.publish({ type: "meta.updated", payload: { ...this.state.meta } });
    if (changed.length > 0) {
      this.audit(
        "automation",
        "info",
        "Automation settings updated",
        changed.map((key) => `${key}: ${String(previous[key])} → ${String(next[key])}`).join(" · "),
        {},
      );
    }
    if (this.state.meta.status === "ready") this.schedulePump();
    return { ...next };
  }

  clearAlerts(): { cleared: number } {
    const ids = this.state.alerts.filter((alert) => !alert.resolvedAt).map((alert) => alert.id);
    for (const id of this.activeThresholdAlerts.values()) this.resolveAlert(id, "cleared by operator");
    this.activeThresholdAlerts.clear();
    for (const id of ids) this.resolveAlert(id, "cleared by operator");
    if (ids.length > 0) {
      bus.publish({ type: "alerts.cleared", payload: { ids } });
      this.audit("automation", "info", "Alerts cleared", `${ids.length} active alert(s) resolved by operator`, {});
    }
    return { cleared: ids.length };
  }

  // -------------------------------------------------------------------------
  // Telemetry sampler, modeled workload metrics & threshold alerts
  // -------------------------------------------------------------------------

  private startSampler(): void {
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = setInterval(() => {
      void this.sampleTick();
    }, SAMPLER_MS);
    this.sampler.unref?.();
  }

  private async sampleTick(): Promise<void> {
    if (this.sampling || !this.client || this.state.meta.status === "error") return;
    this.sampling = true;
    try {
      const now = Date.now();
      this.sampleCount += 1;
      this.syncFakeState();
      const refreshEvery = this.state.meta.mode === "sandbox" ? 500 : 2400;
      if (this.rawNodes.length === 0 || now - this.lastInfraRefresh >= refreshEvery) {
        this.lastInfraRefresh = now;
        try {
          await this.refreshInfrastructure();
        } catch {
          // Keep the last known inventory if a refresh fails transiently.
        }
      }
      this.sampleWorkloadMetrics(now);
      const hosts = this.buildHosts();
      this.state.hosts = hosts;
      const sample = this.pushSystemMetric(now, hosts);
      bus.publish({
        type: "telemetry.updated",
        payload: {
          hosts: structuredClone(hosts),
          cluster: { ...this.state.cluster },
          sample,
          metrics: structuredClone(this.state.metrics),
        },
      });
      this.evaluateThresholdAlerts(hosts);
    } finally {
      this.sampling = false;
    }
  }

  private sampleWorkloadMetrics(now: number): void {
    const profiles: Record<Engine, { base: number; wave: number; phase: number; memBase: number; memWave: number }> = {
      agentforge: { base: 36, wave: 32, phase: 0.4, memBase: 0.34, memWave: 0.2 },
      flashci: { base: 30, wave: 40, phase: 1.2, memBase: 0.3, memWave: 0.22 },
      vmshield: { base: 22, wave: 24, phase: 2.1, memBase: 0.26, memWave: 0.12 },
      general: { base: 20, wave: 26, phase: 0.9, memBase: 0.28, memWave: 0.14 },
    };
    for (const w of this.state.workloads) {
      if (!w.machineId || !w.worker) continue;
      if (w.status !== "provisioning" && w.status !== "running" && w.status !== "recovering") continue;
      const profile = profiles[w.engine];
      const elapsed = Math.max(0, now - (w.provisionedAt ?? w.scheduledAt ?? w.createdAt));
      const cycle = (elapsed % 3200) / 3200;
      const wave = Math.sin(cycle * Math.PI * 2 + profile.phase) * 0.5 + 0.5;
      const jitter = (Math.random() - 0.5) * 6;
      let cpuPct: number;
      let memMb: number;
      const limit = w.memoryMb;
      if (w.status === "provisioning") {
        cpuPct = clamp(8 + wave * 8 + jitter * 0.4, 2, 30);
        memMb = limit * (0.16 + wave * 0.05);
      } else if (w.status === "recovering") {
        cpuPct = clamp(26 + wave * 16 + jitter, 8, 80);
        memMb = limit * (0.38 + wave * 0.12);
      } else {
        cpuPct = clamp(profile.base + wave * profile.wave + jitter, 4, 97);
        memMb = limit * clamp(profile.memBase + wave * profile.memWave + (Math.random() - 0.5) * 0.05, 0.12, 0.9);
      }
      const point = { t: now, cpu: round(cpuPct, 1), mem: Math.round(clamp(memMb, 16, limit * 0.95)) };
      const timeline = w.metrics.timeline;
      timeline.push(point);
      if (timeline.length > MAX_WORKLOAD_METRIC_POINTS) timeline.splice(0, timeline.length - MAX_WORKLOAD_METRIC_POINTS);
      w.metrics.peakCpuPct = Math.max(w.metrics.peakCpuPct, point.cpu);
      w.metrics.peakMemMb = Math.max(w.metrics.peakMemMb, point.mem);
      w.metrics.avgCpuPct = round(timeline.reduce((sum, p) => sum + p.cpu, 0) / timeline.length, 1);
      bus.publish({ type: "workload.updated", payload: structuredClone(w) });
    }
  }

  private pushSystemMetric(now: number, hosts: Host[]): SystemMetricPoint {
    const workers = hosts.filter((host) => host.kind === "worker");
    const totalCpus = workers.reduce((sum, host) => sum + host.cpus, 0);
    const totalMem = workers.reduce((sum, host) => sum + host.memoryTotalBytes, 0);
    const usedCpuWeighted = workers.reduce((sum, host) => sum + (host.cpuPct / 100) * host.cpus, 0);
    const usedMem = workers.reduce((sum, host) => sum + host.memoryUsedBytes, 0);
    const alloc = this.allocationModel();
    let allocatedVcpu = 0;
    let allocatedMemMb = 0;
    let activeVms = 0;
    for (const entry of alloc.values()) {
      allocatedVcpu += entry.cpus;
      allocatedMemMb += entry.memMb;
      activeVms += entry.vms;
    }
    const workerCpu: Record<string, number> = {};
    for (const host of workers) workerCpu[host.name] = host.cpuPct;
    const sample: SystemMetricPoint = {
      t: now,
      cpuPct: round(totalCpus > 0 ? (usedCpuWeighted / totalCpus) * 100 : 0, 1),
      memPct: round(totalMem > 0 ? (usedMem / totalMem) * 100 : 0, 1),
      activeVms,
      running: this.state.workloads.filter((w) => w.status === "running").length,
      allocatedVcpu,
      allocatedMemMb,
      workerCpu,
    };
    this.state.metrics.push(sample);
    if (this.state.metrics.length > MAX_METRIC_POINTS) {
      this.state.metrics.splice(0, this.state.metrics.length - MAX_METRIC_POINTS);
    }
    return sample;
  }

  private evaluateThresholdAlerts(hosts: Host[]): void {
    const cpuLimit = this.state.settings.alertCpuThreshold;
    const memLimit = this.state.settings.alertMemThreshold;
    for (const host of hosts) {
      if (host.kind !== "worker") continue;
      const checks: { kind: "cpu" | "mem"; value: number; limit: number; label: string }[] = [
        { kind: "cpu", value: host.cpuPct, limit: cpuLimit, label: "CPU" },
        { kind: "mem", value: host.memPct, limit: memLimit, label: "Memory" },
      ];
      for (const check of checks) {
        const key = `${host.name}:${check.kind}`;
        const existingId = this.activeThresholdAlerts.get(key);
        if (check.value > check.limit) {
          if (!existingId) {
            const alert = this.createAlert({
              severity: check.value > check.limit + 8 ? "critical" : "warning",
              title: `${check.label} pressure on ${host.name}`,
              message: `${check.label} at ${check.value}% exceeds the ${check.limit}% threshold · ${host.activeVms} active microVM(s)`,
              source: `host:${host.name}:${check.kind}`,
              host: host.name,
            });
            this.activeThresholdAlerts.set(key, alert.id);
            this.audit("automation", "warning", "Resource alert raised", `${host.name} ${check.label} at ${check.value}% (threshold ${check.limit}%)`, {
              actor: "telemetry",
              host: host.name,
            });
          }
        } else if (existingId && check.value <= check.limit - 5) {
          this.resolveAlert(existingId, `${check.label} returned to ${check.value}%`);
          this.activeThresholdAlerts.delete(key);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Stress test orchestration, progress & real cleanup verification
  // -------------------------------------------------------------------------

  private stressCheckTemplate(): StressCheck[] {
    return [
      {
        key: "provision",
        label: "MicroVMs provisioned from golden snapshot",
        status: "pending",
        detail: "Waiting for the run to begin",
      },
      {
        key: "isolation",
        label: "Dedicated network isolation verified",
        status: "pending",
        detail: "Every workload gets its own single-member Virtax network",
      },
      {
        key: "parallel",
        label: "Workloads executed concurrently",
        status: "pending",
        detail: "Measuring peak concurrent microVMs and allocated capacity",
      },
      {
        key: "egress",
        label: "Egress firewall matches policy",
        status: "pending",
        detail: "Reading each net0 egress configuration back from Virtax",
      },
      {
        key: "failure",
        label: "Deliberate failure detected",
        status: "pending",
        detail: "One FlashCI lane is configured to crash on its second step",
      },
      {
        key: "recovery",
        label: "Auto-recovery in a fresh microVM",
        status: "pending",
        detail: "The failed lane is rebuilt from the golden point and re-verified",
      },
      {
        key: "rollback",
        label: "VMShield snapshot rollback verified",
        status: "pending",
        detail: "Untrusted microVM destroyed and the clean snapshot restored",
      },
      {
        key: "cleanup",
        label: "Zero leaked resources (Virtax API verified)",
        status: "pending",
        detail: "Every machine, disk, network and snapshot must be absent from live Virtax reads",
      },
    ];
  }

  private stressSpecs(runId: string): WorkloadInput[] {
    const base = { origin: "stress", stressRunId: runId };
    const specs: WorkloadInput[] = [];
    const agents: { name: string; task: string }[] = [
      { name: "af-refactor-checkout", task: "Refactor the checkout service and add idempotent retry handling" },
      { name: "af-webhook-migration", task: "Migrate billing webhooks to the v2 event schema" },
      { name: "af-trace-search", task: "Instrument the search indexer with OpenTelemetry traces" },
      { name: "af-auth-audit", task: "Audit the auth middleware for token leakage and fix findings" },
      { name: "af-migration-tests", task: "Generate integration tests for the orders schema migration" },
    ];
    for (const item of agents) {
      specs.push({ ...base, engine: "agentforge", name: item.name, task: item.task, cpus: 2, memoryMb: 2048 });
    }
    const builds: { name: string; repo: string; branch: string; failOnce?: boolean }[] = [
      { name: "ci-storefront-api", repo: "github.com/acme/storefront-api", branch: "main" },
      { name: "ci-payments-feature", repo: "github.com/acme/payments-worker", branch: "feat/idempotency" },
      { name: "ci-checkout-v2", repo: "github.com/acme/checkout-web", branch: "feat/checkout-v2", failOnce: true },
      { name: "ci-search-indexer", repo: "github.com/acme/search-indexer", branch: "main" },
      { name: "ci-notify-hotfix", repo: "github.com/acme/notify-service", branch: "fix/retry-backoff" },
    ];
    for (const item of builds) {
      specs.push({
        ...base,
        engine: "flashci",
        name: item.name,
        repo: item.repo,
        branch: item.branch,
        ...(item.failOnce ? { failOnce: true } : {}),
        cpus: 2,
        memoryMb: 2048,
      });
    }
    const scans: { name: string; scanType: string; repo: string }[] = [
      { name: "vs-pr-checkout", scanType: "untrusted-pr", repo: "github.com/acme/checkout-web" },
      { name: "vs-deps-payments", scanType: "dependency-audit", repo: "github.com/acme/payments-worker" },
      { name: "vs-secrets-api", scanType: "secret-scan", repo: "github.com/acme/storefront-api" },
      { name: "vs-image-indexer", scanType: "container-image", repo: "github.com/acme/search-indexer" },
      { name: "vs-iac-platform", scanType: "iac-plan", repo: "github.com/acme/platform-infra" },
    ];
    for (const item of scans) {
      specs.push({
        ...base,
        engine: "vmshield",
        name: item.name,
        scanType: item.scanType,
        repo: item.repo,
        cpus: 1,
        memoryMb: 1024,
      });
    }
    const jobs: { name: string; command: string }[] = [
      { name: "rt-etl-batch", command: 'echo "ETL batch · 12,480 rows transformed · 0 rejected"' },
      { name: "rt-log-compaction", command: 'echo "compacted 184 log segments · reclaimed 2.1 GiB"' },
      { name: "rt-media-transcode", command: 'echo "encoded 6 clips to h264/aac · checksums verified"' },
      { name: "rt-report-render", command: 'echo "rendered 42 PDF pages · 0 warnings"' },
      { name: "rt-archive-sync", command: 'echo "synced 318 archive objects · 0 failures"' },
    ];
    for (const item of jobs) {
      specs.push({ ...base, engine: "general", name: item.name, command: item.command, cpus: 1, memoryMb: 1024 });
    }
    return specs;
  }

  getStressRun(id: string): StressRun | undefined {
    const run = this.state.stressRuns.find((r) => r.id === id);
    return run ? structuredClone(run) : undefined;
  }

  latestStressRun(): StressRun | undefined {
    const run = this.state.stressRuns[0];
    return run ? structuredClone(run) : undefined;
  }

  listStressRuns(limit = 10): StressRun[] {
    try {
      const stored = this.store.listStressRuns(limit);
      if (stored.length > 0) return stored;
    } catch {
      // fall through to in-memory history
    }
    return structuredClone(this.state.stressRuns.slice(0, limit));
  }

  async startStressTest(): Promise<StressRun> {
    await this.ready();
    if (this.activeStressId) {
      const active = this.state.stressRuns.find((r) => r.id === this.activeStressId);
      if (active && active.status === "running") {
        throw new HttpError(409, "A stress test is already running — wait for it to finish before starting another");
      }
      this.activeStressId = null;
    }
    if (!this.goldenPointId) throw new HttpError(503, "The golden snapshot is not ready yet");

    const runId = rid("str");
    const inputs = this.stressSpecs(runId);
    const engines: Record<Engine, number> = { agentforge: 0, flashci: 0, vmshield: 0, general: 0 };
    let cpusTotal = 0;
    let memoryMbTotal = 0;
    for (const input of inputs) {
      engines[input.engine as Engine] += 1;
      cpusTotal += Number(input.cpus);
      memoryMbTotal += Number(input.memoryMb);
    }
    const startedAt = Date.now();
    const run: StressRun = {
      id: runId,
      status: "running",
      mode: this.state.meta.mode,
      startedAt,
      config: {
        total: inputs.length,
        engines,
        failOnce: inputs.some((input) => Boolean(input.failOnce)),
        cpusTotal,
        memoryMbTotal,
      },
      workloadIds: [],
      checks: this.stressCheckTemplate(),
      lanes: [],
      timeline: [
        {
          at: startedAt,
          label: `Stress run started · ${inputs.length} workloads (${inputs.length / 4} per engine) · ${cpusTotal} vCPU / ${Math.round(memoryMbTotal / 1024)} GiB requested · concurrent limit ${this.state.settings.maxConcurrent}`,
          kind: "info",
        },
      ],
      peakConcurrent: 0,
      peakVcpu: 0,
      peakMemoryMb: 0,
    };
    this.state.stressRuns.unshift(run);
    if (this.state.stressRuns.length > 10) this.state.stressRuns.length = 10;
    this.activeStressId = runId;
    this.stressSignatures.delete(runId);
    try {
      this.store.saveStressRun(run);
    } catch {
      // archive is best-effort
    }
    bus.publish({ type: "stress.updated", payload: structuredClone(run) });
    this.audit(
      "automation",
      "info",
      "Stress test started",
      `${inputs.length} workloads · ${cpusTotal} vCPU · ${Math.round(memoryMbTotal / 1024)} GiB · 5 microVMs per engine · one deliberate failure in ci-checkout-v2`,
      { actor: "operator" },
    );

    let submitted = 0;
    for (const input of inputs) {
      try {
        const created = this.createWorkload(input);
        if (!run.workloadIds.includes(created.id)) run.workloadIds.push(created.id);
        submitted += 1;
      } catch (error) {
        run.timeline.push({
          at: Date.now(),
          label: `Workload ${String(input.name)} could not be submitted: ${errorMessage(error)}`,
          kind: "warn",
        });
      }
    }

    if (submitted < inputs.length) {
      // Keep the run honest if a submission failed: record fewer lanes and fail cleanly.
      run.config.total = Math.max(1, submitted);
      if (submitted === 0) {
        run.status = "failed";
        run.completedAt = Date.now();
        const cleanup = run.checks.find((c) => c.key === "cleanup");
        if (cleanup) {
          cleanup.status = "failed";
          cleanup.detail = "No workloads could be submitted";
        }
        this.activeStressId = null;
        try {
          this.store.saveStressRun(run);
        } catch {
          // ignore
        }
        bus.publish({ type: "stress.updated", payload: structuredClone(run) });
      }
    }

    this.syncStressRun(run);
    return structuredClone(run);
  }

  private laneFor(w: Workload): StressLane {
    return {
      id: w.id,
      name: w.name,
      engine: w.engine,
      status: w.status,
      ...(w.worker ? { worker: w.worker } : {}),
      ...(w.machineId ? { machineId: w.machineId } : {}),
      ...(w.networkId ? { networkId: w.networkId } : {}),
      ...(w.startupMs !== undefined ? { startupMs: w.startupMs } : {}),
      ...(w.executionMs !== undefined ? { executionMs: w.executionMs } : {}),
      ...(w.totalMs !== undefined ? { totalMs: w.totalMs } : {}),
      ...(w.recoveryMs !== undefined ? { recoveryMs: w.recoveryMs } : {}),
      recoveries: w.recoveries,
      ...(w.exitCode !== undefined ? { exitCode: w.exitCode } : {}),
      ...(w.result ? { result: w.result } : {}),
      ...(w.recoveredFrom
        ? {
            recoveredFrom: `${w.recoveredFrom.reason}${w.recoveredFrom.exitCode !== undefined ? ` (exit ${w.recoveredFrom.exitCode})` : ""}`,
          }
        : {}),
    };
  }

  private afterWorkloadChanged(w: Workload): void {
    const runId = w.spec.stressRunId;
    if (!runId) return;
    const run = this.state.stressRuns.find((r) => r.id === runId);
    if (!run || run.status !== "running") return;
    if (!run.workloadIds.includes(w.id)) run.workloadIds.push(w.id);
    this.syncStressRun(run);
  }

  private syncStressRun(run: StressRun): void {
    if (run.status !== "running") return;
    const workloads = run.workloadIds
      .map((id) => this.findWorkload(id))
      .filter((w): w is Workload => Boolean(w));
    if (workloads.length === 0) return;

    run.lanes = workloads.map((w) => this.laneFor(w));

    let activeCount = 0;
    let activeVcpu = 0;
    let activeMem = 0;
    for (const w of workloads) {
      if (w.machineId && (w.status === "provisioning" || w.status === "running" || w.status === "recovering")) {
        activeCount += 1;
        activeVcpu += w.vcpu;
        activeMem += w.memoryMb;
      }
    }
    run.peakConcurrent = Math.max(run.peakConcurrent ?? 0, activeCount);
    run.peakVcpu = Math.max(run.peakVcpu ?? 0, activeVcpu);
    run.peakMemoryMb = Math.max(run.peakMemoryMb ?? 0, activeMem);

    const finalizing = this.finalizingStress.has(run.id);
    if (!finalizing) this.updateStressChecks(run, workloads, false);

    const allTerminal = workloads.length === run.config.total && workloads.every((w) => isTerminal(w.status));

    const signature = JSON.stringify({
      lanes: run.lanes.map((lane) => [
        lane.id,
        lane.status,
        lane.machineId,
        lane.networkId,
        lane.worker,
        lane.startupMs,
        lane.executionMs,
        lane.totalMs,
        lane.recoveryMs,
        lane.recoveries,
        lane.exitCode,
        lane.recoveredFrom,
      ]),
      peaks: [run.peakConcurrent, run.peakVcpu, run.peakMemoryMb],
      checks: run.checks.map((c) => [c.key, c.status, c.detail, c.value]),
    });
    const changed = this.stressSignatures.get(run.id) !== signature;
    if (changed) {
      this.stressSignatures.set(run.id, signature);
      if (!finalizing) {
        try {
          this.store.saveStressRun(run);
        } catch {
          // archive is best-effort
        }
        bus.publish({ type: "stress.updated", payload: structuredClone(run) });
      }
    }

    if (allTerminal && !finalizing) void this.finalizeStressRun(run.id);
  }

  private updateStressChecks(run: StressRun, workloads: Workload[], final: boolean, cleanup?: StressCleanupInfo): void {
    const total = run.config.total;
    const started = workloads.length > 0;
    const inProgress = started ? ("running" as const) : ("pending" as const);

    const set = (key: string, status: StressCheck["status"], detail: string, value?: string) => {
      const check = run.checks.find((c) => c.key === key);
      if (!check) return;
      check.status = status;
      check.detail = detail;
      if (value !== undefined) check.value = value;
      else delete check.value;
    };
    const conclude = (
      key: string,
      passed: boolean,
      passDetail: string,
      progressDetail: string,
      failDetail: string,
      value?: string,
    ) => {
      if (passed) set(key, "passed", passDetail, value);
      else if (final) set(key, "failed", failDetail);
      else set(key, inProgress, progressDetail);
    };

    // 1. Provisioning
    const provisioned = workloads.filter((w) => w.startupMs !== undefined);
    if (provisioned.length === total && workloads.length === total) {
      const startups = provisioned.map((w) => w.startupMs as number);
      set(
        "provision",
        "passed",
        `${total}/${total} microVMs cold-started from the golden snapshot · avg ${fmtMs(average(startups))} · p95 ${fmtMs(percentile(startups, 95))}`,
        `${average(startups)} ms avg`,
      );
    } else {
      set("provision", inProgress, `${provisioned.length}/${total} microVMs booted from the golden snapshot`);
    }

    // 2. Dedicated network isolation (each workload's first network is unique and single-member)
    const firstNetworks = new Set<string>();
    let isolationOk = workloads.length === total;
    for (const w of workloads) {
      const firstNet = [...(this.touchedNetworks.get(w.id) ?? [])][0];
      if (firstNet) firstNetworks.add(firstNet);
      const netCheck = w.security?.checks.find((c) => c.name === "Dedicated Virtax network");
      if (!firstNet || !w.networkId || !netCheck?.passed) isolationOk = false;
    }
    const isolatedOk = isolationOk && firstNetworks.size === total;
    const isolatedNow = workloads.filter((w) =>
      w.security?.checks.find((c) => c.name === "Dedicated Virtax network" && c.passed),
    ).length;
    conclude(
      "isolation",
      isolatedOk,
      `${total} workloads → ${firstNetworks.size} distinct dedicated networks; each network had exactly one member (verified via network.members)`,
      `${isolatedNow}/${total} workloads verified as the only member of their own network`,
      `${isolatedNow}/${total} workloads verified isolated; expected ${total} distinct single-member networks`,
      `${firstNetworks.size} dedicated networks`,
    );

    // 3. Parallel execution
    const threshold = Math.min(10, Math.max(1, this.state.settings.maxConcurrent));
    const peak = run.peakConcurrent ?? 0;
    conclude(
      "parallel",
      peak >= threshold,
      `Peak ${peak} concurrent microVMs · ${run.peakVcpu ?? 0} vCPU and ${round((run.peakMemoryMb ?? 0) / 1024, 1)} GiB allocated at once (requirement ≥ ${threshold})`,
      `Peak concurrency so far: ${peak}/${total} microVMs`,
      `Peak concurrency of ${peak} did not reach the required ${threshold} concurrent microVMs`,
      `${peak} at once`,
    );

    // 4. Egress policies verified against Virtax
    const egressVerified = workloads.filter(
      (w) =>
        w.security?.egressVerified &&
        w.security.checks.some((c) => c.name === "Egress firewall matches policy" && c.passed),
    );
    conclude(
      "egress",
      workloads.length === total && egressVerified.length === total,
      `${total}/${total} egress firewall configurations read back from net0 and matched their assigned policy (strict deny-all, registry/CI allowlists, unrestricted)`,
      `${egressVerified.length}/${total} egress policies verified against Virtax`,
      `${egressVerified.length}/${total} workloads had an unverified egress firewall`,
      `${egressVerified.length}/${total} verified`,
    );

    // 5. Deliberate failure observed — whether or not auto-recovery was enabled to fix it
    const crashLane = workloads.find(
      (w) =>
        (w.recoveries > 0 || w.recoveredFrom) ||
        (w.spec.failOnce && w.status === "failed" && (w.exitCode ?? 0) !== 0),
    );
    const crashRecovered = Boolean(crashLane && (crashLane.recoveries > 0 || crashLane.recoveredFrom));
    const crashExit = crashLane?.recoveredFrom?.exitCode ?? crashLane?.exitCode;
    const crashReason =
      crashLane?.recoveredFrom?.reason ?? (crashLane?.status === "failed" ? crashLane.statusReason : undefined);
    conclude(
      "failure",
      Boolean(crashLane),
      crashLane
        ? `${crashLane.name} crashed as planned with exit code ${crashExit ?? 1}: ${crashReason ?? "injected runtime fault"}${crashRecovered ? "" : " · auto-recovery disabled, lane ended failed"}`
        : "Failure recorded",
      "Waiting for the injected fault to trigger on the second step of ci-checkout-v2",
      "The deliberate failure was never observed in any lane",
      crashExit !== undefined ? `exit ${crashExit}` : undefined,
    );

    // 6. Auto-recovery completed in a fresh microVM
    const recovered = workloads.filter((w) => w.recoveries > 0 || w.recoveredFrom);
    const recoveredOk =
      recovered.length > 0 &&
      recovered.every(
        (w) =>
          w.status === "completed" &&
          w.exitCode === 0 &&
          w.recoveries >= 1 &&
          Boolean(w.initialMachineId) &&
          Boolean(w.machineId) &&
          w.machineId !== w.initialMachineId &&
          w.security?.egressVerified === true,
      );
    const recoveryTimes = recovered.map((w) => w.recoveryMs).filter((v): v is number => v !== undefined);
    const recoveryAvg = average(recoveryTimes);
    const firstRecovered = recovered[0];
    conclude(
      "recovery",
      recoveredOk,
      firstRecovered
        ? `${recovered.length} failed workload rebuilt in a fresh microVM in ${fmtMs(recoveryAvg)}: ${firstRecovered.initialMachineId} destroyed → ${firstRecovered.machineId} booted from the golden point, isolation re-verified, execution re-run with exit 0`
        : "Recovery complete",
      recovered.length > 0
        ? `Rebuilding failed lane in a fresh microVM from the golden snapshot…`
        : "No failure has triggered auto-recovery yet",
      recovered.length === 0
        ? "Auto-recovery was never exercised"
        : `Auto-recovery did not complete cleanly for all ${recovered.length} failed workload(s)`,
      recovered.length > 0 ? `${Math.round(recoveryAvg)} ms` : undefined,
    );

    // 7. VMShield rollback verified
    const shield = workloads.filter((w) => w.engine === "vmshield");
    const shieldExpected = run.config.engines.vmshield;
    const rolled = shield.filter(
      (w) => w.security?.rolledBack && Boolean(w.restoreMachineId) && w.machineId === w.restoreMachineId,
    );
    conclude(
      "rollback",
      shield.length === shieldExpected && rolled.length === shieldExpected,
      `${rolled.length}/${shieldExpected} VMShield workloads destroyed the untrusted microVM and boot disk, restored the pre-execution snapshot, and passed a post-restore exec check`,
      `${rolled.length}/${shieldExpected} VMShield rollbacks verified`,
      `${rolled.length}/${shieldExpected} VMShield rollbacks verified — ${shieldExpected - rolled.length} did not complete a clean snapshot restore`,
      `${rolled.length}/${shieldExpected} verified`,
    );

    // 8. Cleanup verified against live Virtax reads (only at finalization)
    if (!final || !cleanup) {
      const cleaned = workloads.filter((w) => w.stages.find((s) => s.key === "cleanup")?.status === "done").length;
      if (!final) {
        set(
          "cleanup",
          inProgress,
          `${cleaned}/${total} workloads cleaned up · absence verification runs against Virtax when every lane is terminal`,
        );
      }
    } else if (cleanup.error) {
      set("cleanup", "failed", `Could not verify resource destruction through the Virtax API: ${cleanup.error}`);
    } else if (cleanup.leaks.length === 0 && cleanup.verified === total) {
      set(
        "cleanup",
        "passed",
        `Verified via live Virtax API reads (machine.list, network.list, disk.list, point.list): 0 leaked resources across ${cleanup.machineCount} microVMs, ${cleanup.diskCount} boot disks, ${cleanup.networkCount} networks and ${cleanup.pointCount} pre-execution snapshots`,
        `${cleanup.machineCount} VMs · ${cleanup.networkCount} nets removed`,
      );
    } else {
      set(
        "cleanup",
        "failed",
        `${cleanup.leaks.length} resource(s) still present · ${cleanup.verified}/${total} workloads confirmed clean${cleanup.leaks.length > 0 ? `: ${cleanup.leaks.slice(0, 4).join("; ")}` : ""}`,
        `${cleanup.leaks.length} leaked`,
      );
    }
  }

  private async verifyStressCleanup(run: StressRun): Promise<StressCleanupInfo> {
    const client = this.requireClient();
    const workloads = run.workloadIds
      .map((id) => this.findWorkload(id))
      .filter((w): w is Workload => Boolean(w));
    const [machines, disks, networks, points] = await Promise.all([
      client.machine.list(),
      client.disk.list(),
      client.network.list(),
      client.point.list(),
    ]);
    const liveMachines = new Set<string>(machines.map((m) => m.id));
    const liveDisks = new Set<string>(disks.map((d) => d.id));
    const liveNetworks = new Set<string>(networks.map((n) => n.id));
    const livePoints = new Set<string>(points.map((p) => p.id));
    const stressIds = new Set(run.workloadIds);
    const nameOf = new Map(workloads.map((w) => [w.id, w.name]));
    const leaks = new Set<string>();
    const allMachines = new Set<string>();
    const allDisks = new Set<string>();
    const allNetworks = new Set<string>();
    const allPoints = new Set<string>();
    let verified = 0;

    for (const w of workloads) {
      const tm = this.touchedMachines.get(w.id) ?? new Set<string>();
      const td = this.touchedDisks.get(w.id) ?? new Set<string>();
      const tn = this.touchedNetworks.get(w.id) ?? new Set<string>();
      const tp = this.touchedPoints.get(w.id) ?? new Set<string>();
      for (const id of tm) allMachines.add(id);
      for (const id of td) allDisks.add(id);
      for (const id of tn) allNetworks.add(id);
      for (const id of tp) allPoints.add(id);
      let leaked = false;
      for (const id of tm) {
        if (liveMachines.has(id)) {
          leaks.add(`microVM ${id} (${w.name})`);
          leaked = true;
        }
      }
      for (const id of td) {
        if (liveDisks.has(id)) {
          leaks.add(`disk ${id} (${w.name})`);
          leaked = true;
        }
      }
      for (const id of tn) {
        if (liveNetworks.has(id)) {
          leaks.add(`network ${id} (${w.name})`);
          leaked = true;
        }
      }
      for (const id of tp) {
        if (livePoints.has(id)) {
          leaks.add(`snapshot ${id} (${w.name})`);
          leaked = true;
        }
      }
      const cleanupStage = w.stages.find((s) => s.key === "cleanup");
      if (!leaked && w.cleanedAt !== undefined && cleanupStage?.status === "done") verified += 1;
    }

    // Second pass: any resource still labelled for a stress workload is a leak, even if untracked.
    const labelsOf = (resource: unknown) =>
      (resource as { labels?: Readonly<Record<string, string>> }).labels;
    for (const m of machines) {
      const lid = labelsOf(m)?.["nexusforge.workload"];
      if (lid && stressIds.has(lid)) leaks.add(`microVM ${m.id} (${nameOf.get(lid) ?? lid})`);
    }
    for (const d of disks) {
      const lid = labelsOf(d)?.["nexusforge.workload"];
      if (lid && stressIds.has(lid)) leaks.add(`disk ${d.id} (${nameOf.get(lid) ?? lid})`);
    }
    for (const n of networks) {
      const lid = labelsOf(n)?.["nexusforge.workload"];
      if (lid && stressIds.has(lid)) leaks.add(`network ${n.id} (${nameOf.get(lid) ?? lid})`);
    }
    for (const p of points) {
      const lid = labelsOf(p)?.["nexusforge.workload"];
      if (lid && stressIds.has(lid)) leaks.add(`snapshot ${p.id} (${nameOf.get(lid) ?? lid})`);
    }

    return {
      verified,
      leaks: [...leaks],
      machineCount: allMachines.size,
      diskCount: allDisks.size,
      networkCount: allNetworks.size,
      pointCount: allPoints.size,
    };
  }

  private buildStressSummary(
    run: StressRun,
    workloads: Workload[],
    cleanup: StressCleanupInfo,
    completedAt: number,
  ): StressSummary {
    const completed = workloads.filter((w) => w.status === "completed").length;
    const failed = workloads.filter((w) => w.status === "failed").length;
    const recoveredWorkloads = workloads.filter((w) => w.recoveries > 0);
    const startups = workloads.map((w) => w.startupMs).filter((v): v is number => v !== undefined);
    const executions = workloads.map((w) => w.executionMs).filter((v): v is number => v !== undefined);
    const totals = workloads.map((w) => w.totalMs).filter((v): v is number => v !== undefined);
    const recoveryTimes = recoveredWorkloads
      .map((w) => w.recoveryMs)
      .filter((v): v is number => v !== undefined);

    const allNetworks = new Set<string>();
    const allMachines = new Set<string>();
    for (const w of workloads) {
      for (const id of this.touchedNetworks.get(w.id) ?? []) allNetworks.add(id);
      for (const id of this.touchedMachines.get(w.id) ?? []) allMachines.add(id);
    }

    const perEngine: EngineSummary[] = engineList().map((engine) => {
      const scoped = workloads.filter((w) => w.engine === engine);
      const starts = scoped.map((w) => w.startupMs).filter((v): v is number => v !== undefined);
      const execs = scoped.map((w) => w.executionMs).filter((v): v is number => v !== undefined);
      const tots = scoped.map((w) => w.totalMs).filter((v): v is number => v !== undefined);
      return {
        engine,
        total: scoped.length,
        completed: scoped.filter((w) => w.status === "completed").length,
        failed: scoped.filter((w) => w.status === "failed").length,
        recovered: scoped.filter((w) => w.recoveries > 0).length,
        avgStartupMs: average(starts),
        avgExecutionMs: average(execs),
        avgTotalMs: average(tots),
      };
    });

    return {
      total: run.config.total,
      completed,
      failed,
      recovered: recoveredWorkloads.length,
      successRate: run.config.total > 0 ? round((completed / run.config.total) * 100, 1) : 0,
      avgStartupMs: average(startups),
      p50StartupMs: percentile(startups, 50),
      p95StartupMs: percentile(startups, 95),
      maxStartupMs: startups.length > 0 ? Math.max(...startups) : 0,
      avgExecutionMs: average(executions),
      avgTotalMs: average(totals),
      ...(recoveryTimes.length > 0 ? { recoveryMs: average(recoveryTimes) } : {}),
      peakConcurrent: run.peakConcurrent ?? 0,
      peakVcpu: run.peakVcpu ?? 0,
      peakMemoryMb: run.peakMemoryMb ?? 0,
      uniqueNetworks: allNetworks.size,
      uniqueMachines: allMachines.size,
      cleanupVerified: cleanup.verified,
      rollbacksVerified: workloads.filter(
        (w) => w.engine === "vmshield" && w.security?.rolledBack && Boolean(w.restoreMachineId),
      ).length,
      totalMs: Math.max(0, completedAt - run.startedAt),
      perEngine,
    };
  }

  private async finalizeStressRun(runId: string): Promise<void> {
    const run = this.state.stressRuns.find((r) => r.id === runId);
    if (!run || run.status !== "running" || this.finalizingStress.has(runId)) return;
    this.finalizingStress.add(runId);
    try {
      let cleanup: StressCleanupInfo;
      try {
        cleanup = await this.verifyStressCleanup(run);
      } catch (error) {
        cleanup = {
          verified: 0,
          leaks: [],
          machineCount: 0,
          diskCount: 0,
          networkCount: 0,
          pointCount: 0,
          error: errorMessage(error),
        };
      }
      const workloads = run.workloadIds
        .map((id) => this.findWorkload(id))
        .filter((w): w is Workload => Boolean(w));
      run.lanes = workloads.map((w) => this.laneFor(w));
      const completedAt = Date.now();
      run.completedAt = completedAt;
      this.updateStressChecks(run, workloads, true, cleanup);
      const summary = this.buildStressSummary(run, workloads, cleanup, completedAt);
      run.summary = summary;
      run.peakConcurrent = summary.peakConcurrent;
      run.peakVcpu = summary.peakVcpu;
      run.peakMemoryMb = summary.peakMemoryMb;
      if (summary.recoveryMs !== undefined) run.recoveryMs = summary.recoveryMs;
      const checksPassed = run.checks.filter((c) => c.status === "passed").length;
      const lanesCompleted =
        workloads.length === run.config.total && workloads.every((w) => w.status === "completed");
      run.status = lanesCompleted && checksPassed === run.checks.length ? "completed" : "failed";
      const cleanupCheck = run.checks.find((c) => c.key === "cleanup");
      run.timeline.push({
        at: completedAt,
        label:
          run.status === "completed"
            ? `Run completed · ${summary.completed}/${summary.total} workloads finished · ${checksPassed}/${run.checks.length} checks passed · ${summary.cleanupVerified}/${summary.total} cleanup verified`
            : `Run finished with failures · ${summary.completed}/${summary.total} completed · ${checksPassed}/${run.checks.length} checks passed${cleanupCheck?.status === "failed" ? " · cleanup verification failed" : ""}`,
        kind: run.status === "completed" ? "success" : "warn",
      });
      if (run.timeline.length > 40) {
        run.timeline = [run.timeline[0]!, ...run.timeline.slice(-38)];
      }
      if (this.activeStressId === run.id) this.activeStressId = null;
      this.stressSignatures.delete(run.id);
      this.finalizingStress.delete(run.id);
      try {
        this.store.saveStressRun(run);
      } catch {
        // archive is best-effort
      }
      bus.publish({ type: "stress.updated", payload: structuredClone(run) });
      this.audit(
        "automation",
        run.status === "completed" ? "success" : "critical",
        run.status === "completed" ? "Stress test passed" : "Stress test finished with failures",
        `${summary.completed}/${summary.total} workloads · avg startup ${summary.avgStartupMs} ms · p95 ${summary.p95StartupMs} ms · peak ${summary.peakConcurrent} concurrent · ${summary.recovered} recovered · ${summary.rollbacksVerified} rollbacks · cleanup ${summary.cleanupVerified}/${summary.total} verified · ${checksPassed}/${run.checks.length} checks`,
        { actor: "stress-controller" },
      );
    } catch (error) {
      const completedAt = run.completedAt ?? Date.now();
      run.completedAt = completedAt;
      run.status = "failed";
      const cleanupCheck = run.checks.find((c) => c.key === "cleanup");
      if (cleanupCheck) {
        cleanupCheck.status = "failed";
        cleanupCheck.detail = `Stress finalization error: ${errorMessage(error)}`;
      }
      run.timeline.push({
        at: completedAt,
        label: `Finalization error: ${errorMessage(error)}`,
        kind: "warn",
      });
      if (this.activeStressId === run.id) this.activeStressId = null;
      this.stressSignatures.delete(run.id);
      try {
        this.store.saveStressRun(run);
      } catch {
        // archive is best-effort
      }
      bus.publish({ type: "stress.updated", payload: structuredClone(run) });
      this.audit("automation", "critical", "Stress test finalization failed", errorMessage(error), {
        actor: "stress-controller",
      });
    } finally {
      this.finalizingStress.delete(runId);
    }
  }
}

interface StressCleanupInfo {
  verified: number;
  leaks: string[];
  machineCount: number;
  diskCount: number;
  networkCount: number;
  pointCount: number;
  error?: string;
}
