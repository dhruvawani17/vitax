import { useEffect, useRef, useState, type ReactNode } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip } from "recharts";
import {
  Camera,
  Check,
  Circle,
  CircleCheckBig,
  CircleSlash,
  CircleX,
  Clock,
  Copy,
  HardDrive,
  LoaderCircle,
  RefreshCw,
  Server,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { cn, errorMessage, fmtClock, fmtMbAsGb, fmtMs, truncId } from "../lib/format";
import { ACTIVE_STATUSES, ENGINE_META, POLICY_TONE, TERMINAL_STATUSES } from "../lib/theme";
import type { Finding, Stage, StageStatus, Workload } from "../lib/types";
import { useApp, useNow } from "../state/store";
import {
  Button,
  ChartTip,
  CheckMark,
  Drawer,
  EngineIcon,
  IconButton,
  Pill,
  PolicyChip,
  Spinner,
  StatusPill,
} from "./ui";

const STREAM_CLASS: Record<string, string> = {
  system: "text-teal-200/75",
  stdout: "text-slate-200",
  stderr: "text-rose-300",
  security: "text-emerald-300",
};

const SEVERITY_TONE: Record<Finding["severity"], string> = {
  critical: "text-rose-300 bg-rose-400/10 border-rose-400/25",
  high: "text-orange-300 bg-orange-400/10 border-orange-400/25",
  medium: "text-amber-300 bg-amber-400/10 border-amber-400/25",
  low: "text-sky-300 bg-sky-400/10 border-sky-400/25",
  info: "text-slate-300 bg-slate-400/10 border-slate-400/20",
};

function StageIcon({ status }: { status: StageStatus }) {
  if (status === "done") return <CircleCheckBig size={15} className="mt-0.5 shrink-0 text-emerald-400" strokeWidth={2.3} />;
  if (status === "active") return <LoaderCircle size={15} className="mt-0.5 shrink-0 animate-spin text-teal-300" strokeWidth={2.3} />;
  if (status === "failed") return <CircleX size={15} className="mt-0.5 shrink-0 text-rose-400" strokeWidth={2.3} />;
  if (status === "skipped") return <CircleSlash size={15} className="mt-0.5 shrink-0 text-slate-600" strokeWidth={2.2} />;
  return <Circle size={15} className="mt-0.5 shrink-0 text-slate-600" strokeWidth={2.2} />;
}

function stageDuration(stage: Stage, now: number): string | undefined {
  if (stage.startedAt === undefined) return undefined;
  const end = stage.endedAt ?? (stage.status === "active" ? now : undefined);
  if (end === undefined) return undefined;
  return fmtMs(Math.max(0, end - stage.startedAt));
}

function ResourceRow({ label, value, children }: { label: string; value?: string; children?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-[0.09em] text-forge-faint">{label}</div>
      <div className="mt-0.5 break-all font-mono text-[11.5px] text-slate-200">{children ?? value ?? "—"}</div>
    </div>
  );
}

function MetricsPanel({ workload }: { workload: Workload }) {
  const timeline = workload.metrics.timeline;
  const last = timeline[timeline.length - 1];
  const hasData = timeline.length > 0;
  return (
    <div className="panel-flat p-3.5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-forge-faint">
          Modeled workload telemetry
        </span>
        <div className="flex items-center gap-1.5">
          <Pill className="border-teal-400/20 bg-teal-400/10 text-teal-200">peak CPU {workload.metrics.peakCpuPct || 0}%</Pill>
          <Pill className="border-indigo-400/20 bg-indigo-400/10 text-indigo-200">
            peak mem {Math.round(workload.metrics.peakMemMb) || 0} MiB
          </Pill>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border border-white/[0.06] bg-black/25 p-2.5">
          <div className="flex items-baseline justify-between">
            <span className="text-[10.5px] text-forge-muted">CPU (% of allotted vCPU)</span>
            <span className="font-mono text-[12px] font-medium text-teal-200">{last ? `${last.cpu.toFixed(1)}%` : "—"}</span>
          </div>
          <div className="mt-1.5 h-[78px]">
            {hasData ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={timeline} margin={{ top: 4, right: 2, bottom: 0, left: 2 }}>
                  <defs>
                    <linearGradient id="cpuGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#5eead4" stopOpacity={0.5} />
                      <stop offset="100%" stopColor="#5eead4" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <Tooltip
                    content={
                      <ChartTip
                        formatter={(value) => `${Number(value).toFixed(1)} %`}
                        label={undefined}
                      />
                    }
                    labelFormatter={(value) => fmtClock(Number(value))}
                  />
                  <Area
                    type="monotone"
                    dataKey="cpu"
                    name="CPU"
                    stroke="#5eead4"
                    strokeWidth={1.8}
                    fill="url(#cpuGrad)"
                    isAnimationActive={false}
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="shimmer h-full rounded-lg" />
            )}
          </div>
        </div>
        <div className="rounded-xl border border-white/[0.06] bg-black/25 p-2.5">
          <div className="flex items-baseline justify-between">
            <span className="text-[10.5px] text-forge-muted">Memory (MiB of limit)</span>
            <span className="font-mono text-[12px] font-medium text-indigo-200">{last ? `${Math.round(last.mem)} MiB` : "—"}</span>
          </div>
          <div className="mt-1.5 h-[78px]">
            {hasData ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={timeline} margin={{ top: 4, right: 2, bottom: 0, left: 2 }}>
                  <defs>
                    <linearGradient id="memGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#818cf8" stopOpacity={0.5} />
                      <stop offset="100%" stopColor="#818cf8" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <Tooltip
                    content={<ChartTip formatter={(value) => `${Math.round(Number(value))} MiB`} label={undefined} />}
                    labelFormatter={(value) => fmtClock(Number(value))}
                  />
                  <Area
                    type="monotone"
                    dataKey="mem"
                    name="Memory"
                    stroke="#818cf8"
                    strokeWidth={1.8}
                    fill="url(#memGrad)"
                    isAnimationActive={false}
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="shimmer h-full rounded-lg" />
            )}
          </div>
        </div>
      </div>
      <p className="mt-2 text-[10.5px] leading-relaxed text-forge-faint">
        Modeled from the workload&apos;s allotted vCPU and memory plus its lifecycle phase — no guest metrics agent is attached.
      </p>
    </div>
  );
}

export function WorkloadDrawer() {
  const { state, selectedWorkloadId, closeWorkload, openWorkload, toast } = useApp();
  const workload = state?.workloads.find((w) => w.id === selectedWorkloadId) ?? null;
  const [cancelBusy, setCancelBusy] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const now = useNow(500);

  const open = Boolean(workload);
  const logCount = workload?.logs.length ?? 0;

  useEffect(() => {
    if (!open) return;
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [open, logCount, selectedWorkloadId]);

  useEffect(() => {
    setCancelBusy(false);
    setRetryBusy(false);
    setCopied(false);
  }, [selectedWorkloadId]);

  if (!workload) return null;
  const w = workload;
  const engineMeta = ENGINE_META[w.engine];
  const active = ACTIVE_STATUSES.includes(w.status) && w.status !== "cleaning";
  const terminal = TERMINAL_STATUSES.includes(w.status);
  const policyTone = POLICY_TONE[w.policyId];
  const liveTotal = w.totalMs ?? Math.max(0, now - w.createdAt);
  const cleanupStage = w.stages.find((stage) => stage.key === "cleanup");
  const logText = w.logs.map((line) => line.line).join("\n");

  const cancel = async () => {
    setCancelBusy(true);
    try {
      await api.cancelWorkload(w.id);
      toast("Cancellation requested — cleaning up resources", "info");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setCancelBusy(false);
    }
  };

  const retry = async () => {
    setRetryBusy(true);
    try {
      const { workload: created } = await api.retryWorkload(w.id);
      toast(`Retried as ${created.name}`, "success");
      openWorkload(created.id);
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setRetryBusy(false);
    }
  };

  const copyLogs = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      setCopied(true);
      toast("Logs copied to clipboard", "success");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast("Clipboard is unavailable in this browser", "error");
    }
  };

  return (
    <Drawer open={open} onClose={closeWorkload}>
      <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <EngineIcon engine={w.engine} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-forge-faint">
              <span className={engineMeta.text}>{engineMeta.label}</span>
              <span>·</span>
              <span>{w.policyName}</span>
              <span>·</span>
              <span className="font-mono">{w.id}</span>
            </div>
            <h2 className="mt-0.5 truncate font-display text-[19px] font-semibold tracking-tight text-white">{w.name}</h2>
            <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-forge-muted">{w.summary}</p>
          </div>
        </div>
        <IconButton onClick={closeWorkload} aria-label="Close workload details">
          <X size={18} />
        </IconButton>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] bg-black/25 px-5 py-3">
        <StatusPill status={w.status} />
        <PolicyChip policyId={w.policyId} label={w.policyName} />
        {w.origin !== "user" && (
          <Pill className="border-white/10 bg-white/[0.04] text-slate-300">{w.origin === "stress" ? "Stress lane" : "Seed demo"}</Pill>
        )}
        {w.recoveries > 0 && (
          <Pill className="border-amber-400/25 bg-amber-400/10 text-amber-200" dot="bg-amber-400">
            Recovered ×{w.recoveries}
          </Pill>
        )}
        {w.security?.rolledBack && (
          <Pill className="border-emerald-400/25 bg-emerald-400/10 text-emerald-200" dot="bg-emerald-400">
            Rolled back
          </Pill>
        )}
        <div className="ml-auto flex items-center gap-2">
          {active && !w.cancelRequested && (
            <Button variant="danger" size="sm" onClick={() => void cancel()} disabled={cancelBusy}>
              {cancelBusy ? <Spinner className="h-3.5 w-3.5" /> : <Square size={11} />}
              Cancel
            </Button>
          )}
          {active && w.cancelRequested && (
            <Pill className="border-amber-400/25 bg-amber-400/10 text-amber-200">Cancelling…</Pill>
          )}
          {terminal && (
            <Button variant="ghost" size="sm" onClick={() => void retry()} disabled={retryBusy}>
              {retryBusy ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw size={13} />}
              Retry
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {w.statusReason && (w.status === "failed" || w.status === "cancelled" || w.status === "completed") && (
          <div
            className={cn(
              "flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed",
              w.status === "failed"
                ? "border-rose-400/25 bg-rose-400/[0.07] text-rose-100"
                : w.status === "cancelled"
                  ? "border-slate-400/20 bg-slate-400/[0.06] text-slate-200"
                  : "border-amber-400/25 bg-amber-400/[0.07] text-amber-100",
            )}
          >
            <span className="mt-0.5 shrink-0 font-semibold uppercase tracking-wider text-[10px]">
              {w.status === "failed" ? "Failure" : w.status === "cancelled" ? "Cancelled" : "Cleanup"}
            </span>
            <span className="min-w-0 break-words">{w.statusReason}</span>
          </div>
        )}
        {w.status === "completed" && w.result && (
          <div className="flex items-start gap-2 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-emerald-100">
            <CircleCheckBig size={15} className="mt-0.5 shrink-0 text-emerald-300" />
            <span className="min-w-0">{w.result}</span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {[
            { label: "Schedule", value: fmtMs(w.scheduleMs) },
            { label: "Cold start", value: fmtMs(w.startupMs ?? w.provisionMs) },
            { label: "Execution", value: fmtMs(w.executionMs) },
            { label: "Recovery", value: w.recoveries > 0 ? fmtMs(w.recoveryMs) : "—" },
            { label: "Cleanup", value: fmtMs(w.cleanupMs) },
            { label: "Total", value: fmtMs(liveTotal) },
          ].map((item) => (
            <div key={item.label} className="panel-flat px-2.5 py-2">
              <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-forge-faint">{item.label}</div>
              <div className="mt-1 font-mono text-[12.5px] font-medium text-white">{item.value}</div>
            </div>
          ))}
        </div>

        <MetricsPanel workload={w} />

        <section>
          <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-forge-faint">
            <Clock size={12} /> Pipeline
            <span className="ml-auto font-mono text-[10.5px] normal-case tracking-normal text-forge-faint">
              attempt {w.attempts || 0} · {w.vcpu} vCPU · {fmtMbAsGb(w.memoryMb)}
            </span>
          </h3>
          <div className="panel-flat divide-y divide-white/[0.05]">
            {w.stages.map((stage) => {
              const duration = stageDuration(stage, now);
              return (
                <div key={stage.key} className="flex items-start gap-2.5 px-3 py-2">
                  <StageIcon status={stage.status} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={cn(
                          "text-[12.5px] font-medium",
                          stage.status === "pending" ? "text-slate-500" : stage.status === "skipped" ? "text-slate-400" : "text-slate-100",
                        )}
                      >
                        {stage.label}
                      </span>
                      {duration && <span className="shrink-0 font-mono text-[10.5px] text-forge-faint">{duration}</span>}
                    </div>
                    {stage.detail && (
                      <p className="mt-0.5 break-words text-[11.5px] leading-snug text-forge-muted">{stage.detail}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {w.security && (
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-forge-faint">
              <ShieldCheck size={12} /> Isolation &amp; security
              <span className="ml-auto">
                <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-medium", policyTone.text, policyTone.bg, policyTone.border)}>
                  {w.security.egressMode}
                </span>
              </span>
            </h3>
            <div className="panel-flat space-y-2 px-3.5 py-3">
              {w.security.checks.length === 0 && (
                <p className="text-[11.5px] text-forge-muted">Waiting for isolation verification to run…</p>
              )}
              {w.security.checks.map((check) => (
                <div key={check.name} className="flex items-start gap-2">
                  <span className="mt-0.5">
                    <CheckMark passed={check.passed} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-slate-100">{check.name}</div>
                    <p className="text-[11px] leading-snug text-forge-muted">{check.detail}</p>
                  </div>
                </div>
              ))}
              {(w.security.preSnapshotId || w.security.rolledBack) && (
                <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2 text-[11px] text-forge-muted">
                  {w.preSnapshotId && (
                    <span className="font-mono text-slate-300">snapshot {w.preSnapshotId}</span>
                  )}
                  {w.security.rolledBack && (
                    <Pill className="border-emerald-400/25 bg-emerald-400/10 text-emerald-200">verified rollback</Pill>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {w.findings && w.findings.length > 0 && (
          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-forge-faint">
              Scan findings <span className="normal-case tracking-normal text-forge-faint/80">· {w.findings.some((f) => f.source === "guest-scan") ? "in-guest scanner output" : "modeled in sandbox"}</span>
            </h3>
            <div className="space-y-2">
              {w.findings.map((finding) => (
                <div key={finding.id} className="panel-flat px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("chip border", SEVERITY_TONE[finding.severity])}>{finding.severity}</span>
                    <span className="text-[12px] font-medium text-slate-100">{finding.title}</span>
                    <span className="ml-auto font-mono text-[10px] text-forge-faint">{finding.id}</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-forge-muted">{finding.detail}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-forge-faint">
            <Server size={12} /> Virtax resources
            <span className="ml-auto font-mono text-[10.5px] normal-case tracking-normal text-forge-faint">
              {cleanupStage?.status === "done"
                ? "destroyed & verified"
                : cleanupStage?.status === "skipped"
                  ? "retained"
                  : active
                    ? "live"
                    : "—"}
            </span>
          </h3>
          <div className="panel-flat grid grid-cols-2 gap-x-4 gap-y-2.5 px-3.5 py-3 sm:grid-cols-3">
            <ResourceRow label="Worker" value={w.worker} />
            <ResourceRow label="MicroVM" value={w.machineId} />
            <ResourceRow label="IP address" value={w.ip} />
            <ResourceRow label="Network" value={w.networkId} />
            <ResourceRow label="Boot disk" value={w.bootDiskId} />
            <ResourceRow label="Pre-snapshot" value={w.preSnapshotId} />
            {w.initialMachineId && w.initialMachineId !== w.machineId && (
              <ResourceRow label="Initial microVM" value={w.initialMachineId} />
            )}
            {w.restoreMachineId && <ResourceRow label="Restored microVM" value={w.restoreMachineId} />}
            {w.machineName && <ResourceRow label="Machine name" value={w.machineName} />}
          </div>
          {cleanupStage?.status === "done" && (
            <p className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-forge-faint">
              <Camera size={11} /> Identifiers are kept as an audit trail after destruction; reads against Virtax confirm they no
              longer exist.
            </p>
          )}
          {cleanupStage?.status === "skipped" && (
            <p className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-amber-200/70">
              <HardDrive size={11} /> Automatic cleanup was disabled, so this environment was retained.
            </p>
          )}
        </section>

        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-forge-faint">
              Logs <span className="font-mono normal-case tracking-normal text-forge-faint/80">· {w.logs.length}</span>
            </h3>
            <button
              type="button"
              onClick={() => void copyLogs()}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-forge-muted transition hover:bg-white/[0.06] hover:text-white"
            >
              {copied ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div ref={logRef} className="terminal max-h-[300px]">
            {w.logs.length === 0 && <div className="text-slate-600">No log lines yet.</div>}
            {w.logs.map((line, index) => (
              <div key={index} className="flex gap-2">
                <span className="shrink-0 select-none text-slate-600">{fmtClock(line.at)}</span>
                <span className={cn("min-w-0 whitespace-pre-wrap break-words", STREAM_CLASS[line.stream] ?? "text-slate-200")}>
                  {line.line}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </Drawer>
  );
}
