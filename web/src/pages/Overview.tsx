import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  CircleCheckBig,
  Clock,
  Gauge,
  Layers,
  Play,
  Plus,
  Server,
  ShieldCheck,
  Sparkles,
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
  StatCard,
  StatusPill,
} from "../components/ui";
import { average, cn, fmtGiB, fmtMbAsGb, fmtMs, timeAgo } from "../lib/format";
import { ACTIVE_STATUSES, ENGINE_META, ENGINES } from "../lib/theme";
import type { Host, StressRun, Workload } from "../lib/types";
import { useApp, useNow } from "../state/store";

function HostBar({ host }: { host: Host }) {
  const cpuTone = host.cpuPct >= 85 ? "rose" : host.cpuPct >= 65 ? "amber" : "teal";
  const memTone = host.memPct >= 85 ? "rose" : host.memPct >= 65 ? "amber" : "indigo";
  return (
    <div className="rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              host.health === "alive" ? "bg-emerald-400" : host.health === "dead" ? "bg-rose-400" : "bg-slate-500",
            )}
          />
          <span className="truncate font-mono text-[12px] font-medium text-slate-100">{host.name}</span>
          <span className="shrink-0 text-[10.5px] text-forge-faint">
            {host.cpus} vCPU · {fmtGiB(host.memoryTotalBytes, 0)}
          </span>
        </div>
        <span className="shrink-0 font-mono text-[10.5px] text-forge-faint">{host.activeVms} VM{host.activeVms === 1 ? "" : "s"}</span>
      </div>
      <div className="mt-2 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="w-8 shrink-0 font-mono text-[9.5px] uppercase tracking-wider text-forge-faint">cpu</span>
          <ProgressBar value={host.cpuPct} tone={cpuTone} className="h-1" />
          <span className="w-10 shrink-0 text-right font-mono text-[10.5px] text-slate-300">{host.cpuPct.toFixed(1)}%</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-8 shrink-0 font-mono text-[9.5px] uppercase tracking-wider text-forge-faint">mem</span>
          <ProgressBar value={host.memPct} tone={memTone} className="h-1" />
          <span className="w-10 shrink-0 text-right font-mono text-[10.5px] text-slate-300">{host.memPct.toFixed(1)}%</span>
        </div>
      </div>
    </div>
  );
}

function LatestStressCard({ run }: { run: StressRun }) {
  const navigate = useNavigate();
  const running = run.status === "running";
  const done = run.lanes.filter((lane) => ["completed", "failed", "cancelled"].includes(lane.status)).length;
  const checksPassed = run.checks.filter((check) => check.status === "passed").length;
  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className={cn(
              "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
              running
                ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
                : run.status === "completed"
                  ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                  : "border-rose-400/25 bg-rose-400/10 text-rose-200",
            )}
          >
            {running ? <Spinner className="h-5 w-5" /> : <CircleCheckBig size={19} />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-[15px] font-semibold tracking-tight text-white">
                Latest 20-workload stress run
              </h3>
              <Pill
                className={cn(
                  "border",
                  running
                    ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
                    : run.status === "completed"
                      ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                      : "border-rose-400/25 bg-rose-400/10 text-rose-200",
                )}
                dot={running ? "bg-amber-400" : run.status === "completed" ? "bg-emerald-400" : "bg-rose-400"}
                pulse={running}
              >
                {running ? `${done}/${run.lanes.length || run.config.total} lanes · ${checksPassed}/8 checks` : run.status}
              </Pill>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-forge-muted">
              {run.summary
                ? `${run.summary.completed}/${run.summary.total} completed · peak ${run.summary.peakConcurrent} concurrent microVMs · avg cold start ${fmtMs(run.summary.avgStartupMs)} · ${run.summary.recoveryMs !== undefined ? `recovered in ${fmtMs(run.summary.recoveryMs)} · ` : ""}${run.summary.cleanupVerified}/${run.summary.total} cleanups verified`
                : "Lanes are booting from the golden snapshot, verifying isolation, executing and cleaning up."}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {run.checks.map((check) => (
                <span
                  key={check.key}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium capitalize",
                    check.status === "passed"
                      ? "border-emerald-400/20 bg-emerald-400/[0.06] text-emerald-200"
                      : check.status === "failed"
                        ? "border-rose-400/25 bg-rose-400/[0.07] text-rose-200"
                        : check.status === "running"
                          ? "border-amber-400/20 bg-amber-400/[0.06] text-amber-200"
                          : "border-white/[0.07] bg-white/[0.02] text-forge-faint",
                  )}
                >
                  {check.status === "passed" ? <CheckMark passed size={10} /> : null}
                  {check.label}
                </span>
              ))}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => navigate("/stress-test")}>
            <Gauge size={13} />
            Open stress test
            <ArrowRight size={13} />
          </Button>
        </div>
      </div>
    </Panel>
  );
}

export function Overview() {
  const { state, openNewWorkload, launchStressTest } = useApp();
  const navigate = useNavigate();
  const now = useNow(2000);

  const workloads = state?.workloads ?? [];
  const hosts = state?.hosts ?? [];
  const workers = hosts.filter((host) => host.kind === "worker");
  const environments = state?.environments ?? [];
  const latestStress = state?.stressRuns[0];

  const stats = useMemo(() => {
    const active = workloads.filter((w) => ACTIVE_STATUSES.includes(w.status));
    const completed = workloads.filter((w) => w.status === "completed");
    const failed = workloads.filter((w) => w.status === "failed");
    const recovered = workloads.reduce((sum, w) => sum + w.recoveries, 0);
    const startups = workloads
      .map((w) => w.startupMs ?? w.provisionMs)
      .filter((value): value is number => typeof value === "number" && value > 0);
    const last = state?.metrics[state.metrics.length - 1];
    return {
      active,
      completed,
      failed,
      recovered,
      avgStartup: average(startups),
      startupSamples: startups.length,
      allocatedVcpu:
        last?.allocatedVcpu ??
        active.reduce((sum, w) => sum + w.vcpu, 0) + environments.filter((e) => e.phase === "running").reduce((sum, e) => sum + e.cpus, 0),
      allocatedMemMb:
        last?.allocatedMemMb ??
        active.reduce((sum, w) => sum + w.memoryMb, 0) +
          environments.filter((e) => e.phase === "running").reduce((sum, e) => sum + e.memoryMb, 0),
    };
  }, [workloads, environments, state?.metrics]);

  const recent = useMemo(() => {
    const sorted = [...workloads].sort((a, b) => {
      const aActive = ACTIVE_STATUSES.includes(a.status) ? 1 : 0;
      const bActive = ACTIVE_STATUSES.includes(b.status) ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.createdAt - a.createdAt;
    });
    return sorted.slice(0, 8);
  }, [workloads]);

  const totalWorkersCpus = workers.reduce((sum, host) => sum + host.cpus, 0);
  const totalWorkersMem = workers.reduce((sum, host) => sum + host.memoryTotalBytes, 0);
  const clusterCpuPct = workers.length ? workers.reduce((sum, host) => sum + host.cpuPct, 0) / workers.length : 0;
  const clusterMemPct = workers.length ? workers.reduce((sum, host) => sum + host.memPct, 0) / workers.length : 0;
  const engineStats = state?.engineStats ?? [];
  const persistent = environments.filter((env) => env.kind === "persistent");
  const stressRunning = Boolean(latestStress && latestStress.status === "running");
  const ready = state?.meta.status === "ready";

  const runStress = async () => {
    if (stressRunning) {
      navigate("/stress-test");
      return;
    }
    const run = await launchStressTest();
    if (run) navigate("/stress-test");
  };

  return (
    <div className="space-y-5">
      {/* Hero */}
      <section className="hero-vivid">
        <div className="hero-art hero-art-side hidden lg:block" aria-hidden="true">
          <div className="hero-glow hero-glow-a" />
          <div className="hero-glow hero-glow-b" />
          <div className="hero-ring-outer" />
          <div className="hero-orbit" />
          <div className="hero-orbit hero-orbit-b" />
          <div className="hero-ring" />
          <div className="hero-orb" />
        </div>
        <div className="relative z-10 grid gap-7 px-5 py-7 sm:px-8 sm:py-9 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:items-center lg:gap-10 lg:py-10">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow text-[#ffe3bd]">Build. Execute. Secure. Recover.</span>
              {state?.meta.mode === "sandbox" ? (
                <span className="hero-chip !relative !left-auto !top-auto !z-auto inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />
                  Virtax Sandbox · virtax/testing fake plane
                </span>
              ) : (
                <span className="hero-chip !relative !left-auto !top-auto !z-auto inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
                  Live cluster · {state?.meta.endpoint}
                </span>
              )}
            </div>
            <h1 className="mt-4 font-display text-[34px] font-medium leading-[0.98] tracking-[-0.04em] text-white sm:text-[46px] lg:text-[54px]">
              One control plane for
              <br />
              <span className="text-[#ffe2bd]">disposable execution.</span>
            </h1>
            <p className="mt-4 max-w-xl text-[13.5px] leading-relaxed text-white/85">
              NexusForge orchestrates real Virtax microVMs across four engines —{" "}
              <span className="font-semibold text-white">AgentForge</span> for AI agents,{" "}
              <span className="font-semibold text-[#ffe2a8]">FlashCI</span> for ephemeral CI,{" "}
              <span className="font-semibold text-[#b8f5e3]">VMShield</span> for untrusted code, and{" "}
              <span className="font-semibold text-[#cfe0ff]">Forge Runtime</span> for everything else. Every workload cold-starts
              from one pinned golden snapshot, is resized and verified to its requested shape, runs in its own network, is
              proven isolated via Virtax API read-back plus an active guest egress probe, and is destroyed &amp; verified gone.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              <Button variant="primary" size="md" className="h-11 px-5" onClick={() => void runStress()} disabled={!ready && !stressRunning}>
                {stressRunning ? <Spinner className="h-4 w-4" /> : <Zap size={15} />}
                {stressRunning ? "Stress test running — view live" : "Run 20-workload stress test"}
              </Button>
              <Button variant="ghost" size="md" className="btn-on-color h-11 px-5" onClick={() => openNewWorkload()} disabled={!ready}>
                <Plus size={15} />
                Submit a workload
              </Button>
              <Button variant="ghost" size="md" className="btn-on-color h-11 px-5" onClick={() => navigate("/security")}>
                <ShieldCheck size={15} />
                Security evidence
              </Button>
            </div>
            <p className="mt-4 max-w-xl text-[11px] leading-relaxed text-white/65">
              {state?.meta.telemetryNote ?? "Connecting to the NexusForge control plane…"}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {[
              { label: "MicroVMs cold-started", value: stats.completed.length + stats.failed.length + stats.active.length, hint: "every workload gets its own VM", icon: Boxes, tone: "text-[#bfe6ff]" },
              { label: "Peer-proven isolation", value: workloads.filter((w) => w.security?.checks.some((c) => c.name.toLowerCase().includes("dedicated") && c.passed)).length, hint: "dedicated network + 1 member", icon: ShieldCheck, tone: "text-[#b8f5e3]" },
              { label: "Automatic recoveries", value: stats.recovered, hint: "failed VM destroyed, fresh VM from golden point", icon: Undo2, tone: "text-[#ffe2a8]" },
              { label: "Persistent environments", value: persistent.length, hint: `${state?.templates.length ?? 0} templates available`, icon: Layers, tone: "text-[#e3d2ff]" },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.label} className="hero-tile rounded-[22px] px-4 py-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[9.5px] font-semibold uppercase leading-tight tracking-[0.11em] text-white/70">{item.label}</span>
                    <Icon size={14} className={cn("shrink-0", item.tone)} />
                  </div>
                  <div className="mt-2 font-display text-[30px] font-medium leading-none tracking-[-0.03em] text-white">{item.value}</div>
                  <div className="mt-1.5 text-[10.5px] leading-snug text-white/70">{item.hint}</div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Stat strip */}
      <section className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <StatCard
          label="Active workloads"
          value={stats.active.length}
          hint={`${stats.active.filter((w) => w.status === "running").length} running · ${state?.meta.maxConcurrent ?? 24} concurrency limit`}
          icon={Activity}
          accent="text-teal-300"
        />
        <StatCard
          label="Completed"
          value={stats.completed.length}
          hint={`${stats.failed.length} failed · ${stats.recovered} recovered automatically`}
          icon={CircleCheckBig}
          accent="text-emerald-300"
        />
        <StatCard
          label="Avg cold start"
          value={fmtMs(stats.avgStartup)}
          hint={
            state?.meta.mode === "sandbox"
              ? `fake control plane timing · not a physical boot · ${stats.startupSamples} samples`
              : `from golden snapshot · ${stats.startupSamples} samples`
          }
          icon={Clock}
          accent="text-sky-300"
        />
        <StatCard
          label="Allocated now"
          value={`${stats.allocatedVcpu} vCPU`}
          hint={`${fmtMbAsGb(stats.allocatedMemMb)} memory across active VMs`}
          icon={Server}
          accent="text-indigo-300"
        />
        <StatCard
          label="Failed / cancelled"
          value={stats.failed.length + workloads.filter((w) => w.status === "cancelled").length}
          hint="kept for post-mortem; resources still cleaned"
          icon={ShieldCheck}
          accent="text-rose-300"
        />
      </section>

      {latestStress && <LatestStressCard run={latestStress} />}

      {/* Main grid */}
      <div className="grid gap-5 xl:grid-cols-3">
        <Panel className="xl:col-span-2">
          <PanelHeader
            title="Recent workloads"
            subtitle="Live from the control plane over SSE. Click any row for stages, logs, telemetry and security checks."
            icon={Boxes}
            action={
              <Link to="/workloads" className="link inline-flex items-center gap-1 text-xs">
                View all <ArrowUpRight size={12} />
              </Link>
            }
          />
          <div className="overflow-x-auto">
            {recent.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-forge-muted">
                No workloads yet. Submit one or run the stress test.
              </div>
            ) : (
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Workload</th>
                    <th>Engine</th>
                    <th>Status</th>
                    <th>Worker</th>
                    <th className="text-right">Cold start</th>
                    <th className="text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((workload) => (
                    <WorkloadRow key={workload.id} workload={workload} now={now} />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Panel>

        <div className="space-y-5">
          <Panel>
            <PanelHeader
              title="Cluster capacity"
              subtitle={`${state?.cluster.leader ?? "control"} leader · ${state?.cluster.workersHealthy ?? 0}/${state?.cluster.workersTotal ?? 0} workers healthy`}
              icon={Server}
              action={
                <Link to="/observability" className="link inline-flex items-center gap-1 text-xs">
                  Metrics <ArrowUpRight size={12} />
                </Link>
              }
            />
            <div className="space-y-2.5 px-4 pb-4">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Cluster CPU</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="font-mono text-[15px] font-medium text-white">{clusterCpuPct.toFixed(1)}%</span>
                    <span className="text-[10px] text-forge-faint">{totalWorkersCpus} vCPU</span>
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Cluster memory</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="font-mono text-[15px] font-medium text-white">{clusterMemPct.toFixed(1)}%</span>
                    <span className="text-[10px] text-forge-faint">{fmtGiB(totalWorkersMem, 0)}</span>
                  </div>
                </div>
              </div>
              {workers.map((host) => (
                <HostBar key={host.name} host={host} />
              ))}
              <p className="text-[10.5px] leading-relaxed text-forge-faint">
                {state?.meta.mode === "sandbox"
                  ? "Worker capacity is real fake-plane member state; host CPU/memory percentages are modeled from allocations."
                  : "Host telemetry is read from Virtax member state and refreshed every few seconds."}
              </p>
            </div>
          </Panel>

          <Panel>
            <PanelHeader title="Control plane" subtitle="Runtime posture and capabilities in use" icon={Sparkles} />
            <div className="space-y-2 px-4 pb-4 text-[12px]">
              {[
                { label: "Runtime mode", value: state?.meta.label ?? "—" },
                { label: "Virtax SDK", value: `${state?.meta.virtaxSdk ?? "0.1.19"} · build ${state?.meta.virtaxBuild ?? "?"}` },
                { label: "Golden base image", value: state?.templates.find((t) => t.kind === "golden")?.image ?? "not captured yet" },
                { label: "Golden pinned on", value: (state?.templates.find((t) => t.kind === "golden")?.pinnedOn ?? []).join(", ") || "—" },
                { label: "Auto-recovery", value: state?.settings.autoRecovery ? `on · up to ${state.settings.maxRecoveries} rebuilds` : "off" },
                { label: "Auto-cleanup", value: state?.settings.autoCleanup ? "on · destroy + verify absence" : "off · environments retained" },
                { label: "Scheduler", value: state?.settings.schedulerStrategy ?? "least-loaded" },
              ].map((row) => (
                <div key={row.label} className="flex items-start justify-between gap-3 border-b border-white/[0.05] pb-2 last:border-0 last:pb-0">
                  <span className="shrink-0 text-forge-faint">{row.label}</span>
                  <span className="min-w-0 break-words text-right font-mono text-[11.5px] text-slate-200">{row.value}</span>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>

      {/* Engines */}
      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-white">Four engines, one substrate</h2>
            <p className="mt-0.5 text-xs text-forge-muted">
              Each engine maps to a workload plan, default resource envelope and security policy — all on disposable microVMs.
            </p>
          </div>
          <Link to="/workloads" className="link hidden items-center gap-1 text-xs sm:inline-flex">
            All workloads <ArrowUpRight size={12} />
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {ENGINES.map((engine) => {
            const meta = ENGINE_META[engine];
            const stat = engineStats.find((entry) => entry.engine === engine);
            return (
              <button
                key={engine}
                type="button"
                onClick={() => navigate("/workloads")}
                className="panel panel-interactive overflow-hidden p-0 text-left"
              >
                <div className={cn("relative border-b border-white/[0.06] bg-gradient-to-br px-4 pb-3.5 pt-4", meta.gradient)}>
                  <div className="flex items-center gap-2.5">
                    <EngineIcon engine={engine} />
                    <div className="min-w-0">
                      <div className="font-display text-[14.5px] font-semibold tracking-tight text-white">{meta.label}</div>
                      <div className="text-[10.5px] text-forge-muted">{meta.tagline}</div>
                    </div>
                    <ArrowUpRight size={14} className="ml-auto shrink-0 text-forge-faint" />
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1 px-4 py-3">
                  {[
                    { label: "Total", value: stat?.total ?? 0 },
                    { label: "Active", value: stat?.active ?? 0 },
                    { label: "Done", value: stat?.completed ?? 0 },
                    { label: "Failed", value: stat?.failed ?? 0 },
                  ].map((cell) => (
                    <div key={cell.label}>
                      <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">{cell.label}</div>
                      <div className="mt-0.5 font-mono text-[15px] font-medium text-slate-100">{cell.value}</div>
                    </div>
                  ))}
                </div>
                <div className="px-4 pb-3.5 text-[11px] leading-relaxed text-forge-muted">
                  {engine === "agentforge" && "Three-step agent loop: bootstrap workspace, generate with self-tests, package result artifact."}
                  {engine === "flashci" && "Clone, build, test and package with ephemeral caches; failures trigger automatic rebuild from the golden snapshot."}
                  {engine === "vmshield" && "Untrusted code under strict egress denial: snapshot first, execute, destroy and verify restore from the snapshot."}
                  {engine === "general" && "Run any shell command in a clean Alpine microVM; ideal for batch jobs, migrations and scheduled tasks."}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Honest boundary */}
      <section className="panel-flat flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <Zap size={15} className="mt-0.5 shrink-0 text-teal-300" />
          <p className="text-[11.5px] leading-relaxed text-forge-muted">
            <span className="font-medium text-slate-200">What is real:</span> Virtax SDK calls (machines, boot disks, networks,
            snapshots/points, pinning), peer-verified isolation, egress read-back, snapshot restore rollback, and verified
            cleanup.{" "}
            <span className="font-medium text-slate-200">What is modeled or simulated:</span> step execution is deterministic
            fake-shell code in sandbox mode, and per-workload telemetry is modeled from resource allocations.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => navigate("/stress-test")}>
          <Play size={12} />
          See the 8 proof checks
        </Button>
      </section>
    </div>
  );
}

function WorkloadRow({ workload, now }: { workload: Workload; now: number }) {
  const { openWorkload } = useApp();
  const meta = ENGINE_META[workload.engine];
  const terminal = ["completed", "failed", "cancelled"].includes(workload.status);
  return (
    <tr className="click-row" onClick={() => openWorkload(workload.id)}>
      <td>
        <div className="flex items-center gap-2.5">
          <EngineIcon engine={workload.engine} size="sm" />
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-medium text-slate-100">{workload.name}</div>
            <div className="text-[10.5px] text-forge-faint">
              {timeAgo(workload.createdAt, now)} · {workload.vcpu} vCPU · {fmtMbAsGb(workload.memoryMb)}
            </div>
          </div>
        </div>
      </td>
      <td>
        <span className={cn("text-[11.5px] font-medium", meta.text)}>{meta.label}</span>
      </td>
      <td>
        <div className="flex items-center gap-1.5">
          <StatusPill status={workload.status} />
          {workload.recoveries > 0 && (
            <span className="rounded-full border border-amber-400/25 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
              ×{workload.recoveries}
            </span>
          )}
        </div>
      </td>
      <td className="font-mono text-[11.5px] text-forge-muted">{workload.worker ?? "—"}</td>
      <td className="text-right font-mono text-[11.5px] text-slate-300">
        {fmtMs(workload.startupMs ?? workload.provisionMs)}
      </td>
      <td className="text-right font-mono text-[11.5px] text-slate-300">
        {terminal ? fmtMs(workload.totalMs) : fmtMs(Date.now() - workload.createdAt)}
      </td>
    </tr>
  );
}
