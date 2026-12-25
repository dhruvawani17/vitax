import { useMemo } from "react";
import {
  Activity,
  ArrowUpRight,
  Cpu,
  ExternalLink,
  Gauge,
  HardDrive,
  Info,
  Radio,
  Server,
  Timer,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartTip,
  EngineIcon,
  Panel,
  PanelHeader,
  Pill,
  ProgressBar,
  StatCard,
} from "../components/ui";
import { cn, fmtBytes, fmtClock, fmtGiB, fmtMbAsGb, fmtMs } from "../lib/format";
import { ENGINE_META, ENGINES } from "../lib/theme";
import type { Host } from "../lib/types";
import { useApp, useNow } from "../state/store";

function tooltipPercent(value: number | string) {
  return `${Number(value).toFixed(1)}%`;
}
function tooltipGb(value: number | string) {
  return `${(Number(value) / 1024).toFixed(2)} GiB`;
}
function tooltipInt(value: number | string) {
  return fmtGbOrInt(Number(value));
}
function fmtGbOrInt(value: number) {
  return value >= 1000 ? `${Math.round(value).toLocaleString("en-US")}` : `${Math.round(value)}`;
}

function WorkerCard({ host, index }: { host: Host; index: number }) {
  const cpuTone = host.cpuPct >= 85 ? "rose" : host.cpuPct >= 65 ? "amber" : "teal";
  const memTone = host.memPct >= 85 ? "rose" : host.memPct >= 65 ? "amber" : "indigo";
  return (
    <Panel className="p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              host.health === "alive" ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" : "bg-rose-400",
            )}
          />
          <span className="truncate font-mono text-[13px] font-medium text-white">{host.name}</span>
          <span className="text-[10.5px] text-forge-faint">{host.address}</span>
        </div>
        <Pill
          className={cn(
            "border",
            host.health === "alive"
              ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
              : "border-rose-400/25 bg-rose-400/10 text-rose-200",
          )}
        >
          {host.health} · {host.membership}
        </Pill>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-2">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">vCPU</div>
          <div className="mt-0.5 font-mono text-[15px] text-white">{host.cpus}</div>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-2">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Memory</div>
          <div className="mt-0.5 font-mono text-[15px] text-white">{fmtGiB(host.memoryTotalBytes, 0)}</div>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-2">
          <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">MicroVMs</div>
          <div className="mt-0.5 font-mono text-[15px] text-white">{host.activeVms}</div>
        </div>
      </div>

      <div className="mt-3.5 space-y-2.5">
        <div>
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="text-forge-muted">CPU utilization</span>
            <span className="font-mono text-slate-200">{host.cpuPct.toFixed(1)}%</span>
          </div>
          <ProgressBar value={host.cpuPct} tone={cpuTone} />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="text-forge-muted">Memory utilization</span>
            <span className="font-mono text-slate-200">
              {host.memPct.toFixed(1)}% · {fmtGiB(host.memoryUsedBytes, 1)}
            </span>
          </div>
          <ProgressBar value={host.memPct} tone={memTone} />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-white/[0.06] pt-2.5 font-mono text-[10.5px] text-forge-faint">
        <span>arch {host.architecture ?? "—"}</span>
        <span>build {host.build ?? "—"}</span>
        {host.overcommit !== undefined && <span>overcommit {host.overcommit === "disabled" ? "disabled" : `${host.overcommit}×`}</span>}
        {host.poolFreeBytes !== undefined && <span>pool free {fmtBytes(host.poolFreeBytes)}</span>}
        <span className="ml-auto inline-flex items-center gap-1">
          {host.cpuSource === "virtax" ? <Wifi size={10} /> : <WifiOff size={10} />}
          cpu {host.cpuSource} · mem {host.memSource}
        </span>
      </div>
      <div className="mt-1 text-[9.5px] text-forge-faint/70">host index {index}</div>
    </Panel>
  );
}

export function Observability() {
  const { state, connected } = useApp();
  const now = useNow(2000);

  const metrics = state?.metrics ?? [];
  const hosts = state?.hosts ?? [];
  const workers = hosts.filter((host) => host.kind === "worker");
  const nonWorkers = hosts.filter((host) => host.kind !== "worker");
  const workloads = state?.workloads ?? [];

  const chartData = useMemo(
    () =>
      metrics.map((point) => ({
        time: fmtClock(point.t),
        t: point.t,
        cpu: Number(point.cpuPct.toFixed(1)),
        mem: Number(point.memPct.toFixed(1)),
        vcpu: point.allocatedVcpu,
        memMb: point.allocatedMemMb,
        activeVms: point.activeVms,
        running: point.running,
      })),
    [metrics],
  );

  const latest = metrics[metrics.length - 1];
  const first = metrics[0];
  const activeWorkloads = workloads.filter((w) => ["queued", "scheduling", "provisioning", "running", "recovering", "cleaning"].includes(w.status));
  const activeByEngine = ENGINES.map((engine) => ({
    engine,
    label: ENGINE_META[engine].label,
    active: activeWorkloads.filter((w) => w.engine === engine).length,
    total: workloads.filter((w) => w.engine === engine).length,
    color: ENGINE_META[engine].color,
  }));
  const engineBarData = activeByEngine;

  const avgStartup = (() => {
    const values = workloads.map((w) => w.startupMs ?? w.provisionMs).filter((v): v is number => typeof v === "number");
    if (values.length === 0) return 0;
    return values.reduce((sum, v) => sum + v, 0) / values.length;
  })();

  const p95 = (() => {
    const values = workloads
      .map((w) => w.startupMs ?? w.provisionMs)
      .filter((v): v is number => typeof v === "number")
      .sort((a, b) => a - b);
    if (values.length === 0) return 0;
    return values[Math.min(values.length - 1, Math.max(0, Math.ceil(0.95 * values.length) - 1))] ?? 0;
  })();

  const mode = state?.meta.mode ?? "sandbox";
  const sampleAge = latest ? Math.max(0, now - latest.t) : null;

  return (
    <div className="space-y-5">
      <section className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <StatCard
          label="Active microVMs"
          value={latest?.activeVms ?? 0}
          hint={`${latest?.running ?? 0} running workloads · ${activeWorkloads.length} in pipeline`}
          icon={Server}
          accent="text-teal-300"
        />
        <StatCard
          label="Allocated vCPU"
          value={`${latest?.allocatedVcpu ?? 0}`}
          hint={`of ${workers.reduce((sum, host) => sum + host.cpus, 0)} vCPU across ${workers.length} workers`}
          icon={Cpu}
          accent="text-sky-300"
        />
        <StatCard
          label="Allocated memory"
          value={fmtMbAsGb(latest?.allocatedMemMb ?? 0)}
          hint={`of ${fmtGiB(workers.reduce((sum, host) => sum + host.memoryTotalBytes, 0), 0)} total worker memory`}
          icon={HardDrive}
          accent="text-indigo-300"
        />
        <StatCard
          label="Avg cold start"
          value={fmtMs(avgStartup)}
          hint={`p95 ${fmtMs(p95)} · golden snapshot → running`}
          icon={Timer}
          accent="text-amber-300"
        />
        <StatCard
          label="Telemetry samples"
          value={metrics.length}
          hint={sampleAge !== null ? `latest ${(sampleAge / 1000).toFixed(1)}s ago · ring buffer of 240` : "waiting for first tick"}
          icon={Activity}
          accent="text-emerald-300"
        />
      </section>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader
            icon={Gauge}
            title="Cluster CPU & memory"
            subtitle="Rolling window sampled every 800 ms from the control plane's host model and telemetry."
            action={
              <div className="flex items-center gap-3 text-[11px]">
                <span className="inline-flex items-center gap-1.5 text-teal-200">
                  <span className="h-2 w-2 rounded-sm bg-teal-400" /> CPU %
                </span>
                <span className="inline-flex items-center gap-1.5 text-indigo-200">
                  <span className="h-2 w-2 rounded-sm bg-indigo-400" /> Memory %
                </span>
              </div>
            }
          />
          <div className="h-[270px] px-2 pb-4">
            {chartData.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 6, right: 14, bottom: 0, left: -14 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="time" tickLine={false} axisLine={false} minTickGap={44} tick={{ fontSize: 10 }} />
                  <YAxis
                    domain={[0, (max: number) => Math.max(20, Math.ceil(max / 10) * 10)]}
                    tickLine={false}
                    axisLine={false}
                    width={46}
                    tickFormatter={(value: number) => `${value}%`}
                  />
                  <Tooltip content={<ChartTip formatter={tooltipPercent} />} cursor={{ stroke: "rgba(148,163,184,0.25)" }} />
                  <Line
                    type="monotone"
                    dataKey="cpu"
                    name="CPU %"
                    stroke="#2dd4bf"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="mem"
                    name="Memory %"
                    stroke="#818cf8"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-forge-faint">
                Collecting telemetry samples…
              </div>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader icon={Radio} title="Telemetry provenance" subtitle="What is measured, what is modeled, and where to scrape" />
          <div className="space-y-3 px-5 pb-5 text-[11.5px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <Pill
                className={cn(
                  "border",
                  connected
                    ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                    : "border-amber-400/25 bg-amber-400/10 text-amber-200",
                )}
                dot={connected ? "bg-emerald-400" : "bg-amber-400"}
                pulse
              >
                SSE {connected ? "connected" : "reconnecting"}
              </Pill>
              <Pill className="border-white/10 bg-white/[0.04] text-slate-300">800 ms sampler</Pill>
              <Pill className="border-white/10 bg-white/[0.04] text-slate-300">{mode === "sandbox" ? "virtax/testing sandbox" : "live cluster"}</Pill>
            </div>
            <p className="leading-relaxed text-forge-muted">
              {mode === "sandbox"
                ? "The sandbox uses the official virtax/testing fake control plane. Worker inventory (3 workers, 16/16/8 vCPU, 64/64/32 GiB, pool counters and reclaimable memory) comes from member state. Host CPU and memory percentages and per-workload charts are modeled from allocations and baseline load — there is no guest agent or host exporter."
                : "Host inventory and memory counters come from Virtax member state. CPU % and per-workload timelines are derived from the control plane's scheduling model unless host telemetry is available from your cluster."}
            </p>
            <div className="rounded-xl border border-white/[0.07] bg-black/25 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-slate-200">GET /metrics</span>
                <a href="/metrics" target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1 text-[11px]">
                  Open <ExternalLink size={11} />
                </a>
              </div>
              <div className="code-block mt-2 overflow-x-auto whitespace-pre text-[10.5px] text-slate-300">
{`# Prometheus exposition format
nexusforge_workloads_total{status="running"} …
nexusforge_host_cpu_percent{host="worker-1"} …
nexusforge_stress_last_run_info{status="completed"} 1`}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Window start</div>
                <div className="mt-0.5 font-mono text-[12px] text-slate-200">{first ? fmtClock(first.t) : "—"}</div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">Latest sample</div>
                <div className="mt-0.5 font-mono text-[12px] text-slate-200">{latest ? fmtClock(latest.t) : "—"}</div>
              </div>
            </div>
          </div>
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel>
          <PanelHeader
            icon={Cpu}
            title="Allocated vCPU & memory over time"
            subtitle="Sum of resource envelopes held by live microVMs (workloads and running environments)."
            action={
              <div className="flex items-center gap-3 text-[11px]">
                <span className="inline-flex items-center gap-1.5 text-sky-200">
                  <span className="h-2 w-2 rounded-sm bg-sky-400" /> vCPU
                </span>
                <span className="inline-flex items-center gap-1.5 text-violet-200">
                  <span className="h-2 w-2 rounded-sm bg-violet-400" /> Memory
                </span>
              </div>
            }
          />
          <div className="h-[210px] px-2 pb-3">
            {chartData.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 6, right: 14, bottom: 0, left: -14 }}>
                  <defs>
                    <linearGradient id="vcpuGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#38bdf8" stopOpacity={0.4} />
                      <stop offset="100%" stopColor="#38bdf8" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="obsMemGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#a78bfa" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#a78bfa" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="time" tickLine={false} axisLine={false} minTickGap={44} tick={{ fontSize: 10 }} />
                  <YAxis yAxisId="left" tickLine={false} axisLine={false} width={40} allowDecimals={false} />
                  <YAxis yAxisId="right" orientation="right" tickLine={false} axisLine={false} width={48} tickFormatter={(value: number) => `${(value / 1024).toFixed(0)}G`} />
                  <Tooltip content={<ChartTip formatter={(value, key) => (key === "memMb" ? tooltipGb(value) : tooltipInt(value))} />} />
                  <Area
                    yAxisId="left"
                    type="stepAfter"
                    dataKey="vcpu"
                    name="vCPU"
                    stroke="#38bdf8"
                    strokeWidth={1.8}
                    fill="url(#vcpuGrad)"
                    isAnimationActive={false}
                  />
                  <Area
                    yAxisId="right"
                    type="stepAfter"
                    dataKey="memMb"
                    name="Memory"
                    stroke="#a78bfa"
                    strokeWidth={1.8}
                    fill="url(#obsMemGrad)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-forge-faint">Collecting telemetry…</div>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader
            icon={Activity}
            title="Active microVMs over time"
            subtitle="Live disposable workloads plus running persistent environments."
            action={
              <div className="flex items-center gap-3 text-[11px]">
                <span className="inline-flex items-center gap-1.5 text-teal-200">
                  <span className="h-2 w-2 rounded-sm bg-teal-400" /> Active VMs
                </span>
                <span className="inline-flex items-center gap-1.5 text-amber-200">
                  <span className="h-2 w-2 rounded-sm bg-amber-400" /> Running workloads
                </span>
              </div>
            }
          />
          <div className="h-[210px] px-2 pb-3">
            {chartData.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 6, right: 14, bottom: 0, left: -14 }}>
                  <defs>
                    <linearGradient id="activeVmGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2dd4bf" stopOpacity={0.45} />
                      <stop offset="100%" stopColor="#2dd4bf" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="time" tickLine={false} axisLine={false} minTickGap={44} tick={{ fontSize: 10 }} />
                  <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} />
                  <Tooltip content={<ChartTip formatter={(value) => `${Number(value)}`} />} />
                  <Area
                    type="stepAfter"
                    dataKey="activeVms"
                    name="Active VMs"
                    stroke="#2dd4bf"
                    strokeWidth={1.8}
                    fill="url(#activeVmGrad)"
                    isAnimationActive={false}
                  />
                  <Area
                    type="stepAfter"
                    dataKey="running"
                    name="Running workloads"
                    stroke="#fbbf24"
                    strokeWidth={1.6}
                    fill="transparent"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-forge-faint">Collecting telemetry…</div>
            )}
          </div>
        </Panel>
      </div>

      <section>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-white">Worker inventory</h2>
            <p className="mt-0.5 text-xs text-forge-muted">
              {workers.length} schedulable workers · capacity, allocation bars and Virtax membership state.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-forge-faint">
            <Info size={12} />
            {mode === "sandbox" ? "Fake-plane member state drives inventory; CPU/mem percentages are modeled." : "Telemetry refreshed from Virtax member state."}
          </span>
        </div>
        <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
          {workers.map((host, index) => (
            <WorkerCard key={host.name} host={host} index={index} />
          ))}
        </div>
        {nonWorkers.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-forge-faint">
            <span className="font-semibold uppercase tracking-[0.08em]">Other members:</span>
            {nonWorkers.map((host) => (
              <span key={host.name} className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.02] px-2.5 py-1 font-mono">
                {host.name} · {host.kind} · {host.address}
              </span>
            ))}
          </div>
        )}
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader icon={Activity} title="Workload mix by engine" subtitle="Active pipelines now versus total handled since start." />
          <div className="h-[190px] px-3 pb-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={engineBarData} margin={{ top: 4, right: 12, bottom: 0, left: -18 }} barGap={4}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 10.5 }} />
                <YAxis tickLine={false} axisLine={false} allowDecimals={false} width={36} />
                <Tooltip content={<ChartTip formatter={(value) => `${Number(value)}`} />} cursor={{ fill: "rgba(148,163,184,0.06)" }} />
                <Bar dataKey="active" name="Active now" fill="#2dd4bf" radius={[4, 4, 0, 0]} maxBarSize={26} isAnimationActive={false} />
                <Bar dataKey="total" name="Total handled" fill="#475569" radius={[4, 4, 0, 0]} maxBarSize={26} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>

        <Panel>
          <PanelHeader icon={ExternalLink} title="Scrape & stream" subtitle="Integrate NexusForge with your monitoring stack" />
          <div className="space-y-2.5 px-4 pb-4 text-[11.5px]">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2.5">
              <div>
                <div className="font-medium text-slate-100">Prometheus endpoint</div>
                <div className="font-mono text-[10.5px] text-forge-faint">http://localhost:8787/metrics</div>
              </div>
              <a href="/metrics" target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1 text-[11px]">
                Open <ArrowUpRight size={11} />
              </a>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2.5">
              <div>
                <div className="font-medium text-slate-100">Live event stream</div>
                <div className="font-mono text-[10.5px] text-forge-faint">GET /api/events · Server-Sent Events</div>
              </div>
              <Pill
                className={cn(
                  "border",
                  connected
                    ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                    : "border-amber-400/25 bg-amber-400/10 text-amber-200",
                )}
                dot={connected ? "bg-emerald-400" : "bg-amber-400"}
              >
                {connected ? "streaming" : "offline"}
              </Pill>
            </div>
            <div className="code-block overflow-x-auto whitespace-pre text-[10.5px] text-slate-300">
{`# quick checks
curl -s localhost:8787/metrics | grep nexusforge_
curl -N localhost:8787/api/events`}
            </div>
            <p className="text-[10.5px] leading-relaxed text-forge-faint">
              Metrics include workload counts by status, stress-run scores, host utilization, and worker capacity. The SSE stream
              emits workload, environment, template, alert, audit, telemetry and stress updates.
            </p>
          </div>
        </Panel>
      </div>
    </div>
  );
}
