// Shared domain types for the NexusForge control plane.

export type Engine = "agentforge" | "flashci" | "vmshield" | "general";

export type WorkloadStatus =
  | "queued"
  | "scheduling"
  | "provisioning"
  | "running"
  | "recovering"
  | "cleaning"
  | "completed"
  | "failed"
  | "cancelled";

export type StageStatus = "pending" | "active" | "done" | "failed" | "skipped";

export type PolicyId = "strict" | "registry" | "ci" | "open";

export type EgressMode = "deny-all" | "allowlist" | "unrestricted";

export interface EgressRule {
  action: "allow" | "deny";
  to: string;
  protocol?: "tcp" | "udp" | "icmp";
  ports?: number[];
}

export interface SecurityPolicy {
  id: PolicyId;
  name: string;
  short: string;
  description: string;
  egressMode: EgressMode;
  rules: EgressRule[];
  snapshotBeforeRun: boolean;
  rollbackAfterRun: boolean;
  networkIsolation: boolean;
  color: string;
  defaultsFor: Engine[];
}

export interface Stage {
  key: string;
  label: string;
  status: StageStatus;
  startedAt?: number;
  endedAt?: number;
  detail?: string;
}

export interface LogLine {
  at: number;
  stream: "system" | "stdout" | "stderr" | "security";
  line: string;
}

export interface MetricPoint {
  t: number;
  cpu: number;
  mem: number;
}

export interface WorkloadMetrics {
  timeline: MetricPoint[];
  peakCpuPct: number;
  peakMemMb: number;
  avgCpuPct: number;
}

export interface SecurityCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface Finding {
  id: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  detail: string;
  /** Where the finding came from: real in-guest scanner output, or modeled sandbox output. */
  source?: "guest-scan" | "modeled";
}

export interface WorkloadSecurity {
  isolation: "dedicated-network";
  egressMode: EgressMode;
  egressRules: number;
  egressVerified: boolean;
  preSnapshotId?: string;
  rolledBack: boolean;
  snapshotRemoved?: boolean;
  reportId?: string;
  checks: SecurityCheck[];
}

export interface WorkloadSpec {
  task?: string;
  repo?: string;
  branch?: string;
  scanType?: string;
  command?: string;
  cpus: number;
  memoryMb: number;
  timeoutSec: number;
  policyId: PolicyId;
  failOnce: boolean;
  origin: "seed" | "user" | "stress";
  stressRunId?: string;
  seedKey?: string;
}

export interface Workload {
  id: string;
  name: string;
  engine: Engine;
  status: WorkloadStatus;
  summary: string;
  spec: WorkloadSpec;

  policyId: PolicyId;
  policyName: string;
  vcpu: number;
  memoryMb: number;
  timeoutSec: number;

  // Virtax resources (kept after cleanup for auditability)
  worker?: string;
  machineId?: string;
  machineName?: string;
  initialMachineId?: string;
  restoreMachineId?: string;
  networkId?: string;
  networkName?: string;
  bootDiskId?: string;
  ip?: string;
  pointId?: string;
  preSnapshotId?: string;
  environmentId?: string;

  // Timings (epoch ms)
  createdAt: number;
  queuedAt: number;
  scheduledAt?: number;
  provisionedAt?: number;
  executedAt?: number;
  completedAt?: number;
  cleanedAt?: number;
  recoveryStartedAt?: number;

  scheduleMs?: number;
  startupMs?: number;
  provisionMs?: number;
  executionMs?: number;
  recoveryMs?: number;
  cleanupMs?: number;
  totalMs?: number;

  attempts: number;
  recoveries: number;
  exitCode?: number;
  statusReason?: string;
  recoveredFrom?: { exitCode?: number; reason: string; at: number };
  result?: string;
  cancelRequested?: boolean;

  logs: LogLine[];
  metrics: WorkloadMetrics;
  stages: Stage[];
  findings?: Finding[];
  security?: WorkloadSecurity;
  agent?: {
    model: string;
    iterations: number;
    testsPassed?: number;
    testsTotal?: number;
    fallback: boolean;
    ranInGuest?: boolean;
  };
  origin: "seed" | "user" | "stress";
}

export interface Environment {
  id: string;
  name: string;
  kind: "workload" | "persistent";
  workloadId?: string;
  engine: Engine;
  policyId: PolicyId;
  policyName: string;
  machineId?: string;
  machineName?: string;
  networkId?: string;
  networkName?: string;
  bootDiskId?: string;
  worker?: string;
  ip?: string;
  cpus: number;
  memoryMb: number;
  phase: "provisioning" | "running" | "paused" | "stopped" | "hibernated" | "error";
  createdAt: number;
  lastAction?: string;
  lastActionAt?: number;
  retained?: boolean;
  labels?: Record<string, string>;
}

export interface Template {
  id: string;
  name: string;
  kind: "golden" | "snapshot";
  pointId?: string;
  sourceMachineId?: string;
  image: string;
  createdAt: number;
  ready: boolean;
  pinned: boolean;
  pinnedOn: string[];
  workers: number;
  policyId?: PolicyId;
  engine?: Engine | "all";
  cpus?: number;
  memoryMb?: number;
  ephemeral?: boolean;
  note?: string;
}

export interface AuditEvent {
  id: string;
  ts: number;
  category: "workload" | "security" | "environment" | "automation" | "system" | "template";
  severity: "info" | "success" | "warning" | "critical";
  actor: string;
  action: string;
  detail: string;
  workloadId?: string;
  host?: string;
}

export interface Alert {
  id: string;
  ts: number;
  severity: "info" | "warning" | "critical";
  title: string;
  message: string;
  source: string;
  workloadId?: string;
  host?: string;
  resolvedAt?: number;
}

export interface Settings {
  autoRecovery: boolean;
  maxRecoveries: number;
  autoCleanup: boolean;
  maxConcurrent: number;
  schedulerStrategy: "least-loaded" | "spread" | "bin-pack";
  defaultTimeoutSec: number;
  alertCpuThreshold: number;
  alertMemThreshold: number;
}

export interface Host {
  name: string;
  address: string;
  kind: "worker" | "ingress" | "control";
  health: "alive" | "dead" | "unknown";
  membership: "serving" | "draining" | "drained" | "unknown";
  placement: "included" | "excluded";
  cpus: number;
  memoryTotalBytes: number;
  memoryUsedBytes: number;
  cpuPct: number;
  memPct: number;
  activeVms: number;
  build?: string;
  architecture?: string;
  poolFreeBytes?: number;
  memoryReclaimableBytes?: number;
  overcommit?: number | "disabled";
  cpuSource: "modeled" | "virtax";
  memSource: "modeled" | "virtax";
}

export interface ClusterInfo {
  leader?: string;
  version?: string;
  rules?: number;
  poolTotalBytes?: number;
  poolUsedBytes?: number;
  workersTotal: number;
  workersHealthy: number;
}

export interface SystemMetricPoint {
  t: number;
  cpuPct: number;
  memPct: number;
  activeVms: number;
  running: number;
  allocatedVcpu: number;
  allocatedMemMb: number;
  workerCpu: Record<string, number>;
}

export interface EngineStat {
  engine: Engine;
  total: number;
  active: number;
  completed: number;
  failed: number;
  recovered: number;
}

export interface Meta {
  mode: "sandbox" | "live";
  label: string;
  virtaxBuild: string;
  virtaxSdk: string;
  endpoint: string;
  startedAt: number;
  status: "initializing" | "ready" | "error";
  initMessage: string;
  initError?: string;
  telemetryNote: string;
  seedEnabled: boolean;
  maxConcurrent: number;
}

export interface StressCheck {
  key: string;
  label: string;
  status: "pending" | "running" | "passed" | "failed";
  detail: string;
  value?: string;
}

export interface StressLane {
  id: string;
  name: string;
  engine: Engine;
  status: WorkloadStatus;
  worker?: string;
  machineId?: string;
  networkId?: string;
  startupMs?: number;
  executionMs?: number;
  totalMs?: number;
  recoveryMs?: number;
  recoveries: number;
  exitCode?: number;
  result?: string;
  recoveredFrom?: string;
}

export interface EngineSummary {
  engine: Engine;
  total: number;
  completed: number;
  failed: number;
  recovered: number;
  avgStartupMs: number;
  avgExecutionMs: number;
  avgTotalMs: number;
}

export interface StressSummary {
  total: number;
  completed: number;
  failed: number;
  recovered: number;
  successRate: number;
  avgStartupMs: number;
  p50StartupMs: number;
  p95StartupMs: number;
  maxStartupMs: number;
  avgExecutionMs: number;
  avgTotalMs: number;
  recoveryMs?: number;
  peakConcurrent: number;
  peakVcpu: number;
  peakMemoryMb: number;
  uniqueNetworks: number;
  uniqueMachines: number;
  cleanupVerified: number;
  rollbacksVerified: number;
  totalMs: number;
  perEngine: EngineSummary[];
}

export interface StressRun {
  id: string;
  status: "running" | "completed" | "failed";
  mode: "sandbox" | "live";
  startedAt: number;
  completedAt?: number;
  config: {
    total: number;
    engines: Record<Engine, number>;
    failOnce: boolean;
    cpusTotal: number;
    memoryMbTotal: number;
  };
  workloadIds: string[];
  checks: StressCheck[];
  lanes: StressLane[];
  timeline: { at: number; label: string; kind: "info" | "success" | "warn" }[];
  summary?: StressSummary;
  peakConcurrent?: number;
  peakVcpu?: number;
  peakMemoryMb?: number;
  recoveryMs?: number;
}

export interface ClusterGolden {
  template?: Template;
}

export interface BenchmarkResult {
  id: string;
  at: number;
  mode: "sandbox" | "live";
  worker: string;
  cpus: number;
  memoryMb: number;
  networkMs: number;
  provisionMs: number;
  execMs: number;
  snapshotMs: number;
  cleanupMs: number;
  totalMs: number;
  execOutput: string;
  cleaned: boolean;
  note: string;
}

export interface AppState {
  meta: Meta;
  cluster: ClusterInfo;
  hosts: Host[];
  workloads: Workload[];
  environments: Environment[];
  templates: Template[];
  policies: SecurityPolicy[];
  audit: AuditEvent[];
  alerts: Alert[];
  settings: Settings;
  metrics: SystemMetricPoint[];
  stressRuns: StressRun[];
  engineStats: EngineStat[];
}

export type BusEvent =
  | { type: "meta.updated"; payload: Meta }
  | { type: "workload.updated"; payload: Workload }
  | { type: "workload.removed"; payload: { id: string } }
  | { type: "environment.updated"; payload: Environment }
  | { type: "environment.removed"; payload: { id: string } }
  | { type: "template.updated"; payload: Template }
  | { type: "template.removed"; payload: { id: string } }
  | { type: "telemetry.updated"; payload: { hosts: Host[]; cluster: ClusterInfo; sample: SystemMetricPoint; metrics: SystemMetricPoint[] } }
  | { type: "alert.created"; payload: Alert }
  | { type: "alert.updated"; payload: Alert }
  | { type: "audit.created"; payload: AuditEvent }
  | { type: "settings.updated"; payload: Settings }
  | { type: "stress.updated"; payload: StressRun }
  | { type: "alerts.cleared"; payload: { ids: string[] } };

export const DEFAULT_SETTINGS: Settings = {
  autoRecovery: true,
  maxRecoveries: 2,
  autoCleanup: true,
  maxConcurrent: 24,
  schedulerStrategy: "least-loaded",
  defaultTimeoutSec: 120,
  alertCpuThreshold: 85,
  alertMemThreshold: 85,
};

export const ACTIVE_STATUSES: WorkloadStatus[] = [
  "queued",
  "scheduling",
  "provisioning",
  "running",
  "recovering",
  "cleaning",
];

export const TERMINAL_STATUSES: WorkloadStatus[] = ["completed", "failed", "cancelled"];
