import type { EgressMode, EgressRule, Engine, Environment, PolicyId, SecurityPolicy, WorkloadStatus } from "./types";

export interface EngineMeta {
  label: string;
  short: string;
  tagline: string;
  color: string;
  text: string;
  bg: string;
  border: string;
  dot: string;
  gradient: string;
}

export const ENGINE_META: Record<Engine, EngineMeta> = {
  agentforge: {
    label: "AgentForge",
    short: "AF",
    tagline: "AI agent execution",
    color: "#a78bfa",
    text: "text-violet-300",
    bg: "bg-violet-400/10",
    border: "border-violet-400/25",
    dot: "bg-violet-400",
    gradient: "from-violet-500/20 via-violet-500/5 to-transparent",
  },
  flashci: {
    label: "FlashCI",
    short: "CI",
    tagline: "Ephemeral CI/CD",
    color: "#fbbf24",
    text: "text-amber-300",
    bg: "bg-amber-400/10",
    border: "border-amber-400/25",
    dot: "bg-amber-400",
    gradient: "from-amber-500/20 via-amber-500/5 to-transparent",
  },
  vmshield: {
    label: "VMShield",
    short: "VS",
    tagline: "Security & isolation",
    color: "#34d399",
    text: "text-emerald-300",
    bg: "bg-emerald-400/10",
    border: "border-emerald-400/25",
    dot: "bg-emerald-400",
    gradient: "from-emerald-500/20 via-emerald-500/5 to-transparent",
  },
  general: {
    label: "Forge Runtime",
    short: "RT",
    tagline: "General execution",
    color: "#38bdf8",
    text: "text-sky-300",
    bg: "bg-sky-400/10",
    border: "border-sky-400/25",
    dot: "bg-sky-400",
    gradient: "from-sky-500/20 via-sky-500/5 to-transparent",
  },
};

export const ENGINES: Engine[] = ["agentforge", "flashci", "vmshield", "general"];

export interface ToneMeta {
  label: string;
  text: string;
  bg: string;
  border: string;
  dot: string;
  pulse?: boolean;
}

export const STATUS_META: Record<WorkloadStatus, ToneMeta> = {
  queued: {
    label: "Queued",
    text: "text-slate-300",
    bg: "bg-slate-400/10",
    border: "border-slate-400/20",
    dot: "bg-slate-400",
  },
  scheduling: {
    label: "Scheduling",
    text: "text-indigo-300",
    bg: "bg-indigo-400/10",
    border: "border-indigo-400/25",
    dot: "bg-indigo-400",
    pulse: true,
  },
  provisioning: {
    label: "Provisioning",
    text: "text-cyan-300",
    bg: "bg-cyan-400/10",
    border: "border-cyan-400/25",
    dot: "bg-cyan-400",
    pulse: true,
  },
  running: {
    label: "Running",
    text: "text-teal-300",
    bg: "bg-teal-400/10",
    border: "border-teal-400/25",
    dot: "bg-teal-400",
    pulse: true,
  },
  recovering: {
    label: "Recovering",
    text: "text-amber-300",
    bg: "bg-amber-400/10",
    border: "border-amber-400/30",
    dot: "bg-amber-400",
    pulse: true,
  },
  cleaning: {
    label: "Cleaning",
    text: "text-orange-300",
    bg: "bg-orange-400/10",
    border: "border-orange-400/25",
    dot: "bg-orange-400",
    pulse: true,
  },
  completed: {
    label: "Completed",
    text: "text-emerald-300",
    bg: "bg-emerald-400/10",
    border: "border-emerald-400/25",
    dot: "bg-emerald-400",
  },
  failed: {
    label: "Failed",
    text: "text-rose-300",
    bg: "bg-rose-400/10",
    border: "border-rose-400/25",
    dot: "bg-rose-400",
  },
  cancelled: {
    label: "Cancelled",
    text: "text-slate-400",
    bg: "bg-slate-400/10",
    border: "border-slate-400/20",
    dot: "bg-slate-500",
  },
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

export const PHASE_META: Record<Environment["phase"], ToneMeta> = {
  provisioning: {
    label: "Provisioning",
    text: "text-cyan-300",
    bg: "bg-cyan-400/10",
    border: "border-cyan-400/25",
    dot: "bg-cyan-400",
    pulse: true,
  },
  running: {
    label: "Running",
    text: "text-teal-300",
    bg: "bg-teal-400/10",
    border: "border-teal-400/25",
    dot: "bg-teal-400",
    pulse: true,
  },
  paused: {
    label: "Paused",
    text: "text-amber-300",
    bg: "bg-amber-400/10",
    border: "border-amber-400/25",
    dot: "bg-amber-400",
  },
  stopped: {
    label: "Stopped",
    text: "text-slate-300",
    bg: "bg-slate-400/10",
    border: "border-slate-400/20",
    dot: "bg-slate-400",
  },
  hibernated: {
    label: "Hibernated",
    text: "text-violet-300",
    bg: "bg-violet-400/10",
    border: "border-violet-400/25",
    dot: "bg-violet-400",
  },
  error: {
    label: "Error",
    text: "text-rose-300",
    bg: "bg-rose-400/10",
    border: "border-rose-400/25",
    dot: "bg-rose-400",
  },
};

export const POLICY_TONE: Record<PolicyId, { text: string; bg: string; border: string; dot: string }> = {
  strict: { text: "text-emerald-300", bg: "bg-emerald-400/10", border: "border-emerald-400/25", dot: "bg-emerald-400" },
  registry: { text: "text-indigo-300", bg: "bg-indigo-400/10", border: "border-indigo-400/25", dot: "bg-indigo-400" },
  ci: { text: "text-amber-300", bg: "bg-amber-400/10", border: "border-amber-400/25", dot: "bg-amber-400" },
  open: { text: "text-slate-300", bg: "bg-slate-400/10", border: "border-slate-400/20", dot: "bg-slate-400" },
};

export const CATEGORY_TONE: Record<string, { text: string; bg: string; border: string }> = {
  workload: { text: "text-sky-300", bg: "bg-sky-400/10", border: "border-sky-400/20" },
  security: { text: "text-emerald-300", bg: "bg-emerald-400/10", border: "border-emerald-400/20" },
  environment: { text: "text-violet-300", bg: "bg-violet-400/10", border: "border-violet-400/20" },
  automation: { text: "text-amber-300", bg: "bg-amber-400/10", border: "border-amber-400/20" },
  template: { text: "text-indigo-300", bg: "bg-indigo-400/10", border: "border-indigo-400/20" },
  system: { text: "text-slate-300", bg: "bg-slate-400/10", border: "border-slate-400/20" },
};

export const EGRESS_MODE_LABEL: Record<EgressMode, string> = {
  "deny-all": "Deny all egress",
  allowlist: "Egress allowlist",
  unrestricted: "Unrestricted egress",
};

export function describeEgressRule(rule: EgressRule): string {
  const ports = rule.ports && rule.ports.length > 0 ? rule.ports.join(", ") : "any";
  const protocol = rule.protocol ?? "any";
  return `${rule.action} ${protocol} ${ports} → ${rule.to}`;
}

export function policyDefaultsFor(policy: SecurityPolicy): string {
  if (policy.defaultsFor.length === 0) return "Optional";
  return policy.defaultsFor.map((engine) => ENGINE_META[engine].label).join(", ");
}

export const STRATEGY_LABELS: Record<string, { label: string; description: string }> = {
  "least-loaded": {
    label: "Least loaded",
    description: "Places each microVM on the worker with the lowest combined CPU + memory allocation ratio.",
  },
  spread: {
    label: "Spread",
    description: "Prefers workers running the fewest microVMs, spreading concurrency across the cluster.",
  },
  "bin-pack": {
    label: "Bin pack",
    description: "Packs microVMs onto the fullest worker that still fits, leaving other workers idle.",
  },
};
