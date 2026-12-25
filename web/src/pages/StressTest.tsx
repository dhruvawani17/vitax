import { useMemo, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Circle,
  CircleCheckBig,
  CircleX,
  Clock,
  Cpu,
  Gauge,
  History,
  Layers,
  LoaderCircle,
  Network,
  Rocket,
  Server,
  ShieldCheck,
  Timer,
  Trash2,
  Undo2,
  Zap,
} from "lucide-react";
import {
  Button,
  CheckMark,
  EngineIcon,
  Panel,
  PanelHeader,
  Pill,
  ProgressBar,
  Spinner,
  StatusPill,
} from "../components/ui";
import { cn, fmtDateTime, fmtMbAsGb, fmtMs, fmtClock } from "../lib/format";
import { ENGINE_META, ENGINES, TERMINAL_STATUSES } from "../lib/theme";
import type { Engine, StressCheck, StressLane, StressRun } from "../lib/types";
import { useApp, useNow } from "../state/store";

const CHECK_ICONS: Record<string, typeof Network> = {
  provision: Rocket,
  isolation: Network,
  parallel: Activity,
  egress: ShieldCheck,
  failure: CircleX,
  recovery: Undo2,
  rollback: Layers,
  cleanup: Trash2,
};

function checkTone(status: StressCheck["status"]): { border: string; bg: string; text: string; label: string } {
  switch (status) {
    case "passed":
      return { border: "border-emerald-400/25", bg: "bg-emerald-400/[0.05]", text: "text-emerald-200", label: "passed" };
    case "failed":
      return { border: "border-rose-400/30", bg: "bg-rose-400/[0.06]", text: "text-rose-200", label: "failed" };
    case "running":
      return { border: "border-amber-400/25", bg: "bg-amber-400/[0.05]", text: "text-amber-200", label: "running" };
    default:
      return { border: "border-white/[0.07]", bg: "bg-white/[0.015]", text: "text-forge-faint", label: "pending" };
  }
}

function CheckCard({ check, index }: { check: StressCheck; index: number }) {
  const tone = checkTone(check.status);
  const Icon = CHECK_ICONS[check.key] ?? ShieldCheck;
  return (
    <div className={cn("flex flex-col rounded-2xl border px-3.5 py-3", tone.border, tone.bg)}>
      <div className="flex items-center gap-2">
        <span className={cn("inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border", tone.border, tone.text)}>
          <Icon size={13.5} strokeWidth={2.2} />
        </span>
        <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-forge-faint">
          Check {String(index + 1).padStart(2, "0")} · {check.key}
        </span>
        <span className="ml-auto">
          {check.status === "passed" ? (
            <CircleCheckBig size={16} className="text-emerald-400" strokeWidth={2.3} />
          ) : check.status === "failed" ? (
            <CircleX size={16} className="text-rose-400" strokeWidth={2.3} />
          ) : check.status === "running" ? (
            <LoaderCircle size={16} className="animate-spin text-amber-300" strokeWidth={2.3} />
          ) : (
            <Circle size={16} className="text-slate-600" strokeWidth={2.2} />
          )}
        </span>
      </div>
      <div className="mt-2.5 text-[12px] font-medium leading-snug text-slate-100">{check.label}</div>
      <div className={cn("mt-1.5 font-display text-[19px] font-semibold leading-none tracking-tight", check.status === "passed" ? "text-white" : tone.text)}>
        {check.status === "pending" || check.status === "running" ? (check.status === "running" ? "measuring…" : "waiting") : (check.value ?? tone.label)}
      </div>
      <p className="mt-2 text-[10.5px] leading-relaxed text-forge-muted">{check.detail || "Will be evaluated while the stress run progresses."}</p>
    </div>
  );
}

function LaneCard({ lane, onOpen }: { lane: StressLane; onOpen: (id: string) => void }) {
  const meta = ENGINE_META[lane.engine];
  const terminal = TERMINAL_STATUSES.includes(lane.status);
  const active = !terminal;
  return (
    <button
      type="button"
      onClick={() => onOpen(lane.id)}
      className={cn(
        "group relative w-full overflow-hidden rounded-xl border px-3 py-2.5 text-left transition",
        active
          ? "border-teal-300/25 bg-teal-400/[0.05]"
          : lane.status === "completed"
            ? "border-white/[0.07] bg-white/[0.02] hover:border-teal-300/25"
            : "border-rose-400/25 bg-rose-400/[0.04]",
      )}
    >
      <span className={cn("absolute inset-y-0 left-0 w-[3px]", meta.dot, active && "animate-pulse")} />
      <div className="flex items-start justify-between gap-2 pl-1.5">
        <div className="min-w-0">
          <div className="truncate font-mono text-[12px] font-medium text-slate-100">{lane.name}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-forge-faint">
            <span>{lane.worker ?? "unassigned"}</span>
            {lane.machineId && <span className="font-mono">{lane.machineId.replace(/^mch_/, "mch_")}</span>}
          </div>
        </div>
        <StatusPill status={lane.status} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-1.5">
        {lane.startupMs !== undefined && (
          <span className="rounded-md border border-white/[0.07] bg-black/25 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            start {fmtMs(lane.startupMs)}
          </span>
        )}
        {lane.executionMs !== undefined && (
          <span className="rounded-md border border-white/[0.07] bg-black/25 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            exec {fmtMs(lane.executionMs)}
          </span>
        )}
        {lane.recoveries > 0 && (
          <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/25 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
            <Undo2 size={10} /> rebuilt ×{lane.recoveries}
            {lane.recoveryMs !== undefined && ` · ${fmtMs(lane.recoveryMs)}`}
          </span>
        )}
        {lane.exitCode !== undefined && lane.exitCode !== 0 && lane.recoveries === 0 && (
          <span className="rounded-md border border-rose-400/25 bg-rose-400/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-200">
            exit {lane.exitCode}
          </span>
        )}
        {lane.recoveries > 0 && lane.exitCode === 0 && (
          <span className="rounded-md border border-emerald-400/20 bg-emerald-400/[0.07] px-1.5 py-0.5 font-mono text-[10px] text-emerald-200">
            exit 0
          </span>
        )}
        <ArrowUpRight size={11} className="ml-auto text-forge-faint opacity-0 transition group-hover:opacity-100" />
      </div>
      {lane.recoveredFrom && (
        <div className="mt-1.5 pl-1.5 font-mono text-[9.5px] leading-relaxed text-amber-200/70">
          replaced {lane.recoveredFrom}
        </div>
      )}
    </button>
  );
}

function EngineLaneColumn({
  engine,
  lanes,
  onOpen,
}: {
  engine: Engine;
  lanes: StressLane[];
  onOpen: (id: string) => void;
}) {
  const meta = ENGINE_META[engine];
  const done = lanes.filter((lane) => TERMINAL_STATUSES.includes(lane.status)).length;
  const completed = lanes.filter((lane) => lane.status === "completed").length;
  const total = lanes.length;
  return (
    <div className="rounded-2xl border border-white/[0.07] bg-[#1c1512]/60 p-2.5">
      <div className={cn("rounded-xl border bg-gradient-to-br px-3 py-2.5", meta.border, meta.gradient)}>
        <div className="flex items-center gap-2">
          <EngineIcon engine={engine} size="sm" />
          <div className="min-w-0">
            <div className="font-display text-[13px] font-semibold tracking-tight text-white">{meta.label}</div>
            <div className="text-[10px] text-forge-muted">{meta.tagline}</div>
          </div>
          <span className="ml-auto font-mono text-[11px] text-slate-300">
            {completed}/{total || 5}
          </span>
        </div>
        <div className="mt-2">
          <ProgressBar value={total ? (done / total) * 100 : 0} tone={engine === "agentforge" ? "violet" : engine === "flashci" ? "amber" : engine === "vmshield" ? "emerald" : "sky"} className="h-1" />
        </div>
      </div>
      <div className="mt-2 space-y-2">
        {lanes.length === 0 ? (
          <div className="space-y-2">
            {[0, 1, 2, 3, 4].map((index) => (
              <div key={index} className="shimmer h-[74px] rounded-xl" />
            ))}
          </div>
        ) : (
          lanes.map((lane) => <LaneCard key={lane.id} lane={lane} onOpen={onOpen} />)
        )}
      </div>
    </div>
  );
}

function SummaryTile({ label, value, hint, icon: Icon, tone = "text-teal-300" }: { label: string; value: string; hint: string; icon?: typeof Gauge; tone?: string }) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.09em] text-forge-faint">{label}</span>
        {Icon && <Icon size={13} className={tone} />}
      </div>
      <div className="mt-1.5 font-display text-[21px] font-semibold leading-none tracking-tight text-white">{value}</div>
      <div className="mt-1.5 text-[10.5px] leading-snug text-forge-muted">{hint}</div>
    </div>
  );
}

export function StressTest() {
  const { state, launchStressTest, openWorkload, toast } = useApp();
  const now = useNow(250);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  const runs = state?.stressRuns ?? [];
  const settings = state?.settings;
  const ready = state?.meta.status === "ready";
  const selectedRun: StressRun | null = useMemo(() => {
    if (runs.length === 0) return null;
    if (selectedId) {
      const found = runs.find((run) => run.id === selectedId);
      if (found) return found;
    }
    return runs[0] ?? null;
  }, [runs, selectedId]);

  const anyRunning = runs.some((run) => run.status === "running");
  const run = selectedRun;
  const running = run?.status === "running";
  const complete = run?.status === "completed";
  const failedRun = run?.status === "failed";

  const lanes = run?.lanes ?? [];
  const doneLanes = lanes.filter((lane) => TERMINAL_STATUSES.includes(lane.status)).length;
  const totalLanes = lanes.length || run?.config.total || 20;
  const checks = run?.checks ?? [];
  const passedChecks = checks.filter((check) => check.status === "passed").length;
  const failedChecks = checks.filter((check) => check.status === "failed").length;
  const elapsed = run ? (running ? now - run.startedAt : (run.completedAt ? run.completedAt - run.startedAt : 0)) : 0;
  const summary = run?.summary;

  const engineLanes = useMemo(() => {
    const map: Record<Engine, StressLane[]> = { agentforge: [], flashci: [], vmshield: [], general: [] };
    for (const lane of lanes) map[lane.engine].push(lane);
    return map;
  }, [lanes]);

  const cleanupCheck = checks.find((check) => check.key === "cleanup");
  const parallelCheck = checks.find((check) => check.key === "parallel");
  const rollbackCheck = checks.find((check) => check.key === "rollback");
  const recoveryCheck = checks.find((check) => check.key === "recovery");

  const launch = async () => {
    if (launching || anyRunning || !ready) return;
    setLaunching(true);
    try {
      const created = await launchStressTest();
      if (created) setSelectedId(created.id);
    } finally {
      setLaunching(false);
    }
  };

  const openLane = (id: string) => {
    if (state?.workloads.some((w) => w.id === id)) {
      openWorkload(id);
    } else {
      toast("This lane's workload is no longer in memory — see the summary below for its recorded results.", "info");
    }
  };

  const selectRun = (id: string) => {
    setSelectedId(id);
  };

  return (
    <div className="space-y-5">
      {/* Hero / scoreboard */}
      <section className="hero-vivid">
        <div className="hero-art hero-art-side hidden lg:block" aria-hidden="true"><div className="hero-glow hero-glow-a" /><div className="hero-glow hero-glow-b" /><div className="hero-ring-outer" /><div className="hero-orbit" /></div>
        <div className="relative z-10 flex flex-col gap-5 px-5 py-6 sm:px-7 sm:py-7 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow text-[#ffe3bd]">Signature proof · 20 workloads</span>
              {run && (
                <Pill
                  className={cn(
                    "border",
                    running
                      ? "border-white/25 bg-amber-300/20 text-white"
                      : complete
                        ? "border-white/25 bg-emerald-300/20 text-white"
                        : "border-white/25 bg-rose-300/20 text-white",
                  )}
                  dot={running ? "bg-amber-400" : complete ? "bg-emerald-400" : "bg-rose-400"}
                  pulse={running}
                >
                  {running ? "running" : run.status}
                </Pill>
              )}
              <Pill className="border-white/25 bg-white/[0.12] text-white/90">{run?.mode ?? state?.meta.mode ?? "sandbox"} mode</Pill>
              {run && <span className="font-mono text-[10.5px] text-white/65">{run.id} · started {fmtDateTime(run.startedAt)}</span>}
            </div>
            <h1 className="mt-2.5 font-display text-[26px] font-semibold leading-[1.1] tracking-tight text-white sm:text-[31px]">
              20 workloads. 4 engines.{" "}<span className="text-[#ffe2bd]">8 proofs.</span>
            </h1>
            <p className="mt-2 text-[12.5px] leading-relaxed text-white/85">
              Five AgentForge tasks, five FlashCI pipelines, five VMShield scans and five general jobs are submitted at once —{" "}
              <span className="font-mono text-white">30 vCPU / 30 GiB</span> of requests. NexusForge cold-starts all 20 from the
              pinned golden snapshot, proves 20 single-member networks, reads back every egress firewall, injects one deliberate
              crash and{" "}
              {settings?.autoRecovery === false ? (
                <span className="font-semibold text-[#ffd0d8]">auto-recovery is currently off, so the recovery check will fail</span>
              ) : (
                "recovers it in a fresh microVM"
              )}
              , destroys &amp; restores 5 VMShield microVMs from snapshots, and verifies zero leaked resources via live Virtax list calls.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button variant="primary" size="md" onClick={() => void launch()} disabled={!ready || launching || anyRunning}>
                {launching || anyRunning ? <Spinner className="h-4 w-4" /> : <Zap size={15} />}
                {anyRunning ? "Stress run in progress…" : launching ? "Launching 20 workloads…" : run ? "Run stress test again" : "Launch 20-workload stress test"}
              </Button>
              {run && !anyRunning && (
                <Button variant="ghost" size="md" onClick={() => setSelectedId(runs[0]?.id ?? null)} disabled={selectedId === runs[0]?.id}>
                  <History size={14} />
                  Jump to latest
                </Button>
              )}
            </div>
          </div>

          <div className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-4 lg:w-[440px] lg:grid-cols-2">
            <div className="hero-tile rounded-[20px] px-4 py-3.5">
              <div className="flex items-center justify-between text-[9.5px] font-semibold uppercase tracking-[0.09em] text-white/65">
                Lanes finished <Rocket size={12} className="text-teal-300" />
              </div>
              <div className="mt-1.5 font-display text-[24px] font-semibold leading-none text-white">
                {run ? doneLanes : 0}
                <span className="text-[15px] font-medium text-white/65">/{totalLanes}</span>
              </div>
              <div className="mt-2">
                <ProgressBar value={totalLanes ? (doneLanes / totalLanes) * 100 : 0} tone={running ? "amber" : "teal"} className="h-1" />
              </div>
            </div>
            <div className="hero-tile rounded-[20px] px-4 py-3.5">
              <div className="flex items-center justify-between text-[9.5px] font-semibold uppercase tracking-[0.09em] text-white/65">
                Proof checks <ShieldCheck size={12} className="text-emerald-300" />
              </div>
              <div className="mt-1.5 font-display text-[24px] font-semibold leading-none text-white">
                {passedChecks}
                <span className="text-[15px] font-medium text-white/65">/{checks.length || 8}</span>
              </div>
              <div className="mt-2">
                <ProgressBar value={checks.length ? (passedChecks / checks.length) * 100 : 0} tone={failedChecks > 0 ? "rose" : "emerald"} className="h-1" />
              </div>
            </div>
            <div className="hero-tile rounded-[20px] px-4 py-3.5">
              <div className="flex items-center justify-between text-[9.5px] font-semibold uppercase tracking-[0.09em] text-white/65">
                Elapsed <Timer size={12} className="text-sky-300" />
              </div>
              <div className="mt-1.5 font-mono text-[21px] font-medium leading-none text-white">{fmtMs(elapsed)}</div>
              <div className="mt-3 text-[10px] text-white/65">{running ? "ticking live…" : summary ? "start → verified cleanup" : "awaiting launch"}</div>
            </div>
            <div className="hero-tile rounded-[20px] px-4 py-3.5">
              <div className="flex items-center justify-between text-[9.5px] font-semibold uppercase tracking-[0.09em] text-white/65">
                Peak concurrent <Activity size={12} className="text-violet-300" />
              </div>
              <div className="mt-1.5 font-display text-[24px] font-semibold leading-none text-white">
                {run?.peakConcurrent ?? 0}
                <span className="text-[15px] font-medium text-white/65"> VMs</span>
              </div>
              <div className="mt-2 font-mono text-[10px] text-white/65">
                {run?.peakVcpu ?? 0} vCPU · {fmtMbAsGb(run?.peakMemoryMb ?? 0)}
              </div>
            </div>
          </div>
        </div>
        {run && (
          <div className="relative border-t border-white/15 bg-black/15 px-5 py-2.5 text-[11px] text-white/80 sm:px-6">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span>Run <span className="font-mono text-white">{run.id}</span></span>
              <span>{run.config.total} lanes · 5 per engine</span>
              <span>{run.config.cpusTotal} vCPU / {fmtMbAsGb(run.config.memoryMbTotal)} requested</span>
              <span>concurrency limit {settings?.maxConcurrent ?? 24}</span>
              <span className="ml-auto">
                {running
                  ? "Summary, rollback and cleanup verification are computed once all lanes reach a terminal state."
                  : summary
                    ? `Completed ${summary.completed}/${summary.total} · ${summary.recovered} recovered · ${summary.rollbacksVerified} rollbacks · ${summary.cleanupVerified} cleanups verified`
                    : run.status === "failed"
                      ? "This run did not pass every check — inspect the failing proof below."
                      : ""}
              </span>
            </div>
          </div>
        )}
      </section>

      {!run ? (
        <Panel>
          <PanelHeader icon={Gauge} title="No stress run yet" subtitle="Launch the signature proof to see live lanes and check results." />
          <div className="flex flex-col items-center justify-center px-5 pb-8 pt-2 text-center">
            <span className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-teal-300/25 bg-teal-400/10 text-teal-200">
              <Gauge size={22} />
            </span>
            <p className="max-w-lg text-xs leading-relaxed text-forge-muted">
              The stress test submits 20 workloads at once: five AgentForge agent loops, five FlashCI pipelines (one with a deliberate
              crash), five VMShield strict scans and five general commands. It scores 8 checks and verifies zero leaked resources
              against the Virtax API.
            </p>
            <Button variant="primary" size="md" className="mt-4" onClick={() => void launch()} disabled={!ready || launching}>
              <Zap size={15} /> Launch 20-workload stress test
            </Button>
          </div>
        </Panel>
      ) : (
        <>
          {/* Checks */}
          <section>
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="font-display text-[17px] font-semibold tracking-tight text-white">Proof checks</h2>
                <p className="mt-0.5 text-xs text-forge-muted">
                  Eight assertions evaluated from real Virtax SDK reads and workload state — the run completes only if every lane
                  finishes and all eight pass.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Pill className="border-emerald-400/25 bg-emerald-400/10 text-emerald-200" dot="bg-emerald-400">
                  {passedChecks} passed
                </Pill>
                <Pill className="border-rose-400/25 bg-rose-400/10 text-rose-200" dot="bg-rose-400">
                  {failedChecks} failed
                </Pill>
                <Pill className="border-white/10 bg-white/[0.04] text-slate-300">{checks.length - passedChecks - failedChecks} pending</Pill>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {checks.map((check, index) => (
                <CheckCard key={check.key} check={check} index={index} />
              ))}
            </div>
          </section>

          {/* Lanes */}
          <section>
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="font-display text-[17px] font-semibold tracking-tight text-white">Live lanes</h2>
                <p className="mt-0.5 text-xs text-forge-muted">
                  20 lanes grouped by engine. Click any lane to open its full pipeline, logs, telemetry and security evidence.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-forge-faint">
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-slate-500" /> queued</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-teal-400" /> running</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-400" /> recovering</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-400" /> completed</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-rose-400" /> failed</span>
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              {ENGINES.map((engine) => (
                <EngineLaneColumn key={engine} engine={engine} lanes={engineLanes[engine]} onOpen={openLane} />
              ))}
            </div>
          </section>

          {/* Summary */}
          {summary ? (
            <section className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <Panel>
                <PanelHeader
                  icon={Activity}
                  title="Measured results"
                  subtitle={`${summary.completed}/${summary.total} lanes completed · ${summary.successRate}% success · computed when the run finalized`}
                  action={
                    <Pill
                      className={cn(
                        "border",
                        run.status === "completed"
                          ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                          : "border-rose-400/25 bg-rose-400/10 text-rose-200",
                      )}
                      dot={run.status === "completed" ? "bg-emerald-400" : "bg-rose-400"}
                    >
                      {run.status === "completed" ? "all checks passed" : "run failed"}
                    </Pill>
                  }
                />
                <div className="grid grid-cols-2 gap-2.5 px-5 sm:grid-cols-3 lg:grid-cols-4">
                  <SummaryTile
                    label="Success rate"
                    value={`${summary.successRate}%`}
                    hint={`${summary.completed} completed · ${summary.failed} failed`}
                    icon={CircleCheckBig}
                    tone="text-emerald-300"
                  />
                  <SummaryTile
                    label="Avg cold start"
                    value={fmtMs(summary.avgStartupMs)}
                    hint={`p50 ${fmtMs(summary.p50StartupMs)} · p95 ${fmtMs(summary.p95StartupMs)} · max ${fmtMs(summary.maxStartupMs)}${run?.mode === "sandbox" ? " · sandbox fake control plane timing, not a physical boot" : ""}`}
                    icon={Rocket}
                    tone="text-sky-300"
                  />
                  <SummaryTile
                    label="Avg execution"
                    value={fmtMs(summary.avgExecutionMs)}
                    hint={`avg lane total ${fmtMs(summary.avgTotalMs)}`}
                    icon={Timer}
                    tone="text-amber-300"
                  />
                  <SummaryTile
                    label="Run duration"
                    value={fmtMs(summary.totalMs)}
                    hint="start → all lanes terminal + cleanup verified"
                    icon={Clock}
                    tone="text-violet-300"
                  />
                  <SummaryTile
                    label="Peak concurrent"
                    value={`${summary.peakConcurrent} VMs`}
                    hint={`${summary.peakVcpu} vCPU · ${fmtMbAsGb(summary.peakMemoryMb)} at once (needs ≥ 10)`}
                    icon={Activity}
                    tone="text-teal-300"
                  />
                  <SummaryTile
                    label="Auto-recovery"
                    value={summary.recoveryMs !== undefined ? `${fmtMs(summary.recoveryMs)} · ×${summary.recovered}` : "—"}
                    hint="failed VM destroyed → fresh VM from golden point → plan re-run"
                    icon={Undo2}
                    tone="text-amber-300"
                  />
                  <SummaryTile
                    label="Rollbacks verified"
                    value={`${summary.rollbacksVerified}/5`}
                    hint="VMShield destroyed untrusted VM, restored snapshot, boot check exit 0"
                    icon={ShieldCheck}
                    tone="text-emerald-300"
                  />
                  <SummaryTile
                    label="Cleanup verified"
                    value={`${summary.cleanupVerified}/${summary.total}`}
                    hint="list() reads confirm every VM, disk, network and snapshot is gone"
                    icon={Trash2}
                    tone="text-rose-300"
                  />
                </div>

                <div className="mt-4 px-5 pb-5">
                  <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-forge-faint">
                    <Cpu size={12} /> Per-engine breakdown
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-white/[0.06]">
                    <table className="table-base">
                      <thead>
                        <tr>
                          <th>Engine</th>
                          <th className="text-right">Lanes</th>
                          <th className="text-right">Completed</th>
                          <th className="text-right">Recovered</th>
                          <th className="text-right">Avg cold start</th>
                          <th className="text-right">Avg exec</th>
                          <th className="text-right">Avg total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.perEngine.map((entry) => (
                          <tr key={entry.engine}>
                            <td>
                              <div className="flex items-center gap-2">
                                <EngineIcon engine={entry.engine} size="sm" />
                                <span className="text-[12.5px] font-medium text-slate-100">{ENGINE_META[entry.engine].label}</span>
                              </div>
                            </td>
                            <td className="text-right font-mono text-[12px] text-slate-300">{entry.total}</td>
                            <td className="text-right font-mono text-[12px] text-emerald-200">{entry.completed}</td>
                            <td className="text-right font-mono text-[12px] text-amber-200">{entry.recovered}</td>
                            <td className="text-right font-mono text-[12px] text-slate-300">{fmtMs(entry.avgStartupMs)}</td>
                            <td className="text-right font-mono text-[12px] text-slate-300">{fmtMs(entry.avgExecutionMs)}</td>
                            <td className="text-right font-mono text-[12px] text-slate-300">{fmtMs(entry.avgTotalMs)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2.5 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-forge-faint">
                    <Network size={11} className="mt-0.5 shrink-0" />
                    {summary.uniqueMachines} microVMs were booted in total across {summary.uniqueNetworks} dedicated networks (including
                    the rebuilt CI microVM and the ephemeral restore/verify VMs used in the VMShield rollback proof). Cold start is
                    measured from the start of provisioning to the microVM reporting <span className="font-mono">running</span>.
                  </p>
                </div>
              </Panel>

              <div className="space-y-5">
                <Panel>
                  <PanelHeader icon={Trash2} title="Cleanup & rollback verification" subtitle="Post-run checks against the live Virtax API" />
                  <div className="space-y-2.5 px-4 pb-4">
                    {[cleanupCheck, rollbackCheck, recoveryCheck, parallelCheck].map((check) =>
                      check ? (
                        <div
                          key={check.key}
                          className={cn(
                            "rounded-xl border px-3.5 py-2.5",
                            check.status === "passed"
                              ? "border-emerald-400/20 bg-emerald-400/[0.04]"
                              : check.status === "failed"
                                ? "border-rose-400/25 bg-rose-400/[0.05]"
                                : "border-white/[0.07] bg-white/[0.02]",
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <CheckMark passed={check.status === "passed"} size={13} />
                            <span className="text-[12px] font-medium text-slate-100">{check.label}</span>
                            {check.value && (
                              <span className="ml-auto rounded-md border border-white/[0.07] bg-black/25 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                {check.value}
                              </span>
                            )}
                          </div>
                          <p className="mt-1.5 break-words text-[11px] leading-relaxed text-forge-muted">{check.detail || "Pending."}</p>
                        </div>
                      ) : null,
                    )}
                    <p className="flex items-start gap-1.5 text-[10.5px] leading-relaxed text-forge-faint">
                      <ShieldCheck size={11} className="mt-0.5 shrink-0" />
                      Cleanup is not inferred from state: the finalizer lists machines, disks, networks and points, then sweeps for any
                      resource still carrying the <span className="font-mono">nexusforge.workload</span> label.
                    </p>
                  </div>
                </Panel>

                <Panel>
                  <PanelHeader icon={Clock} title="Run timeline" subtitle={`${run.timeline.length} event${run.timeline.length === 1 ? "" : "s"} recorded`} />
                  <div className="px-4 pb-4">
                    <div className="space-y-0">
                      {run.timeline.map((event, index) => (
                        <div key={index} className="relative flex gap-3 pb-3 last:pb-0">
                          {index < run.timeline.length - 1 && (
                            <span className="absolute left-[5px] top-4 h-[calc(100%-10px)] w-px bg-white/10" />
                          )}
                          <span
                            className={cn(
                              "relative z-10 mt-1 h-[11px] w-[11px] shrink-0 rounded-full border-2 border-[#1c1512]",
                              event.kind === "success" ? "bg-emerald-400" : event.kind === "warn" ? "bg-amber-400" : "bg-sky-400",
                            )}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-[12px] leading-snug text-slate-200">{event.label}</span>
                              <span className="shrink-0 font-mono text-[10px] text-forge-faint">{fmtClock(event.at)}</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </Panel>
              </div>
            </section>
          ) : (
            <Panel>
              <PanelHeader
                icon={Gauge}
                title={running ? "Summary pending" : "No summary recorded"}
                subtitle={
                  running
                    ? "Measured results, per-engine breakdown and cleanup verification appear here the moment all 20 lanes finish."
                    : "This run ended without a final summary."
                }
              />
              <div className="px-5 pb-5">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {[0, 1, 2, 3].map((index) => (
                    <div key={index} className="shimmer h-[86px] rounded-xl" />
                  ))}
                </div>
                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                  <div className="space-y-2 rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
                    <div className="flex items-center gap-2 text-[11.5px] font-medium text-slate-200">
                      <Clock size={13} className="text-sky-300" /> Timeline so far
                    </div>
                    {run.timeline.map((event, index) => (
                      <div key={index} className="flex items-start gap-2 text-[11px] text-forge-muted">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
                        <span className="flex-1">{event.label}</span>
                        <span className="shrink-0 font-mono text-[10px] text-forge-faint">{fmtClock(event.at)}</span>
                      </div>
                    ))}
                    {run.timeline.length === 0 && <div className="text-[11px] text-forge-faint">Waiting for run events…</div>}
                  </div>
                  <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-3">
                    <div className="mb-2 flex items-center gap-2 text-[11.5px] font-medium text-slate-200">
                      <Server size={13} className="text-teal-300" /> Lane progress
                    </div>
                    <div className="space-y-2">
                      {ENGINES.map((engine) => {
                        const list = engineLanes[engine];
                        const finished = list.filter((lane) => TERMINAL_STATUSES.includes(lane.status)).length;
                        return (
                          <div key={engine} className="flex items-center gap-2.5">
                            <EngineIcon engine={engine} size="sm" />
                            <span className="w-[88px] shrink-0 text-[11.5px] text-slate-300">{ENGINE_META[engine].label}</span>
                            <ProgressBar value={list.length ? (finished / list.length) * 100 : 0} tone={engine === "agentforge" ? "violet" : engine === "flashci" ? "amber" : engine === "vmshield" ? "emerald" : "sky"} className="h-1.5" />
                            <span className="w-10 shrink-0 text-right font-mono text-[11px] text-forge-faint">{finished}/{list.length || 5}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </Panel>
          )}
        </>
      )}

      {/* History */}
      {runs.length > 0 && (
        <Panel className="overflow-hidden">
          <PanelHeader
            icon={History}
            title="Run history"
            subtitle="Persisted in SQLite across restarts. Select any run to review its lanes, checks and measurements."
            action={<span className="text-[11px] text-forge-faint">{runs.length} run{runs.length === 1 ? "" : "s"} stored · latest 10</span>}
          />
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Status</th>
                  <th>Started</th>
                  <th className="text-right">Lanes</th>
                  <th className="text-right">Checks</th>
                  <th className="text-right">Peak VMs</th>
                  <th className="text-right">Avg cold start</th>
                  <th className="text-right">Duration</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((entry) => {
                  const lanesDone = entry.lanes.filter((lane) => TERMINAL_STATUSES.includes(lane.status)).length;
                  const passed = entry.checks.filter((check) => check.status === "passed").length;
                  const isSelected = run?.id === entry.id;
                  const entryElapsed = entry.completedAt ? entry.completedAt - entry.startedAt : null;
                  return (
                    <tr
                      key={entry.id}
                      className={cn("click-row", isSelected && "bg-teal-400/[0.05]")}
                      onClick={() => selectRun(entry.id)}
                    >
                      <td>
                        <div className="flex items-center gap-2">
                          {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-teal-300" />}
                          <span className="font-mono text-[11.5px] text-slate-200">{entry.id}</span>
                          <span className="text-[10.5px] text-forge-faint">{entry.mode}</span>
                        </div>
                      </td>
                      <td>
                        <Pill
                          className={cn(
                            "border",
                            entry.status === "running"
                              ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
                              : entry.status === "completed"
                                ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                                : "border-rose-400/25 bg-rose-400/10 text-rose-200",
                          )}
                          dot={entry.status === "running" ? "bg-amber-400" : entry.status === "completed" ? "bg-emerald-400" : "bg-rose-400"}
                          pulse={entry.status === "running"}
                        >
                          {entry.status}
                        </Pill>
                      </td>
                      <td className="whitespace-nowrap text-[11.5px] text-forge-muted">{fmtDateTime(entry.startedAt)}</td>
                      <td className="text-right font-mono text-[11.5px] text-slate-300">
                        {lanesDone}/{entry.config.total}
                      </td>
                      <td className="text-right font-mono text-[11.5px] text-slate-300">
                        {passed}/{entry.checks.length}
                      </td>
                      <td className="text-right font-mono text-[11.5px] text-slate-300">{entry.summary?.peakConcurrent ?? entry.peakConcurrent ?? "—"}</td>
                      <td className="text-right font-mono text-[11.5px] text-slate-300">
                        {entry.summary ? fmtMs(entry.summary.avgStartupMs) : "—"}
                      </td>
                      <td className="text-right font-mono text-[11.5px] text-slate-300">
                        {entry.summary ? fmtMs(entry.summary.totalMs) : entryElapsed !== null ? fmtMs(entryElapsed) : "—"}
                      </td>
                      <td>
                        <div className="flex items-center justify-end">
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={(event) => {
                              event.stopPropagation();
                              selectRun(entry.id);
                            }}
                          >
                            View
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* Honest note */}
      <Panel className="px-5 py-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-teal-300/20 bg-teal-400/[0.07] text-teal-200">
            <ShieldCheck size={15} />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-[14px] font-semibold tracking-tight text-white">How to read this proof</h3>
            <div className="mt-1.5 grid gap-2 text-[11.5px] leading-relaxed text-forge-muted md:grid-cols-2">
              <p>
                <span className="font-medium text-emerald-200">Real Virtax operations:</span> golden snapshot capture &amp; pinning,
                per-lane network creation with egress config, machine&apos; creation from a point, until(running), exec, network
                member reads, snapshot capture, VM + disk removal, restore from point, boot-check exec, and final list() absence
                checks for cleanup. These are the same SDK calls in sandbox and live mode.
              </p>
              <p>
                <span className="font-medium text-amber-200">Sandbox caveats:</span> in {run?.mode ?? state?.meta.mode ?? "sandbox"} mode
                the official <span className="font-mono">virtax/testing</span> fake control plane answers those SDK calls in-process.
                Commands run in a deterministic fake shell and step timings are simulated (milliseconds, not real build times); host and
                workload telemetry is modeled from allocations. In live mode (<span className="font-mono">NF_MODE=live</span>) the same orchestration
                targets your cluster via <span className="font-mono">VIRTAX_API</span> + <span className="font-mono">VIRTAX_API_KEY</span>, with real boot and
                execution timings; live mode refuses to start rather than falling back to sandbox.
              </p>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
